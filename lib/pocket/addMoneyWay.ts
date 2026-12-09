import type { BalanceView } from './types'

/**
 * How this account can add money now. One rule for every place that offers
 * it (the balance page, the tip bar under an article), so no two places
 * ever say different things:
 * - `on-its-way`: only practice money, and a grant of it is on its way;
 * - `later`: only practice money, or a passkey account, which no wallet can
 *   fund: nothing to add with, and a line says it comes later;
 * - `add`: an account a wallet funds: the add-money sheet;
 * - null: not known yet (the account kind has not answered), so nothing is
 *   offered that may change when it does.
 */
export type AddMoneyWay = 'add' | 'later' | 'on-its-way' | null

export function addMoneyWay(
  balance: Pick<BalanceView, 'holds' | 'practice'>,
  /** A passkey account; null until known. */
  passkey: boolean | null
): AddMoneyWay {
  const practice = balance.holds === 'practice'
  if (practice && balance.practice?.grantWaiting) return 'on-its-way'
  if (practice || passkey === true) return 'later'
  if (passkey === false) return 'add'
  return null
}

/** The line for `later`, the same on every surface. */
export const ADD_MONEY_LATER = 'Adding your own money comes later.'
/** The line for `on-its-way`. */
export const PRACTICE_ON_ITS_WAY = 'Your practice money is on its way.'
