/**
 * From a press to its entry in the outbox
 * (`scripts/payments/publish-tip.test.ts`).
 *
 * Another tab that reads an entry asks for the lock of the load it was pressed
 * on, and takes the tip over once it has it: nobody sends it any more, then
 * (./leftovers.ts). So an entry is written only while this load holds that
 * lock. The browser gives it in its own time, and the press waits for it here,
 * as long as a press waits for the engine.
 *
 * Meanwhile the press is reserved (./reservedTips.ts): its control says
 * "Sending", and nothing of it is stored, sent or asked about. The wait ends
 * in one way: the entry is written, or the press is let go and never repeated.
 * A load that holds its lock already, and a browser that has no locks, write
 * the entry in the press itself.
 */
import { idsOf, pressedOn, type Outbox, type OutboxEntry } from './outbox'
import { pageLoad } from './pageLoad'
import { reservedTips, reserveTip } from './reservedTips'
import { TAP_WAIT_MS, paymentsStore } from './store'
import { paymentsActions } from './storeActions'

/**
 * Why nothing of the press was written:
 * - `not-sent`: the browser gave no lock in time, or refuses its storage, or
 *   the page asks again whether this session holds, and clears its words then;
 * - `crossed`: a tip of this reader came into this browser's outbox or left
 *   it meanwhile. The reader pressed without knowing of it;
 * - `gone`: the page was put away, the session is another one, or what was
 *   pressed cannot be sent any more.
 */
export type LetGo = 'not-sent' | 'crossed' | 'gone'

/** The same sending of the same tip, by what its entry keeps from its press:
 * an id can go out again with the next press of that tip. */
const same = (a: OutboxEntry, b: OutboxEntry) =>
  a.createdAt === b.createdAt && idsOf(a).some((id) => idsOf(b).includes(id))

/** This load has neither a tip with no end nor a press that waits for its
 * lock: the lock goes. */
export function letGoUnused(outbox: Outbox, reader: string): void {
  const mark = pageLoad.mark()
  if (
    reservedTips().length === 0 &&
    !outbox.list(reader).some((entry) => pressedOn(entry, mark))
  )
    pageLoad.letGo()
}

export function publishTip(press: {
  /** The tip as it was pressed: nothing of it changes in the wait. */
  entry: OutboxEntry
  /** The session it was pressed in. */
  pair: string
  outbox: Outbox
  /** What to write, asked under the lock; null: not to be sent any more. */
  now: () => OutboxEntry | null
  written: (entry: OutboxEntry) => void
  letGo: (why: LetGo) => void
}): void {
  const { entry, pair, outbox } = press
  const stood = outbox.list(entry.userId)
  // Those pressed here before are written before this one.
  const known = [...stood, ...reservedTips()]
  let crossed = false
  const look = () => {
    const stand = outbox.list(entry.userId)
    crossed ||=
      stand.some((tip) => !known.some((was) => same(was, tip))) ||
      stood.some((was) => !stand.some((tip) => same(was, tip)))
    return crossed
  }
  const take = reserveTip(entry)
  const go = (held: boolean) => {
    if (!take()) return
    for (const stop of stops) stop()
    // A new load has said no before it was one (`PageLoad.letGo`).
    const here = !pageLoad.away() && paymentsActions.bound(pair)
    const tip = here ? press.now() : null
    if (tip && held && !look() && outbox.put(tip, true))
      return press.written(tip)
    letGoUnused(outbox, entry.userId)
    const { auth, session } = paymentsStore.get()
    const asked = !pageLoad.away() && auth === 'loading' && session === pair
    if (asked || (tip && !(held && crossed))) return press.letGo('not-sent')
    press.letGo(tip ? 'crossed' : 'gone')
  }
  const stops = [
    // One that came and went again was there too.
    outbox.subscribe(look),
    // Nothing of it waits for its reader once this browser holds another
    // session, or none.
    paymentsStore.subscribe(() => {
      if (paymentsStore.get().session !== pair) go(false)
    }),
  ]
  pageLoad.hold(go, TAP_WAIT_MS)
}
