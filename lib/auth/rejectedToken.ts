import { tokenKey } from '@/lib/payments/store'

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

/** How long a page stays signed out, with a token stored alone, before
 * that token goes: longer than another tab takes between storing its
 * session token and its refresh token. */
export const REJECTED_TOKEN_WAIT_MS = 1_000

/**
 * Removes this deployment's stored session token when no refresh token is
 * stored beside it. Called once the page has read signed out, which with a
 * token stored means the server rejected that token: the auth library
 * keeps a rejected token when it has no refresh token to replace it, and
 * every later load would start from it again (a sign-in here would load
 * the page afresh instead, lib/auth/accountMove.ts `enter`). A session
 * with its refresh token stays. Returns whether a token went.
 */
export function dropRejectedToken(storage?: Storage): boolean {
  try {
    const key = tokenKey()
    const store = storage ?? window.localStorage
    if (!key || store.getItem(key) === null || refreshStored(store))
      return false
    store.removeItem(key)
    return true
  } catch {
    // No storage: nothing stored.
    return false
  }
}
