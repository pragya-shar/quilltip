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
import type { Id } from '../../_generated/dataModel'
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

export async function tipRequestStates(
  ctx: QueryCtx,
  args: { userId: Id<'users'>; requestIds: string[]; now: number }
): Promise<TipRequestState[]> {
  const ids = [...new Set(args.requestIds)].slice(0, TIP_REQUEST_CHECK_MAX)
  const out: TipRequestState[] = []
  for (const requestId of ids) {
    const row = await tipRowByRequest(ctx, requestId)
    if (row && row.tipperId !== args.userId) {
      out.push({ requestId, state: 'unknown' })
      continue
    }
    let receipt = await ctx.db
      .query('tabReceipts')
      .withIndex('by_request', (q) => q.eq('requestId', requestId))
      .first()
    // Receipts written before they carried the request id: the row names
    // its receipt.
    if (!receipt && row?.tabReceiptId) {
      const id = ctx.db.normalizeId('tabReceipts', row.tabReceiptId)
      receipt = id ? await ctx.db.get(id) : null
    }
    if (receipt) {
      const owner = await ctx.db.get(receipt.tipRowId)
      if (!owner || owner.tipperId !== args.userId) {
        out.push({ requestId, state: 'unknown' })
        continue
      }
      const line =
        'startOffset' in owner && typeof owner.startOffset === 'number'
          ? { startOffset: owner.startOffset, endOffset: owner.endOffset }
          : null
      out.push({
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
      })
      continue
    }
    if (!row) {
      out.push({ requestId, state: 'none' })
      continue
    }
    // Accepted, but its receipt cannot be read here: nothing is concluded.
    if (row.status === 'ACCEPTED' || row.tabReceiptId) {
      out.push({ requestId, state: 'unknown' })
      continue
    }
    const ended =
      args.now > row.createdAt + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS
    // Submit accepts only a PREPARED row inside its window.
    out.push({
      requestId,
      state: row.status !== 'PREPARED' || ended ? 'closed' : 'open',
    })
  }
  return out
}
