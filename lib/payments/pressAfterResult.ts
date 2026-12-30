/**
 * Whether a press may still become a tip
 * (`scripts/payments/press-after-result.test.ts`).
 *
 * A press can wait: for the engine, for a new session's answer, for the code
 * of a control. Until it is taken, an earlier tip of the same reader may
 * still be on its way, or may just have ended. The reader made that press
 * without knowing how the earlier tip ended, so it is never sent: once the
 * end is on the screen, a new press sends the next tip.
 *
 * - Kept by reader, not by session: a new session of the same reader, or the
 *   page loaded again, does not make the earlier tip another person's.
 * - What is on its way is read from the outbox, which holds each tip for every
 *   tab and every load of the page, from the moment its load holds its lock. A
 *   press that still waits for that lock is on its way too, on its own page
 *   (./reservedTips.ts). Only the times of the ends are kept here, for this
 *   page.
 * - A press made before this code was here brings the outbox as it stood then.
 *   A tip of another tab can end and leave the outbox before this page could
 *   learn of it.
 */
import {
  entriesIn,
  entryFor,
  idsOf,
  pageOutbox,
  type OutboxEntry,
} from './outbox'
import { pageLoad } from './pageLoad'
import { reservedTips } from './reservedTips'
import { paymentsStore, readerOf } from './store'

/**
 * Per reader, by user id: the last end, and each id of a tip that ended, with
 * the sending that ended (`sendingOf`; null: only its id is known). In this
 * page's memory alone.
 */
const ends = new Map<string, { at: number; ids: Map<string, string | null> }>()

/**
 * One sending of a tip, by what its entry was given at the press and keeps: an
 * id is not enough. The id of a tip that never left goes out again with the
 * next press of that tip (lib/payments/leftTips.ts), also in another tab that
 * says nothing of it here. Compared as equal only: a clock can stand still or
 * be set back between the two.
 */
const sendingOf = ({ load, createdAt }: OutboxEntry) => `${load} ${createdAt}`

/**
 * A tip of this reader has its end now: sent, found, not sent, or not to be
 * confirmed. `ids`: all the ids it has had. `entry`: the one that ended, where
 * it is known; without it, whatever stands in the outbox under these ids
 * counts as on its way until it has left. Said again for the same tip, as when
 * the server confirms what the send reported, it moves nothing.
 */
export function noteResult(
  reader: string,
  ids: readonly string[],
  entry?: OutboxEntry
): void {
  const known = ends.get(reader) ?? { at: -Infinity, ids: new Map() }
  const ended = entry ? sendingOf(entry) : null
  const again = ids.some(
    (id) => known.ids.has(id) && (ended === null || known.ids.get(id) === ended)
  )
  if (!again) known.at = Date.now()
  for (const id of ids)
    if (ended !== null || !known.ids.has(id)) known.ids.set(id, ended)
  ends.set(reader, known)
}

/** This page sends a tip under this id now: an end it had there before is
 * another sending's, also when this one is gone before its own end is said. */
export function noteSent(reader: string, id: string): void {
  ends.get(reader)?.ids.delete(id)
}

/** A tip of this reader is on its way in these entries: with no end known
 * here. One that waits for its reader's press is not. */
function onItsWay(reader: string, entries: OutboxEntry[]): boolean {
  const { session } = paymentsStore.get()
  const mark = pageLoad.mark()
  const known = ends.get(reader)?.ids
  return entries.some((stored) => {
    if (stored.userId !== reader) return false
    // Which session it was pressed in counts only against the one now.
    const entry =
      session !== null && readerOf(session) === reader
        ? entryFor(stored, session, mark)
        : stored
    const ended = idsOf(stored).some(
      (id) => known?.get(id) === sendingOf(stored)
    )
    return !entry.waiting && !ended
  })
}

/**
 * Whether a press of this reader (a user id), made at `at` (`Date.now()` at
 * the press), may become a tip now. Asked when the press is made and again
 * when it is taken. False: it is dropped, and the control says that nothing
 * was sent.
 *
 * `stood`: the outbox's text as the press was made, for one that this
 * question could not be asked for then; null when the browser refused to give
 * it, so nobody knows. Left out: the question was asked at the press.
 */
export function mayBecomeTip(
  reader: string,
  at: number,
  stood: string | null = ''
): boolean {
  return (
    stood !== null &&
    at > (ends.get(reader)?.at ?? -Infinity) &&
    !onItsWay(reader, [...pageOutbox().list(reader), ...reservedTips()]) &&
    !onItsWay(reader, entriesIn(stood))
  )
}

/**
 * Whether a tip of this reader got its end while a press was held, or nobody
 * can say: the finger or the key went down at `at` with `down` in the outbox
 * (its text, read as it went down) and comes up now with `up` in it. For a
 * button that is ready, whose press is a tip of its own beside one that still
 * stands: one that ended under the finger is not known to the reader yet, so
 * the press is dropped.
 *
 * Another tab's end is seen by what has left the outbox: this page hears of
 * it late, or never. Null: the browser refused the read, at one end or at
 * both. What stood there is then not known, and another tab may still read and
 * write it. The press is dropped, which takes no tip from anyone: a send reads
 * the session in that same storage and saves its entry there first, so while
 * the refusal lasts nothing is sent.
 */
export function endedUnderPress(
  reader: string,
  at: number,
  down: string | null,
  up: string | null
): boolean {
  if (down === null || up === null) return true
  const now = entriesIn(up)
  const left = entriesIn(down).filter(
    (then) =>
      !now.some(
        (entry) =>
          entry.userId === then.userId &&
          sendingOf(entry) === sendingOf(then) &&
          idsOf(entry).some((id) => idsOf(then).includes(id))
      )
  )
  return at <= (ends.get(reader)?.at ?? -Infinity) || onItsWay(reader, left)
}

/** Tests start each case as a new page. */
export function forgetResults(): void {
  ends.clear()
}
