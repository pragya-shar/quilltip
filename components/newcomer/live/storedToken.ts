import { tokenKey } from '@/lib/payments/store'

/** How far this device's clock may run ahead of the server's. */
export const CLOCK_MARGIN_MS = 5 * 60_000

/**
 * The session token Convex Auth stores for this deployment (the one the
 * payments store reads its `<userId>|<sessionId>` pair from), while its
 * `sub` is such a pair and its `exp`, if any, has not passed. Null
 * otherwise. Kept here, not beside `tokenPair`, so nothing is added to
 * what every page loads first. A caller that sends it checks first that
 * it names the reader the request is for.
 */
export function sessionToken(
  storage?: Storage,
  now: number = Date.now()
): string | null {
  try {
    const key = tokenKey()
    if (!key) return null
    const token = (storage ?? window.localStorage).getItem(key) ?? ''
    const payload = token.split('.')[1]
    if (!payload) return null
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
    const { sub, exp } = JSON.parse(json) as { sub?: unknown; exp?: unknown }
    if (typeof sub !== 'string') return null
    const [userId, sessionId, ...rest] = sub.split('|')
    if (!userId || !sessionId || rest.length !== 0) return null
    // Judged on this device's clock, with a margin for a clock that runs
    // ahead: a token the server finds out of date is refused there, and
    // the request is asked again with the token read afresh.
    if (typeof exp === 'number' && exp * 1000 + CLOCK_MARGIN_MS <= now)
      return null
    return token
  } catch {
    // No storage or an unreadable token: none.
    return null
  }
}
