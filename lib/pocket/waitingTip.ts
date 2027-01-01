import { balanceStop } from '@/lib/payments/balanceStop'
import type { SendPress } from './sendPress'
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
 * - `closing`: the balance is being withdrawn. `none`: there is no balance,
 *   or nothing in it. `low`: there is less in it than this tip.
 * - `over`: it cannot go out for another reason, or it has ended.
 */
export type WaitingState =
  | 'send'
  | 'again'
  | 'reading'
  | 'asked'
  | 'closing'
  | 'none'
  | 'low'
  | 'over'

/** What is asked of the tip itself: its amount, and whether its time is up. */
export type WaitingTip = Pick<ActivityItem, 'amount' | 'late'>

/**
 * What the balance says of it: Send stands where a tip button would tip
 * (`balanceStop`), while the figure covers this tip and the limits allow it,
 * and nowhere else.
 *
 * It asks what a button asks of an amount, and not which ones a button shows:
 * those are the four largest that fit (`tipChoices`). A tip of 50 cents has
 * its Send also beside $5, where no button shows 50 cents any more.
 *
 * The figure comes first, before every other reason: the reader sees it on
 * the same page. It is the whole figure, so with practice money beside the
 * reader's own it can cover a tip that neither does alone. Which of the two a
 * tip would take is not decided here: Send stays, and the server answers.
 */
export function waitingByBalance(
  balance: BalanceView,
  tip: WaitingTip
): Exclude<WaitingState, 'again' | 'asked'> {
  if (balance.status === 'closing' || balance.status === 'none')
    return balance.status
  if (balance.status === 'unavailable') return 'over'
  if (
    balance.status === 'loading' ||
    (balance.status === 'ready' && balance.device === 'loading')
  )
    return 'reading'
  const { cents } = tip.amount
  // Null is no zero: the dollar value is not known.
  const held = balance.available?.cents ?? null
  if (held === 0) return 'none'
  if (held !== null && held < cents) return 'low'
  return balanceStop(balance) || tip.late || !withinLimits(balance, cents)
    ? 'over'
    : 'send'
}

/** The server's limits for one tip, as last read. With no price for a tip
 * there are none to keep, and no tip goes out. */
function withinLimits(
  { limits, noAmountReason }: BalanceView,
  cents: number
): boolean {
  return (
    !!limits &&
    noAmountReason !== 'price' &&
    cents >= limits.minTip.cents &&
    cents <= limits.perTip.cents &&
    cents <= limits.dailyLeft.cents
  )
}

/**
 * What its row and its receipt say. `listed`: the list as shown now holds it,
 * still unsent. "Not sent" stands only for a tip that no press can have sent:
 * while a press on Send is undecided it is asked about, whatever the balance
 * says, also while the list does not hold the tip.
 */
export function waitingState({
  tip,
  balance,
  list,
  listed,
  press,
}: {
  tip: WaitingTip
  balance: BalanceView
  list: ActivityView['status']
  listed: boolean
  /** The last press on Send, on this page load: no other can send it. */
  press: SendPress
}): WaitingState {
  if (press === 'undecided') return 'asked'
  const stop = waitingByBalance(balance, tip)
  // The reason stays, also once the server has ended the tip meanwhile.
  if (stop === 'closing' || stop === 'none' || stop === 'low') return stop
  if (list === 'unavailable' || (list === 'ready' && !listed)) return 'over'
  if (list === 'loading') return 'reading'
  return stop === 'send' && press === 'missed' ? 'again' : stop
}
