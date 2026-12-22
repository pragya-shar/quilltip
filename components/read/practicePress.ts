import type { BalanceView, Money } from '@/lib/payments/types'
import { ADD_MONEY_LATER, dockAddMoney } from '@/lib/pocket/addMoneyWay'

/** The account's kind not known in time: the tip bar's own words for
 * tipping that is not available. */
export const KIND_NOT_KNOWN = 'Tipping is not available now'

/** How long the account's kind may take before the bar says so: the
 * profile is one small query, and on a slow phone network its socket and
 * token may take several seconds. Well past the money layer's own waits
 * (a press waits 3 s, the first tip's code 10 s), so a profile that is only
 * slow answers first, and the busy line keeps its place until then. */
export const KIND_WAIT_MS = 15_000

/**
 * When a tip press sends from practice money through this phone's key step
 * (`tipFromPracticeHere`, shell/firstTipBar.ts) instead of a set-up: the
 * reader is signed in, their practice money started, this phone holds no
 * live key for it, and the practice money left covers the press. Practice
 * money not known covers nothing. One rule for the article's tip bar
 * (through `LiveTip`, loaded after the page) and the newcomer suite's
 * stand-in bar (e2e/fixtures/newcomer/page.tsx).
 */
export function sendsFromPracticeHere(press: {
  signedIn: boolean
  /** The reader's practice money started (its first grant). */
  started: boolean
  /** This phone holds a live key for the practice money. */
  keyHere: boolean
  /** The practice money left, in cents; null when not known. */
  practiceCents: number | null
  /** The press's amount, in cents. */
  cents: number
}): boolean {
  return (
    press.signedIn &&
    press.started &&
    !press.keyHere &&
    press.practiceCents !== null &&
    press.practiceCents >= press.cents
  )
}

/**
 * What a press on the set-up button does, for a passkey account (which no
 * wallet can set up): true, it sends from practice money through this
 * phone's key step (`sendsFromPracticeHere`); else the line the bar shows
 * in the button's place, the add-money line the dock already shows for this
 * account. Null for any other account: the set-up, as before. An empty
 * line while the account's kind is not known: no set-up a passkey account
 * may not have, and a press waits; still not known past its limit
 * (`kindLate`), the plain words that tipping is not available now. With
 * every key of the balance turned off (`revoked`), the press goes to the
 * key step too: the server makes a new key only after a passkey sign-in on
 * this phone.
 */
export const devicePressOf =
  (
    balance: Pick<
      BalanceView,
      'status' | 'practice' | 'practiceLeft' | 'holds' | 'available'
    >,
    passkey: boolean | null,
    kindLate = false
  ) =>
  (amount: Money | null): true | string | null => {
    if (passkey === null) return kindLate ? KIND_NOT_KNOWN : ''
    if (passkey !== true) return null
    if (
      amount &&
      sendsFromPracticeHere({
        signedIn: balance.status !== 'signed-out',
        started: balance.practice?.started === true,
        keyHere: balance.practice?.keyHere === true,
        practiceCents: balance.practiceLeft?.cents ?? null,
        cents: amount.cents,
      })
    )
      return true
    const way = dockAddMoney(balance, passkey)
    return way && way !== 'add' ? way.line : ADD_MONEY_LATER
  }
