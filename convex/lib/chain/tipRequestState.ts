/**
 * What the server knows about a reader's tip, by its request id: the answer
 * a device needs when it lost the reply to a submit. Read only.
 *
 * - `accepted`: a receipt exists for this request. Its own facts come with
 *   it, so the device can tell whether it is the tip the reader chose.
 * - `open`: prepared for this reader and still inside its window: the same
 *   signed voucher can still be accepted.
 * - `closed`: the prepare can no longer land, or the receipt and pair
 *   have both closed. A closed receipt may have been partly paid.
 * - `none`: nothing was prepared under this id (yet).
 * - `unknown`: the id belongs to someone else's row. Nothing is concluded.
 *   Also while tips are off, and for a tip from before the database was put
 *   back to a copy: then `why` says so (`whyUnknown`).
 */
import type { Doc, Id } from '../../_generated/dataModel'
import type { HighlightInput } from './tipPrepare'
import type { QueryCtx } from '../../_generated/server'
import { creditOf } from '../articleCredit'
import { CREDITED_PAYEE } from '../creditedPayee'
import { accountName } from '../profileCopies'
import {
  BY_WITHDRAWAL,
  pressRowOf,
  renewalOf,
  textOfId,
  textOfPrepare,
  whyUnknown,
  type WhyUnknown,
  type RevisionStep,
} from './tipRevision'
import {
  type AcceptedAsk,
  type PreparedTabTip,
  type PressAnswer,
  TAB_NOT_ACCEPTED,
  TAB_PREPARE_TTL_MS,
  TIP_CLOSED_MARGIN_MS,
  tipRowByRequest,
  tabChoiceRows,
  sequenceTaken,
  tabReceiptEvidence,
  receiptNet,
  receiptIsIndexed,
} from './tabLedger'

/** How many request ids one check reads. */
export const TIP_REQUEST_CHECK_MAX = 50

/**
 * After the prepare's window: a submit already running when the window
 * ended has finished by then. Only then is a tip called closed.
 */
export { TIP_CLOSED_MARGIN_MS }

export type AcceptedTipFacts = {
  receiptId: Id<'tabReceipts'>
  articleId: Id<'articles'>
  amountCents: number | null
  passage: { startOffset: number; endOffset: number } | null
  writerName: string | null
  articleTitle: string | null
}

export type TipRequestState =
  | { requestId: string; state: 'accepted'; receipt: AcceptedTipFacts }
  | { requestId: string; state: 'open' }
  | {
      requestId: string
      state: 'unknown'
      why?: WhyUnknown
      /** How long ago the database was put back, for an id made by a page
       * that knew no number: the page knows how old its press is. */
      restoredAgoMs?: number
    }
  | {
      requestId: string
      state: 'closed'
      code?: typeof TAB_NOT_ACCEPTED
      replacedByRequestId?: string
      /** The original press may still replace its unsigned prepare. */
      mayRefresh?: true
      /** The end of the reader's withdrawal closed it. */
      because?: 'withdrawal'
    }
  | { requestId: string; state: 'none'; checkedAt: number }

/** The key a prepared row is answered under (`prepareIds`). */
export const PREPARE_KEY = 'prepare:'

type TipRow = Doc<'tips'> | Doc<'highlightTips'>

