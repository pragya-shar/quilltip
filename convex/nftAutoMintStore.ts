/**
 * The automatic collectible's database side (docs/architecture/v2/06-app-integration.md,
 * section 6.3): two read-only feeds that find articles to check, the check
 * that sums an article's settled tips, the steps of a mint, and the figures
 * the writer's desk reads.
 *
 * Nothing here writes a tip, settlement or withdrawal row. Every write needs
 * the switch and, after `begin`, the `minter` lease.
 */
import { getAuthUserId } from '@convex-dev/auth/server'
import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  query,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import { acquireLease, releaseLease } from './lib/chain/lease'
import { autoMintJob, closeWithNft } from './lib/chain/mintJobs'
import {
  CHECK_BATCH,
  CHECK_READ_BUDGET,
  CORE_FEED_OVERLAP_LEDGERS,
  FEED_PAGE,
  FEED_START,
  MAX_MINT_ENVELOPES,
  MINTER_FLOOR,
  MINTER_LEASE_TTL_MS,
  MINT_RETRY_MS,
  MINT_SEND_MARGIN_SECONDS,
  MINT_TRIES,
  SLOW_CHECKS,
  TAB_FEED_OVERLAP_MS,
  autoMintConfig,
  holdRetryAt,
  mayStep,
  mintAlert,
  type MintChain,
  type NftAutoMint,
} from './lib/chain/mintPolicy'
import { reachesThreshold, settledTabTotal } from './lib/chain/mintTotals'
import { findV2ArticleNft } from './lib/chain/nftStore'
import {
  nftAutoMintChange,
  type NftAutoMintChange,
  type NftAutoMintHeldReason,
} from './schema/nftAutoMints'

const LEASE = 'minter'

type Threshold = {
  token: string
  threshold: bigint
  paused: boolean
  settlers: string[]
}

/** The cached contract views, when they describe this contract set. */
async function cachedConfig(
  ctx: QueryCtx,
  chain: MintChain
): Promise<Doc<'chainConfig'> | null> {
  const row = await ctx.db
    .query('chainConfig')
    .withIndex('by_network', (q) => q.eq('network', chain.network))
    .first()
  return row?.chainEpoch === chain.chainEpoch &&
    row.coreContractId === chain.coreContractId &&
    row.tabContractId === chain.tabContractId &&
    row.nftContractId === chain.nftContractId
    ? row
    : null
}

/**
 * The threshold, when a balance tip and the threshold count the same token.
 * Without that, no sum is meaningful and no article is checked or minted.
 */
async function readThreshold(
  ctx: QueryCtx,
  chain: MintChain
): Promise<Threshold | 'config_unavailable' | 'token_mismatch'> {
  const row = await cachedConfig(ctx, chain)
  if (
    !row?.nftThreshold ||
    !row.nftThresholdToken ||
    !row.tabTokenContractId ||
    !row.tabSettlers
  ) {
    return 'config_unavailable'
  }
  if (row.tabTokenContractId !== row.nftThresholdToken) return 'token_mismatch'
  return {
    token: row.nftThresholdToken,
    threshold: BigInt(row.nftThreshold),
    paused: row.paused.nft === true,
    settlers: row.tabSettlers,
  }
}

/** The chain settings of a write, while the switch is on and the lease held. */
async function leasedChain(
  ctx: MutationCtx,
  holder: string,
  now: number
): Promise<MintChain | null> {
  const config = autoMintConfig()
  if (!config.enabled) return null
  const lease = await ctx.db
    .query('chainLeases')
    .withIndex('by_name', (q) => q.eq('name', LEASE))
    .unique()
  return lease?.holder === holder && lease.expiresAt > now ? config.chain : null
}

