/**
 * A sign-out the server did not answer in time ends on this device only
 * (shell/signOut/session.ts): the stored sign-in is erased under Convex
 * Auth's refresh lock, and again as the page goes. The next page says so
 * once (shell/signOut/note.ts). Also the static fallback for when the
 * sign-out's own code cannot load (`endOnThisDevice`).
 */

import { clearIntent } from '@/lib/auth/intent'
import { forgetLostPasskey } from '@/lib/passkey/lostPasskey'
import { signInSession } from '@/lib/auth/session'
import { forgetAllRememberedWallets } from '@/lib/wallet/remembered-wallet'
import { hasAuthToken } from '../prePaint'
import { markSignedIn, type MarkerStorage } from './state'
import { noteSignedOutThisDevice } from './note'

export {
  NOTE_FRESH_MS,
  SIGNED_OUT_THIS_DEVICE,
  noteSignedOutThisDevice,
  takeSignedOutThisDevice,
} from './note'

/** How long a sign-out waits for the server before it ends on this device. */
export const SIGN_OUT_SERVER_LIMIT_MS = 4_000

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

/** A device-only sign-out succeeds once both stored credentials are gone. */
export function eraseStoredSession(storage: MarkerStorage | null): boolean {
  if (!storage) return false
  try {
    for (const key of storedSessionKeys(storage)) storage.removeItem(key)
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
  locks: LockManager | null = browserLocks()
): Promise<boolean> {
  if (!storage) return false
  if (!locks) return eraseStoredSession(storage)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), waitMs)
  try {
    return await locks.request(
      REFRESH_LOCK,
      { signal: controller.signal },
      () => eraseStoredSession(storage)
    )
  } catch {
    // Not granted in time, or the lock could not be asked for.
    return eraseStoredSession(storage)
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
  target: EventTarget | null = typeof window === 'undefined' ? null : window
) {
  if (!storage || !target) return
  target.addEventListener('pagehide', () => eraseStoredSession(storage), {
    once: true,
  })
}

export const UNVERIFIED_SIGN_OUT =
  'Sign-out could not be confirmed on this device. Reconnect and try again.'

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
 * forgotten, and the sign-in page is reached with a full page load, so no
 * copy of the token stays in memory. It says "Signed out on this device."
 * when the server did not answer. The shell's signed-in marker is set
 * (and stays), so the next shell page runs the packages' cleanups
 * (shell/SignOutWatch.tsx). False, and nothing moves, when the erase could
 * not be confirmed.
 */
export function endOnThisDevice(
  signOut: (() => Promise<void>) | null,
  limitMs = SIGN_OUT_SERVER_LIMIT_MS
): Promise<boolean> {
  // One at a time: a second press, or Try again, joins the first.
  if (!ending)
    ending = endOnce(signOut, limitMs).finally(() => {
      ending = null
    })
  return ending
}

let ending: Promise<boolean> | null = null

async function endOnce(
  signOut: (() => Promise<void>) | null,
  limitMs: number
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
  signInSession.settle()
  clearIntent()
  forgetLostPasskey()
  if (storage && hasAuthToken(storage)) markSignedIn(storage)
  forgetAllRememberedWallets(storage)
  const answered = signOut ? await settlesWithin(signOut, limitMs) : false
  const erased = await eraseUnderRefreshLock(storage)
  forgetAllRememberedWallets(storage)
  if (!erased) return false
  eraseAgainOnLeave(storage)
  if (!answered) noteSignedOutThisDevice()
  window.location.replace('/signin')
  return true
}
