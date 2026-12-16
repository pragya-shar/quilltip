/**
 * "Confirm it's you": a change the server keeps for a fresh session (one
 * made, or confirmed, in the last ten minutes) is refused on an older one
 * with the code `SIGN_IN_AGAIN`. Instead of sending the person to sign out
 * and in again, which closes what they had open, the screen offers
 * `CONFIRM_LABEL`; `confirmItsYou()` opens a sheet over it that asks for
 * the password of the signed-in account. The server checks it against the
 * caller's own account and marks the session they hold fresh for ten
 * minutes (convex/confirm.ts); the session is never replaced, so every tab
 * stays signed in. The screen under the sheet stays as it was.
 *
 * Nothing is saved by confirming: the caller shows `CONFIRMED` and waits
 * for the person to press again, so that press is the consent to the
 * change (a change of where money goes asks twice on purpose).
 *
 *   const answer = await linkWallet(...)          // thrown or returned
 *   if (isSignInAgain(answer)) setRefusal(ADDRESS_CHANGE_REFUSAL)
 *   <Button onClick={async () => {
 *     if ((await confirmItsYou()) === 'confirmed') setNote(CONFIRMED)
 *     else setNote(NOTHING_CHANGED)
 *   }}>{CONFIRM_LABEL}</Button>
 *
 * Small on purpose: screens import it statically; the sheet's code loads
 * when it opens (components/signin/sheets/ConfirmYou.tsx). An account
 * without a password (a passkey account) is told so on the sheet; its own
 * confirm is planned separately.
 */
import { SIGN_IN_AGAIN } from '@/convex/lib/signInAgain'
import { sheetStack } from './sheetStack'

export { SIGN_IN_AGAIN }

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

/**
 * Whether an answer is the fresh-session refusal: a thrown server error
 * with that code, or a returned `{ ok: false, reason }` with it (as
 * `walletLink.verifyWalletChallenge` answers).
 */
export function isSignInAgain(answer: unknown): boolean {
  if (typeof answer !== 'object' || answer === null) return false
  const value = answer as { data?: unknown; ok?: unknown; reason?: unknown }
  return (
    value.data === SIGN_IN_AGAIN ||
    (value.ok === false && value.reason === SIGN_IN_AGAIN)
  )
}

export type ConfirmOutcome = 'confirmed' | 'cancelled'

/** The props the sheet is opened with: which call it answers. */
export type ConfirmYouProps = { call: number }

type Call = {
  call: number
  /** The sheet stack entry drawn for this call. */
  entryKey: number
  callers: ((outcome: ConfirmOutcome) => void)[]
  /** The server confirmed this session for this call. */
  confirmed: boolean
  /** A confirm is on its way to the server. */
  pending: boolean
  /** The sheet has left the stack (its exit is over). */
  gone: boolean
  /** Gives up on a pending answer once the sheet has gone. */
  giveUp: ReturnType<typeof setTimeout> | null
  stopWatching: () => void
}

/** How long a call whose sheet has closed waits for a pending answer. */
export const PENDING_ANSWER_LIMIT_MS = 15_000

/** Every call not yet settled, by number: a late answer settles its own. */
const calls = new Map<number, Call>()
/** The call whose sheet is open now, which a new call joins. */
let open: Call | null = null
let nextCall = 1

function settle(state: Call) {
  if (!state.gone) return
  if (state.pending) {
    // Closed while its confirm is on the way: wait for the answer, but not
    // for ever (a queued action waits for the connection). A later answer
    // finds the call settled and changes nothing.
    state.giveUp ??= setTimeout(() => {
      state.pending = false
      settle(state)
    }, PENDING_ANSWER_LIMIT_MS)
    return
  }
  if (state.giveUp) clearTimeout(state.giveUp)
  state.stopWatching()
  calls.delete(state.call)
  if (open === state) open = null
  const outcome: ConfirmOutcome = state.confirmed ? 'confirmed' : 'cancelled'
  for (const resolve of state.callers.splice(0)) resolve(outcome)
}

/** The sheet's confirm for `call` went to the server. */
export function beginConfirm(call: number) {
  const state = calls.get(call)
  if (state) state.pending = true
}

/** The server answered the sheet's confirm for `call`: `confirmed` when
 * the session is fresh. It settles that call, whichever sheet is open now.
 * Returns whether that call's sheet is still the open one, so only then
 * may the sheet close itself. */
export function endConfirm(call: number, confirmed: boolean): boolean {
  const state = calls.get(call)
  if (!state) return false
  state.pending = false
  if (confirmed) state.confirmed = true
  const stillOpen = !state.gone && open === state
  settle(state)
  return stillOpen
}

/**
 * Opens the confirm sheet over the current screen and resolves once it has
 * closed and left the screen, so the caller can move focus (while the
 * sheet is open the page behind it takes no focus): 'confirmed' when the
 * server made the session fresh, 'cancelled' otherwise. A close while a
 * confirm is on its way waits for the server's answer, at most
 * PENDING_ANSWER_LIMIT_MS. A second call while the sheet is open joins it;
 * one while it is leaving gets a new one. With no sheet host on the page
 * (legacy pages), it resolves 'cancelled' at once.
 */
export function confirmItsYou(): Promise<ConfirmOutcome> {
  return new Promise((resolve) => {
    if (open && !open.gone && sheetStack.isOpen(CONFIRM_YOU_SHEET)) {
      open.callers.push(resolve)
      return
    }
    if (!sheetStack.hasHost()) {
      resolve('cancelled')
      return
    }
    const call = nextCall++
    const props: ConfirmYouProps = { call }
    // A sheet still leaving from an earlier call is not this one.
    const before = new Set(sheetStack.get().map((entry) => entry.key))
    if (!sheetStack.open(CONFIRM_YOU_SHEET, props)) {
      resolve('cancelled')
      return
    }
    const entry = sheetStack
      .get()
      .find((e) => e.id === CONFIRM_YOU_SHEET && !before.has(e.key))
    if (!entry) {
      resolve('cancelled')
      return
    }
    const state: Call = {
      call,
      entryKey: entry.key,
      callers: [resolve],
      confirmed: false,
      pending: false,
      gone: false,
      giveUp: null,
      stopWatching: () => {},
    }
    calls.set(call, state)
    open = state
    state.stopWatching = sheetStack.subscribe(() => {
      if (state.gone) return
      if (!sheetStack.get().some((e) => e.key === state.entryKey)) {
        state.gone = true
        if (open === state) open = null
        settle(state)
      }
    })
  })
}