/** Takes the run's lease. A minter that also settles tips is refused. */
export const begin = internalMutation({
  args: { holder: v.string(), source: v.string() },
  handler: async (
    ctx,
    { holder, source }
  ): Promise<
    | 'acquired'
    | 'busy'
    | 'disabled'
    | 'config_unavailable'
    | 'minter_is_settler'
  > => {
    const config = autoMintConfig()
    if (!config.enabled) return 'disabled'
    const { chain } = config
    const settlers = (await cachedConfig(ctx, chain))?.tabSettlers
    if (!settlers) return 'config_unavailable'
    if (settlers.includes(source)) return 'minter_is_settler'
    const acquired = await acquireLease(ctx, {
      name: LEASE,
      holder,
      ttlMs: MINTER_LEASE_TTL_MS,
      now: Date.now(),
      network: chain.network,
      chainEpoch: chain.chainEpoch,
    })
    return acquired ? 'acquired' : 'busy'
  },
})

export const end = internalMutation({
  args: { holder: v.string() },
  handler: (ctx, { holder }) => releaseLease(ctx, { name: LEASE, holder }),
})

// ---------------------------------------------------------------------------
// Feeds
// ---------------------------------------------------------------------------

type FeedName = Doc<'nftAutoMintFeeds'>['feed']
type Mark = Doc<'nftAutoMintFeeds'>['position']

async function feedRow(ctx: QueryCtx, chain: MintChain, feed: FeedName) {
  return ctx.db
    .query('nftAutoMintFeeds')
    .withIndex('by_feed', (q) =>
      q
        .eq('network', chain.network)
        .eq('chainEpoch', chain.chainEpoch)
        .eq('feed', feed)
    )
    .unique()
}

/** Settled receipts after `from`, oldest change first. */
async function settledAfter(ctx: QueryCtx, from: Mark) {
  const settled = () => ctx.db.query('tabReceipts')
  const same = await settled()
    .withIndex('by_status_updated', (q) =>
      q
        .eq('status', 'SETTLED')
        .eq('updatedAt', from.at)
        .gt('_creationTime', from.tie)
    )
    .take(FEED_PAGE)
  if (same.length === FEED_PAGE) return same
  const later = await settled()
    .withIndex('by_status_updated', (q) =>
      q.eq('status', 'SETTLED').gt('updatedAt', from.at)
    )
    .take(FEED_PAGE - same.length)
  return [...same, ...later]
}

/** Stored `tipped` events after `from`, oldest ledger first. */
async function tippedAfter(ctx: QueryCtx, from: Mark) {
  const tipped = () => ctx.db.query('chainEvents')
  const same = await tipped()
    .withIndex('by_type_ledger', (q) =>
      q.eq('type', 'tipped').eq('ledger', from.at).gt('_creationTime', from.tie)
    )
    .take(FEED_PAGE)
  if (same.length === FEED_PAGE) return same
  const later = await tipped()
    .withIndex('by_type_ledger', (q) =>
      q.eq('type', 'tipped').gt('ledger', from.at)
    )
    .take(FEED_PAGE - same.length)
  return [...same, ...later]
}

/**
 * One page of a feed: its rows and the next position. A full page continues
 * at its last row. Any other page ends at the newest row, and the next one
 * starts `overlap` before it, so a row that was committed late is still read.
 */
async function readFeed<Row extends { _creationTime: number }>(
  ctx: MutationCtx,
  chain: MintChain,
  feed: {
    name: FeedName
    overlap: number
    read(ctx: QueryCtx, from: Mark): Promise<Row[]>
    at(row: Row): number
  },
  now: number
): Promise<Row[]> {
  const stored = await feedRow(ctx, chain, feed.name)
  const position = stored?.position ?? FEED_START
  const from = stored?.resume ?? {
    at: Math.max(0, position.at - feed.overlap),
    tie: 0,
  }
  const rows = await feed.read(ctx, from)
  const last = rows[rows.length - 1]
  const end = last ? { at: feed.at(last), tie: last._creationTime } : from
  const newest = end.at > position.at ? end : position
  const next = {
    position: newest,
    resume: rows.length === FEED_PAGE ? end : undefined,
    updatedAt: now,
  }
  if (stored) {
    await ctx.db.patch(stored._id, next)
  } else {
    await ctx.db.insert('nftAutoMintFeeds', {
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      feed: feed.name,
      ...next,
    })
  }
  return rows
}

