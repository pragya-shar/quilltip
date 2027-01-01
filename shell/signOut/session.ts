/**
 * Sign-out, wherever it happens.
 *
 * 1. While signed in, the shell keeps a marker in storage that says only
 *    "signed in here" (no ID, no name). A shell page that finds the marker
 *    and no session token knows the person signed out somewhere the shell
 *    did not see (a legacy page, another tab, a page change mid sign-out):
 *    it runs the cleanups and removes the marker.
 * 2. With no session token held, no wallet record stays in storage: every
 *    reader's remembered wallet and the wallet kit's keys are removed on
 *    each shell load and each change to signed out. A record a wallet's
 *    teardown writes after sign-out is gone at the next one, in any order.
 * 3. While a sign-out runs, `isSigningOut()` is true, and a guard that
 *    sends a signed-out reader to sign in writes no return path
 *    (`signInHref` in shell/signIn.ts): the reader asked to leave, not to
 *    come back.
 * 4. If the server cannot confirm sign-out, verify that the stored sign-in
 *    was erased, under Convex Auth's refresh lock so a refresh under way
 *    cannot write it back, and erase it again as the page goes. On success
 *    a full page load clears the in-memory token. On failure the account
 *    stays visible and the caller offers a retry.
 * 5. One sign-out at a time: a second press while one runs gets the same
 *    outcome.
 * 6. Every sign-out drops the saved first tips noted in this browser
 *    (./savedTipNote). The server ends them with the session; one that never
 *    heard of the sign-out is asked for the drop from here, until it answers.
 */
import { retirementPending } from './retirement'
import { signedOut } from '@/lib/auth/accountMove'
import { recordSignOutTurn } from '@/lib/auth/pressTurn'
import { clearIntent } from '@/lib/auth/intent'
import { forgetLostPasskey } from '@/lib/passkey/lostPasskey'
import { signInSession } from '@/lib/auth/session'
import {
  browserStorage,
  forgetAllRememberedWallets,
} from '@/lib/wallet/remembered-wallet'
import {
  browserSessionStorage,
  clearLegacyTipStorage,
} from '@/lib/tip/legacyTipStorage'
import { hasAuthToken } from '../prePaint'
import { clearBrowserReadingAtSignOut } from './clearAtPress'
import {
  SIGN_OUT_SERVER_LIMIT_MS,
  eraseAgainOnLeave,
  eraseUnderRefreshLock,
  storedSession,
  noteSignedOutThisDevice,
} from './thisDevice'
import { noteTipsLeft } from './note'
import { tellOtherTabs } from './tellOtherTabs'
import {
  dropSavedTips,
  savedTipsHere,
  signedOutOfSavedTips,
} from './savedTipNote'
import {
  SIGN_OUT_BEFORE,
  SIGN_OUT_CLEANUPS,
  runBeforeSignOut,
  runSignOutCleanups,
} from './index'
import type { SignOutAfter, SignOutWho } from './types'

import {
  SIGNED_IN_MARKER,
  markSignedIn,
  marked,
  isSigningOut,
  safely,
  setSigningOut,
  type MarkerStorage,
} from './state'

export { SIGNED_IN_MARKER, isSigningOut, markSignedIn } from './state'
export {
  SIGN_OUT_SERVER_LIMIT_MS,
  eraseStoredSession,
  eraseUnderRefreshLock,
} from './thisDevice'
// The account check of every page's Convex client loads with this module,
// which every page already loads on its own when needed, so the check adds
// no loader of its own to a page (components/providers/AuthSessionProvider.tsx).
export {
  checked,
  enter,
  reloadFreshSignIn,
  settleRedirectSignIn,
  signedOut,
  takeResetSession,
} from '@/lib/auth/accountMove'
export { endDroppedSession, recordSignOutTurn } from '@/lib/auth/pressTurn'

/**
 * How a sign-out ended: 'confirmed' when Convex Auth's `signOut` resolved
 * in time. That call swallows a server error and then erases the stored
 * sign-in, so 'confirmed' means the sign-in is gone from this browser and
 * the server was asked; it does not prove the server ended the session.
 * 'this-device' when only the local erase was confirmed; 'unverified' when
 * the local erase could not be confirmed either.
 */
export type SignOutOutcome = 'confirmed' | 'this-device' | 'unverified'

/** The packages' cleanups, told what did not finish before sign-out. */
const cleanUp = (after: SignOutAfter) =>
  runSignOutCleanups(SIGN_OUT_CLEANUPS, after)

/** Browser-wide reading places and marks already cleared at the confirmed
 * press: skipped at the end of that same sign-out so they are never cleared a
 * second time after another account or guest reads meanwhile. */
const CLEARED_AT_PRESS = new Set([
  'the first tip mark',
  'reading places',
  'kept tip and keep',
])
const cleanUpAfterPress = (after: SignOutAfter) =>
  runSignOutCleanups(
    SIGN_OUT_CLEANUPS.filter((cleanup) => !CLEARED_AT_PRESS.has(cleanup.name)),
    after
  )

export function clearLegacyTips(storage: MarkerStorage | null): void {
  clearLegacyTipStorage(storage, browserSessionStorage())
}

/**
 * What a shell load or a change to signed out does: with no token held,
 * remove every wallet record; if the marker says this browser was signed
 * in, run the cleanups (given `after`: on a later page, nothing is known
 * to be unfinished) and then remove the marker. Returns whether the
 * cleanups ran.
 */
