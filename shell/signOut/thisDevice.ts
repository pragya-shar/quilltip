/**
 * A sign-out the server did not answer in time ends on this device only
 * (shell/signOut/session.ts): the stored sign-in is erased under Convex
 * Auth's refresh lock, and again as the page goes. The next page says so
 * once (shell/signOut/note.ts). Also the static fallback for when the
 * sign-out's own code cannot load (`endOnThisDevice`).
 */

import { clearIntent } from '@/lib/auth/intent'
import { recordSignOutTurn } from '@/lib/auth/signOutTurn'
import { removeSessionKeyRaw } from '@/lib/auth/rawSessionRemove'
import { tokenSubject } from '@/lib/auth/tokenSubject'
import { forgetLostPasskey } from '@/lib/passkey/lostPasskey'
import { signInSession } from '@/lib/auth/session'
import { forgetAllRememberedWallets } from '@/lib/wallet/remembered-wallet'
import { hasAuthToken } from '../prePaint'
import { clearBrowserReadingAtSignOut } from './clearAtPress'
import { markSignedIn, type MarkerStorage } from './state'
import { noteSignedOutThisDevice, noteTipsLeft } from './note'
import { savedTipsHere, signedOutOfSavedTips } from './savedTipNote'
import { SIGN_OUT_SERVER_LIMIT_MS } from './serverLimit'
import { tellOtherTabs } from './tellOtherTabs'

export {
  NOTE_FRESH_MS,
  SIGNED_OUT_THIS_DEVICE,
  noteSignedOutThisDevice,
  takeSignedOutThisDevice,
} from './note'

export { SIGN_OUT_SERVER_LIMIT_MS } from './serverLimit'

/**
 * The Web Lock Convex Auth holds while it refreshes the session
 * (`@convex-dev/auth` 0.0.96, react/client.js: `browserMutex` on
 * `REFRESH_TOKEN_STORAGE_KEY`, not namespaced). It writes both stored
 * keys inside it, so an erase made while holding it cannot be undone by a
 * refresh already under way, in this tab or another.
 */
export const REFRESH_LOCK = '__convexAuthRefreshToken'

/** How long an erase waits for a refresh under way to end. Past it, the
 * erase goes ahead without the lock. */
export const REFRESH_LOCK_WAIT_MS = 2_000

/** Convex Auth's stored sign-in: the session token and the refresh token. */
const STORED_SESSION_PREFIXES = ['__convexAuthJWT', '__convexAuthRefreshToken']

function storedSessionKeys(storage: MarkerStorage): string[] {
  const keys: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key && STORED_SESSION_PREFIXES.some((prefix) => key.startsWith(prefix)))
      keys.push(key)
  }
  return keys
}

/**
 * The session stored now, as its `<userId>|<sessionId>` subject: what a
 * sign-out starts with, and the only session its erase may remove.
 */
export function storedSession(storage: MarkerStorage | null): string | null {
  try {
    for (const key of storedSessionKeys(storage!))
      if (key.startsWith('__convexAuthJWT'))
        return tokenSubject(storage!.getItem(key))
  } catch {
    // No storage: nothing is stored.
  }
  return null
}

/**
 * A device-only sign-out succeeds once both stored credentials are gone.
 * Given the session the sign-out started with, a newer session stored
 * since (a sign-in in another tab) is left as it is, and counts as done:
 * this sign-out's own session is no longer stored.
 */
export function eraseStoredSession(
  storage: MarkerStorage | null,
  startedWith?: string | null
): boolean {
  if (!storage) return false
  try {
    const now = storedSession(storage)
    if (startedWith !== undefined && now !== null && now !== startedWith)
      return true
    for (const key of storedSessionKeys(storage))
      removeSessionKeyRaw(storage, key)
    return storedSessionKeys(storage).length === 0
  } catch {
    return false
  }
}

type LockManager = {
  request: (
    name: string,
    options: { signal?: AbortSignal },
    run: () => Promise<boolean> | boolean
  ) => Promise<boolean>
}

function browserLocks(): LockManager | null {
  try {
    const locks = (globalThis.navigator as { locks?: LockManager } | undefined)
      ?.locks
    return locks ?? null
  } catch {
    return null
  }
}

/**
 * Erases the stored sign-in while holding Convex Auth's refresh lock, so a
 * refresh already under way ends first and one that starts after finds no
 * refresh token. Waits at most `waitMs` for the lock, then erases without
 * it. Without the Web Locks API it erases at once. True once both stored
 * credentials are gone.
 */