async function chainArticleOf(
  ctx: QueryCtx,
  chain: MintChain,
  articleKey: string
): Promise<Doc<'chainArticles'> | null> {
  const rows = await ctx.db
    .query('chainArticles')
    .withIndex('by_article_key', (q) => q.eq('articleKey', articleKey))
    .take(20)
  return (
    rows.find(
      (row) =>
        row.network === chain.network &&
        row.chainEpoch === chain.chainEpoch &&
        row.status === 'REGISTERED'
    ) ?? null
  )
}

/** Asks for a check of the article, with a new `counting` job if it has none. */
async function markDue(
  ctx: MutationCtx,
  chain: MintChain,
  articleKey: string,
  { token, threshold }: Threshold,
  now: number
): Promise<void> {
  const job = await autoMintJob(ctx, { ...chain, articleKey })
  if (job) {
    // A settled tip changes nothing for a job past the count.
    const counts =
      job.state === 'counting' ||
      (job.state === 'held' && job.heldReason === 'sum_bound')
    if (counts && !job.checkDue) {
      await ctx.db.patch(job._id, { checkDue: true })
    }
    return
  }
  const onChain = await chainArticleOf(ctx, chain, articleKey)
  if (!onChain) return
  await ctx.db.insert('nftAutoMints', {
    network: chain.network,
    chainEpoch: chain.chainEpoch,
    articleKey,
    articleId: onChain.articleId,
    nftContractId: chain.nftContractId,
    token,
    coreTotal: onChain.totals[token] ?? '0',
    tabTotal: '0',
    threshold: threshold.toString(),
    state: 'counting',
    retryAt: 0,
    sequenceOpen: false,
    dispatched: false,
    attempts: 0,
    checkedAt: 0,
    checkDue: true,
    updatedAt: now,
  })
}

/**
 * Reads one page of each feed and asks for a check of every article in it,
 * and of the `counting` jobs checked longest ago, so a tip that a feed missed
 * still counts in bounded time.
 */
export const feed = internalMutation({
  args: { holder: v.string() },
  handler: async (
    ctx,
    { holder }
  ): Promise<
    'read' | 'lease_lost' | 'config_unavailable' | 'token_mismatch'
  > => {
    const now = Date.now()
    const chain = await leasedChain(ctx, holder, now)
    if (!chain) return 'lease_lost'
    const threshold = await readThreshold(ctx, chain)
    if (typeof threshold === 'string') return threshold

    const receipts = await readFeed(
      ctx,
      chain,
      {
        name: 'tab',
        overlap: TAB_FEED_OVERLAP_MS,
        read: settledAfter,
        at: (row: Doc<'tabReceipts'>) => row.updatedAt,
      },
      now
    )
    const tips = await readFeed(
      ctx,
      chain,
      {
        name: 'core',
        overlap: CORE_FEED_OVERLAP_LEDGERS,
        read: tippedAfter,
        at: (row: Doc<'chainEvents'>) => row.ledger,
      },
      now
    )
    const inSet = (row: { network: string; chainEpoch: string }) =>
      row.network === chain.network && row.chainEpoch === chain.chainEpoch
    const articles = new Set([
      ...receipts.filter(inSet).map((row) => row.articleKey),
      ...tips
        .filter((row) => inSet(row) && row.contractId === chain.coreContractId)
        .map((row) => String(row.topics[1])),
    ])
    for (const articleKey of articles) {
      await markDue(ctx, chain, articleKey, threshold, now)
    }

    const longestAgo = await ctx.db
      .query('nftAutoMints')
      .withIndex('by_state_checked', (q) =>
        q
          .eq('network', chain.network)
          .eq('chainEpoch', chain.chainEpoch)
          .eq('state', 'counting')
      )
      .take(SLOW_CHECKS)
    for (const job of longestAgo) {
      if (!job.checkDue) await ctx.db.patch(job._id, { checkDue: true })
    }
    return 'read'
  },
})

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