export async function tipRequestStates(
  ctx: QueryCtx,
  args: {
    userId: Id<'users'>
    requestIds: string[]
    /**
     * Prepared rows, by id, answered under `prepare:<id>`: for a voucher
     * whose entry no longer carries the id it was prepared with (an earlier
     * version renamed it). Together with `requestIds`, at most
     * `TIP_REQUEST_CHECK_MAX`.
     */
    prepareIds?: string[]
    now: number
  }
): Promise<TipRequestState[]> {
  const ids = [...new Set(args.requestIds)].slice(0, TIP_REQUEST_CHECK_MAX)
  const prepares = [...new Set(args.prepareIds ?? [])].slice(
    0,
    TIP_REQUEST_CHECK_MAX - ids.length
  )
  const out: TipRequestState[] = []
  for (const requestId of ids) {
    const row = await tipRowByRequest(ctx, requestId)
    const receipt = await ctx.db
      .query('tabReceipts')
      .withIndex('by_request', (q) => q.eq('requestId', requestId))
      .first()
    out.push(
      await toldState(
        ctx,
        args,
        await stateOf(ctx, args, requestId, row, receipt),
        row
      )
    )
  }
  for (const prepareId of prepares) {
    const key = `${PREPARE_KEY}${prepareId}`
    const tipId = ctx.db.normalizeId('tips', prepareId)
    const lineId = ctx.db.normalizeId('highlightTips', prepareId)
    const row: TipRow | null = tipId
      ? await ctx.db.get(tipId)
      : lineId
        ? await ctx.db.get(lineId)
        : null
    // The receipt accepted for this row, found by the row's reference.
    const receipt = row?.clientRef
      ? ((
          await ctx.db
            .query('tabReceipts')
            .withIndex('by_client_ref', (q) =>
              q.eq('clientRef', row.clientRef!)
            )
            .take(10)
        ).find((r) => r.tipRowId === row._id) ?? null)
      : null
    out.push(
      await toldState(
        ctx,
        args,
        await stateOf(ctx, args, key, row, receipt),
        row
      )
    )
  }
  return out
}

/** The state as a page is told it. Without an accepted receipt it is not the
 * tip's end while this database may lack that receipt. */
async function toldState(
  ctx: QueryCtx,
  { now }: { now: number },
  found: TipRequestState,
  row: TipRow | null
): Promise<TipRequestState> {
  if (
    found.state === 'accepted' ||
    found.state === 'unknown' ||
    (found.state === 'closed' && found.code)
  )
    return found
  const { requestId } = found
  const press = row && (await pressRowOf(ctx, row._id))
  const text = row ? textOfPrepare(press) : textOfId(requestId)
  const why = await whyUnknown(ctx, text)
  if (!why)
    return found.state === 'closed' && press?.endedBy
      ? { ...found, ...BY_WITHDRAWAL }
      : found
  const restoredAt =
    why === 'not-here' && !row && requestId.startsWith('none-')
      ? (await renewalOf(ctx))?.restoredAt
      : undefined
  return {
    requestId,
    state: 'unknown',
    why,
    ...(restoredAt === undefined
      ? {}
      : { restoredAgoMs: Math.max(0, now - restoredAt) }),
  }
}

/** The answer to a prepare whose tip was accepted: there is nothing to sign. */
export type AcceptedAnswer = {
  accepted: true
  requestId: string
  receipt: AcceptedTipFacts
  revision: RevisionStep | null
}

/** Both the gift and the ordinary prepare answer the same way. */
export type PreparedForPage = PreparedTabTip &
  Partial<PressAnswer> & { stoppedRevision?: RevisionStep }

/** What a prepare tells the page. */
export async function prepareAnswer(
  ctx: QueryCtx,
  prepared: PreparedTabTip | (PreparedTabTip & PressAnswer) | AcceptedAsk
): Promise<PreparedForPage | AcceptedAnswer> {
  if (!('accepted' in prepared)) {
    // A page of an earlier release does not read sameSavedTip. It
    // refuses a prepare without revision. Keep the step for later presses,
    // but never offer it as a step to sign here. Do not throw: the
    // original step must survive a lost response.
    if ('sameSavedTip' in prepared && prepared.sameSavedTip) {
      const { revision, ...rest } = prepared
      return { ...rest, stoppedRevision: revision }
    }
    return prepared
  }
  const { row, receipt, revision } = prepared.accepted
  return {
    accepted: true,
    requestId: row.requestId!,
    receipt: await acceptedFacts(ctx, row, receipt),
    revision,
  }
}

