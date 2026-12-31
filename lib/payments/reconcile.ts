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
 *    it as `EXPIRED_CONFIRMED`. A closed receipt that may have been partly
 *    paid ends as `TAB_NOT_ACCEPTED`. "None" (nothing prepared under the id) is
 *    proof once the tip is older than the server's window and its margin, so
 *    a prepare still on its way is never called refused; a signed tip is
 *    also asked about by the prepared row its voucher names, which must
 *    prove it too. An id whose prepare was made again under another one is
 *    followed (`follow`): only the end of the last one ends the tip.
 * 4. **Which entries are asked about.** Signed entries (a voucher may have
 *    left the device), entries past this browser's window, and entries the
 *    server lists as accepted. An unsigned entry inside its window belongs
 *    to the send queue.
 * 5. **Not known is said so.** A database that was put back to a copy can lack
 *    a receipt. The server then says "not yet" while tips are held back, and
 *    nothing ends. After that it says "not here": once no id of the tip can
 *    still be accepted, the tip ends as `OUTCOME_LOST`. No page can tell
 *    whether it was sent, and the next press of it is not stopped.
 */
import { clocksAt, pressAge } from './crossedPress'
import { tipAmount } from './money'
import { OUTBOX_TTL_MS, idsOf, type OutboxEntry } from './outbox'
import type { JobStatus } from './tip-machine'
import type { FoundTip, RequestClocks } from './types'

export { idsOf }

/** The server's prepare window (`TAB_PREPARE_TTL_MS`) and its margin
 * (`TIP_CLOSED_MARGIN_MS`): past this, a tip with nothing prepared under its
 * id can no longer be accepted. */
const CLOSED_MARGIN_MS = 60_000
export const SERVER_WINDOW_MS = 300_000 + CLOSED_MARGIN_MS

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
  | { requestId: string; state: 'open' }
  | {
      requestId: string
      state: 'unknown'
      /** The database may lack this tip's receipt: `not-yet` while tips are
       * held back, `not-here` once they go on. */
      why?: 'not-yet' | 'not-here'
      /** How long ago the database was put back: only for an id that a press
       * made before its page knew a number. */
      restoredAgoMs?: number
    }
  | {
      requestId: string
      state: 'closed'
      code?: 'TAB_NOT_ACCEPTED'
      /** The same press, prepared again under this id. */
      replacedByRequestId?: string
      /** It can no longer be accepted, but the page that pressed it may still
       * prepare it again. */
      mayRefresh?: true
    }
  | { requestId: string; state: 'none'; checkedAt?: number }

export type Conclusion = { requestId: string; job: JobStatus }

/** The code of a refusal the server confirmed for this request. */
export const EXPIRED_CONFIRMED = 'EXPIRED_CONFIRMED'
/** The code of a tip that is over, and nobody can tell whether it was sent
 * (rule 5). No words for it say "not sent" or "not charged". */
export const OUTCOME_LOST = 'OUTCOME_LOST'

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
      !!e.signBase ||
      now - e.createdAt > OUTBOX_TTL_MS ||
      idsOf(e).some((id) => listedAccepted.has(id))
  )
}

/** The key the server answers a prepared row under (`prepareIds`). */
export const PREPARE_KEY = 'prepare:'

/**
 * What to ask the server about for a tip: every request id it has had, the id
 * it goes on with (the server can have accepted the tip under that one), and,
 * for a signed tip, the prepared row its voucher names. The row covers an
 * entry an earlier version renamed without keeping its first id.
 */
export function keysOf(entry: OutboxEntry): string[] {
  const { replacesRequestId, submit } = entry
  return [
    ...new Set([
      ...idsOf(entry),
      ...(replacesRequestId ? [replacesRequestId] : []),
      ...(submit?.prepareId ? [`${PREPARE_KEY}${submit.prepareId}`] : []),
    ]),
  ]
}

type Answers = ReadonlyMap<string, RequestAnswer>
const nextOf = (answer: RequestAnswer | undefined) =>
  answer?.state === 'closed' ? answer.replacedByRequestId : undefined

/** How many ids in a row a page follows. */
export const MOST_FOLLOWED = 20

/**
 * The answers, with those for the ids that took the place of a closed one:
 * the server names one at a time. Where it cannot follow, the answer for the
 * next id is missing, and that proves nothing.
 */
export async function follow(
  answers: Answers,
  ask: (ids: string[]) => Promise<Answers | null>
): Promise<Map<string, RequestAnswer>> {
  const all = new Map(answers)
  const asked = new Set(all.keys())
  for (let turn = 0; turn < MOST_FOLLOWED; turn++) {
    const next = [...all.values()].flatMap((answer) => nextOf(answer) ?? [])
    const ids = [...new Set(next)].filter((id) => !asked.has(id))
    const more = ids.length > 0 ? await ask(ids) : null
    if (!more) break
    for (const id of ids) asked.add(id)
    for (const [id, answer] of more) all.set(id, answer)
  }
  return all
}

