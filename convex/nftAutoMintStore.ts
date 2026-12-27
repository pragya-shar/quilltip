/**
 * The automatic collectible's database side (docs/architecture/v2/06-app-integration.md,
 * section 6.3): three read-only feeds that find articles to check, the check
 * that sums an article's settled tips, the steps of a mint, and the figures
 * the writer's desk reads.
 *
 * Nothing here writes a tip, settlement or withdrawal row. Every write needs
 * the switch and, after `begin`, the `minter` lease. `end` needs neither: it
 * only releases its own lease.
 */
import { getAuthUserId } from '@convex-dev/auth/server'
import { ConvexError, v } from 'convex/values'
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
  CHECK_PAGE,
  FEED_PAGE,
  FEED_START,
  FEED_SWEEP_DELAY_MS,
  HOLD_TURNS,
  MAX_MINT_ENVELOPES,
  MINTER_FLOOR,
  MINTER_LEASE_TTL_MS,
  MINT_EVENT_WAIT_MS,
  MINT_RETRY_MS,
  MINT_SEND_MARGIN_SECONDS,
  MINT_TRIES,
  SLOW_CHECKS,
  autoMintConfig,
  holdRetryAt,
  isMinter,
  mayStep,
  mintAlert,
  publicKeyOf,
  signerConflict,
  waitEnd,
  type MintChain,
  type NftAutoMint,
} from './lib/chain/mintPolicy'
import { reachesThreshold, settledTabTotal } from './lib/chain/mintTotals'
import { findV2ArticleNft } from './lib/chain/nftStore'
import {
  nftAutoMintChange,
  type NftAutoMintChange,
  type NftAutoMintHeldReason,
  type NftAutoMintProblem,
} from './schema/nftAutoMints'

const LEASE = 'minter'

type Threshold = {
  token: string
  threshold: bigint
  paused: boolean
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
  if (!row?.nftThreshold || !row.nftThresholdToken || !row.tabTokenContractId) {
    return 'config_unavailable'
  }
  if (row.tabTokenContractId !== row.nftThresholdToken) return 'token_mismatch'
  return {
    token: row.nftThresholdToken,
    threshold: BigInt(row.nftThreshold),
    paused: row.paused.nft === true,
  }
}

/**
 * Whether the minter's key has another signing role: by this deployment's own
 * settings, read now, or by the cached roles of the balance contract.
 * `unknown`: neither proves that the key is separate, or `source` is not the
 * key of the minter setting any more.
 */
async function minterRole(
  ctx: QueryCtx,
  chain: MintChain,
  source: string
): Promise<'separate' | 'shared' | 'unknown'> {
  if (!isMinter(source)) return 'unknown'
  const conflict = signerConflict(source)
  if (conflict) return conflict.malformed ? 'unknown' : 'shared'
  const row = await cachedConfig(ctx, chain)
  if (!row?.tabSettlers) return 'unknown'
  const key = publicKeyOf(source)
  return row.tabSettlers.includes(source) ||
    (key.status === 'ok' && row.tabAcceptorKeys?.includes(key.value))
    ? 'shared'
    : 'separate'
}