async function acceptedFacts(
  ctx: QueryCtx,
  owner: TipRow,
  receipt: Doc<'tabReceipts'>
): Promise<AcceptedTipFacts> {
  const line =
    'startOffset' in owner && typeof owner.startOffset === 'number'
      ? { startOffset: owner.startOffset, endOffset: owner.endOffset }
      : null
  return {
    receiptId: receipt._id,
    articleId: receipt.articleId,
    amountCents: receipt.amountCents ?? owner.amountCents ?? null,
    passage: line,
    // Who is paid: Quilltip for a text it put up itself, else the account by
    // its name now. The copy on the tip can be an earlier one.
    writerName: (await creditOf(ctx, receipt.articleId))
      ? CREDITED_PAYEE
      : accountName(await ctx.db.get(owner.authorId)),
    articleTitle: owner.articleTitle ?? null,
  }
}

async function stateOf(
  ctx: QueryCtx,
  args: { userId: Id<'users'>; now: number },
  requestId: string,
  row: TipRow | null,
  found: Doc<'tabReceipts'> | null
): Promise<TipRequestState> {
  if (row && row.tipperId !== args.userId)
    return { requestId, state: 'unknown' }
  let receipt = found
  // Receipts written before they carried the request id: the row names
  // its receipt.
  if (!receipt && row?.tabReceiptId) {
    const id = ctx.db.normalizeId('tabReceipts', row.tabReceiptId)
    receipt = id ? await ctx.db.get(id) : null
  }
  if (receipt) {
    const owner = row
    if (!owner) return { requestId, state: 'unknown' }
    const result = await tabReceiptEvidence(ctx, owner, receipt)
    if (!result) return { requestId, state: 'unknown' }
    if (result.state === 'failed')
      return { requestId, state: 'closed', code: TAB_NOT_ACCEPTED }
    return {
      requestId,
      state: 'accepted',
      receipt: await acceptedFacts(ctx, owner, receipt),
    }
  }
  if (!row) return { requestId, state: 'none', checkedAt: args.now }
  // Accepted, but its receipt cannot be read here: nothing is concluded.
  if (
    !row.tabPrepare ||
    row.channel !== 'tab' ||
    row.tabReceiptId ||
    !['PREPARED', 'EXPIRED', 'FAILED'].includes(row.status)
  )
    return { requestId, state: 'unknown' }
  // A refresh changes the prepare id, not the press. Keep this id closed
  // for reconciliation. Only an observer may follow the separate link,
  // one hop per call. Never infer it from a similar or more recent tip.
  const nextId = row.replacedByRequestId
  if (nextId !== undefined) {
    const next = await ctx.db
      .query('startOffset' in row ? 'highlightTips' : 'tips')
      .withIndex('by_request', (q) => q.eq('requestId', nextId))
      .first()
    if (
      row.status !== 'EXPIRED' ||
      !next ||
      next._id === row._id ||
      next.tipperId !== args.userId ||
      next.channel !== 'tab' ||
      next.articleId !== row.articleId ||
      next.amountCents !== row.amountCents ||
      next.tabPrepare?.tabAccountId !== row.tabPrepare.tabAccountId ||
      next.tabPrepare.keyId !== row.tabPrepare.keyId ||
      next.tabPrepare.contentHash !== row.tabPrepare.contentHash ||
      next.expectedAuthorAddress !== row.expectedAuthorAddress ||
      next.expectedTipperAddress !== row.expectedTipperAddress ||
      next.tokenContractId !== row.tokenContractId ||
      next.chainEpoch !== row.chainEpoch ||
      next.chainHighlightKey !== row.chainHighlightKey
    )
      return { requestId, state: 'unknown' }
    return { requestId, state: 'closed', replacedByRequestId: nextId }
  }
  const ended =
    args.now > row.createdAt + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS
  if (row.status !== 'PREPARED' || ended) return { requestId, state: 'closed' }
  // This id can no longer land, but the original tab may still replace
  // its unsigned prepare. Reconciliation must keep seeing a closed id.
  if (await sequenceTaken(ctx, row))
    return { requestId, state: 'closed', mayRefresh: true }
  return { requestId, state: 'open' }
}

