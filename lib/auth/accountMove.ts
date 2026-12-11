/**
 * One page load, one account: the check the Convex client applies to each
 * token it hands its connection (components/providers/AuthSessionProvider.tsx),
 * loaded with the first session.
 *
 * The page takes the first account whose token reaches its connection. A
 * refresh, or a new session of that account, passes. When a token for any
 * other account arrives (a sign-in here or in another tab), or when that
 * account's token leaves this browser's storage (a sign-out in another tab),
 * the page is retired, before its connection sends anything more:
 * 1. its connection pauses: the token fetch under way does not answer until
 *    step 3, and nothing is sent while it waits;
 * 2. the provider takes a fresh client that never takes a token, so the page
 *    shows its signed-out state and its hooks keep working;
 * 3. the earlier client closes, with its queue and its connection: nothing
 *    it held back is ever sent, as either account;
 * 4. the page asks for one full load, and asks again when it is next focused
 *    or shown if the reader stayed (the editor's "Leave page?"). The sign-in
 *    pages do not: a sign-in there leaves by a full load of its own
 *    (components/signin/SignInPage.tsx), and the reset page says what
 *    happened before its reader goes on.
 * A retired page never takes a token again. A page that never held an
 * account takes the first one. A token whose account does not read counts as
 * another account.
 */
import { flushSync } from 'react-dom'
import type {
  AuthConfig,
  GatedConvexClient,
} from '@/components/providers/AuthSessionProvider'

/** The part of the client this module keeps. */
type Gate = Pick<
  GatedConvexClient,
  | 'bound'
  | 'handed'
  | 'retired'
  | 'retiring'
  | 'config'
  | 'swap'
  | 'setAuth'
  | 'close'
  | 'url'
>

/** The subject a session token names (`<userId>|<sessionId>`), or null. */
function subject(token: string | null | undefined): string | null {
  try {
    const payload = token!.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')
    const { sub } = JSON.parse(atob(payload)) as { sub?: unknown }
    return typeof sub === 'string' && sub ? sub : null
  } catch {
    return null
  }
}

/** The account a session token names, or null (none, or unreadable). */
export function tokenAccount(token: string | null | undefined): string | null {
  return subject(token)?.split('|')[0] || null
}

/** What the tab keeps of its last reload: the move and when. */
const ACCOUNT_MOVE_KEY = 'quilltip:account-moved'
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

/** Asks for the load for `move`, and again on each later focus or show
 * (a load the reader refused). Not on the sign-in pages. */
function askReload(move: string) {
  if (window.location.pathname.startsWith('/signin')) return
  reloadOnce(move)
  const again = () => {
    if (document.visibilityState === 'visible') window.location.reload()
  }
  window.addEventListener('focus', again)
  document.addEventListener('visibilitychange', again)
}

/**
 * Retires the page (see above) and answers once the earlier client is
 * closed. `move` names the accounts, for the once-only reload.
 */
function retire(gate: Gate, move: string): Promise<null> {
  let closed!: (none: null) => void
  gate.retiring = new Promise<null>((done) => (closed = done))
  gate.retired = true
  // A fetch that answers only once the client is closed: the connection
  // pauses now, and a paused connection sends nothing.
  gate.setAuth(async () => null)
  const Client = gate.constructor as new (
    url: string,
    options?: unknown
  ) => GatedConvexClient
  // The same address keeps the auth library's storage keys; the options
  // are the client's own (none in the app).
  const fresh = new Client(gate.url, (gate as { options?: unknown }).options)
  fresh.retired = true
  fresh.bound = gate.bound
  // The session stored as it retires: a later sign-in on this page differs.
  fresh.handed = storedToken(gate)
  flushSync(() => gate.swap?.(fresh))
  void gate.close()
  closed(null)
  if (typeof window !== 'undefined') askReload(move)
  return gate.retiring
}

/** The auth library's key for this client's session token. */
const tokenKey = (gate: Pick<Gate, 'url'>) =>
  `__convexAuthJWT_${gate.url.replace(/[^a-zA-Z0-9]/g, '')}`

/** The session token this browser stores for `gate`, or '' (none). */
function storedToken(gate: Pick<Gate, 'url'>): string {
  try {
    return window.localStorage.getItem(tokenKey(gate)) ?? ''
  } catch {
    return ''
  }
}

/** The account of the session token this browser stores for `gate`. */
export const storedAccount = (gate: Pick<Gate, 'url'>) =>
  tokenAccount(storedToken(gate))

/**
 * A retired page's own client is given a session (a sign-in made on this
 * page, in a sheet, or in another tab): it takes none, and the page loads
 * again to start as that account. The sign-in pages load their target
 * themselves (components/signin/useGoBack.ts).
 */
function signedInSince(gate: Gate) {
  const now = storedAccount(gate)
  if (!now || now === tokenAccount(gate.handed)) return
  gate.handed = storedToken(gate)
  if (!window.location.pathname.startsWith('/signin')) window.location.reload()
}

const watched = new WeakSet<Gate>()

/**
 * From the first session on, a token another tab stores, or removes, is
 * checked at once, before this page's connection sends anything more. Only
 * this client's own key in this browser's lasting storage counts, and it is
 * read as stored now, not from the event.
 */
function watch(gate: Gate) {
  if (watched.has(gate) || typeof window === 'undefined') return
  watched.add(gate)
  window.addEventListener('storage', (event) => {
    const key = tokenKey(gate)
    if (event.storageArea !== window.localStorage) return
    if (event.key !== null && event.key !== key) return
    if (gate.retired || !gate.bound) return
    const stored = window.localStorage.getItem(key)
    const account = tokenAccount(stored)
    if (account !== gate.bound) void retire(gate, `${gate.bound}>${account}`)
    else if (subject(stored) !== subject(gate.handed) && gate.config)
      // A new session of the same account: taken at once.
      gate.setAuth(...gate.config)
  })
}

/** The connection's token fetch, checked: the provider's fetcher, then
 * the account rule. Keeps what the provider gave, to fetch again with. */
export async function checked(
  gate: Gate,
  config: AuthConfig,
  args: Parameters<AuthConfig[0]>[0]
): Promise<string | null | undefined> {
  if (gate.retired) {
    if (!gate.retiring && typeof window !== 'undefined') signedInSince(gate)
    return gate.retiring ?? null
  }
  gate.config = config
  watch(gate)
  const token = await config[0](args)
  if (gate.retired) return gate.retiring ?? null
  if (!token) return token
  const account = tokenAccount(token)
  if (!gate.bound) {
    if (!account) return null
    gate.bound = account
  } else if (account !== gate.bound)
    return retire(gate, `${gate.bound}>${account}`)
  gate.handed = token
  return token
}
