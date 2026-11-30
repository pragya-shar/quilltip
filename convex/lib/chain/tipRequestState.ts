/**
 * What the server knows about a reader's tip, by its request id: the answer
 * a device needs when it lost the reply to a submit. Read only.
 *
 * - `accepted`: a receipt exists for this request. Its own facts come with
 *   it, so the device can tell whether it is the tip the reader chose.
 * - `open`: prepared for this reader and still inside its window: the same
 *   signed voucher can still be accepted.
 * - `closed`: prepared for this reader, not accepted, and past its window
 *   (with a margin): no voucher for it can be accepted any more.
 * - `none`: nothing was prepared under this id (yet).
 * - `unknown`: the id belongs to someone else's row. Nothing is concluded.
 */
import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { TAB_PREPARE_TTL_MS, tipRowByRequest } from './tabLedger'

/** How many request ids one check reads. */
export const TIP_REQUEST_CHECK_MAX = 50

/**
 * After the prepare's window: a submit already running when the window
 * ended has finished by then. Only then is a tip called closed.
 */
export const TIP_CLOSED_MARGIN_MS = 60_000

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
  | { requestId: string; state: 'open' | 'closed' | 'none' | 'unknown' }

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
    out.push(await stateOf(ctx, args, requestId, row, receipt))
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
    out.push(await stateOf(ctx, args, key, row, receipt))
  }
  return out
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
    const owner = await ctx.db.get(receipt.tipRowId)
    if (!owner || owner.tipperId !== args.userId)
      return { requestId, state: 'unknown' }
    const line =
      'startOffset' in owner && typeof owner.startOffset === 'number'
        ? { startOffset: owner.startOffset, endOffset: owner.endOffset }
        : null
    return {
      requestId,
      state: 'accepted',
      receipt: {
        receiptId: receipt._id,
        articleId: receipt.articleId,
        amountCents: receipt.amountCents ?? owner.amountCents ?? null,
        passage: line,
        writerName: owner.authorName ?? null,
        articleTitle: owner.articleTitle ?? null,
      },
    }
  }
  if (!row) return { requestId, state: 'none' }
  // Accepted, but its receipt cannot be read here: nothing is concluded.
  if (row.status === 'ACCEPTED' || row.tabReceiptId)
    return { requestId, state: 'unknown' }
  const ended =
    args.now > row.createdAt + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS
  // Submit accepts only a PREPARED row inside its window.
  return {
    requestId,
    state: row.status !== 'PREPARED' || ended ? 'closed' : 'open',
  }
}
