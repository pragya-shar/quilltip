import { balanceStop } from '@/lib/payments/balanceStop'
import type { SendPress } from './sendPress'
import type { ActivityView, BalanceView } from './types'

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
 * while a press on Send is undecided it is asked about, whatever the balance
 * says, also while the list does not hold the tip.
 */
export function waitingState({
  balance,
  list,
  listed,
  press,
}: {
  balance: BalanceView
  list: ActivityView['status']
  listed: boolean
  /** The last press on Send, on this page load: no other can send it. */
  press: SendPress
}): WaitingState {
  if (press === 'undecided') return 'asked'
  const stop = waitingByBalance(balance)
  // The reason stays, also once the server has ended the tip meanwhile.
  if (stop === 'closing' || stop === 'none') return stop
  if (list === 'unavailable' || (list === 'ready' && !listed)) return 'over'
  if (list === 'loading') return 'reading'
  return stop === 'send' && press === 'missed' ? 'again' : stop
}