/**
 * The answers as this tip's press reads them. "Not here" says no more than
 * "nothing under this id" about an id that the press itself made after the
 * database was put back: no copy can have lost it. Both clocks must say so.
 * `ownLoad`: it was pressed on this load of the page, so its steady clock is
 * this page's.
 */
export function readBy(
  entry: OutboxEntry,
  answers: Answers,
  now: RequestClocks & { steady: number },
  ownLoad: boolean
): Answers {
  const { press } = entry
  const answer = press && answers.get(`none-${press.id}`)
  if (
    !answer ||
    answer.state !== 'unknown' ||
    answer.why !== 'not-here' ||
    answer.restoredAgoMs === undefined
  )
    return answers
  const { wall, steady } = press.down
  const down = clocksAt({ at: wall, steady: ownLoad ? steady : null }, now)
  if (!(pressAge(down, now) < answer.restoredAgoMs)) return answers
  const { requestId } = answer
  return new Map(answers).set(requestId, { requestId, state: 'none' })
}

/** Nobody can tell how the tip ended, and under no id can it still be
 * accepted (rule 5). */
export const isLost = (given: readonly (RequestAnswer | undefined)[]) =>
  given.some((a) => a?.state === 'unknown' && a.why === 'not-here') &&
  given.every(
    (a) =>
      !!a &&
      a.state !== 'open' &&
      !(a.state === 'unknown' && a.why === 'not-yet')
  )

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

/** The server looked after the signed prepare had ended, by its own clock:
 * its "nothing" is then final. */
export function datedAfterSigning(
  entry: OutboxEntry,
  answer: RequestAnswer | undefined
): boolean {
  const expiresAt = entry.signBase?.expiresAt
  return (
    answer?.state === 'none' &&
    expiresAt !== undefined &&
    Number.isSafeInteger(expiresAt) &&
    expiresAt > 0 &&
    answer.checkedAt !== undefined &&
    Number.isSafeInteger(answer.checkedAt) &&
    answer.checkedAt > expiresAt + CLOSED_MARGIN_MS
  )
}

/** Whether an answer proves that no voucher under that id can be accepted. */
function provesNone(
  entry: OutboxEntry,
  answer: RequestAnswer | undefined,
  now: number
): boolean {
  if (answer?.state === 'closed') return true
  if (answer?.state !== 'none') return false
  // A signing base or saved submit is evidence of an earlier prepare.
  // Require a fresh, dated server answer for that request or prepare.
  // A jump of the device clock alone cannot turn absence into a refusal.
  const signedKey =
    (entry.signBase && !entry.submit && answer.requestId === entry.requestId) ||
    (entry.submit && answer.requestId === PREPARE_KEY + entry.submit.prepareId)
  // Before signing, the prepare and the later check both use server time.
  // Never compare either to the device's press time. Without that deadline,
  // older signing evidence still needs an explicit answer for its own key.
  if (signedKey || entry.signBase?.expiresAt !== undefined)
    return datedAfterSigning(entry, answer)
  return now - entry.createdAt > SERVER_WINDOW_MS
}

/**
 * What the answers end, if anything (rules 1 to 5). Null keeps the entry.
 * Every id the tip has had is asked about: an acceptance under any of them
 * ends it, and a refusal needs proof for all of them.
 */
export function conclude(
  entry: OutboxEntry,
  answers: Answers,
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
  const all = new Set([...more, ...keysOf(entry)])
  // Those that took the place of one count as its own (`follow`).
  for (const id of all) {
    const next = nextOf(answers.get(id))
    if (next) all.add(next)
  }
  const ids = [...all]
  const given = ids.map((id) => answers.get(id))
  const accepted = given.find(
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
  // No refusal: also where not every id is known.
  if (isLost(given))
    return { requestId, job: { status: 'failed', code: OUTCOME_LOST } }
  if (!canRefuse) return null
  // A voucher that names no prepared row cannot be shown to be dead.
  if (entry.submit && !entry.submit.prepareId) return null
  if (ids.every((id) => provesNone(entry, answers.get(id), now))) {
    // A closed receipt ends the replay. It does not prove that nothing
    // was paid before its pair closed. Keep that distinction after reload.
    const closedReceipt = ids.some((id) => {
      const answer = answers.get(id)
      return answer?.state === 'closed' && answer.code === 'TAB_NOT_ACCEPTED'
    })
    return {
      requestId,
      job: {
        status: 'failed',
        code: closedReceipt ? 'TAB_NOT_ACCEPTED' : EXPIRED_CONFIRMED,
      },
    }
  }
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