function indexedNft(ctx: QueryCtx, job: NftAutoMint) {
  return findV2ArticleNft(ctx, {
    articleId: job.articleId,
    contractId: job.nftContractId,
    chainEpoch: job.chainEpoch,
  })
}

async function hold(
  ctx: MutationCtx,
  job: NftAutoMint,
  reason: NftAutoMintHeldReason,
  now: number,
  patch: Partial<NftAutoMint> = {},
  balance?: string | null
): Promise<void> {
  // One line when a job enters the state, not on each retry. A pause is an
  // operator's own act and needs no line.
  if (job.state !== 'held' || job.heldReason !== reason) {
    if (reason === 'minter_low') {
      mintAlert('NFT_MINTER_LOW', {
        balance: balance ?? 'unreadable',
        floor: MINTER_FLOOR.toString(),
      })
    } else if (reason !== 'paused') {
      mintAlert('NFT_AUTO_MINT_HELD', { reason, articleId: job.articleId })
    }
  }
  await ctx.db.patch(job._id, {
    ...patch,
    state: 'held',
    heldReason: reason,
    retryAt: holdRetryAt(reason, now),
    updatedAt: now,
  })
}

/** Whether the article is one the site shows. An unpublished one waits. */
async function isPublished(ctx: QueryCtx, id: Id<'articles'>) {
  return (await ctx.db.get(id))?.published === true
}

/** Sums one article and moves its job. Returns the documents read. */
async function checkJob(
  ctx: MutationCtx,
  chain: MintChain,
  job: NftAutoMint,
  { token, threshold }: Threshold,
  countFrom: number | undefined,
  now: number
): Promise<number> {
  const nft = await indexedNft(ctx, job)
  if (nft) {
    await closeWithNft(ctx, job, nft, now)
    return 1
  }
  const onChain = await chainArticleOf(ctx, chain, job.articleKey)
  const coreTotal = BigInt(onChain?.totals[token] ?? '0')
  const sum = await settledTabTotal(ctx, {
    network: chain.network,
    chainEpoch: chain.chainEpoch,
    articleKey: job.articleKey,
    tabContractId: chain.tabContractId,
    need: threshold - coreTotal,
    since: countFrom,
  })
  const totals = {
    token,
    coreTotal: coreTotal.toString(),
    tabTotal: sum.total.toString(),
    threshold: threshold.toString(),
    checkedAt: now,
    checkDue: false,
  }
  const reached = reachesThreshold(coreTotal, sum.total, threshold)
  if (!reached && sum.bounded) {
    await hold(ctx, job, 'sum_bound', now, totals)
  } else {
    const ready =
      reached &&
      onChain !== null &&
      job.retryAt <= now &&
      (await isPublished(ctx, job.articleId))
    await ctx.db.patch(job._id, {
      ...totals,
      state: ready ? 'queued' : 'counting',
      heldReason: undefined,
      retryAt: ready ? 0 : job.retryAt,
      updatedAt: now,
    })
  }
  return sum.reads
}