export async function eraseUnderRefreshLock(
  storage: MarkerStorage | null,
  waitMs = REFRESH_LOCK_WAIT_MS,
  locks: LockManager | null = browserLocks(),
  startedWith?: string | null,
  /** Called in the task of the erase, before another tab can act on it. Not
   * where the sign-in was gone already: a guest can be reading by now. */
  erased?: () => void
): Promise<boolean> {
  if (!storage) return false
  const erase = () => {
    const held = storedSession(storage)
    const done = eraseStoredSession(storage, startedWith)
    if (done && held && !storedSession(storage)) erased?.()
    return done
  }
  if (!locks) return erase()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), waitMs)
  try {
    return await locks.request(
      REFRESH_LOCK,
      { signal: controller.signal },
      erase
    )
  } catch {
    // Not granted in time, or the lock could not be asked for.
    return erase()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * After a sign-out that ended on this device, erases the stored sign-in
 * again as the page goes: a refresh that outlived the lock's wait may have
 * written it back. Only for a page that leaves by a full page load next,
 * as every device-only sign-out does.
 */
export function eraseAgainOnLeave(
  storage: MarkerStorage | null,
  target: EventTarget | null = typeof window === 'undefined' ? null : window,
  startedWith?: string | null
) {
  if (!storage || !target) return
  target.addEventListener(
    'pagehide',
    () => eraseStoredSession(storage, startedWith),
    {
      once: true,
    }
  )
}

export const UNVERIFIED_SIGN_OUT =
  'Sign-out could not be confirmed. You may still be signed in on this device. Try again.'

/** Where a sign-out that ended on this device only goes: the sign-in page,
 * which says so. With the way back, where the caller's own address after a
 * sign-out is that page with one; no other address is followed. */
export const signInPageOf = (signedOutTo: string) =>
  signedOutTo.startsWith('/signin?') ? signedOutTo : '/signin'

/** Whether `call` settles within `limitMs`, whatever its result. */
async function settlesWithin(call: () => Promise<unknown>, limitMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve()
        .then(call)
        .then(
          () => true,
          () => false
        ),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), limitMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Ends the sign-in when the sign-out's own code cannot load (offline, a
 * failed deploy). The server is still asked, with the `signOut` the
 * caller holds (Convex Auth's), for at most `limitMs`: a chunk can fail
 * while the server is reachable. Then the stored sign-in is erased under
 * the refresh lock and again as the page goes, every remembered wallet is
 * forgotten, and the sign-in page (`signInPageOf`) is reached with a full
 * page load, so no copy of the token stays in memory. It says "Signed out on
 * this device." when the server did not answer. The shell's signed-in marker
 * is set (and stays), so the next shell page runs the packages' cleanups
 * (shell/SignOutWatch.tsx). False, and nothing moves, when the erase could
 * not be confirmed.
 */
export function endOnThisDevice(
  signOut: (() => Promise<void>) | null,
  limitMs = SIGN_OUT_SERVER_LIMIT_MS,
  signedOutTo = '/signin'
): Promise<boolean> {
  // One at a time: a second press, or Try again, joins the first.
  if (!ending)
    ending = endOnce(signOut, limitMs, signedOutTo).finally(() => {
      ending = null
    })
  return ending
}

let ending: Promise<boolean> | null = null

async function endOnce(
  signOut: (() => Promise<void>) | null,
  limitMs: number,
  signedOutTo: string
): Promise<boolean> {
  let storage: MarkerStorage | null = null
  try {
    storage = window.localStorage
  } catch {
    storage = null
  }
  // Nothing the person was about to do waits for the next person, and a
  // legacy page that never showed the shell is marked signed in, so the
  // next shell page runs the cleanups.
  const startedWith = storedSession(storage)
  const tips = savedTipsHere(storage)
  recordSignOutTurn(storage)
  signInSession.settle()
  clearIntent()
  forgetLostPasskey()
  clearBrowserReadingAtSignOut(storage)
  if (storage && hasAuthToken(storage)) markSignedIn(storage)
  forgetAllRememberedWallets(storage)
  // As in `signOutOnce` (./session).
  const others = tellOtherTabs(() => storedSession(storage))
  const answered = signOut
    ? await settlesWithin(() => signOut().then(others.gone), limitMs)
    : false
  if (!storedSession(storage)) others.stop()
  const erased = await eraseUnderRefreshLock(
    storage,
    undefined,
    undefined,
    startedWith,
    others.gone
  )
  others.stop()
  forgetAllRememberedWallets(storage)
  if (!erased) return false
  eraseAgainOnLeave(storage, undefined, startedWith)
  signedOutOfSavedTips(storage, tips)
  if (!answered) {
    noteSignedOutThisDevice()
    noteTipsLeft(tips.map((tip) => tip.id))
  }
  // The page is retired before its load is asked for (the account check,
  // loaded already on a page that took a session). Retired v1/v2 tip entries
  // go here too, without adding them to this module's first-load imports.
  await import('./session').then(
    (m) => {
      m.clearLegacyTips(storage)
      m.signedOut()
    },
    () => {}
  )
  window.location.replace(signInPageOf(signedOutTo))
  return true
}
