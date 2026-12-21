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
 *    window ended on the server's clock) for every id the tip has had ends
 *    it as `EXPIRED_CONFIRMED`. "None" (nothing prepared under the id) is
 *    proof once the tip is older than the server's window and its margin, so
 *    a prepare still on its way is never called refused; a signed tip is
 *    also asked about by the prepared row its voucher names, which must
 *    prove it too.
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

/** Every request id a tip has had: its first (`originId`) and its own. */
export function idsOf(entry: OutboxEntry): string[] {
  return [
    ...new Set([
      ...(entry.originId ? [entry.originId] : []),
      ...(entry.pastIds ?? []),
      entry.requestId,
    ]),
  ]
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
      !!e.signBase ||
      now - e.createdAt > OUTBOX_TTL_MS ||
      idsOf(e).some((id) => listedAccepted.has(id))
  )
}

/** The key the server answers a prepared row under (`prepareIds`). */
export const PREPARE_KEY = 'prepare:'

/**
 * What to ask the server about for a tip: every request id it has had,
 * and, for a signed tip, the prepared row its voucher names. The row covers
 * an entry an earlier version renamed without keeping its first id.
 */
export function keysOf(entry: OutboxEntry): string[] {
  return entry.submit?.prepareId
    ? [...idsOf(entry), `${PREPARE_KEY}${entry.submit.prepareId}`]
    : idsOf(entry)
}

/** The keys to ask about for these entries (`keysOf`), each once. */
export function idsToCheck(
  entries: OutboxEntry[],
  listedAccepted: ReadonlySet<string>,
  now: number
): string[] {
  return [
    ...new Set(entriesToCheck(entries, listedAccepted, now).flatMap(keysOf)),
  ]
}

/** Whether an answer proves that no voucher under that id can be accepted. */
function provesNone(
  entry: OutboxEntry,
  answer: RequestAnswer | undefined,
  now: number
): boolean {
  if (!answer) return false
  if (
    entry.signBase &&
    !entry.submit &&
    answer.requestId === entry.requestId &&
    answer.state === 'none'
  )
    return false
  if (answer.state === 'closed') return true
  // The signed voucher itself proves that this prepare existed. A missing
  // row is conflicting evidence, even after a local clock jump.
  if (entry.submit && answer.requestId === PREPARE_KEY + entry.submit.prepareId)
    return false
  // Nothing prepared under the id, once the server's window and its margin
  // have passed: no voucher under that id can be accepted. A signed tip's
  // voucher names its own prepared row, and that row is always asked about
  // too (`keysOf`): "none" for a request id is proof only together with the
  // row's own answer, never alone.
  return answer.state === 'none' && now - entry.createdAt > SERVER_WINDOW_MS
}

/**
 * What the answers end, if anything (rules 1 to 3). Null keeps the entry.
 * Every id the tip has had is asked about: an acceptance under any of them
 * ends it, and a refusal needs proof for all of them.
 */
export function conclude(
  entry: OutboxEntry,
  answers: ReadonlyMap<string, RequestAnswer>,
  now: number,
  /** More ids the tip has had than the entry carries (other tabs' record). */
  more: string[] = [],
  /**
   * False when the caller cannot list every id the tip has had (no live
   * record of a tip another tab ran): then nothing ends it as refused.
   */
  canRefuse = true
): Conclusion | null {
  const { requestId } = entry
  const ids = [...new Set([...more, ...keysOf(entry)])]
  const accepted = ids
    .map((id) => answers.get(id))
    .find(
      (a): a is Extract<RequestAnswer, { state: 'accepted' }> =>
        a?.state === 'accepted'
    )
  if (accepted) {
    if (receiptMatches(entry, accepted.receipt))
      return {
        requestId,
        job: { status: 'sent', receiptId: accepted.receipt.receiptId },
      }
    const found = foundTipOf(accepted.receipt)
    // A receipt with no amount cannot be named: it stays not known.
    return found
      ? { requestId, job: { status: 'found', receipt: found } }
      : null
  }
  if (!canRefuse) return null
  // A voucher that names no prepared row cannot be shown to be dead.
  if (entry.submit && !entry.submit.prepareId) return null
  if (ids.every((id) => provesNone(entry, answers.get(id), now)))
    return { requestId, job: { status: 'failed', code: EXPIRED_CONFIRMED } }
  return null
}

/** The longest wait between two questions while a tip is in its window. */
export const ASK_IN_WINDOW_MAX_MS = 30_000
/** The longest wait between two questions after every window has passed. */
export const ASK_MAX_MS = 300_000

/**
 * How long to wait before the next question about these tips, after a wait
 * of `last`: doubled, at most 30 s while any tip is inside the server's
 * window and at most 5 minutes after, and never past one second after a
 * window ends, so the end of a window is asked about at once.
 */
export function nextAskIn(
  tips: Pick<OutboxEntry, 'createdAt'>[],
  now: number,
  last: number
): number {
  const ends = tips
    .map((t) => t.createdAt + SERVER_WINDOW_MS)
    .filter((end) => end > now)
  const cap = ends.length > 0 ? ASK_IN_WINDOW_MAX_MS : ASK_MAX_MS
  const wait = Math.min(last * 2, cap)
  return ends.length > 0
    ? Math.min(wait, Math.min(...ends) - now + 1_000)
    : wait
}

/**
 * Whether an answer may end this entry as refused now: only when a fresh
 * read of it still shows the tip as it was asked (no voucher saved since,
 * no other id), so a voucher another tab saved meanwhile is never removed.
 */
export function stillAsAsked(
  asked: OutboxEntry,
  fresh: OutboxEntry | undefined
): boolean {
  return (
    !!fresh &&
    fresh.requestId === asked.requestId &&
    !!fresh.submit === !!asked.submit
  )
}
