/**
 * Whether a press is still a tip once the server has answered its prepare
 * (`scripts/payments/crossed-press.test.ts`). Pure.
 *
 * The rule: a press that went down before another tip of the same reader was
 * prepared or accepted is no tip, unless its page knew of that change as it
 * went down. A press that waited is no tip either while another tip can still
 * be accepted: its reader does not know how that one ends. Nor is one whose page
 * knew no number: it could not show that such a tip stands.
 *
 * - The server keeps one number for each reader and changes it at every such
 *   step. A press carries the number its page knew as it went down (`seen`),
 *   and the server refuses it when another tip has changed the number since.
 * - A page can be pressed before it knows the number. The server then says how
 *   long ago another tip last changed it, and the age of the press decides
 *   here. Two ages are compared, so the server's clock is never held against
 *   this one. The answer's way back makes the change look later than it was,
 *   never earlier: a press right after another tip can be dropped, and says so.
 * - Tips of one page go one after the other, so a tip pressed on another line
 *   waits behind the first. What the page's own tips change is known to it:
 *   the number a waiting press carries moves with them (`seenAfter`).
 * - A press is decided once, by the first answer that comes. Every later tip was
 *   compared with it, so a fresh prepare needs only the same step again. When
 *   the first answer was lost, the repeat says what stood at that step: no tip
 *   prepared later, or two that wait would stop each other.
 */
import type { RequestClocks } from './types'

/** The reader's number. An opaque text: only the same or not the same. */
export type TipRevision = string

/** What one step of one tip changed it from, and to. */
export type RevisionStep = { from: TipRevision; to: TipRevision }

/** What the answer to a prepare says of the reader's other tips. */
export type OtherTips = {
  /** The step this prepare made. Missing: this server knows no such rule. */
  revision?: RevisionStep
  /** How long ago the last change before this prepare was made. A repeat
   * brings back the same moment, not a later one. Null: there was none. */
  otherChangeAgoMs?: number | null
  /** The request ids of the other tips that could still be accepted when this
   * press was prepared, and did not end unsent since: one that was accepted
   * meanwhile stays in the list. None of a session that has ended, which
   * nobody can send or close. One that this
   * browser asked for and never signed (lib/payments/leftTips.ts) can be
   * closed on the server first, when nothing else stops the press. It is left
   * out only when the server says that it is closed: another tab may be
   * signing it, and this one can hear of that late. */
  otherOpen?: readonly string[]
}

export type Press = {
  /** The number the page knew as the press went down; null: it knew none. */
  seen: TipRevision | null
  /** Whether it waited: kept, queued, or made in the first tip's sheet. */
  waited: boolean
  down: RequestClocks
  /** The step in the answer that decided it; null until one came. */
  step: RevisionStep | null
}

/** Both clocks for a press that went down at `at` (`Date.now()`), as the engine
 * takes it. `steady`: the page's own clock at the down, where it was noted.
 * Where it was not, it is counted back from now: it can have stood still while
 * the device slept, so the two are never added. From here on each clock covers
 * for the other. A press ahead of the wall clock is then ahead of both. */
export const clocksAt = (
  { at, steady }: { at: number; steady: number | null },
  now: { steady: number; wall: number }
): RequestClocks => ({
  steady: steady ?? now.steady - (now.wall - at),
  wall: at,
})

/** How long ago the press went down: the larger of both clocks' ages. One
 * that lies ahead of the clock has no age, and counts as older than all. */
export function pressAge(down: RequestClocks, now: RequestClocks): number {
  const wall = now.wall - down.wall
  const steady =
    down.steady === null || now.steady === null
      ? null
      : now.steady - down.steady
  if (steady === null ? wall < 0 : steady < 0) return Infinity
  return Math.max(steady ?? 0, wall)
}

/** Whether the press is no tip after all: nothing is signed, and its prepare
 * is released. Asked at every answer to a prepare of the press. `received`:
 * both clocks as the answer came. What the answer does not say counts against
 * the press. */
export function crossed(
  press: Press,
  answer: OtherTips,
  received: RequestClocks
): boolean {
  const { revision } = answer
  if (!revision) return true
  if (press.step)
    return press.step.from !== revision.from || press.step.to !== revision.to
  const waited = press.waited || press.seen === null
  if (waited && answer.otherOpen?.length !== 0) return true
  // Compared by the server, in the step that made the prepare.
  if (press.seen !== null) return false
  const ago = answer.otherChangeAgoMs
  return ago !== null && !((ago ?? NaN) > pressAge(press.down, received))
}

/** The number a waiting press carries after a step of this page's own tip. A
 * step from another number says that a tip from elsewhere came between: the
 * press keeps what it has, and the server refuses it. */
export const seenAfter = (
  seen: TipRevision | null,
  step: RevisionStep
): TipRevision | null => (seen === step.from ? step.to : seen)

/** How a press ended that signed nothing.
 * - `closed`: the server says that its prepare is closed;
 * - `another press`: the server gave its prepare that answer, so the row is one
 *   of a press that it did not name;
 * - `not known`: anything else. No answer above all, but a refusal too: an
 *   earlier call with no answer may have given it the row. And a release that
 *   finds another press's row, which can be one that it named. */
export type PressEnd = 'closed' | 'another press' | 'not known'

/** No page names more: the oldest go. */
const MOST_NAMED = 8

/**
 * The presses that may have the row of an id once a press under it has ended
 * with nothing signed: they go back to the list (lib/payments/leftTips.ts)
 * with that id, and with the id it was a fresh prepare for, as nobody knows
 * which of the two has the row. The next press of the same tip names them.
 * None: the id is not kept. An id that is lost while its row is open costs
 * every press of that tip for six minutes.
 *
 * `named`: the ones this press named itself, read once as it was made. A press
 * that never had the row is named for nothing. A press that is named while it
 * is still going loses at most its row: a row has one press at a time, and
 * only that one can be accepted.
 */
export function stillLeft(
  press: string,
  named: readonly string[],
  end: PressEnd
): readonly string[] {
  if (end === 'not known') return [press, ...named].slice(0, MOST_NAMED)
  return []
}
