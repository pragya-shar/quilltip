/**
 * "Confirm it's you": a change the server keeps for a fresh session (one
 * made in the last ten minutes) is refused on an older one with the code
 * `SIGN_IN_AGAIN`. Instead of sending the person to sign out and in again,
 * which closes what they had open, the screen offers `CONFIRM_LABEL`;
 * `confirmItsYou()` opens a sheet over it that asks for the password of
 * the signed-in account and makes a new session for it (Convex Auth ends
 * the old one in the same step). The screen under it stays as it was.
 *
 * Nothing is saved by confirming: the caller shows `CONFIRMED` and waits
 * for the person to press again, so that press is the consent to the
 * change (a change of where money goes asks twice on purpose).
 *
 *   } catch (error) {
 *     if (isSignInAgain(error)) setRefusal(ADDRESS_CHANGE_REFUSAL)
 *   }
 *   <Button onClick={async () => {
 *     if ((await confirmItsYou()) === 'confirmed') setNote(CONFIRMED)
 *     else setNote(NOTHING_CHANGED)
 *   }}>{CONFIRM_LABEL}</Button>
 *
 * Small on purpose: screens import it statically; the sheet's code loads
 * when it opens (components/signin/sheets/ConfirmYou.tsx). An account
 * without a password (a passkey account) is never asked here: its address
 * cannot change, so the server answers it otherwise first.
 */
import { sheetStack } from './sheetStack'

/** The code the server answers an older session with. */
export const SIGN_IN_AGAIN = 'SIGN_IN_AGAIN'

/** The sheet's id (declared in shell/sheets/signin.ts). */
export const CONFIRM_YOU_SHEET = 'confirm-you'

export const CONFIRM_LABEL = 'Confirm it’s you'
/** The refusal of a change of where earnings go. */
export const ADDRESS_CHANGE_REFUSAL =
  'To change where your earnings go, confirm it’s you.'
/** The refusal of any other change that needs a fresh session. */
export const CHANGE_REFUSAL = 'To make this change, confirm it’s you.'
/** Shown above the actions once confirmed; the change waits for a press. */
export const CONFIRMED = 'Confirmed.'
/** Shown when the person closes the sheet without confirming. */
export const NOTHING_CHANGED = 'Nothing changed.'

/** Whether a server error is the fresh-session refusal. */
export function isSignInAgain(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { data?: unknown }).data === SIGN_IN_AGAIN
  )
}

export type ConfirmOutcome = 'confirmed' | 'cancelled'

/** The callers waiting on the sheet, whether it confirmed, and its watch. */
let waiting: ((outcome: ConfirmOutcome) => void)[] = []
let confirmed = false
let stopWatching: (() => void) | null = null

/** Called by the sheet once the new session is made, before it closes. */
export function markConfirmed() {
  if (waiting.length > 0) confirmed = true
}

/** Resolves every caller with `outcome` and stops the watch. Called once
 * the sheet has left the stack; the first outcome wins. */
export function settleConfirm(outcome: ConfirmOutcome) {
  const callers = waiting
  waiting = []
  confirmed = false
  stopWatching?.()
  stopWatching = null
  for (const resolve of callers) resolve(outcome)
}

/**
 * Opens the confirm sheet over the current screen and resolves once it has
 * closed and left the screen, so the caller can move focus (while the
 * sheet is open the page behind it takes no focus): 'confirmed' when a new
 * session was made for the same account, 'cancelled' when it closed any
 * other way (Back, the close button, a change of page). A second call while
 * it is open joins the first.
 */
export function confirmItsYou(): Promise<ConfirmOutcome> {
  return new Promise((resolve) => {
    if (waiting.length > 0) {
      waiting.push(resolve)
      return
    }
    if (!sheetStack.open(CONFIRM_YOU_SHEET)) {
      resolve('cancelled')
      return
    }
    waiting.push(resolve)
    stopWatching = sheetStack.subscribe(() => {
      // Gone from the stack: its exit is over and focus was placed.
      if (!sheetStack.get().some((entry) => entry.id === CONFIRM_YOU_SHEET))
        settleConfirm(confirmed ? 'confirmed' : 'cancelled')
    })
  })
}
