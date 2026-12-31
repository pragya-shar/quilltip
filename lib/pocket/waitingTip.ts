import { balanceStop } from '@/lib/payments/balanceStop'
import type { ActivityItem, ActivityView, BalanceView } from './types'

/**
 * What stands for a tip kept unsent ("Waiting for you"). It never left this
 * device, and only its reader's press on Send sends it. The words for each
 * are in one place (`WAITING_TIP`, components/pocket/copy.ts).
 *
 * - `send`: it can go out now.
 * - `again`: the same, and the last press on Send was not taken.
 * - `reading`: the balance or the list is still being read.
 * - `asked`: Send was pressed, and nobody has said yet whether it was taken.
 * - `sending`: it was taken, and the list does not show it for a moment.
 * - `closing`: the balance is being withdrawn. `none`: there is no balance.
 * - `over`: no tip can go out for another reason, or this one has ended.
 */
export type WaitingState =
  | 'send'
  | 'again'
  | 'reading'
  | 'asked'
  | 'sending'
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
 * What its receipt shows. `listed`: the list as shown now holds it, still
 * unsent. "Not sent" stands only for a tip that waited to its end: once a
 * press on Send may have been taken (`pressed`), it is never said from here,
 * also while the list does not hold the tip.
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
  /** Send was pressed on this page, and nothing says it was not taken. */
  pressed: boolean
  /** The last press on Send was not taken (`missedSends`). */
  missed: boolean
}): WaitingState {
  if (pressed) return listed || list === 'loading' ? 'asked' : 'sending'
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

/** The tips whose Send was pressed on this page load, by request id. In this
 * page's memory only: a receipt opened again knows of a press that is still
 * under way. */
const pressed = new Set<string>()

export const sendPresses = {
  note: (requestId: string) => void pressed.add(requestId),
  has: (requestId: string | null) =>
    requestId !== null && pressed.has(requestId),
}
