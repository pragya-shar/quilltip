/**
 * The reader's tip number as this page knows it
 * (`scripts/payments/tip-number.test.ts`).
 *
 * The server keeps one number for each reader and changes it with every tip
 * that is prepared or accepted. A press carries the number that its page knew
 * as it went down (lib/payments/crossedPress.ts). Three things tell a page:
 *
 * - the read of the number (`took`). It counts only beside a balance answer
 *   that is as new as it is: the caller sees to that, and says null as long as
 *   it does not know;
 * - the steps of this page's own tips (`stepped`): their answers come before
 *   the read has caught up with them;
 * - a refusal, which brings the present number (`refused`). It counts only
 *   while the read still shows the number that was refused.
 *
 * In memory only, and for one session of one reader: another one starts with
 * nothing. The steps are those that this page load has made itself, never what
 * the outbox holds, where another tab's tip can stand.
 */
import { seenAfter, type RevisionStep, type TipRevision } from './crossedPress'

/** Many more than wait for one read. */
const MOST_STEPS = 100

type Known = {
  /** `<userId>|<sessionId>`. */
  pair: string
  read: TipRevision | null
  steps: RevisionStep[]
  /** The numbers that a refusal called old, and what the last one brought. */
  old: Set<TipRevision>
  told: TipRevision | null
  /** The newest answer of any kind, for the next request id. */
  newest: TipRevision | null
  /** What all of it comes to, and when the page learned it (its own clock). */
  now: TipRevision | null
  since: number
}

const nothing = (pair: string): Known => ({
  pair,
  read: null,
  steps: [],
  old: new Set(),
  told: null,
  newest: null,
  now: null,
  since: -Infinity,
})

let known: Known | null = null

const of = (pair: string): Known =>
  known?.pair === pair ? known : (known = nothing(pair))

const follow = (steps: readonly RevisionStep[], seen: TipRevision | null) =>
  steps.reduce(seenAfter, seen)

/** Works the number out again, and keeps the moment only when it changed. */
function settle(it: Known, at: number) {
  let next = follow(it.steps, it.read)
  if (next !== null && it.old.has(next)) next = follow(it.steps, it.told)
  if (next === it.now) return
  it.now = next
  it.since = at
}

export const tipNumber = {
  /** Only this session's number stays (null: nobody is here). */
  keepOnly(pair: string | null) {
    if (known && known.pair !== pair) known = null
  },
  /** The read as it stands. Null: it has not come, it failed, or what stands
   * beside it is older. */
  took(pair: string, revision: TipRevision | null, at = performance.now()) {
    const it = of(pair)
    if (revision !== null && revision !== it.read) it.newest = revision
    it.read = revision
    settle(it, at)
  },
  /** The page looks at its session again: it knows no number until the read
   * is back. Its own steps stay, for a press that waits through it. */
  unread(at = performance.now()) {
    if (known) tipNumber.took(known.pair, null, at)
  },
  /** A tip of this page load was prepared or accepted. */
  stepped(pair: string, step: RevisionStep, at = performance.now()) {
    const it = of(pair)
    it.steps = [...it.steps, step].slice(-MOST_STEPS)
    it.newest = step.to
    settle(it, at)
  },
  /** The server refused what went with `seen` (null: with no number), and said
   * the present number. */
  refused(
    pair: string,
    seen: TipRevision | null,
    present: TipRevision,
    at = performance.now()
  ) {
    const it = of(pair)
    if (seen !== null && seen !== present) it.old.add(seen)
    it.told = present
    it.newest = present
    settle(it, at)
  },
  /** The number for a press that began at `moment` (`performance.now()`).
   * Null: this page did not know the present one by then. One that it learned
   * in that same instant came after the finger. */
  at(pair: string | null, moment: number): TipRevision | null {
    if (!known || known.pair !== pair) return null
    return known.since < moment ? known.now : null
  },
  /** What a waiting press carries once the steps of this page's own tips, as
   * far as they join, are followed. A press with no number never gets one. */
  after(pair: string | null, seen: TipRevision | null): TipRevision | null {
    return known && known.pair === pair ? follow(known.steps, seen) : seen
  },
  /** The text that a new request id begins with now. Null: not known. */
  text(pair: string | null): string | null {
    if (!known || known.pair !== pair) return null
    return known.newest?.split(':')[0] ?? null
  },
}
