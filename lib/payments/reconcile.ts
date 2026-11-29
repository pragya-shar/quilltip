/**
 * Ends a tip whose outcome this browser does not know, by the server's answer
 * for its own request id (`tabs.checkTipRequests`). Pure, so the rules are
 * unit-tested (`scripts/payments/balance-reconcile.test.ts`).
 *
 * Rules:
 *
 * 1. **Only the server ends it.** An outbox entry is removed only on an
 *    answer for its request id: accepted, or closed. A lost reply, a thrown
 *    send, an unlisted code, a reload or a duplicate reference never ends
 *    one by itself, so a tip that may have been accepted never reads as
 *    "not charged", and its reservation stays until the answer.
 * 2. **Sent only when it is this tip.** An accepted receipt ends the tip as
 *    sent only when its facts match the entry: the same article, amount and
 *    line. Otherwise it is "found": the receipt's own facts, and nothing
 *    marked as sent for the article on this page.
 * 3. **Refused only when confirmed.** "Closed" (prepared, not accepted, its
 *    window ended on the server's clock) ends it as `EXPIRED_CONFIRMED`. With
 *    nothing prepared under the id, the entry ends the same way only once it
 *    is older than the server's window and its margin, so a prepare still
 *    on its way is never called refused.
 * 4. **Which entries are asked about.** Signed entries (a voucher may have
 *    left the device), entries past this browser's window, and entries the
 *    server lists as accepted. An unsigned entry inside its window belongs
 *    to the send queue.
 */
import { tipAmount } from './money'
import { OUTBOX_TTL_MS, type OutboxEntry } from './outbox'
import type { JobStatus } from './tip-machine'
import type { FoundTip } from './types'

/** The server's prepare window (`TAB_PREPARE_TTL_MS`) and its margin
 * (`TIP_CLOSED_MARGIN_MS`): past this, a tip with nothing prepared under its
 * id can no longer be accepted. */
export const SERVER_WINDOW_MS = 300_000 + 60_000

export type AcceptedFacts = {
  receiptId: string
  articleId: string
  amountCents: number | null
  passage: { startOffset: number; endOffset: number } | null
  writerName: string | null
  articleTitle: string | null
}

export type RequestAnswer =
  | { requestId: string; state: 'accepted'; receipt: AcceptedFacts }
  | { requestId: string; state: 'open' | 'closed' | 'none' | 'unknown' }

export type Conclusion = { requestId: string; job: JobStatus }

/** The code of a refusal the server confirmed for this request. */
export const EXPIRED_CONFIRMED = 'EXPIRED_CONFIRMED'

/** Whether an accepted receipt is the tip this entry asked for. */
export function receiptMatches(
  entry: OutboxEntry,
  receipt: AcceptedFacts
): boolean {
  const line = entry.passage
  return (
    receipt.articleId === entry.articleId &&
    receipt.amountCents === entry.amountCents &&
    (line === null
      ? receipt.passage === null
      : receipt.passage !== null &&
        receipt.passage.startOffset === line.startOffset &&
        receipt.passage.endOffset === line.endOffset)
  )
}

/** The receipt's own facts, as "Previous tip found" names them. */
export function foundTipOf(receipt: AcceptedFacts): FoundTip | null {
  if (receipt.amountCents === null) return null
  const title = receipt.articleTitle ? `“${receipt.articleTitle}”` : null
  return {
    amount: tipAmount(receipt.amountCents),
    writerName: receipt.writerName ?? 'the writer',
    targetLabel: title && receipt.passage ? `a line of ${title}` : title,
  }
}

/** The entries to ask the server about now (rule 4). */
export function entriesToCheck(
  entries: OutboxEntry[],
  listedAccepted: ReadonlySet<string>,
  now: number
): OutboxEntry[] {
  return entries.filter(
    (e) =>
      !!e.submit ||
      now - e.createdAt > OUTBOX_TTL_MS ||
      listedAccepted.has(e.requestId)
  )
}

/** What an answer ends, if anything (rules 1 to 3). Null keeps the entry. */
export function conclude(
  entry: OutboxEntry,
  answer: RequestAnswer | undefined,
  now: number
): Conclusion | null {
  if (!answer || answer.requestId !== entry.requestId) return null
  const { requestId } = entry
  switch (answer.state) {
    case 'accepted': {
      if (receiptMatches(entry, answer.receipt))
        return {
          requestId,
          job: { status: 'sent', receiptId: answer.receipt.receiptId },
        }
      const found = foundTipOf(answer.receipt)
      // A receipt with no amount cannot be named: it stays not known.
      return found
        ? { requestId, job: { status: 'found', receipt: found } }
        : null
    }
    case 'closed':
      return { requestId, job: { status: 'failed', code: EXPIRED_CONFIRMED } }
    case 'none':
      return now - entry.createdAt > SERVER_WINDOW_MS
        ? { requestId, job: { status: 'failed', code: EXPIRED_CONFIRMED } }
        : null
    default:
      return null
  }
}
