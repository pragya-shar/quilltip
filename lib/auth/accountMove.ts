/**
 * A session token that names another account, with no sign-out between,
 * is one Convex Auth keeps from the page's Convex client: the client goes
 * on acting as the earlier account until its next token fetch. The page
 * reloads then, once, and starts with the new account
 * (components/providers/AuthSessionProvider.tsx). Only the account part
 * of the token's subject (`<userId>|<sessionId>`) counts: a refresh, or a
 * new session of the same account, acts as that account already.
 */

/** The account a session token names, or null (none, or unreadable). */
export function tokenAccount(token: string | null): string | null {
  try {
    const payload = token!.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')
    const account = (JSON.parse(atob(payload)) as { sub: string }).sub.split(
      '|'
    )[0]
    return account || null
  } catch {
    return null
  }
}

/** Whether the session moved from one account to another with no
 * sign-out between (a sign-out passes through null). */
export const movedAccount = (before: string | null, after: string | null) =>
  before !== null && after !== null && before !== after

/** What the tab keeps of its last reload: the move and when. */
export const ACCOUNT_MOVE_KEY = 'quilltip:account-moved'
/** A move seen again within this long after its reload reloads no more. */
export const ACCOUNT_MOVE_WINDOW_MS = 60_000

let reloading = false

/**
 * Reloads the page for one move (`<before>><after>`), once: never twice
 * on one page, and not again for the same move within the window after its
 * reload, so two tabs passing a session back and forth cannot keep each
 * other reloading. Returns whether it reloaded.
 */
export function reloadOnce(
  move: string,
  tab?: Pick<Storage, 'getItem' | 'setItem'> | null,
  reload: () => void = () => window.location.reload(),
  now = Date.now()
): boolean {
  if (reloading) return false
  try {
    const store = tab === undefined ? window.sessionStorage : tab
    const [seen, at] = (store?.getItem(ACCOUNT_MOVE_KEY) ?? '').split('@')
    if (seen === move && now - Number(at) < ACCOUNT_MOVE_WINDOW_MS) return false
    store?.setItem(ACCOUNT_MOVE_KEY, `${move}@${now}`)
  } catch {
    // No session storage: the page-wide guard still holds.
  }
  reloading = true
  reload()
  return true
}
