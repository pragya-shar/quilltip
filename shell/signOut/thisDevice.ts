/**
 * A sign-out the server did not answer in time ends on this device only
 * (shell/signOut/session.ts). The next page says so once: the note is kept
 * for this tab, read and removed by the page that shows it.
 */

import type { MarkerStorage } from './state'

const KEY = 'quilltip:signed-out-this-device'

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

export const UNVERIFIED_SIGN_OUT =
  'Sign-out could not be confirmed on this device. Reconnect and try again.'

/** The words the next page shows. */
export const SIGNED_OUT_THIS_DEVICE = 'Signed out on this device.'

function tabStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

/** Notes, for the next page in this tab, that sign-out ended here only. */
export function noteSignedOutThisDevice() {
  try {
    tabStorage()?.setItem(KEY, '1')
  } catch {
    // Storage refused: the sign-out still ended; only the words are lost.
  }
}

/** Whether the last sign-out ended here only; removes the note. */
export function takeSignedOutThisDevice(): boolean {
  const storage = tabStorage()
  try {
    const noted = storage?.getItem(KEY) === '1'
    storage?.removeItem(KEY)
    return noted
  } catch {
    return false
  }
}

/**
 * Ends the sign-in on this device without the server and without the
 * sign-out's own code: when that code cannot load (offline, a failed
 * deploy), a sign-out still ends here. The stored sign-in is erased, the
 * next page says "Signed out on this device.", and the sign-in page is
 * reached with a full page load, so no copy of the token stays in memory.
 * The shell's signed-in marker stays, so the next shell page runs the
 * packages' cleanups (shell/SignOutWatch.tsx).
 */
export function endOnThisDevice() {
  let storage: MarkerStorage | null = null
  try {
    storage = window.localStorage
  } catch {
    storage = null
  }
  if (!eraseStoredSession(storage)) return false
  noteSignedOutThisDevice()
  window.location.replace('/signin')
  return true
}
