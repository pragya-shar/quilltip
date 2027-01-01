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
 * - A first tip that is saved, not sent (shell/firstTip.ts), or that Quilltip
 *   holds signed, is on its way too: Quilltip sends it by itself, and its
 *   reader hears of it later. It is in no outbox. The press brings this
 *   browser's record of it (`firstTipStood`).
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
// Both an answer and a wallet change stop an older press. Only an
// answer is evidence of a previous tip. Keep that time across relinks.
const emptyEnd = () => ({
  at: -Infinity,
  tipAt: -Infinity,
  ids: new Map<string, string | null>(),
})
const ends = new Map<string, ReturnType<typeof emptyEnd>>()

export function noteWalletChange(reader: string): void {
  const known = ends.get(reader) ?? emptyEnd()
  known.at = Date.now()
  ends.set(reader, known)
}

/**
 * One sending of a tip, by what its entry was given at the press and keeps: an
 * id is not enough. The id of a tip that never left goes out again with the
 * next press of that tip (lib/payments/leftTips.ts), also in another tab that
 * says nothing of it here. Compared as equal only: a clock can stand still or
 * be set back between the two.
 */
export const sendingOf = ({ load, createdAt }: OutboxEntry) =>
  `${load} ${createdAt}`

/** The id of an unsigned tip can be used again. A refusal of its first
 * press does not describe a later press in another tab. No stored time
 * is ordered here, and nothing from the entry is written anywhere. */
export function earlierRefusal(entry: OutboxEntry, id: string): boolean {
  const known = ends.get(entry.userId)?.ids
  return known?.has(id) === true && known.get(id) !== sendingOf(entry)
}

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
  const known = ends.get(reader) ?? emptyEnd()
  const ended = entry ? sendingOf(entry) : null
  const again = ids.some(
    (id) => known.ids.has(id) && (ended === null || known.ids.get(id) === ended)
  )
  if (!again) {
    known.at = Date.now()
    known.tipAt = known.at
  }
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

/** How long a save with no answer counts, from its press: as long as a page
 * that loads again asks for it (shell/firstTip.ts GIFT_WAIT_MS; held equal by
 * a test). */
export const SAVING_COUNTS_MS = 10 * 60_000

/**
 * Whether a first tip of this reader was saved, held by Quilltip, or being
 * saved with no answer yet, as this text of a press was read
 * (hooks/read/useEarlyPress.ts `tipsStood`: the outbox, and after a line break
 * the browser's record of a first tip), and no end of it is known here. Judged
 * by that text alone, never by the record as it is now: a run of the first tip
 * itself is not a press on the bar, and is not stopped by its own record.
 *
 * A saved tip is known by the record's own id. One being saved is known by the
 * id that it was asked for under; a record of an earlier build has none, and
 * only its age ends it. One that Quilltip holds counts until its end is known,
 * however long: past the end of its hold the page still asks what became of it.
 * The record itself can stay after that end, for a page that loads again.
 */
export function firstTipStood(
  reader: string,
  at: number,
  text: string
): boolean {
  const open = (id: string) => !ends.get(reader)?.ids.has(id)
  try {
    const record = JSON.parse(text.split('\n')[1] ?? 'null')
    if (record?.user !== reader) return false
    const { saved, held, saving } = record
    if (saved) return open(record.id)
    return (
      (!!held && open(held.requestId)) ||
      (!!saving && at - record.at <= SAVING_COUNTS_MS && open(saving))
    )
  } catch {
    return false
  }
}

/** The tips of the outbox in the text of a press: its first line. */
const tipsIn = (text: string) => entriesIn(text.split('\n')[0]!)

/**
 * Whether a press of this reader (a user id), made at `at` (`Date.now()` at
 * the press), may become a tip now. Asked when the press is made and again
 * when it is taken. False: it is dropped, and the control says that nothing
 * was sent.
 *
 * `stood`: the text of the tips with no answer as the press was made, for one
 * that this question could not be asked for then; null when the browser
 * refused to give it, so nobody knows. Left out: the question was asked at the
 * press.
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
    !onItsWay(reader, tipsIn(stood)) &&
    !firstTipStood(reader, at, stood)
  )
}

/**
 * Whether a tip of this reader got its end while a press was held, or nobody
 * can say: the finger or the key went down at `at` with `down` as the text of
 * the tips with no answer, and comes up now with `up`. For a button that is
 * ready, whose press is a tip of its own beside one that still stands: one
 * that ended under the finger is not known to the reader yet, so the press is
 * dropped.
 *
 * A first tip that is saved or held is another matter: the bar says so in the
 * place of this button. A press that still finds the button was made before the
 * page could say it, so it is dropped also while that tip stands. The page then
 * asks for its end (shell/firstTip.ts `look`).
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
  const now = tipsIn(up)
  const left = tipsIn(down).filter(
    (then) =>
      !now.some(
        (entry) =>
          entry.userId === then.userId &&
          sendingOf(entry) === sendingOf(then) &&
          idsOf(entry).some((id) => idsOf(then).includes(id))
      )
  )
  return (
    at <= (ends.get(reader)?.at ?? -Infinity) ||
    onItsWay(reader, left) ||
    firstTipStood(reader, at, down) ||
    firstTipStood(reader, at, up)
  )
}

/** Wording only, after a press has already been stopped. If either
 * snapshot or this page knows of an earlier tip, keep its warning. */
export function walletChangeOnly(
  reader: string,
  at: number,
  down: string | null,
  up: string | null
): boolean {
  const last = ends.get(reader)
  if (!last || at > last.at || at <= last.tipAt || down === null || up === null)
    return false
  return (
    !onItsWay(reader, [...pageOutbox().list(reader), ...reservedTips()]) &&
    !onItsWay(reader, tipsIn(down)) &&
    !onItsWay(reader, tipsIn(up)) &&
    !firstTipStood(reader, at, down) &&
    !firstTipStood(reader, at, up)
  )
}

/** Tests start each case as a new page. */
export function forgetResults(): void {
  ends.clear()
}