/** Runs the checks asked for, the ones checked longest ago first. */
export const check = internalMutation({
  args: { holder: v.string() },
  handler: async (
    ctx,
    { holder }
  ): Promise<{ checked: number; more: boolean }> => {
    const now = Date.now()
    const none = { checked: 0, more: false }
    const chain = await leasedChain(ctx, holder, now)
    if (!chain) return none
    const threshold = await readThreshold(ctx, chain)
    if (typeof threshold === 'string') return none
    const countFrom = (await feedRow(ctx, chain, 'tab'))?.countFrom
    const due = await ctx.db
      .query('nftAutoMints')
      .withIndex('by_check_due', (q) =>
        q
          .eq('network', chain.network)
          .eq('chainEpoch', chain.chainEpoch)
          .eq('checkDue', true)
      )
      .take(CHECK_BATCH + 1)
    let checked = 0
    let reads = 0
    for (const job of due.slice(0, CHECK_BATCH)) {
      if (reads >= CHECK_READ_BUDGET) break
      reads += await checkJob(ctx, chain, job, threshold, countFrom, now)
      checked++
    }
    return { checked, more: checked < due.length }
  },
})

// ---------------------------------------------------------------------------
// The mint
// ---------------------------------------------------------------------------

/** The job whose envelope may still use the minter's sequence. */
async function openEnvelope(
  ctx: QueryCtx,
  network: MintChain['network'],
  source: string
): Promise<NftAutoMint | null> {
  return ctx.db
    .query('nftAutoMints')
    .withIndex('by_source_open', (q) =>
      q.eq('network', network).eq('source', source).eq('sequenceOpen', true)
    )
    .first()
}

/** The open envelope to resolve first, and jobs that may take a step. */
export const work = internalQuery({
  args: { source: v.string() },
  handler: async (
    ctx,
    { source }
  ): Promise<{ open: NftAutoMint | null; ready: NftAutoMint[] }> => {
    const config = autoMintConfig()
    if (!config.enabled) return { open: null, ready: [] }
    const { chain } = config
    const now = Date.now()
    const inState = (state: NftAutoMint['state'], from: number) =>
      ctx.db
        .query('nftAutoMints')
        .withIndex('by_state_retry', (q) =>
          q
            .eq('network', chain.network)
            .eq('chainEpoch', chain.chainEpoch)
            .eq('state', state)
            .gte('retryAt', from)
            .lte('retryAt', now)
        )
        .take(MINT_TRIES)
    // An envelope of an earlier minter key is resolved too.
    const open =
      (await openEnvelope(ctx, chain.network, source)) ??
      (await inState('prepared', 0))[0] ??
      null
    if (open) return { open, ready: [] }
    const threshold = await readThreshold(ctx, chain)
    if (typeof threshold === 'string' || threshold.paused) {
      return { open, ready: [] }
    }
    const jobs = [
      ...(await inState('queued', 0)),
      // A hold that waits for an operator has `retryAt` 0.
      ...(await inState('held', 1)),
    ]
    return { open, ready: jobs.slice(0, MINT_TRIES) }
  },
})

/**
 * Why a job may not take the next step of a mint under the settings as they
 * are now: `wait` keeps its state, `recount` sends it back to the count.
 */
async function stepBlock(
  ctx: QueryCtx,
  chain: MintChain,
  job: NftAutoMint,
  source: string
): Promise<'wait' | 'recount' | null> {
  if (
    job.network !== chain.network ||
    job.chainEpoch !== chain.chainEpoch ||
    job.nftContractId !== chain.nftContractId
  ) {
    return 'wait'
  }
  const threshold = await readThreshold(ctx, chain)
  if (
    typeof threshold === 'string' ||
    threshold.paused ||
    threshold.settlers.includes(source)
  ) {
    return 'wait'
  }
  return job.token === threshold.token &&
    (await isPublished(ctx, job.articleId))
    ? null
    : 'recount'
}

/** After an envelope that can no longer land: a new one, or the end. */
async function afterEnvelope(
  ctx: MutationCtx,
  job: NftAutoMint,
  lastError: string,
  now: number
): Promise<void> {
  const closed = {
    sequenceOpen: false,
    dispatched: false,
    envelopeXdr: undefined,
    lastError,
  }
  if (job.attempts >= MAX_MINT_ENVELOPES) {
    await hold(ctx, job, 'attempts_exhausted', now, closed)
  } else {
    await ctx.db.patch(job._id, { ...closed, state: 'queued', updatedAt: now })
  }
}