export async function settleSignedOut(
  storage: MarkerStorage | null,
  run: (after: SignOutAfter) => Promise<unknown> = cleanUp,
  after: SignOutAfter = { unfinished: [] }
): Promise<boolean> {
  if (!storage || hasAuthToken(storage)) return false
  signedOutOfSavedTips(storage)
  dropSavedTips(storage)
  forgetAllRememberedWallets(storage)
  clearLegacyTips(storage)
  if (!marked(storage)) return false
  await run(
    !isSigningOut() && retirementPending(storage)
      ? { ...after, retired: true }
      : after
  )
  // A cleanup or a wallet's teardown may have written again meanwhile.
  forgetAllRememberedWallets(storage)
  safely(() => storage.removeItem(SIGNED_IN_MARKER))
  return true
}

/**
 * Signs out from a shell page: `signOut` is Convex Auth's
 * (`useAuthActions().signOut`), and `who` is the person signing out, which
 * every caller passes (`userId` may be null: the actions then do nothing).
 * While a session token is still held, the packages' actions before
 * sign-out run first (`before`, bounded: never longer than its limit), and
 * the names of those that did not finish go to the cleanups. Wallet
 * records go first and again at the end, and on `pagehide` if the page
 * changes in between; the cleanups run once the token is gone. A page
 * change before the end leaves the marker, so the next shell page finishes
 * the work.
 */
export function signOutHere(
  ...args: Parameters<typeof signOutOnce>
): Promise<SignOutOutcome> {
  if (!inFlight)
    inFlight = signOutOnce(...args).finally(() => {
      inFlight = null
    })
  return inFlight
}

let inFlight: Promise<SignOutOutcome> | null = null

async function signOutOnce(
  signOut: () => Promise<void>,
  storage: MarkerStorage | null,
  who: SignOutWho,
  run: (after: SignOutAfter) => Promise<unknown> = cleanUp,
  before:
    | ((who: SignOutWho) => Promise<readonly string[]>)
    | null = SIGN_OUT_BEFORE.length > 0
    ? (person) => runBeforeSignOut(SIGN_OUT_BEFORE, person)
    : null,
  serverLimitMs = SIGN_OUT_SERVER_LIMIT_MS
): Promise<SignOutOutcome> {
  setSigningOut(true)
  if (storage && retirementPending(storage)) markSignedIn(storage)
  // The one session this sign-out may erase: a newer one stored while it
  // runs (a sign-in in another tab) stays.
  const startedWith = storedSession(storage)
  const tips = savedTipsHere(storage)
  const forget = () => {
    forgetAllRememberedWallets(storage)
    clearLegacyTips(storage)
  }
  const target = typeof window === 'undefined' ? null : window
  target?.addEventListener('pagehide', forget)
  forget()
  // In the same task: an article in another tab must not take the room first.
  const others = tellOtherTabs(() => storedSession(storage))
  try {
    // With the session still held: the server can act on this browser's
    // behalf. Bounded and best effort; never with an expired session.
    // With none registered, sign-out starts in the same task, as before.
    let unfinished: readonly string[] = []
    if (before && storage && hasAuthToken(storage))
      unfinished = await before(who).catch(() => [])
    // Convex Auth erases the stored sign-in only after the server answers.
    // The SDK handles server refusals internally. A rejected call can also
    // mean its local erase failed, so verify the device fallback in that case.
    // Its erase is told of in the same task, also where the answer comes late:
    // somebody else can sign in during the wait for the lock.
    let timer: ReturnType<typeof setTimeout> | undefined
    const answered = await Promise.race([
      signOut().then(
        () => {
          others.gone()
          return true
        },
        () => false
      ),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), serverLimitMs)
      }),
    ])
    clearTimeout(timer)
    // With no answer nothing is erased here yet, so a sign-in that is gone was
    // ended in another tab, and a guest can be reading by now.
    if (!storedSession(storage)) others.stop()
    // Even a resolved SDK call erases outside the refresh lock. Verify
    // the original session is gone before claiming either kind of success.
    const erased = await eraseUnderRefreshLock(
      storage,
      undefined,
      undefined,
      startedWith,
      others.gone
    )
    if (!erased) return 'unverified'
    signedOutOfSavedTips(storage, tips)
    if (!answered) {
      eraseAgainOnLeave(storage, undefined, startedWith)
      noteTipsLeft(tips.map((tip) => tip.id))
    }
    await settleSignedOut(storage, run, { unfinished })
    return answered ? 'confirmed' : 'this-device'
  } finally {
    others.stop()
    forget()
    target?.removeEventListener('pagehide', forget)
    setSigningOut(false)
  }
}

/**
 * The one sign-out every caller uses (the shell's control, the legacy
 * account menus, the test fixture): nothing the person was about to do
 * waits for the next person (the sign-in session and the kept intent are
 * cleared), a legacy page that never showed the shell is marked signed in
 * so the cleanups run, and a sign-out that ended on this device only is
 * noted for the sign-in page. A sign-out that ended ('confirmed' or
 * 'this-device') retires the page (`end`: lib/auth/accountMove.ts
 * `signedOut`), and the caller then asks for a full page load; an
 * 'unverified' one leaves the page as it was.
 */
export async function signOutEverywhere(
  signOut: () => Promise<void>,
  userId: string | null,
  storage: MarkerStorage | null = browserStorage(),
  run?: (after: SignOutAfter) => Promise<unknown>,
  end: () => void = signedOut
): Promise<SignOutOutcome> {
  if (!inFlight) {
    recordSignOutTurn(storage)
    signInSession.settle()
    clearIntent()
    forgetLostPasskey()
    clearBrowserReadingAtSignOut(storage)
    if (storage && hasAuthToken(storage)) markSignedIn(storage)
  }
  const outcome = await signOutHere(
    signOut,
    storage,
    { userId },
    run ?? cleanUpAfterPress
  )
  if (outcome === 'this-device') noteSignedOutThisDevice()
  if (outcome !== 'unverified') end()
  return outcome
}
