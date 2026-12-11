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
/** The session token stored here, or null. */
export function storedSessionToken(
  storage: MarkerStorage | null
): string | null {
  try {
    const key = storage
      ? storedSessionKeys(storage).find((k) => k.startsWith('__convexAuthJWT'))
      : undefined
    return key ? storage!.getItem(key) : null
  } catch {
    return null
  }
}

/** The session a token names (its subject, `<user>|<session>`; a refresh
 * keeps it), or null when there is none or it cannot be read: an unreadable
 * token is erased as before. */
function sessionOf(token: string | null): string | null {
  try {
    const payload = token!.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')
    return (JSON.parse(atob(payload)) as { sub: string }).sub ?? null
  } catch {
    return null
  }
}

/** Whether the stored sign-in is a session other than `expected` (a
 * refresh of the same session is not another). */
const anotherSession = (storage: MarkerStorage, expected: string | null) => {
  const now = sessionOf(storedSessionToken(storage))
  return now !== null && now !== sessionOf(expected)
}

/**
 * Erases the stored sign-in. With `expected` (the session a sign-out was
 * started for), a session stored since, by a later sign-in here or in
 * another tab, is left alone: only that sign-out's session, or none, is
 * erased. True when none of that session is stored afterwards.
 */
export function eraseStoredSession(
  storage: MarkerStorage | null,
  expected?: string | null
): boolean {
  if (!storage) return false
  if (expected !== undefined && anotherSession(storage, expected)) return true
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
  locks: LockManager | null = browserLocks(),
  expected?: string | null
): Promise<boolean> {
  if (!storage) return false
  if (!locks) return eraseStoredSession(storage, expected)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), waitMs)
  try {
    return await locks.request(
      REFRESH_LOCK,
      { signal: controller.signal },
      () => eraseStoredSession(storage, expected)
    )
  } catch {
    // Not granted in time, or the lock could not be asked for.
    return eraseStoredSession(storage, expected)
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
  expected?: string | null
) {
  if (!storage || !target) return
  target.addEventListener(
    'pagehide',
    () => eraseStoredSession(storage, expected),
    { once: true }
  )
}

/**
 * Convex Auth's sign-out erases the stored sign-in when the server answers,
 * whatever is stored by then. While a sign-out that ran past its limit is
 * still waiting for that answer, its erase removes only `expected` (the
 * session it was started for): a session stored since, by a later sign-in
 * here or in another tab, stays. The library reads and writes `storage`
 * through the Storage methods, and its cross-tab sync compares the storage
 * object itself, so the guard sits on `removeItem` for this one object and
 * only until `settled` ends.
 */
export function guardLateErase(
  storage: MarkerStorage | null,
  expected: string | null,
  settled: Promise<unknown>
) {
  const proto = storage
    ? (Object.getPrototypeOf(storage) as Storage | null)
    : null
  if (!storage || !proto || typeof proto.removeItem !== 'function') return
  const original = proto.removeItem
  const guarded = function (this: Storage, key: string) {
    if (
      this === storage &&
      STORED_SESSION_PREFIXES.some((prefix) => key.startsWith(prefix))
    ) {
      if (anotherSession(storage, expected)) return
    }
    return original.call(this, key)
  }
  proto.removeItem = guarded
  void settled.finally(() => {
    if (proto.removeItem === guarded) proto.removeItem = original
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
