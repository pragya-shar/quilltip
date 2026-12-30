import { tokenKey } from '@/lib/payments/store'
import { removeSessionKeyRaw } from './rawSessionRemove'

/** Convex Auth's key for this deployment's refresh token, or null with no
 * deployment URL (lib/payments/store.ts `tokenKey` has the session's). */
export function refreshKey(
  url: string | undefined = process.env.NEXT_PUBLIC_CONVEX_URL
): string | null {
  return url
    ? `__convexAuthRefreshToken_${url.replace(/[^a-zA-Z0-9]/g, '')}`
    : null
}

/** Whether this browser stores a refresh token for this deployment. */
export function refreshStored(storage?: Storage): boolean {
  try {
    const key = refreshKey()
    return !!key && !!(storage ?? window.localStorage).getItem(key)
  } catch {
    // No storage: none.
    return false
  }
}

/** How long a page stays signed out, with the same token stored alone,
 * before that token goes. */
export const REJECTED_TOKEN_WAIT_MS = 1_000

/** This deployment's stored session token while no refresh token is
 * stored beside it, or null. */
export function tokenAlone(storage?: Storage): string | null {
  try {
    const key = tokenKey()
    const store = storage ?? window.localStorage
    return key && !refreshStored(store) ? store.getItem(key) : null
  } catch {
    // No storage: nothing stored.
    return null
  }
}

/**
 * Removes this deployment's stored session token `seen`, read alone when
 * the page read signed out (`tokenAlone`), if it is still stored alone.
 * With a token stored, reading signed out means the server rejected it:
 * the auth library keeps a rejected token when it has no refresh token to
 * replace it, and every later load would start from it again (a sign-in
 * here would load the page afresh instead, lib/auth/accountMove.ts
 * `enter`). Another tab stores a session as two writes, the token and then
 * its refresh token: a token that arrived since `seen` was read, or that
 * has its refresh token by now, stays. Returns whether a token went.
 */
export function dropRejectedToken(seen: string, storage?: Storage): boolean {
  try {
    const key = tokenKey()
    const store = storage ?? window.localStorage
    if (!key || store.getItem(key) !== seen || refreshStored(store))
      return false
    removeSessionKeyRaw(store, key)
    return true
  } catch {
    // No storage: nothing stored.
    return false
  }
}
