/**
 * The account check the Convex client applies to each token it hands its
 * connection (components/providers/AuthSessionProvider.tsx), loaded with the first session. A
 * token that names another account, with no sign-out between, is never
 * handed over: the connection holds no session, and the page asks to load
 * again, once, to start with the new account. If the reader stays (the
 * editor's "Leave page?"), the page stays signed out here and asks again
 * when it is next focused or shown. Only the account part of the token's
 * subject (`<userId>|<sessionId>`) counts: a refresh, or a new session of
 * the same account, passes, and a new session reaches the connection at
 * once.
 */
import type {
  AuthConfig,
  GatedConvexClient,
} from '@/components/providers/AuthSessionProvider'

type Gate = Pick<
  GatedConvexClient,
  'handed' | 'moved' | 'config' | 'setAuth' | 'clearAuth'
>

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

/** The connection's token fetch, checked: the provider's fetcher, then
 * `admit`. Keeps what the provider gave, to fetch again with. */
export async function checked(
  gate: Gate,
  config: AuthConfig,
  args: Parameters<AuthConfig[0]>[0]
): Promise<string | null | undefined> {
  gate.config = config
  const token = await config[0](args)
  return token && admit(token, gate)
}

/** The token to hand the connection: `token`, or null when it names
 * another account than the one the connection took last. */
export function admit(token: string, gate: Gate): string | null {
  watch(gate)
  if (gate.moved) return null
  const before = tokenAccount(gate.handed ?? null)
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
  if (gate.moved || gate.handed == null) return
  if (movedAccount(tokenAccount(gate.handed), tokenAccount(token)))
    recheck(gate, true)
  else if (tokenSession(gate.handed) !== tokenSession(token)) recheck(gate)
}

/** The connection's own clear, kept from the one `watch` puts in its
 * place. */
const clears = new WeakMap<Gate, () => void>()

/**
 * From the first session on, the client learns two things it is not told:
 * - a sign-out here: Convex's provider clears the connection's session
 *   when the auth library holds none (`ConvexProviderWithAuth`), so that
 *   clear also starts the next account afresh;
 * - a token stored by another tab: its `storage` event makes the
 *   connection check it at once, as the auth library takes it.
 */
function watch(gate: Gate) {
  if (clears.has(gate)) return
  const clear = gate.clearAuth.bind(gate)
  clears.set(gate, clear)
  gate.clearAuth = () => {
    gate.handed = null
    gate.moved = false
    clear()
  }
  if (typeof window === 'undefined') return
  window.addEventListener('storage', (event) => {
    const token = event.newValue
    if (token && event.key?.startsWith('__convexAuthJWT'))
      // After the auth library's own listener has taken it.
      setTimeout(() => observe(token, gate), 0)
  })
}

/**
 * Fetches the token again through the check, with what the provider last
 * gave. `drop`: the stored token names another account, so the
 * connection's session ends first. The fetch pauses the connection, and a
 * clear made while it is paused never reaches the server, which would go
 * on acting as the earlier account.
 */
export function recheck(gate: Gate, drop = false) {
  if (!gate.config) return
  if (drop) (clears.get(gate) ?? gate.clearAuth.bind(gate))()
  gate.setAuth(...gate.config)
}