/** Records what became of the stored envelope. */
async function resolveEnvelope(
  ctx: MutationCtx,
  job: NftAutoMint,
  change: Extract<NftAutoMintChange, { kind: 'complete' | 'expire' }>,
  now: number
): Promise<void> {
  if (job.state !== 'prepared') {
    // The indexed mint already closed the job; only the sequence was open.
    await ctx.db.patch(job._id, { sequenceOpen: false, updatedAt: now })
  } else if (change.kind === 'complete') {
    if (change.outcome === 'failed') {
      return afterEnvelope(ctx, job, 'transaction_failed', now)
    }
    await ctx.db.patch(job._id, {
      state: 'confirmed',
      sequenceOpen: false,
      updatedAt: now,
    })
  } else if (change.absenceProven || !job.dispatched) {
    await afterEnvelope(ctx, job, 'envelope_expired', now)
  } else {
    await hold(ctx, job, 'unconfirmed', now, { sequenceOpen: false })
  }
}

/**
 * One step of a job, decided again here: the switch, the lease, the job's
 * state and whether the article's NFT is already indexed. Returns the job
 * after the step, or null when the step was refused.
 */
export const advance = internalMutation({
  args: {
    jobId: v.id('nftAutoMints'),
    source: v.string(),
    holder: v.string(),
    change: nftAutoMintChange,
  },
  handler: async (
    ctx,
    { jobId, source, holder, change }
  ): Promise<NftAutoMint | null> => {
    const now = Date.now()
    const chain = await leasedChain(ctx, holder, now)
    if (!chain) return null
    let job = await ctx.db.get(jobId)
    if (!job) return null
    const nft = await indexedNft(ctx, job)
    if (nft) {
      await closeWithNft(ctx, job, nft, now)
      job = (await ctx.db.get(jobId))!
    }

    switch (change.kind) {
      case 'complete':
      case 'expire':
        if (!job.sequenceOpen || job.txHash !== change.txHash) return null
        await resolveEnvelope(ctx, job, change, now)
        break

      case 'authorize':
        if (
          job.state !== 'prepared' ||
          job.source !== source ||
          job.maxTime === undefined ||
          job.maxTime - change.ledgerCloseTime <= MINT_SEND_MARGIN_SECONDS ||
          (await stepBlock(ctx, chain, job, source))
        ) {
          return null
        }
        await ctx.db.patch(jobId, { dispatched: true, updatedAt: now })
        break

      case 'validate':
      case 'prepare': {
        if (!mayStep(job, now)) return null
        if (await openEnvelope(ctx, chain.network, source)) return null
        const block = await stepBlock(ctx, chain, job, source)
        if (block === 'recount') {
          await ctx.db.patch(jobId, {
            state: 'counting',
            heldReason: undefined,
            retryAt: 0,
            updatedAt: now,
          })
        }
        if (block) return null
        if (change.kind === 'prepare') {
          const { envelopeXdr, txHash, maxTime } = change
          await ctx.db.patch(jobId, {
            state: 'prepared',
            heldReason: undefined,
            retryAt: 0,
            lastError: undefined,
            source,
            sequenceOpen: true,
            dispatched: false,
            envelopeXdr,
            txHash,
            maxTime,
            firstPossibleLedger: change.firstPossibleLedger,
            tabTotalSent: change.tabTotalSent,
            attempts: job.attempts + 1,
            updatedAt: now,
          })
        }
        break
      }

      case 'hold':
        if (!mayStep(job, now)) return null
        await hold(ctx, job, change.reason, now, {}, change.balance)
        break

      case 'retry':
        if (!mayStep(job, now)) return null
        await ctx.db.patch(jobId, {
          lastError: change.reason,
          retryAt: now + MINT_RETRY_MS,
          updatedAt: now,
        })
        break

      case 'refused':
        if (!mayStep(job, now)) return null
        await ctx.db.patch(jobId, {
          heldReason: undefined,
          lastError: `refused_${change.code}`,
          updatedAt: now,
          // 71: minted by another transaction, so its event is awaited. 70:
          // the contract counts less than the cached figures.
          ...(change.code === 71
            ? { state: 'confirmed', retryAt: 0 }
            : { state: 'counting', retryAt: now + MINT_RETRY_MS }),
        })
        break
    }
    return ctx.db.get(jobId)
  },
})

