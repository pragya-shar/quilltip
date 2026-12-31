import { balanceStop } from '@/lib/payments/balanceStop'
import type { ActivityItem, ActivityView, BalanceView } from './types'

/**
 * What stands for a tip kept unsent ("Waiting for you"). It never left this
 * device, and only its reader's press on Send sends it. The words for each
 * are in one place (`WAITING_TIP`, components/pocket/copy.ts).
 *
 * - `send`: it can go out now.
 * - `again`: the same, and it is known that the last press on Send sent
 *   nothing.
 * - `reading`: the balance or the list is still being read.
 * - `asked`: Send was pressed, and it is not known what came of it. It offers
 *   no other press.
 * - `closing`: the balance is being withdrawn. `none`: there is no balance.
 * - `over`: no tip can go out for another reason, or this one has ended.
 */
export type WaitingState =
  | 'send'
  | 'again'
  | 'reading'
  | 'asked'
  | 'closing'
  | 'none'
  | 'over'

/**
 * What the balance alone says of it: Send stands where a tip button would
 * tip, and nowhere else (`balanceStop`).
 */
export function waitingByBalance(
  balance: BalanceView
): Extract<WaitingState, 'send' | 'reading' | 'closing' | 'none' | 'over'> {
  if (balance.status === 'closing' || balance.status === 'none')
    return balance.status
  if (balance.status === 'unavailable') return 'over'
  if (
    balance.status === 'loading' ||
    (balance.status === 'ready' && balance.device === 'loading')
  )
    return 'reading'
  return balanceStop(balance) ? 'over' : 'send'
}

/**
 * What its row and its receipt say. `listed`: the list as shown now holds it,
 * still unsent. "Not sent" stands only for a tip that no press can have sent:
 * from a press on Send until its own answer (`pressed`), it is asked about,
 * whatever the balance says, also while the list does not hold the tip.
 */
export function waitingState({
  balance,
  list,
  listed,
  pressed,
  missed,
}: {
  balance: BalanceView
  list: ActivityView['status']
  listed: boolean
  /** Send was pressed on this page load, the only one that can send this
   * tip, and nothing has been seen of what came of it (`sendPresses`). */
  pressed: boolean
  /** The last press on Send sent nothing (`missedSends`). */
  missed: boolean
}): WaitingState {
  if (pressed && !missed) return 'asked'
  const stop = waitingByBalance(balance)
  // The reason stays, also once the server has ended the tip meanwhile.
  if (stop === 'closing' || stop === 'none') return stop
  if (list === 'unavailable' || (list === 'ready' && !listed)) return 'over'
  if (list === 'loading') return 'reading'
  return stop === 'send' && missed ? 'again' : stop
}

/** Send was taken: the tip is on its way, or further. A tip that is only
 * asked about, or whose end is told, is not that. */
export const wentOut = (item: ActivityItem): boolean =>
  !item.waiting && !item.checking && !item.notSent && !item.lost

/** The tips whose Send was pressed on this page load, by request id, until the
 * list shows one on its way. In this page's memory only: its row, and a
 * receipt opened again, know of a press that is still under way. Another page
 * load never offers Send for the same tip: there it is only asked about. */
let pressed: readonly string[] = []
const listeners = new Set<() => void>()
const set = (next: readonly string[]) => {
  pressed = next
  for (const listener of listeners) listener()
}

export const sendPresses = {
  note(requestId: string) {
    if (!pressed.includes(requestId)) set([...pressed, requestId])
  },
  /** The list showed it on its way. Laid back to wait after that, it never
   * left (`waiting` in lib/payments/outbox.ts), and Send can stand again. */
  taken(requestId: string) {
    if (pressed.includes(requestId))
      set(pressed.filter((id) => id !== requestId))
  },
  has: (requestId: string | null) =>
    requestId !== null && pressed.includes(requestId),
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  },
}