type Hold = Doc<'firstTipHolds'>
type OutcomeState = 'pending' | 'uncertain' | 'failed' | 'accepted' | 'settled'
type OutcomeReceipt = {
  receiptId: Id<'tabReceipts'>
  network: Doc<'tabReceipts'>['network']
  chainEpoch: string
  tabContractId: string
  tokenContractId: string
  keyId: number
  seq: number
  grossBaseUnits: string
  feeBaseUnits: string
  netBaseUnits: string
  acceptedAt: number
  settledEventId: string | null
}

async function evidence(
  ctx: QueryCtx,
  row: TipRow,
  now: number,
  forArticle = false
): Promise<{
  state: OutcomeState
  receipt: OutcomeReceipt | null
  replacedByRequestId?: string
  mayRefresh?: true
}> {
  const unknown = { state: 'uncertain', receipt: null } as const
  if (!row.requestId || !row.tipperId) return unknown
  const id =
    row.tabReceiptId && ctx.db.normalizeId('tabReceipts', row.tabReceiptId)
  const r = id
    ? await ctx.db.get(id)
    : await ctx.db
        .query('tabReceipts')
        .withIndex('by_request', (q) => q.eq('requestId', row.requestId))
        .first()
  if (!r) {
    const result = await stateOf(
      ctx,
      { userId: row.tipperId, now },
      row.requestId,
      row,
      null
    )
    if (result.state === 'open') return { state: 'pending', receipt: null }
    // The article follows the press while the old id stays closed. Only
    // stateOf can identify a possible refresh or verify a replacement.
    if (result.state === 'closed')
      return {
        state: 'failed',
        receipt: null,
        ...(forArticle && result.mayRefresh
          ? { mayRefresh: result.mayRefresh }
          : {}),
        ...(forArticle && result.replacedByRequestId !== undefined
          ? { replacedByRequestId: result.replacedByRequestId }
          : {}),
      }
    return unknown
  }
  const result = await tabReceiptEvidence(ctx, row, r)
  if (!result) return unknown
  if (result.state === 'failed') return { state: 'failed', receipt: null }
  const { pair } = result
  const settled = receiptIsIndexed(pair, r)
  const net = receiptNet(r)
  return {
    state: settled ? 'settled' : 'accepted',
    receipt: {
      receiptId: r._id,
      network: r.network,
      chainEpoch: r.chainEpoch,
      tabContractId: pair.tabContractId,
      tokenContractId: pair.tokenContractId,
      keyId: r.keyId,
      seq: r.seq,
      grossBaseUnits: r.amount,
      netBaseUnits: net.toString(),
      feeBaseUnits: (BigInt(r.amount) - net).toString(),
      acceptedAt: r.acceptedAt,
      settledEventId: settled ? (r.settledEventId ?? null) : null,
    },
  }
}

const RECENT_LIMIT = 12
const ARTICLE_LIMIT = 100