/** The chain settings of a write, while the switch is on and the lease held. */
async function leasedChain(
  ctx: QueryCtx,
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

type Run = Doc<'nftAutoMintRuns'>
type Marks = Pick<Run, 'tab' | 'core' | 'articles'>
type Mark = Marks['core']

/** Where the feeds start on the first run with the switch on. */
const FIRST_MARKS: Marks = {
  tab: { head: FEED_START, sweep: FEED_START },
  core: FEED_START,
  articles: 0,
}

function runRow(ctx: QueryCtx, chain: MintChain): Promise<Run | null> {
  return ctx.db
    .query('nftAutoMintRuns')
    .withIndex('by_chain', (q) =>
      q.eq('network', chain.network).eq('chainEpoch', chain.chainEpoch)
    )
    .unique()
}

/**
 * Stores the feeds' positions, and the settings problem of this run or that
 * there is none. Writes one alert line when a problem begins, not on each run.
 */
async function saveRun(
  ctx: MutationCtx,
  chain: MintChain,
  problem: NftAutoMintProblem | undefined,
  now: number,
  marks: Partial<Marks> = {}
): Promise<void> {
  const stored = await runRow(ctx, chain)
  if (problem && stored?.problem !== problem) {
    if (problem === 'minter_key_shared') mintAlert('NFT_MINTER_KEY_SHARED', {})
    else {
      mintAlert('NFT_AUTO_MINT_TOKEN_MISMATCH', {
        tabContractId: chain.tabContractId,
        nftContractId: chain.nftContractId,
      })
    }
  }
  const next = { ...marks, problem, updatedAt: now }
  if (stored) {
    await ctx.db.patch(stored._id, next)
  } else {
    await ctx.db.insert('nftAutoMintRuns', {
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      ...FIRST_MARKS,
      ...next,
    })
  }
}

/**
 * Takes the run's lease. A minter that also settles tips is refused, because
 * two workers on one account would use the same sequence numbers, and so is one
 * with any other signing key of this deployment. The cached roles can be up to
 * an hour old, so they alone do not prove that the keys are separate.
 */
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
    | 'minter_key_shared'
  > => {
    const config = autoMintConfig()
    if (!config.enabled) return 'disabled'
    const { chain } = config
    const conflict = signerConflict(source)
    if (conflict?.malformed) {
      throw new ConvexError({
        code: 'NFT_MINTER_UNAVAILABLE',
        message: `${conflict.setting} is not a valid key, so the minter cannot be compared with it.`,
      })
    }
    const role = await minterRole(ctx, chain, source)
    if (role === 'shared') {
      await saveRun(ctx, chain, 'minter_key_shared', Date.now())
      return 'minter_key_shared'
    }
    if (role === 'unknown') return 'config_unavailable'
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

/** Settled receipts after `from`, oldest change first. */
async function settledAfter(ctx: QueryCtx, from: Mark, limit = FEED_PAGE) {
  const settled = () => ctx.db.query('tabReceipts')
  const same = await settled()
    .withIndex('by_status_updated', (q) =>
      q
        .eq('status', 'SETTLED')
        .eq('updatedAt', from.at)
        .gt('_creationTime', from.tie)
    )
    .take(limit)
  if (same.length === limit) return same
  const later = await settled()
    .withIndex('by_status_updated', (q) =>
      q.eq('status', 'SETTLED').gt('updatedAt', from.at)
    )
    .take(limit - same.length)
  return [...same, ...later]
}

/** Stored `tipped` events after `from`, oldest ledger first. */
async function tippedAfter(ctx: QueryCtx, from: Mark, limit = FEED_PAGE) {
  const tipped = () => ctx.db.query('chainEvents')
  const same = await tipped()
    .withIndex('by_type_ledger', (q) =>
      q.eq('type', 'tipped').eq('ledger', from.at).gt('_creationTime', from.tie)
    )
    .take(limit)
  if (same.length === limit) return same
  const later = await tipped()
    .withIndex('by_type_ledger', (q) =>
      q.eq('type', 'tipped').gt('ledger', from.at)
    )
    .take(limit - same.length)
  return [...same, ...later]
}

/** The position after `rows`, or `mark` when there are none. */
function markAfter<Row extends { _creationTime: number }>(
  rows: Row[],
  at: (row: Row) => number,
  mark: Mark
): Mark {
  const last = rows[rows.length - 1]
  return last ? { at: at(last), tie: last._creationTime } : mark
}

/**
 * One page of settled receipts after each of the two marks, and the marks' next
 * places. A row can be committed after a newer one was read, and `head` has
 * then passed it. `sweep` waits until no such row can appear, so it misses
 * none, also while every page is full.
 */
async function readReceipts(ctx: QueryCtx, marks: Marks['tab'], now: number) {
  const fresh = await settledAfter(ctx, marks.head)
  const page = await settledAfter(ctx, marks.sweep)
  const tooNew = page.findIndex(
    (row) => row.updatedAt > now - FEED_SWEEP_DELAY_MS
  )
  const swept = tooNew < 0 ? page : page.slice(0, tooNew)
  const at = (row: Doc<'tabReceipts'>) => row.updatedAt
  return {
    rows: [...fresh, ...swept],
    marks: {
      head: markAfter(fresh, at, marks.head),
      sweep: markAfter(swept, at, marks.sweep),
    },
  }
}

/**
 * The next page of registered articles, and the keys of those whose Core total
 * no check has counted yet. A Core tip can be stored long after newer ones, and
 * before its article is registered here, so no position in the events is safe.
 * The article's own total is right in any order, and the cycle reaches every
 * article again.
 */
async function readArticles(
  ctx: QueryCtx,
  chain: MintChain,
  token: string,
  from: number
): Promise<{ keys: string[]; next: number }> {
  // From the last row itself, so that a row with the same time is not skipped.
  const page = await ctx.db
    .query('chainArticles')
    .withIndex('by_creation_time', (q) => q.gte('_creationTime', from))
    .take(FEED_PAGE)
  const keys: string[] = []
  for (const row of page) {
    const total = row.totals[token] ?? '0'
    if (
      row.network === chain.network &&
      row.chainEpoch === chain.chainEpoch &&
      row.status === 'REGISTERED' &&
      total !== '0'
    ) {
      const job = await autoMintJob(ctx, {
        ...chain,
        articleKey: row.articleKey,
      })
      if (job?.coreTotal !== total) keys.push(row.articleKey)
    }
  }
  const last = page[FEED_PAGE - 1]
  return { keys, next: last?._creationTime ?? 0 }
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
    coreContractId: chain.coreContractId,
    tabContractId: chain.tabContractId,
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
 * One line for each confirmed mint whose event has not arrived in time, of this
 * chain epoch or an earlier one.
 */
async function reportMissingEvents(
  ctx: MutationCtx,
  chain: MintChain,
  now: number
): Promise<void> {
  const late = await ctx.db
    .query('nftAutoMints')
    .withIndex('by_network_state_retry', (q) =>
      q
        .eq('network', chain.network)
        .eq('state', 'confirmed')
        .gt('retryAt', 0)
        .lte('retryAt', now)
    )
    .take(SLOW_CHECKS)
  for (const job of late) {
    mintAlert('NFT_AUTO_MINT_EVENT_MISSING', {
      articleId: job.articleId,
      // Another transaction minted when the contract refused ours: not known.
      txHash: job.lastError ? null : job.txHash,
    })
    await ctx.db.patch(job._id, { retryAt: 0 })
  }
}

/**
 * Reads the feeds and asks for a check of every article in them, of the
 * `counting` jobs checked longest ago, so a tip that a feed missed still counts
 * in bounded time, and of the `counting` jobs whose wait is over.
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
    await reportMissingEvents(ctx, chain, now)
    const threshold = await readThreshold(ctx, chain)
    if (typeof threshold === 'string') {
      if (threshold === 'token_mismatch') {
        await saveRun(ctx, chain, threshold, now)
      }
      return threshold
    }

    const run = (await runRow(ctx, chain)) ?? FIRST_MARKS
    const receipts = await readReceipts(ctx, run.tab, now)
    const tips = await tippedAfter(ctx, run.core)
    const cycle = await readArticles(ctx, chain, threshold.token, run.articles)
    await saveRun(ctx, chain, undefined, now, {
      tab: receipts.marks,
      core: markAfter(tips, (row) => row.ledger, run.core),
      articles: cycle.next,
    })
    const inSet = (row: { network: string; chainEpoch: string }) =>
      row.network === chain.network && row.chainEpoch === chain.chainEpoch
    const articles = new Set([
      ...receipts.rows.filter(inSet).map((row) => row.articleKey),
      ...tips
        .filter((row) => inSet(row) && row.contractId === chain.coreContractId)
        .map((row) => String(row.topics[1])),
      ...cycle.keys,
    ])
    for (const articleKey of articles) {
      await markDue(ctx, chain, articleKey, threshold, now)
    }

    const counting = await ctx.db
      .query('nftAutoMints')
      .withIndex('by_state_checked', (q) =>
        q
          .eq('network', chain.network)
          .eq('chainEpoch', chain.chainEpoch)
          .eq('state', 'counting')
      )
      .take(SLOW_CHECKS)
    const waited = await ctx.db
      .query('nftAutoMints')
      .withIndex('by_state_retry', (q) =>
        q
          .eq('network', chain.network)
          .eq('chainEpoch', chain.chainEpoch)
          .eq('state', 'counting')
          .gt('retryAt', 0)
          .lte('retryAt', now)
      )
      .take(SLOW_CHECKS)
    for (const job of [...counting, ...waited]) {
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

/**
 * Whether the site shows the article, from its small desk row. An article can
 * be close to 1 MiB, so a check does not read one. Without a desk row the
 * answer is not known here, and the first step of the mint reads the article.
 */
async function isUnpublished(ctx: QueryCtx, articleId: Id<'articles'>) {
  const row = await ctx.db
    .query('deskRows')
    .withIndex('by_article', (q) => q.eq('articleId', articleId))
    .first()
  return row?.published === false
}

/** `lastError` of a job whose check itself failed. */
const CHECK_FAILED = 'check_failed'

/** Sums one article and moves its job. */
async function checkJob(
  ctx: MutationCtx,
  chain: MintChain,
  job: NftAutoMint,
  { token, threshold }: Threshold,
  countFrom: number | undefined,
  now: number
): Promise<void> {
  const nft = await indexedNft(ctx, job)
  if (nft) return closeWithNft(ctx, job, nft, now)
  const onChain = await chainArticleOf(ctx, chain, job.articleKey)
  const coreTotal = BigInt(onChain?.totals[token] ?? '0')
  const sum = await settledTabTotal(ctx, {
    network: chain.network,
    chainEpoch: chain.chainEpoch,
    articleKey: job.articleKey,
    tabContractId: chain.tabContractId,
    need: threshold - coreTotal,
    countFrom,
  })
  const totals = {
    tabContractId: chain.tabContractId,
    token,
    coreTotal: coreTotal.toString(),
    tabTotal: sum.total.toString(),
    threshold: threshold.toString(),
    checkedAt: now,
    checkDue: false,
    lastError: job.lastError === CHECK_FAILED ? undefined : job.lastError,
  }
  const reached = reachesThreshold(coreTotal, sum.total, threshold)
  if (!reached && sum.bounded) {
    return hold(ctx, job, 'sum_bound', now, totals)
  }
  const wait = waitEnd(job)
  const waits = wait > now
  const ready =
    reached &&
    onChain !== null &&
    !waits &&
    !(await isUnpublished(ctx, job.articleId))
  await ctx.db.patch(job._id, {
    ...totals,
    state: ready ? 'queued' : 'counting',
    heldReason: undefined,
    retryAt: waits ? wait : 0,
    updatedAt: now,
  })
}

function checksDue(
  ctx: QueryCtx,
  chain: MintChain,
  limit: number
): Promise<NftAutoMint[]> {
  return ctx.db
    .query('nftAutoMints')
    .withIndex('by_check_due', (q) =>
      q
        .eq('network', chain.network)
        .eq('chainEpoch', chain.chainEpoch)
        .eq('checkDue', true)
    )
    .take(limit)
}

/** The checks asked for, the jobs checked longest ago first. */
export const dueChecks = internalQuery({
  args: {},
  handler: async (ctx): Promise<Id<'nftAutoMints'>[]> => {
    const config = autoMintConfig()
    if (!config.enabled) return []
    const { chain } = config
    const due = await checksDue(ctx, chain, CHECK_PAGE)
    return due.map((job) => job._id)
  },
})

/**
 * Runs the check of one job. Each check is its own transaction, so the reads of
 * one article count against no other. False: no check may run now.
 */
export const check = internalMutation({
  args: { holder: v.string(), jobId: v.id('nftAutoMints') },
  handler: async (ctx, { holder, jobId }): Promise<boolean> => {
    const now = Date.now()
    const chain = await leasedChain(ctx, holder, now)
    if (!chain) return false
    const threshold = await readThreshold(ctx, chain)
    if (typeof threshold === 'string') return false
    const job = await ctx.db.get(jobId)
    if (job?.checkDue) {
      const countFrom = (await runRow(ctx, chain))?.countFrom
      await checkJob(ctx, chain, job, threshold, countFrom, now)
    }
    return true
  },
})

/**
 * Puts a job whose check threw behind the others, with one alert line. The
 * slow path asks for its check again. False: the run may not write now.
 */
export const passOver = internalMutation({
  args: { holder: v.string(), jobId: v.id('nftAutoMints') },
  handler: async (ctx, { holder, jobId }): Promise<boolean> => {
    const now = Date.now()
    if (!(await leasedChain(ctx, holder, now))) return false
    const job = await ctx.db.get(jobId)
    if (!job) return true
    if (job.lastError !== CHECK_FAILED) {
      mintAlert('NFT_AUTO_MINT_CHECK_FAILED', { articleId: job.articleId })
    }
    await ctx.db.patch(jobId, {
      checkDue: false,
      checkedAt: now,
      lastError: CHECK_FAILED,
      updatedAt: now,
    })
    return true
  },
})

// ---------------------------------------------------------------------------
// The mint
// ---------------------------------------------------------------------------

/**
 * The jobs whose stored envelope may still land. At most one is open at a time,
 * of any epoch and minter, so a change of either leaves no two that can land.
 * Two are read, so that a second one would be seen.
 */
function openEnvelopes(
  ctx: QueryCtx,
  network: MintChain['network']
): Promise<NftAutoMint[]> {
  return ctx.db
    .query('nftAutoMints')
    .withIndex('by_open', (q) =>
      q.eq('network', network).eq('sequenceOpen', true)
    )
    .take(2)
}

type Work = { open: NftAutoMint | null; ready: NftAutoMint[] }

/** The open envelope to resolve first, and jobs that may take a step. */
async function readWork(
  ctx: QueryCtx,
  chain: MintChain,
  now: number
): Promise<Work> {
  const [open = null] = await openEnvelopes(ctx, chain.network)
  if (open) return { open, ready: [] }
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
  const threshold = await readThreshold(ctx, chain)
  if (typeof threshold === 'string' || threshold.paused) {
    return { open, ready: [] }
  }
  // A hold that waits for an operator has `retryAt` 0. The others go first
  // once their wait is over, or new queued jobs could keep them waiting; but
  // only a few, so that many holds do not keep the queued jobs waiting.
  const holds = await inState('held', 1)
  const jobs = [
    ...holds.slice(0, HOLD_TURNS),
    ...(await inState('queued', 0)),
    ...holds.slice(HOLD_TURNS),
  ]
  return { open, ready: jobs.slice(0, MINT_TRIES) }
}

export const work = internalQuery({
  args: {},
  handler: async (ctx): Promise<Work> => {
    const config = autoMintConfig()
    if (!config.enabled) return { open: null, ready: [] }
    return readWork(ctx, config.chain, Date.now())
  },
})

/**
 * Whether a run has work now: a tip the feeds have not read, a check asked
 * for, an open envelope or a job that may take a step. The cron's own run,
 * every half hour, finds the rest: the walk over every registered article, a
 * receipt stored behind the first read, a `counting` job whose wait is over,
 * the 20 `counting` jobs checked longest ago and a mint whose event never
 * arrived.
 */
export async function mintIsDue(ctx: QueryCtx, now: number): Promise<boolean> {
  const config = autoMintConfig()
  if (!config.enabled) return false
  const { chain } = config
  const run = await runRow(ctx, chain)
  if (!run) return true
  if ((await settledAfter(ctx, run.tab.head, 1)).length > 0) return true
  if ((await tippedAfter(ctx, run.core, 1)).length > 0) return true
  if ((await checksDue(ctx, chain, 1)).length > 0) return true
  const { open, ready } = await readWork(ctx, chain, now)
  return open !== null || ready.length > 0
}

/** The envelope a step is about, and how far it has come. */
type EnvelopeStep = {
  jobId: Id<'nftAutoMints'>
  holder: string
  /** The address of the key that signed it, or that will. */
  source: string
} & (
  | { stage: 'none' }
  | { stage: 'new'; maxTime: number; ledgerCloseTime: number }
  | { stage: 'stored' | 'authorized'; txHash: string; ledgerCloseTime: number }
)

/**
 * Why an envelope may not go on, or null when it may. This is the one answer to
 * that question, and no caller adds a condition. It is asked before the
 * simulation (`none`), before the signature and before the envelope is stored
 * (`new`), before its send is authorized (`stored`), and right before each send
 * (`authorized`). Everything is read again here: the settings, the lease, the
 * cached contract views, the job and the article. `wait` keeps the job's state,
 * `recount` sends a job without an envelope back to the count.
 */
async function envelopeBlock(
  ctx: QueryCtx,
  step: EnvelopeStep
): Promise<'wait' | 'recount' | null> {
  const now = Date.now()
  const chain = await leasedChain(ctx, step.holder, now)
  const job = await ctx.db.get(step.jobId)
  if (!chain || !job) return 'wait'

  // The envelope is the only one that can land, and the one the job stores.
  const open = await openEnvelopes(ctx, chain.network)
  if (step.stage === 'none' || step.stage === 'new') {
    if (open.length > 0 || !mayStep(job, now)) return 'wait'
  } else if (
    open.length !== 1 ||
    open[0]!._id !== job._id ||
    job.state !== 'prepared' ||
    job.source !== step.source ||
    job.txHash !== step.txHash ||
    (step.stage === 'authorized' && !job.dispatched)
  ) {
    return 'wait'
  }

  if (step.stage !== 'none') {
    const maxTime = step.stage === 'new' ? step.maxTime : job.maxTime
    // By the later of the two clocks: RPC can be behind, and so can this one.
    const clock = Math.max(step.ledgerCloseTime, now / 1000)
    if (maxTime === undefined || maxTime - clock <= MINT_SEND_MARGIN_SECONDS) {
      return 'wait'
    }
  }

  if (
    job.network !== chain.network ||
    job.chainEpoch !== chain.chainEpoch ||
    job.nftContractId !== chain.nftContractId ||
    job.coreContractId !== chain.coreContractId
  ) {
    return 'wait'
  }
  const threshold = await readThreshold(ctx, chain)
  if (
    typeof threshold === 'string' ||
    threshold.paused ||
    (await minterRole(ctx, chain, step.source)) !== 'separate'
  ) {
    return 'wait'
  }
  const article = await ctx.db.get(job.articleId)
  return job.tabContractId === chain.tabContractId &&
    job.token === threshold.token &&
    reachesThreshold(
      BigInt(job.coreTotal),
      BigInt(job.tabTotal),
      threshold.threshold
    ) &&
    article?.published === true
    ? null
    : 'recount'
}

/**
 * After an envelope that can no longer land. One that is in no ledger is
 * replaced at once. One that a ledger holds as failed was paid for, and the
 * article goes through the whole check again after a wait.
 */
async function afterEnvelope(
  ctx: MutationCtx,
  job: NftAutoMint,
  lastError: 'envelope_expired' | 'transaction_failed',
  now: number
): Promise<void> {
  const until = now + MINT_RETRY_MS
  const closed = {
    sequenceOpen: false,
    dispatched: false,
    envelopeXdr: undefined,
    lastError,
    ...(lastError === 'transaction_failed' ? { failedUntil: until } : {}),
  }
  if (job.attempts >= MAX_MINT_ENVELOPES) {
    await hold(ctx, job, 'attempts_exhausted', now, closed)
  } else {
    await ctx.db.patch(job._id, {
      ...closed,
      ...(lastError === 'transaction_failed'
        ? { state: 'counting', retryAt: until }
        : { state: 'queued' }),
      updatedAt: now,
    })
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
      mintAlert('NFT_AUTO_MINT_TRANSACTION_FAILED', {
        articleId: job.articleId,
        txHash: change.txHash,
        attempt: job.attempts,
      })
      return afterEnvelope(ctx, job, 'transaction_failed', now)
    }
    await ctx.db.patch(job._id, {
      state: 'confirmed',
      sequenceOpen: false,
      retryAt: now + MINT_EVENT_WAIT_MS,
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
 * state and whether the article's NFT is already indexed. `envelopeBlock`
 * decides every step of an envelope that can still be sent. Returns the job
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

      case 'authorize': {
        const { txHash, ledgerCloseTime } = change
        const block = await envelopeBlock(ctx, {
          ...{ jobId, holder, source, txHash, ledgerCloseTime },
          stage: 'stored',
        })
        if (block) return null
        // An envelope counts once, when it may first be sent.
        await ctx.db.patch(jobId, {
          dispatched: true,
          attempts: job.dispatched ? job.attempts : job.attempts + 1,
          updatedAt: now,
        })
        break
      }

      case 'validate':
      case 'prepare': {
        const envelope = change.kind === 'prepare' ? change : change.envelope
        const block = await envelopeBlock(ctx, {
          ...{ jobId, holder, source },
          ...(envelope
            ? {
                stage: 'new',
                maxTime: envelope.maxTime,
                ledgerCloseTime: envelope.ledgerCloseTime,
              }
            : { stage: 'none' }),
        })
        if (block === 'recount') {
          await ctx.db.patch(jobId, {
            state: 'counting',
            heldReason: undefined,
            retryAt: now + MINT_RETRY_MS,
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
            ? { state: 'confirmed', retryAt: now + MINT_EVENT_WAIT_MS }
            : { state: 'counting', retryAt: now + MINT_RETRY_MS }),
        })
        break
    }
    return ctx.db.get(jobId)
  },
})

/**
 * Whether the authorized envelope may be sent, for the first time or again. The
 * last stop before a send. A mutation, so that the answer is never a cached one.
 */
export const maySend = internalMutation({
  args: {
    jobId: v.id('nftAutoMints'),
    source: v.string(),
    holder: v.string(),
    txHash: v.string(),
    ledgerCloseTime: v.number(),
  },
  handler: async (ctx, args): Promise<boolean> =>
    (await envelopeBlock(ctx, { ...args, stage: 'authorized' })) === null,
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
