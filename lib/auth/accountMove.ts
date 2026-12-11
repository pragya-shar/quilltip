/**
 * The account check the Convex client applies to each token it hands its
 * connection (lib/auth/gatedClient.ts), loaded with the first session. A
 * token that names another account, with no sign-out between, is never
 * handed over: the connection holds no session, and the page asks to load
 * again, once, to start with the new account. If the reader stays (the
 * editor's "Leave page?"), the page stays signed out here and asks again
 * when it is next focused or shown. Only the account part of the token's
 * subject (`<userId>|<sessionId>`) counts: a refresh, or a new session of
 * the same account, passes, and a new session reaches the connection at
 * once.
 */
import type { GatedConvexClient } from './gatedClient'

type Gate = Pick<GatedConvexClient, 'handed' | 'moved' | 'recheck'>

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

let askingAgain = false

/** Asks for the reload for `move`, and again on the next focus or show
 * while the page is still moved (a reload the reader refused). */
function askReload(move: string, gate: Gate) {
  reloadOnce(move)
  if (askingAgain || typeof window === 'undefined') return
  askingAgain = true
  const again = () => {
    if (gate.moved && document.visibilityState === 'visible')
      window.location.reload()
  }
  window.addEventListener('focus', again)
  document.addEventListener('visibilitychange', again)
}

/** The token to hand the connection: `token`, or null when it names
 * another account than the one the connection took last. */
export function admit(token: string, gate: Gate): string | null {
  if (gate.moved) return null
  const before = tokenAccount(gate.handed)
  const after = tokenAccount(token)
  if (movedAccount(before, after)) {
    gate.moved = true
    askReload(`${before}>${after}`, gate)
    return null
  }
  gate.handed = token
  return token
}

/** The session a token names (`<userId>|<sessionId>`), or null. */
function tokenSession(token: string | null): string | null {
  try {
    const payload = token!.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')
    return (JSON.parse(atob(payload)) as { sub: string }).sub || null
  } catch {
    return null
  }
}

/** The page saw the stored token change to another session than the
 * connection holds: the connection fetches again through `admit`, which
 * holds back another account and passes a new session of the same one. A
 * refresh keeps the session and is left to the client's own schedule. */
export function observe(token: string, gate: Gate) {
  if (gate.moved || gate.handed === null) return
  if (movedAccount(tokenAccount(gate.handed), tokenAccount(token)))
    gate.recheck(true)
  else if (tokenSession(gate.handed) !== tokenSession(token)) gate.recheck()
}
