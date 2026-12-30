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
 * - What is on its way is read from the outbox, which holds each tip from its
 *   press on, for every tab and every load of the page. Only the times of the
 *   ends are kept here, for this page.
 */
import { entryFor, idsOf, pageOutbox } from './outbox'
import { pageLoad } from './pageLoad'
import { paymentsStore, readerOf } from './store'

/** Per reader, by user id: the last end, and every id of a tip that ended. */
const ends = new Map<string, { at: number; ids: Set<string> }>()

/**
 * A tip of this reader has its end now: sent, found, not sent, or not to be
 * confirmed. `ids`: all the ids it has had. Said again for the same tip, as
 * when the server confirms what the send reported, it moves nothing.
 */
export function noteResult(reader: string, ids: readonly string[]): void {
  const known = ends.get(reader) ?? { at: -Infinity, ids: new Set<string>() }
  if (!ids.some((id) => known.ids.has(id))) known.at = Date.now()
  for (const id of ids) known.ids.add(id)
  ends.set(reader, known)
}

/** A tip of this reader is on its way: in the outbox, with no end known
 * here. One that waits for its reader's press is not. */
function onItsWay(reader: string): boolean {
  const { session } = paymentsStore.get()
  const mark = pageLoad.mark()
  const known = ends.get(reader)?.ids
  return pageOutbox()
    .list(reader)
    .some((stored) => {
      // Which session it was pressed in counts only against the one now.
      const entry =
        session !== null && readerOf(session) === reader
          ? entryFor(stored, session, mark)
          : stored
      return !entry.waiting && !idsOf(entry).some((id) => known?.has(id))
    })
}

/**
 * Whether a press of this reader (a user id), made at `at` (`Date.now()` at
 * the press), may become a tip now. Asked when the press is made and again
 * when it is taken. False: it is dropped, and the control says that nothing
 * was sent.
 */
export function mayBecomeTip(reader: string, at: number): boolean {
  return at > (ends.get(reader)?.at ?? -Infinity) && !onItsWay(reader)
}

/** Tests start each case as a new page. */
export function forgetResults(): void {
  ends.clear()
}
