import type { BalanceView } from './types'
import type { DockRefillState } from './practiceRefill'

/**
 * How this account can add money now. One rule for every place that offers
 * it (the balance page, the tip bar under an article), so no two places
 * ever say different things:
 * - `not-open`: its passkey account did not open, which the server calls a
 *   passkey account only once it is open. No wallet can fund it, and a line
 *   says how it stands (`practice.opening`), also while it `waits` for a
 *   saved first tip, and for a word of the server this page does not know;
 * - `on-its-way`: only practice money, and a grant of it is on its way;
 * - `later`: only practice money, or a passkey account, which no wallet can
 *   fund: nothing to add with, and a line says it comes later;
 * - `add`: an account a wallet funds: the add-money sheet;
 * - null: not known yet (the account kind has not answered), so nothing is
 *   offered that may change when it does.
 */
export type AddMoneyWay = 'add' | 'later' | 'on-its-way' | 'not-open' | null

export function addMoneyWay(
  balance: Pick<BalanceView, 'holds' | 'practice'>,
  /** A passkey account; null until known. */
  passkey: boolean | null
): AddMoneyWay {
  const practice = balance.holds === 'practice'
  const { opening, first, grantWaiting } = balance.practice ?? {}
  // Not where a first tip can start: it opens the account. Practice money
  // sent to an account that is tried again within minutes is on its way.
  if (opening && !first && !(opening === 'soon' && grantWaiting))
    return 'not-open'
  if (practice && grantWaiting) return 'on-its-way'
  if (practice || first || passkey === true) return 'later'
  if (passkey === false) return 'add'
  return null
}

/** The line for `later`, the same on every surface. */
export const ADD_MONEY_LATER = 'Adding your own money comes later.'
/** The line for `on-its-way`. */
export const PRACTICE_ON_ITS_WAY = 'Your practice money is on its way.'
/** The lines for `not-open`: Quilltip tries the account again by itself, or
 * only the reader can ask for it, in the balance (`openAgain.ts`). */
export const ACCOUNT_TRYING =
  'Your account is not open yet. Quilltip is trying again.'
/** Its saved first tip opens it (`savedTips`): no other try counts. */
export const ACCOUNT_WAITS =
  'Your account opens when Quilltip sends your saved tip.'
const ACCOUNT_ENDED = 'Your account did not open. Try again in your Pocket.'

/**
 * The tip bar's way forward when no amount fits (`addMoneyWay`): `add`
 * opens the add-money sheet; an account that cannot add money gets one
 * line; null while the account kind is not known. Where the server offers a
 * passkey account practice money again, that press stands instead of the
 * line (`DockRefill`, built where the press is held: `LiveTip`). Worked out
 * where the balance is read (`LiveTip`), so the bar every signed-out reader
 * loads carries none of it.
 */
export type DockAddMoney = 'add' | { line: string } | DockRefill | null

/**
 * Practice money again in the tip bar's slot (`practiceRefill.ts`), where
 * the server offers it to a passkey account on this phone: one button
 * (`offer`, and the same button busy while `asking`), or one line in its
 * place (`on-its-way`, or `said`: the answer in its own sentence). `fine`
 * is the sentence that stays true beside the press, for the bar's note
 * row. Nothing opens and nothing navigates: when the balance covers the
 * tip again the bar draws its tip button in the same slot.
 */
export type DockRefill = {
  refill: {
    state: DockRefillState
    line?: string
    fine: string
    onPress(): void
  }
}

export function dockAddMoney(
  balance: Pick<BalanceView, 'holds' | 'practice' | 'available'>,
  passkey: boolean | null
): 'add' | { line: string } | null {
  const way = addMoneyWay(balance, passkey)
  if (way === 'add' || way === null) return way
  if (way === 'on-its-way') return { line: PRACTICE_ON_ITS_WAY }
  if (way === 'not-open') {
    const opening = balance.practice?.opening
    return {
      line:
        opening === 'ended'
          ? ACCOUNT_ENDED
          : opening === 'waits'
            ? ACCOUNT_WAITS
            : ACCOUNT_TRYING,
    }
  }
  // Spent only when none is left: a few cents short of every amount is not.
  const spent =
    (balance.holds === 'practice' || balance.practice?.started === true) &&
    balance.available?.cents === 0
  return {
    line: spent
      ? `Your practice money is spent. ${ADD_MONEY_LATER}`
      : ADD_MONEY_LATER,
  }
}