async function recentRows(
  ctx: QueryCtx,
  userId: Id<'users'>,
  articleId?: Id<'articles'>
) {
  const rows = new Map<string, TipRow | Hold>()
  const limit = articleId ? ARTICLE_LIMIT : RECENT_LIMIT
  let more = false
  const add = (row: TipRow | null) => {
    if (
      row?.tipperId === userId &&
      row.requestId &&
      row.channel === 'tab' &&
      (!articleId || row.articleId === articleId)
    )
      rows.set(row.requestId, row)
  }
  if (articleId) {
    const accounts = await ctx.db
      .query('tabAccounts')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .order('desc')
      .take(5)
    more = accounts.length > 4
    const receipts: Doc<'tabReceipts'>[] = []
    for (const a of accounts.slice(0, 4)) {
      receipts.push(
        ...(await ctx.db
          .query('tabReceipts')
          .withIndex('by_account_article', (q) =>
            q.eq('tabAccountId', a._id).eq('articleId', articleId)
          )
          .order('desc')
          .take(limit + 1))
      )
    }
    more ||= receipts.length > limit
    for (const r of receipts
      .sort((a, b) => b.acceptedAt - a.acceptedAt)
      .slice(0, limit)) {
      const row = await ctx.db.get(r.tipRowId)
      if (row?.articleId === articleId && row.tabReceiptId === r._id) add(row)
    }
  }
  // The receipt index alone cannot recover a hold or an incomplete
  // prepare. Include current requests even if this article has no receipts.
  // Keep the scan bounded when the reader has a long history elsewhere.
  for (const table of ['tips', 'highlightTips'] as const) {
    const recent = await ctx.db
      .query(table)
      .withIndex('by_tipper_channel_created', (q) =>
        q.eq('tipperId', userId).eq('channel', 'tab')
      )
      .order('desc')
      .take(limit + 1)
    for (const row of recent) add(row)
  }
  const holds = await ctx.db
    .query('firstTipHolds')
    .withIndex('by_user_created', (q) => q.eq('userId', userId))
    .order('desc')
    .take(limit + 1)
  for (const hold of holds) {
    if ((articleId && hold.articleId !== articleId) || rows.has(hold.requestId))
      continue
    add(await tipRowByRequest(ctx, hold.requestId))
    if (!rows.has(hold.requestId)) rows.set(hold.requestId, hold)
  }
  more ||= rows.size > limit
  const items = [...rows.values()]
    .sort(
      (a, b) => b.createdAt - a.createdAt || b._creationTime - a._creationTime
    )
    .slice(0, limit)
  return { items, more }
}

/** Duration for which this choice is reserved, separate from the evidence
 * of payment. Expiry never makes an uncertain receipt a refusal. */
function blocksForMs(item: TipRow | Hold, now: number): number {
  const expiry =
    'devicePublicKey' in item
      ? item.expiresAt
      : item.createdAt + TAB_PREPARE_TTL_MS
  return Math.max(0, expiry + TIP_CLOSED_MARGIN_MS + 1 - now)
}

/** A second device may press before its article read arrives. Check only
 * recent rows for this choice, including older rows without an asset id.
 * Normal prepares reserve 5 minutes plus 60 seconds. An orphaned accepted
 * hold reserves its own 10-minute lifetime plus the same margin. */
export async function hasUncertainChoice(
  ctx: QueryCtx,
  userId: Id<'users'>,
  args: {
    articleId: Id<'articles'>
    amountCents: number
    highlight?: HighlightInput | null
  }
) {
  const now = Date.now()
  const since = now - TAB_PREPARE_TTL_MS - TIP_CLOSED_MARGIN_MS
  const { articleId, amountCents, highlight } = args
  const rows = await tabChoiceRows(ctx, userId, args, since, 8)
  for (const row of rows) {
    if ('startOffset' in row && row.highlightText !== highlight?.text) continue
    if ((await evidence(ctx, row, now)).state === 'uncertain') return true
  }

  // The accepted first hold can outlive a missing tip row. Once the row
  // exists it alone supplies the deadline, just as it does in recentRows.
  const holds = await ctx.db
    .query('firstTipHolds')
    .withIndex('by_accepted_choice', (q) =>
      q
        .eq('userId', userId)
        .eq('articleId', articleId)
        .eq('amountCents', amountCents)
        .eq('status', 'accepted')
        .gte('expiresAt', now - TIP_CLOSED_MARGIN_MS)
    )
    .order('desc')
    .take(2)
  for (const hold of holds) {
    if (
      hold.highlight?.startOffset !== highlight?.startOffset ||
      hold.highlight?.endOffset !== highlight?.endOffset ||
      hold.highlight?.text !== highlight?.text
    )
      continue
    const row = await tipRowByRequest(ctx, hold.requestId)
    if (
      !row ||
      row.tipperId !== userId ||
      row.articleId !== articleId ||
      row.channel !== 'tab'
    )
      return true
  }
  return false
}