// ---------------------------------------------------------------------------
// The desk
// ---------------------------------------------------------------------------

export type AutoMintStatus = {
  /**
   * `off`: the switch is off and the article has no collectible.
   * `creating`: the threshold is reached and the mint is under way.
   */
  state: 'off' | 'counting' | 'creating' | 'created' | 'held'
  /** Core total plus counted balance tips; null when it is not known. */
  counted: string | null
  coreTotal: string | null
  tabTotal: string | null
  threshold: string | null
  token: string | null
  heldReason: NftAutoMintHeldReason | null
  tokenId: number | null
  link: string | null
  /** When the totals were last summed (ms). */
  checkedAt: number | null
}

const DESK_STATE = {
  counting: 'counting',
  queued: 'creating',
  prepared: 'creating',
  confirmed: 'creating',
  created: 'created',
  held: 'held',
} as const

/**
 * The automatic collectible of one article, for its author only: the totals
 * are tip amounts. Anyone else gets null. Figures are base units of `token`,
 * as of the last check; once the threshold is reached they stop rising.
 */
export const deskStatus = query({
  args: { articleId: v.id('articles') },
  handler: async (ctx, { articleId }): Promise<AutoMintStatus | null> => {
    const article = await ctx.db.get(articleId)
    const userId = await getAuthUserId(ctx)
    if (!article || !userId || article.authorId !== userId) return null

    const out: AutoMintStatus = {
      state: 'off',
      counted: null,
      coreTotal: null,
      tabTotal: null,
      threshold: null,
      token: null,
      heldReason: null,
      tokenId: null,
      link: null,
      checkedAt: null,
    }
    const { chainEpoch, nftContractId } = readChainEnv()
    const nft =
      nftContractId &&
      (await findV2ArticleNft(ctx, {
        articleId,
        contractId: nftContractId,
        chainEpoch,
      }))
    if (nft) {
      const tokenId = Number(nft.tokenId)
      return {
        ...out,
        state: 'created',
        tokenId,
        link: `/api/nft/${tokenId}`,
      }
    }
    const config = autoMintConfig()
    if (!config.enabled) return out
    const { chain } = config

    const job = await ctx.db
      .query('nftAutoMints')
      .withIndex('by_article_id', (q) => q.eq('articleId', articleId))
      .filter((q) => q.eq(q.field('chainEpoch'), chain.chainEpoch))
      .first()
    if (job) {
      return {
        ...out,
        state: DESK_STATE[job.state],
        counted: (BigInt(job.coreTotal) + BigInt(job.tabTotal)).toString(),
        coreTotal: job.coreTotal,
        tabTotal: job.tabTotal,
        threshold: job.threshold,
        token: job.token,
        heldReason: job.heldReason ?? null,
        checkedAt: job.checkedAt || null,
      }
    }
    const counting: AutoMintStatus = { ...out, state: 'counting' }
    const threshold = await readThreshold(ctx, chain)
    if (typeof threshold === 'string') return counting
    const onChain = (
      await ctx.db
        .query('chainArticles')
        .withIndex('by_article', (q) => q.eq('articleId', articleId))
        .take(20)
    ).find((row) => row.chainEpoch === chain.chainEpoch)
    const coreTotal = onChain?.totals[threshold.token] ?? '0'
    return {
      ...counting,
      counted: coreTotal,
      coreTotal,
      threshold: threshold.threshold.toString(),
      token: threshold.token,
    }
  },
})
