/**
 * What a Convex Auth session token names: its subject, `<userId>|<sessionId>`.
 * Read in the browser only to tell sessions and accounts apart; the server
 * verifies every token. A subject that is not exactly that pair names
 * nothing, as for the payments store (lib/payments/store.ts `tokenPair`).
 */

/** The token's `<userId>|<sessionId>` subject, or null. */
export function tokenSubject(token: string | null | undefined): string | null {
  try {
    const payload = token!.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')
    const { sub } = JSON.parse(atob(payload)) as { sub?: unknown }
    if (typeof sub !== 'string') return null
    const [userId, sessionId, ...rest] = sub.split('|')
    return userId && sessionId && rest.length === 0 ? sub : null
  } catch {
    return null
  }
}

/** The account a session token names, or null (none, or unreadable). */
export function tokenAccount(token: string | null | undefined): string | null {
  return tokenSubject(token)?.split('|')[0] ?? null
}