/** Whether "not sent" is not to be said of this tip now: what
 * `checkTipRequests` says of it, or for a hold without a tip its own time. */
async function endIsUntold(
  ctx: QueryCtx,
  userId: Id<'users'>,
  item: TipRow | Hold,
  now: number
): Promise<boolean> {
  if ('devicePublicKey' in item)
    return (await whyUnknown(ctx, item.createdAt)) !== null
  const requestIds = [item.requestId!]
  const [told] = await tipRequestStates(ctx, { userId, requestIds, now })
  return told?.state === 'unknown' && told.why !== undefined
}

/** Reader-only. The same request can acquire a tip row after its hold.
 * Always prefer the committed row, and never expose signatures or addresses.
 * A tip that only seems not sent (`whyUnknown`) is left out: every state here
 * would say more than this database knows. */
export async function recentOutcomes(
  ctx: QueryCtx,
  userId: Id<'users'>,
  articleId?: Id<'articles'>,
  sessionId?: Id<'authSessions'>
) {
  const now = Date.now()
  const { items, more } = await recentRows(ctx, userId, articleId)
  const articles = new Map<Id<'articles'>, Doc<'articles'> | null>()
  // Of a time before everything: true for some tip, or for none at all.
  const mayLackTips = (await whyUnknown(ctx, 0)) !== null
  const outcomes = []
  for (const item of items) {
    const row = 'authorId' in item ? item : null
    const hold = 'devicePublicKey' in item ? item : null
    if (!articles.has(item.articleId))
      articles.set(item.articleId, await ctx.db.get(item.articleId))
    const article = articles.get(item.articleId)
    const accountId = row?.authorId ?? article?.authorId
    const payee = accountId ? await ctx.db.get(accountId) : null
    const payeeName = accountName(payee)
    const source = article && 'source' in article ? article.source : null
    const author =
      source &&
      typeof source === 'object' &&
      'author' in source &&
      typeof source.author === 'string'
        ? source.author
        : null
    const line = row && 'startOffset' in row ? row : hold?.highlight
    const result = row
      ? await evidence(ctx, row, now, articleId !== undefined)
      : ({
          state:
            hold?.status === 'failed'
              ? 'failed'
              : hold?.status === 'accepted'
                ? 'uncertain'
                : 'pending',
          receipt: null,
        } as const)
    if (
      mayLackTips &&
      result.state === 'failed' &&
      (await endIsUntold(ctx, userId, item, now))
    )
      continue
    const blocks =
      result.state === 'uncertain' ||
      result.state === 'pending' ||
      ('mayRefresh' in result && result.mayRefresh)
    // Only an ordinary prepare from another session gets the short wait.
    // No session identifier leaves the server.
    const owner =
      articleId &&
      sessionId &&
      row?.tabPrepare &&
      row.status === 'PREPARED' &&
      result.state === 'pending'
        ? await ctx.db
            .query('tabPrepareOwners')
            .withIndex('by_prepare', (q) => q.eq('prepareId', row._id))
            .unique()
        : null
    outcomes.push({
      ...(owner && owner.sessionId !== sessionId
        ? { priorSession: true as const }
        : {}),
      requestId: item.requestId!,
      articleId: item.articleId,
      amountCents: item.amountCents,
      writerName: author ?? payeeName,
      writerHandle: author ? null : (payee?.username ?? null),
      payeeName,
      payeeIsAuthor: !author,
      articleTitle: row?.articleTitle ?? article?.title ?? null,
      passage: line
        ? {
            startOffset: line.startOffset,
            endOffset: line.endOffset,
            text: 'highlightText' in line ? line.highlightText : line.text,
          }
        : null,
      contentVersion:
        row?.tabPrepare?.contentVersion ??
        (hold && article?.contentHash === hold.contentHash
          ? (article.contentVersion ?? null)
          : null),
      createdAt: item.createdAt,
      ...(blocks ? { blocksForMs: blocksForMs(item, now) } : {}),
      ...result,
    })
  }
  return { userId, outcomes, more }
}
