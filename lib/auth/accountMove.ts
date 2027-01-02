/**
 * One page load, one account. An account boundary is a page boundary: it is
 * made where a session starts (`enter`, every sign-in) and checked where a
 * token reaches the connection (`checked`, the Convex client of
 * components/providers/AuthSessionProvider.tsx), loaded with the first
 * session.
 *
 * The page takes the first account whose token reaches its connection. A
 * refresh, or a new session of that account, passes. A page signs in only
 * while it holds no account, is not retired, and this browser stores no
 * session; any other sign-in is one full load instead. Whenever this
 * browser's stored session names another account than the page's (a token
 * for it reaches the connection, another tab stores or removes one, a
 * sign-in here answers, the page is shown again), the page is retired before
 * its connection sends anything more:
 * 1. its connection ends: nothing more is sent, and a token fetch under
 *    way answers none to it. From then on the page stores no session of
 *    its account (lib/auth/retiredSessionWrites.ts): the auth library
 *    stores a refresh's answer whatever the connection does;
 * 2. the provider takes a fresh client that never takes a token, so the page
 *    shows its signed-out state and its hooks keep working;
 * 3. the earlier client closes, with its queue and its connection: nothing
 *    it held back is ever sent, as either account;
 * 4. the page asks for one full load, once. If the reader stays (the
 *    editor's "Leave page?"), the page says it is signed out and offers the
 *    load as a button. The sign-in pages do not ask: a sign-in there is a
 *    full load, and the reset page says what happened first.
 * A retired page never takes a token again. A token whose account does not
 * read, or a stored session that cannot be read, counts as another account.
 */
import { stopReadingHere, stopReadingWhen } from '@/hooks/read/clearReading'
import { hasAuthToken, readableStorage } from '@/shell/prePaint'
import { clearBrowserReadingAtSignOut } from '@/shell/signOut/clearAtPress'
import { markRetirement } from '@/shell/signOut/retirement'
import { isSigningOut, marked } from '@/shell/signOut/state'
import {
  browserSessionStorage,
  clearLegacyTipStorage,
  type LegacyTipStorage,
} from '@/lib/tip/legacyTipStorage'
import {
  FreshSignInRequired,
  SignInStorageUnavailable,
  SupersededSignIn,
  type SupersededReason,
} from './moved'
import { canSaveSignInStorage } from './storageProbe'
import {
  acquireAuthStorageLock,
  allocatePressTurn,
  canTurnOverwriteStored,
  compareTurns,
  endDroppedSession,
  formatSettledTurn,
  hasNewerSettledTurn,
  isExactRejectedAlone,
  isTurnStale,
  readSettledTurn,
  saveRedirectTurn,
  setLocalSignOutListener,
  SETTLED_TURN_KEY,
  takeParamsTurn,
  takeRedirectTurn,
  writeSettledTurn,
  type PressTurn,
  type SettledTurn,
} from './pressTurn'
import {
  clearWritePermit,
  installSessionStorageGuard,
  registerSessionObserver,
  sessionIdOfJwt,
  setWritePermit,
  writeSessionPairRaw,
  type WritePermit,
} from './sessionStorageGuard'
import { removeSessionKeyRaw } from './rawSessionRemove'
import { observeEnd, refreshMatching, sessionEnds } from './sessionEnd'
import { monitorToken, stopMonitoring, watchPages } from './sessionClock'
import { flushSync } from 'react-dom'
import type {
  AuthConfig,
  GatedConvexClient,
} from '@/components/providers/AuthSessionProvider'
import { refuseSessionWrites } from './retiredSessionWrites'
import { leaveWhenQuiet, wouldWarn } from './leaveWhenQuiet'
import { deferReload } from './reloadHold'
import {
  clearIntent,
  readIntentKind,
  restoreUnsignedIntent,
  snapshotUnsignedIntent,
} from './intentStore'
import { tokenAccount, tokenSubject } from './tokenSubject'

export { tokenAccount } from './tokenSubject'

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
  | 'storage'
  | 'signInAccount'
  | 'signInActionDepth'
  | 'settleSignInQueue'
  | 'serverSignedOut'
>

type EnterFlight = {
  active: number
  overlapped: boolean
  done: Promise<void>
  resolve: () => void
  onResetRetired: (() => void) | null
}
const enterFlights = new WeakMap<Gate, EnterFlight>()

/** Maximum time an ended-session refresh or cross-tab sign-out waits while an
 * `auth:signIn` reset action is open on this client's WebSocket. */
export const SIGN_IN_ENDED_HOLD_MS = 5_000

/** Session returned by this page's most recent `reset-verification` call so
 * `usePasswordReset` can end ONLY that session over plain HTTP and verify its
 * removal under the refresh lock even after `retire(gate)` closes the socket. */
let lastResetSession: {
  readonly url: string
  readonly jwt: string
  readonly subject: string
} | null = null

export function takeResetSession(): {
  readonly url: string
  readonly jwt: string
  readonly subject: string
} | null {
  const taken = lastResetSession
  lastResetSession = null
  return taken
}

/** Whether this page's most recent reset changed the password of an account
 * without signing anybody in (`enter`). */
let resetStoredNothing = false

export const resetLeftSignedOut = () => resetStoredNothing

/** A sign-in return augmented with the authoritative account id from that
 * `auth:signIn` server answer when known and non-overlapping. */
export type SignedInResult<T> = T & { signedInAccount?: string }

/** What the tab keeps of its last reload: the move and when. */
const ACCOUNT_MOVE_KEY = 'quilltip:account-moved'
/** A move seen again within this long after its reload reloads no more. */
export const ACCOUNT_MOVE_WINDOW_MS = 60_000

const currentPath = () =>
  typeof window === 'undefined' ? '' : window.location.pathname

let reloading = false
/** True while `retire` deferred its reload for an active editor typing hold. */
let holdingDeferred = false
/** Path on which a reload was started during this page load, or null. A
 * reload refused on another route (such as an editor `beforeunload` prompt)
 * only counts on that route, never blocking `/signin` or another route later. */
let reloadingPath: string | null = null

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
  holdingDeferred = false
  reloadingPath = currentPath()
  reload()
  return true
}

/** The sign-in page or one below it: the whole first segment, so a writer
 * handle such as `signin_bob` is not read as the sign-in page. */
export const isSignInPath = (pathname: string) =>
  pathname === '/signin' || pathname.startsWith('/signin/')

const onSignInPage = () => isSignInPath(window.location.pathname)

/** Clears retired v1/v2 tip entries for every account in this browser. */
function clearLegacyTips(
  storage: LegacyTipStorage | null = readableStorage()
): void {
  clearLegacyTipStorage(storage, browserSessionStorage())
}

/**
 * Retires the page (see above) and answers once the earlier client is
 * closed. `move` names the accounts, for the once-only reload; `load`
 * false asks for none (the caller loads the page itself).
 */
function retire(
  gate: Gate,
  move: string,
  load = true,
  anotherAccount = false
): Promise<null> {
  let closed!: (none: null) => void
  gate.retiring = new Promise<null>((done) => (closed = done))
  gate.retired = true
  const retiringFlight = enterFlights.get(gate)
  if (retiringFlight?.onResetRetired) {
    const rejectReset = retiringFlight.onResetRetired
    retiringFlight.onResetRetired = null
    rejectReset()
  }
  if (page === gate) {
    sessionEnds.clearAwaiting(tokenSubject(gate.handed))
    stopMonitoring()
    if (tabSettled?.kind === 'in') tabSettled = null
  }
  if (gate.bound) stopReadingHere()
  else if (page === gate) stopReadingWhen(null)
  refuseOwnSession(gate)
  clearLegacyTips()
  // The connection ends now, before anything else of the page can act on
  // the change: an ended connection sends nothing, and its auth stops, so
  // no token fetch under way can resume it. Disarm only this retired client's
  // `beforeunload` check without clearing `inflightRequests` (so callers
  // waiting on an open request behave as before) and without touching any
  // other `beforeunload` listener (such as an unsaved draft's). The client
  // itself closes once the provider holds the new one (its hooks still read
  // it until then).
  const sync = (
    gate as unknown as {
      sync: {
        close(): Promise<void>
        requestManager?: { hasIncompleteRequests?: () => boolean }
      }
    }
  ).sync
  if (sync.requestManager)
    sync.requestManager.hasIncompleteRequests = () => false
  void sync.close()
  const Client = gate.constructor as new (
    url: string,
    options?: unknown
  ) => GatedConvexClient
  // The same address keeps the auth library's storage keys; the options
  // are the client's own (none in the app).
  const fresh = new Client(gate.url, (gate as { options?: unknown }).options)
  fresh.retired = true
  fresh.bound = gate.bound
  // On /signin, reload its own address (keeping returnTo) as soon as the
  // page turns out to be signed out; keep /signin/reset (never reload over
  // its confirmation) and /signin with another account stored as before.
  const skipLoad =
    typeof window !== 'undefined' &&
    onSignInPage() &&
    (window.location.pathname !== '/signin' || storedToken(gate) !== '')
  const wantsLoad = load && typeof window !== 'undefined' && !skipLoad
  // Ask any active draft editor before swapping clients so it can flush words
  // synchronously on an account switch or hold briefly while active typing
  // finishes on a sign-out (never delaying closing the old connection,
  // stopping sync, or reloading onto another account).
  const deferred =
    wantsLoad && deferReload(() => reloadOnce(move), { anotherAccount })
  if (deferred) holdingDeferred = true
  flushSync(() => gate.swap?.(fresh))
  void gate.close()
  closed(null)
  if (wantsLoad && !deferred) reloadOnce(move)
  return gate.retiring
}

/**
 * Reloads /signin once when a client-side navigation lands there on a
 * retired or previously bound client whose stored session is gone
 * (components/signin/SignInPage.tsx). Skips if a reload was already started
 * on this route during this page load so no double reload fires, while a
 * reload refused on another route does not block /signin from reloading.
 */
export function reloadFreshSignIn(): boolean {
  const path = currentPath()
  if (reloadingPath === path) return false
  const previous = reloadingPath
  reloading = true
  reloadingPath = path
  // Wait briefly if a page-level beforeunload guard (such as Convex Auth's
  // in-flight token refresh) is still active so reloading /signin never
  // triggers a spurious "Leave page?" dialog.
  if (typeof window !== 'undefined' && wouldWarn(window)) {
    void leaveWhenQuiet(() => {
      try {
        window.location.reload()
      } catch {
        reloadingPath = previous
      }
    })
    return true
  }
  try {
    window.location.reload()
  } catch {
    reloadingPath = previous
    return false
  }
  return true
}

let refusing = false

/**
 * From its retirement on, the page stores no session of its account, and
 * none at all if it held none. Its own session, when stored still, is
 * removed: only its own sign-out retires a page whose session is stored,
 * and a refresh that outlived that sign-out's wait for the refresh lock
 * may have stored it again. Any other session stored stays.
 */
function refuseOwnSession(gate: Gate) {
  if (refusing || typeof Storage !== 'function') return
  refusing = true
  const own = tokenSubject(gate.handed)
  refuseSessionWrites(Storage.prototype, gate.bound, own?.split('|')[1])
  try {
    if (own && storedSubject(gate) === own) {
      removeSessionKeyRaw(window.localStorage, tokenKey(gate))
      removeSessionKeyRaw(window.localStorage, refreshKey(gate))
    }
  } catch {
    // No storage: nothing of this page's is stored.
  }
}

/** The auth library's key for this client's session token. */
const tokenKey = (gate: Pick<Gate, 'url'>) =>
  `__convexAuthJWT_${gate.url.replace(/[^a-zA-Z0-9]/g, '')}`

/** The auth library's key for this client's refresh token. */
const refreshKey = (gate: Pick<Gate, 'url'>) =>
  `__convexAuthRefreshToken_${gate.url.replace(/[^a-zA-Z0-9]/g, '')}`

/** The session token this browser stores for `gate`: '' when there is
 * none, undefined when storage cannot be read. */
function storedToken(gate: Pick<Gate, 'url'>): string | undefined {
  try {
    return window.localStorage.getItem(tokenKey(gate)) ?? ''
  } catch {
    return undefined
  }
}

/** The refresh token this browser stores for `gate`: '' when absent,
 * undefined when storage cannot be read. */
function storedRefresh(gate: Pick<Gate, 'url'>): string | undefined {
  try {
    return window.localStorage.getItem(refreshKey(gate)) ?? ''
  } catch {
    return undefined
  }
}

/** The account of the session token this browser stores for `gate`. */
export const storedAccount = (gate: Pick<Gate, 'url'>) =>
  tokenAccount(storedToken(gate))

/** The `<account>|<id>` subject of that stored token, or null (none, or
 * unreadable). */
export const storedSubject = (gate: Pick<Gate, 'url'>) =>
  tokenSubject(storedToken(gate))

function watchReadingEnd(gate: Gate) {
  stopReadingWhen(() => {
    if (gate.retired) return Boolean(gate.bound)
    if (!gate.bound) return false
    const stored = storedToken(gate)
    if (stored === undefined || stored === gate.handed) return false
    return tokenAccount(stored) !== gate.bound
  })
}

/**
 * The one decision for every observer (another tab's write, a sign-in here
 * that answered, the page shown again): a page holding an account is
 * retired when the stored session names another, or none, or cannot be
 * read; a new session of the same account is taken at once. True when the
 * page is retired.
 */
export function reconcile(gate: Gate, fromWatcher = false): boolean {
  if (gate.retired) {
    // Only browser watchers (never `enter()`) act on a retired page whose
    // reload was deferred for typing: if another account signs in meanwhile,
    // abort the hold, store the writer's words, and reload at once.
    if (fromWatcher && holdingDeferred && gate.bound && !reloading) {
      const stored = storedToken(gate)
      const account = stored === undefined ? undefined : tokenAccount(stored)
      const skipLoad =
        typeof window !== 'undefined' &&
        onSignInPage() &&
        (window.location.pathname !== '/signin' || stored !== '')
      if (account && account !== gate.bound && !skipLoad) {
        holdingDeferred = false
        deferReload(() => {}, { anotherAccount: true })
        reloadOnce(`${gate.bound}>${account}`)
      }
    }
    return true
  }
  if (!gate.bound) return false
  const stored = storedToken(gate)
  const account = stored === undefined ? undefined : tokenAccount(stored)
  if (account !== gate.bound) {
    void retire(gate, `${gate.bound}>${account}`, true, Boolean(account))
    return true
  }
  if (tokenSubject(stored) !== tokenSubject(gate.handed) && gate.config) {
    gateBoundTurn.set(gate, readSettledTurn(readableStorage()))
    if (
      tabSettled?.kind === 'in' &&
      sessionIdOfJwt(stored) !== tabSettled.sessionId
    )
      tabSettled = null
    if (page === gate) watchReadingEnd(gate)
    gate.setAuth(...gate.config)
  }
  return false
}

const watched = new WeakSet<Gate>()
/** Settled turn recorded when a gate first bound or adopted a session. */
const gateBoundTurn = new WeakMap<Gate, SettledTurn | null>()
/** Session id most recently stored by this page itself (e.g. passkey confirm or reset). */
const gateStoredSession = new WeakMap<Gate, string | null>()
/** Session id currently being force-refreshed on `gate` (or null). */
const gateRefreshingSession = new WeakMap<Gate, string | null>()
const wrappedFetchers = new WeakSet<AuthConfig[0]>()

function wrapTokenFetcher(
  gate: Gate,
  fetchToken: AuthConfig[0]
): AuthConfig[0] {
  if (wrappedFetchers.has(fetchToken)) return fetchToken
  const wrapped: AuthConfig[0] = async (args) => {
    if (!args.forceRefreshToken) return fetchToken(args)
    const previous = gateRefreshingSession.get(gate) ?? null
    const starting =
      sessionIdOfJwt(gate.handed) ?? sessionIdOfJwt(storedToken(gate))
    gateRefreshingSession.set(gate, starting)
    try {
      return await fetchToken(args)
    } finally {
      if (gateRefreshingSession.get(gate) === starting)
        gateRefreshingSession.set(gate, previous)
    }
  }
  wrappedFetchers.add(wrapped)
  return wrapped
}
/** The client of this page that took a session, once one did. */
let page: Gate | undefined

/** Cross-process restore works at most this long after this tab's own write. */
export const LAGGED_RESTORE_WINDOW_MS = 2_000

type TabSettled =
  | {
      readonly kind: 'in'
      readonly turn: SettledTurn
      readonly settledAt: number
      readonly jwtKey: string
      readonly refreshKey: string
      jwt: string
      refreshToken: string
      readonly sessionId: string
    }
  | {
      readonly kind: 'out'
      readonly turn: SettledTurn
      readonly settledAt: number
      readonly jwtKey: string
      readonly refreshKey: string
    }

/** The winning turn this tab itself settled (used solely for a single bounded
 * cross-process restore-under-lock within LAGGED_RESTORE_WINDOW_MS when an
 * older lagged 76 tab overwrites it with a strictly lower settled turn). */
let tabSettled: TabSettled | null = null

setLocalSignOutListener((turn) => {
  if (!page) return
  tabSettled = {
    kind: 'out',
    turn,
    settledAt: Date.now(),
    jwtKey: tokenKey(page),
    refreshKey: refreshKey(page),
  }
})

async function restoreSettledUnderLock(
  gate: Gate,
  snapshot: TabSettled,
  offendingJwt: string,
  offendingSession: string
): Promise<void> {
  const release = await acquireAuthStorageLock()
  let restored = false
  try {
    if (tabSettled !== null) return
    if (Date.now() - snapshot.settledAt > LAGGED_RESTORE_WINDOW_MS) return
    const liveStore = readableStorage()
    if (!liveStore) return
    const liveSettled = readSettledTurn(liveStore)
    if (liveSettled === null || compareTurns(liveSettled, snapshot.turn) >= 0)
      return
    const liveJwt = liveStore.getItem(snapshot.jwtKey)
    if (!liveJwt || sessionIdOfJwt(liveJwt) !== offendingSession) return
    try {
      liveStore.setItem(SETTLED_TURN_KEY, formatSettledTurn(snapshot.turn))
      if (snapshot.kind === 'in') {
        writeSessionPairRaw(
          liveStore,
          snapshot.jwtKey,
          snapshot.refreshKey,
          snapshot.jwt,
          snapshot.refreshToken
        )
      } else {
        removeSessionKeyRaw(liveStore, snapshot.jwtKey)
        removeSessionKeyRaw(liveStore, snapshot.refreshKey)
      }
      restored = true
    } catch {
      return
    }
  } finally {
    release()
  }
  if (restored) void endDroppedSession(gate.url, offendingJwt)
}

/**
 * Defends a winning settled turn of THIS tab against an older 76 tab in
 * another renderer process whose localStorage view lagged past the Web Lock.
 * Runs before `@convex-dev/auth`'s storage listener; restores at most once,
 * only within LAGGED_RESTORE_WINDOW_MS of this tab's own write, and ONLY when
 * storage holds a strictly older settled turn (`liveSettled < snapshot.turn`).
 * Any sign-in from a page of 75 (which leaves `SETTLED_TURN_KEY` unchanged or
 * absent), any newer turn, or any event past the window drops the snapshot.
 */
function maybeRestoreLaggedOverwrite(gate: Gate, event: StorageEvent): boolean {
  const snapshot = tabSettled
  if (!snapshot) return false
  if (Date.now() - snapshot.settledAt > LAGGED_RESTORE_WINDOW_MS) {
    tabSettled = null
    return false
  }
  if (snapshot.kind === 'in' && gate.retired) {
    tabSettled = null
    return false
  }
  if (event.key === null) {
    tabSettled = null
    return false
  }
  if (event.key !== snapshot.jwtKey) return false

  const liveStore = readableStorage()
  if (!liveStore) return false
  const liveJwt = liveStore.getItem(snapshot.jwtKey)
  const liveSettled = readSettledTurn(liveStore)
  if (liveSettled === null || compareTurns(liveSettled, snapshot.turn) >= 0) {
    tabSettled = null
    return false
  }
  if (liveJwt === null) return false

  const offendingSession = sessionIdOfJwt(liveJwt)
  if (!offendingSession) return false
  if (snapshot.kind === 'in' && offendingSession === snapshot.sessionId)
    return false

  // Once only: drop the snapshot immediately so no second restore can run.
  tabSettled = null
  event.stopImmediatePropagation()
  void restoreSettledUnderLock(gate, snapshot, liveJwt, offendingSession)
  return true
}

/**
 * A sign-out that ended (shell/signOut/session.ts, and its fallback in
 * shell/signOut/thisDevice.ts): the page is retired before the sign-out
 * asks for its full load, which is the one load. A load the person
 * refuses leaves a page that reads signed out and sends nothing as the
 * account: its connection, and the account's auth on it, are gone.
 */
export function signedOut(): void {
  if (page && !page.retired) void retire(page, 'signed-out', false)
}

/**
 * From the first session on, the page reconciles when another tab writes
 * this client's own key in this browser's lasting storage (read as stored
 * now, not from the event), and when the page is shown again (restored from
 * the back-forward cache, or made visible).
 */
function watch(gate: Gate) {
  if (watched.has(gate) || typeof window === 'undefined') return
  watched.add(gate)
  installSessionStorageGuard()
  let closed = false
  const removeObserver = registerSessionObserver(tokenKey(gate), {
    boundAccount: () => gate.bound,
    boundTurn: () => gateBoundTurn.get(gate) ?? null,
    ownsSession: (sessionId: string) => {
      // A retired page may still undo what it stored itself (a password reset
      // on a page that held another account signs out all the same).
      if (gate.retired) return sessionId === gateStoredSession.get(gate)
      const refreshing = gateRefreshingSession.get(gate)
      if (refreshing !== undefined && refreshing !== null)
        return sessionId === refreshing
      return (
        sessionId === sessionIdOfJwt(gate.handed) ||
        sessionId === gateStoredSession.get(gate)
      )
    },
    isRetired: () => Boolean(gate.retired),
    onDisplaced: () => {
      if (!gate.retired && !closed) reconcile(gate, true)
    },
    onNewerSameAccountSession: () => {
      if (!gate.retired && !closed) reconcile(gate, true)
    },
    onOwnRenewal: ({ jwt, refreshToken, sessionId }) => {
      if (tabSettled?.kind === 'in' && tabSettled.sessionId === sessionId) {
        if (jwt) tabSettled.jwt = jwt
        if (refreshToken) tabSettled.refreshToken = refreshToken
      }
    },
  })
  const originalClose = gate.close.bind(gate)
  gate.close = () => {
    closed = true
    if (!gate.retired) {
      removeObserver()
      if (page === gate) stopReadingWhen(null)
    }
    return originalClose()
  }
  const subject = () => (gate.retired ? null : tokenSubject(gate.handed))
  if ('watchQuery' in gate) watchPages(gate as GatedConvexClient, subject)
  if ('mutation' in gate && 'action' in gate) {
    const client = gate as GatedConvexClient
    client.mutation = observeEnd(subject, client.mutation.bind(client))
    client.action = observeEnd(subject, client.action.bind(client))
  }
  page = gate
  // Every reading save asks this before writing so a suspended tab that wakes
  // with its timer or pagehide before `storage`/`visibilitychange` still stops
  // in memory without touching storage. Unreadable storage (`undefined`) is no
  // answer, never "over".
  watchReadingEnd(gate)
  // Through the client's own listener, the page's first (components/
  // providers/AuthSessionProvider.tsx): before the auth library's, or the
  // app's, can act on the change and send.
  gate.storage = (event) => {
    if (event.storageArea !== window.localStorage) return
    if (maybeRestoreLaggedOverwrite(gate, event)) return
    if (event.key === null || event.key === tokenKey(gate))
      reconcile(gate, true)
  }
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) reconcile(gate, true)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') reconcile(gate, true)
  })
}

/**
 * The token to go on with: `held`, what the auth library holds, unless this
 * browser stores a newer session of the page's own account. The library
 * reads another tab's write after this page does (`watch`), so until then
 * what it holds is of a session that may have ended. A stored session of
 * another account is never taken here: `reconcile` retires the page for it.
 */
function ownNewest(gate: Gate, held: string): string {
  const stored = storedToken(gate)
  return stored &&
    gate.bound &&
    tokenAccount(stored) === gate.bound &&
    tokenAccount(held) === gate.bound &&
    tokenSubject(stored) !== tokenSubject(held)
    ? stored
    : held
}

/** Cross-tab reading sign-out counter written by `clearReadingPlaces`
 * (`hooks/read/clearReading.ts`: `'sign-out'` / `'continue'`, never `'history'`). */
const READING_SIGN_OUT_KEY = 'quilltip:reading-sign-out:v1'

function readingSignOutCount(storage: Pick<Storage, 'getItem'> | null): number {
  try {
    const n = Number(storage?.getItem(READING_SIGN_OUT_KEY))
    return Number.isSafeInteger(n) && n >= 0 ? n : 0
  } catch {
    return 0
  }
}

function hasNewerSignOutTurn(
  gate: Gate,
  storage: Pick<Storage, 'getItem'> | null
): boolean {
  const settled = readSettledTurn(storage)
  if (settled?.kind !== 'out') return false
  const boundTurn = gateBoundTurn.get(gate) ?? null
  return boundTurn === null || compareTurns(settled, boundTurn) > 0
}

/** The connection's token fetch, checked: the provider's fetcher, then
 * the account rule. Keeps what the provider gave, to fetch again with. */
export async function checked(
  gate: Gate,
  config: AuthConfig,
  args: Parameters<AuthConfig[0]>[0]
): Promise<string | null | undefined> {
  return checkedWithHold(gate, config, args, false)
}

async function checkedWithHold(
  gate: Gate,
  config: AuthConfig,
  args: Parameters<AuthConfig[0]>[0],
  fromEnded: boolean
): Promise<string | null | undefined> {
  if (gate.retired) return gate.retiring ?? null
  const wrappedFetch = wrapTokenFetcher(gate, config[0])
  const nextConfig: AuthConfig =
    wrappedFetch === config[0] ? config : [wrappedFetch, config[1], config[2]]
  gate.config = nextConfig
  watch(gate)
  // While an unbound tab has an `auth:signIn` action in flight on this
  // socket, never hand another tab's token to it: on a disconnected-socket
  // reconnect, Convex sends `Authenticate` ahead of the queued
  // `Action(auth:signIn)`, which would run our sign-in under the other
  // account's session and end it.
  if (!gate.bound && (gate.signInActionDepth ?? 0) > 0) return null
  const boundBefore = gate.bound
  const ownSubjectBefore = tokenSubject(gate.handed)
  const storedBefore = storedSubject(gate)
  const signOutBefore = readingSignOutCount(readableStorage())
  const held = await nextConfig[0](args)
  if (gate.retired) return gate.retiring ?? null
  if (!gate.bound && (gate.signInActionDepth ?? 0) > 0) return null
  if (!held) {
    // Only mark `'retired'` once the server actually ended the session and
    // cleared stored auth. Network errors and non-retirement nulls leave
    // `quilltip:shell:signed-in` untouched.
    if (fromEnded && storedToken(gate) === '') {
      markRetirement(window.localStorage)
      clearBrowserReadingAtSignOut(window.localStorage)
      clearLegacyTips(window.localStorage)
    } else if (
      !fromEnded &&
      args.forceRefreshToken &&
      Boolean(boundBefore) &&
      ownSubjectBefore !== null &&
      storedBefore === ownSubjectBefore &&
      storedToken(gate) === '' &&
      !isSigningOut() &&
      !hasNewerSignOutTurn(gate, readableStorage()) &&
      readingSignOutCount(readableStorage()) === signOutBefore
    ) {
      // A bound session genuinely ended on the server and cleared by this
      // normal refresh (not a transient network error, not a guest, not
      // replaced by another account/session, and not already signed out or
      // cleared by another tab while this refresh was in flight).
      clearBrowserReadingAtSignOut(window.localStorage)
    }
    // If the auth library's in-memory token became null (for example an older
    // session's refresh returned `{ tokens: null }` while our removeItem guard
    // preserved a newer session of the same account in storage), adopt that
    // newer stored session directly rather than looping `reconcile -> setAuth`.
    const stored = storedToken(gate)
    if (
      gate.bound &&
      stored &&
      tokenAccount(stored) === gate.bound &&
      tokenSubject(stored) !== tokenSubject(gate.handed)
    ) {
      gateBoundTurn.set(gate, readSettledTurn(readableStorage()))
      if (
        tabSettled?.kind === 'in' &&
        sessionIdOfJwt(stored) !== tabSettled.sessionId
      )
        tabSettled = null
      gate.handed = stored
      if (page === gate && !gate.retired) watchReadingEnd(gate)
      return stored
    }
    // A bound page whose fetcher now returns nothing: reconcile only acts if
    // the stored session is actually gone or belongs to another account, so
    // a dropped network, slow refresh, or rejected token still in storage
    // reloads nothing.
    if (gate.bound && reconcile(gate)) return gate.retiring ?? null
    return held
  }
  const token = ownNewest(gate, held)
  const account = tokenAccount(token)
  if (!gate.bound) {
    if (!account) return null
    gate.bound = account
    gateBoundTurn.set(gate, readSettledTurn(readableStorage()))
  } else if (account !== gate.bound)
    return retire(gate, `${gate.bound}>${account}`, true, Boolean(account))
  if (
    token === held &&
    token !== gate.handed &&
    (args.forceRefreshToken ||
      (!gate.handed && 'keepsToken' in gate && gate.keepsToken))
  ) {
    // Keep private views masked until the open connection's server handshake
    // accepts the refreshed token (no window between forgetDeadline and setAuth).
    const nextPair = tokenSubject(token)
    if (fromEnded && nextPair) sessionEnds.awaitingServer(nextPair, token)
    monitorToken(token)
  }
  const changed = token !== gate.handed
  gate.handed = token
  if (changed && page === gate && !gate.retired) watchReadingEnd(gate)
  // If Convex's tryToReauthenticate stopped the socket before throwing on an
  // offline refresh, setConfig's resumeSocket() is a no-op on a 'stopped'
  // socket. Call tryRestart() in the next task (after setConfig has called
  // authenticate(token)); it is a strict no-op unless the socket is 'stopped'.
  if (
    !args.forceRefreshToken &&
    sessionEnds.isAwaiting(tokenSubject(token), token)
  ) {
    setTimeout(() => {
      if (gate.retired) return
      const ws = (
        gate as unknown as {
          sync?: { webSocketManager?: { tryRestart?(): void } }
        }
      ).sync?.webSocketManager
      ws?.tryRestart?.()
    }, 0)
  }
  return token
}

/** A sign-in that this page does not go on with: it loads afresh. */
export class AccountMoved extends Error {
  constructor() {
    super('moved')
    this.name = 'AccountMoved'
  }
}

/** One full load: a sign-in page's target (same site only) when a readable
 * account session is stored in this browser, or this address (keeping
 * returnTo on /signin when signed out or storage holds no readable token). */
function loadAfresh(stored?: string) {
  const { pathname, search, href, origin } = window.location
  let to = href
  if (isSignInPath(pathname) && tokenAccount(stored) !== null) {
    try {
      const url = new URL(
        new URLSearchParams(search).get('returnTo') || '/',
        origin
      )
      to = url.origin === origin ? url.href : '/'
    } catch {
      to = '/'
    }
  }
  if (to === href) window.location.reload()
  else window.location.assign(to)
}

/**
 * Every sign-in that starts a session (hooks/auth/useSignIn.ts). Asking for
 * a code (`flow: 'reset'`) starts none and goes straight through. Otherwise
 * a page that holds an account, is retired, or sees a session stored in
 * this browser signs nothing in: it loads afresh, and this rejects with
 * `AccountMoved`. Three skip that check: the reset's verification (its base
 * order signs out after), a passkey registration whose passkey the device
 * has made already (the server refuses a registration from a signed-in
 * caller with `ALREADY_SIGNED_IN` and makes no account; the passkey screens
 * refuse it before the system sheet while this browser holds a session in
 * `lib/passkey/signedInHere.ts`, so the server's refusal comes only for a
 * session that arrived during the prompt), and a passkey confirmation on an
 * unretired non-sign-in page whose browser still stores that same account.
 * When the sign-in answers, the page reconciles before anything goes on: on
 * the same account its connection takes the new session in place; on another
 * account or an unreadable or missing token it is retired, and this rejects
 * with `AccountMoved`, so no caller goes on with it.
 */
type TokensAnswer = {
  tokens?: { token?: unknown; refreshToken?: unknown } | null
  redirect?: unknown
}

type SettleOutcome =
  | {
      kind: 'won'
      account: string
      jwt: string
      refreshToken: string
      sessionId: string
    }
  | { kind: 'same-account'; account: string }
  | { kind: 'superseded'; reason: SupersededReason; created: boolean }

/**
 * Intercepts a redirect-return `auth:signIn` (`provider === undefined`, URL
 * code flow) before `@convex-dev/auth` stores its tokens, applying the turn
 * carried across the redirect (if any) under the auth storage lock.
 */
export async function settleRedirectSignIn(
  gate: Gate,
  res: unknown
): Promise<unknown> {
  const answer = res as TokensAnswer | null | undefined
  const jwt =
    typeof answer?.tokens?.token === 'string' ? answer.tokens.token : null
  const refreshToken =
    typeof answer?.tokens?.refreshToken === 'string'
      ? answer.tokens.refreshToken
      : null
  const account = tokenAccount(jwt)
  const sessionId = sessionIdOfJwt(jwt)
  if (!jwt || !refreshToken || !account || !sessionId) return res

  installSessionStorageGuard()
  const store = readableStorage()
  let turn = takeRedirectTurn()
  if (!turn) {
    try {
      turn = allocatePressTurn(store)
    } catch {
      return res
    }
  }
  const release = await acquireAuthStorageLock()
  try {
    const liveJwt = storedToken(gate)
    const liveAccount =
      liveJwt === undefined ? undefined : tokenAccount(liveJwt)
    const liveSession = liveJwt ? sessionIdOfJwt(liveJwt) : null
    const canOverwrite = canTurnOverwriteStored(
      store,
      turn,
      liveAccount,
      liveSession,
      account
    )
    if (!canOverwrite) {
      await endDroppedSession(gate.url, jwt)
      return {}
    }
    const replacingSession =
      liveAccount !== null && liveAccount !== account ? liveSession : null
    if (!writeSettledTurn(store, turn, 'in', sessionId)) {
      await endDroppedSession(gate.url, jwt)
      return {}
    }
    if (replacingSession && store)
      clearBrowserReadingAtSignOut(store, { continuing: true })
    clearLegacyTips(store)
    const permit: WritePermit = {
      turn,
      jwt,
      refreshToken,
      sessionId,
      replacingSession,
    }
    setWritePermit(tokenKey(gate), permit)
    tabSettled = {
      kind: 'in',
      turn: { seq: turn.seq, id: turn.id, kind: 'in', sessionId },
      settledAt: Date.now(),
      jwtKey: tokenKey(gate),
      refreshKey: refreshKey(gate),
      jwt,
      refreshToken,
      sessionId,
    }
    gateBoundTurn.set(gate, tabSettled.turn)
    gateStoredSession.set(gate, sessionId)
    queueMicrotask(() => clearWritePermit(tokenKey(gate), permit))
    return res
  } finally {
    release()
  }
}

export async function enter<T>(
  gate: Gate,
  signIn: (provider: string, params?: Record<string, unknown>) => Promise<T>,
  provider: string,
  params?: Record<string, unknown>
): Promise<SignedInResult<T>> {
  const flow = params?.flow
  if (flow === 'reset') {
    const passthrough = async (res: unknown) => res
    const q = (gate.settleSignInQueue ??= [])
    q.push(passthrough)
    try {
      return (await signIn(provider, params)) as SignedInResult<T>
    } finally {
      const idx = q.indexOf(passthrough)
      if (idx !== -1) q.splice(idx, 1)
    }
  }
  const confirming =
    provider === 'passkey' &&
    flow === 'signIn' &&
    !gate.retired &&
    !!gate.bound &&
    !onSignInPage() &&
    storedAccount(gate) === gate.bound
  const guarded =
    flow !== 'reset-verification' &&
    !(provider === 'passkey' && flow === 'register') &&
    !confirming
  const createsAccount =
    (provider === 'passkey' && flow === 'register') ||
    (provider === 'password' && flow === 'signUp')
  const stored = guarded ? storedToken(gate) : ''
  // Second guard before creating any new account (passkey registration after
  // the OS prompt, or email sign-up): if site storage cannot save the new
  // session, refuse without calling `signIn` or `loadAfresh()` so no account
  // or sponsored wallet is created with unpersistable tokens. Plain sign-in
  // to an existing account keeps its existing behaviour below.
  if (createsAccount && !canSaveSignInStorage())
    throw new SignInStorageUnavailable()
  if (guarded && (gate.retired || gate.bound || stored !== '')) {
    // On /signin, a password submit whose page is out of date (a stored
    // session on an unbound page, unreadable storage, or an earlier account
    // whose session has since ended) stays on /signin and says what to do
    // rather than dropping the typed password or bouncing signed-out to
    // returnTo.
    if (
      provider === 'password' &&
      (flow === 'signIn' || flow === 'signUp') &&
      window.location.pathname === '/signin' &&
      ((!gate.retired && !gate.bound) || tokenAccount(stored) === null)
    )
      throw new FreshSignInRequired(stored === undefined)
    loadAfresh(stored)
    throw new AccountMoved()
  }
  installSessionStorageGuard()
  // If a prior session ended without settling (expired/revoked elsewhere or a
  // page left mid-sign-out), clear browser-wide reading places and marks
  // synchronously before the incoming account's token arrives, while keeping
  // the incoming reader's kept sign-in intent intact.
  const store = readableStorage()
  if (store && marked(store) && !hasAuthToken(store))
    clearBrowserReadingAtSignOut(store, { continuing: true })
  // Allocate the press turn once at entry (or take one allocated at a passkey
  // tap). For reset-verification or environments without readable storage on a
  // non-create sign-in, proceed without throwing storage-unavailable if store
  // is absent; otherwise require storage persistence.
  let myTurn: PressTurn | null = takeParamsTurn(params)
  if (!myTurn && flow !== 'reset-verification') {
    if (store)
      myTurn = allocatePressTurn(store, {
        deploymentUrl: gate.url,
        serverSignedOut: gate.serverSignedOut === true,
      })
    else if (createsAccount) throw new SignInStorageUnavailable()
  }
  // Snapshot any unsigned kept intent in JS memory for this single call so a
  // same-account sign-in in another tab (whose `storage` event clears
  // `sessionStorage` immediately in case this tab reloads) can still carry out
  // this tab's press once in its own tab.
  const intentSnapshot = snapshotUnsignedIntent()
  let flight = enterFlights.get(gate)
  if (!flight || flight.active === 0) {
    let resolve!: () => void
    const done = new Promise<void>((r) => {
      resolve = r
    })
    flight = {
      active: 0,
      overlapped: false,
      done,
      resolve,
      onResetRetired: null,
    }
    enterFlights.set(gate, flight)
  }
  flight.active += 1
  if (flight.active > 1) {
    flight.overlapped = true
    clearIntent()
  }
  gate.signInAccount = undefined
  let resetRetired: Promise<never> | null = null
  // Nobody is signed in here: the reset changes the password and no more. Its
  // session is ended before any of it is stored, so no tab takes this browser
  // for one that was signed in, and a guest's reading places stay.
  const guestReset =
    flow === 'reset-verification' &&
    !gate.retired &&
    !gate.bound &&
    storedToken(gate) === ''
  if (flow === 'reset-verification') {
    lastResetSession = null
    resetStoredNothing = false
    resetRetired = new Promise<never>((_resolve, reject) => {
      flight.onResetRetired = () =>
        reject(new TypeError('Connection lost while resetting password'))
    })
  }

  let settledOutcome: SettleOutcome | null = null
  const lock: { release: (() => void) | null } = { release: null }
  const permitRef: { current: WritePermit | null } = { current: null }
  const jwtKey = tokenKey(gate)
  const refKey = refreshKey(gate)

  const mySettle: (res: unknown) => Promise<unknown> =
    myTurn && flow !== 'reset-verification'
      ? async (res: unknown): Promise<unknown> => {
          const turn = myTurn
          const answer = res as TokensAnswer | null | undefined
          if (typeof answer?.redirect === 'string') {
            saveRedirectTurn(turn)
            return res
          }
          const jwt =
            typeof answer?.tokens?.token === 'string'
              ? answer.tokens.token
              : null
          const refreshToken =
            typeof answer?.tokens?.refreshToken === 'string'
              ? answer.tokens.refreshToken
              : null
          const account = tokenAccount(jwt)
          const sessionId = sessionIdOfJwt(jwt)
          if (!jwt || !refreshToken || !account || !sessionId) return res

          lock.release = await acquireAuthStorageLock()
          const liveStore = readableStorage()
          const liveJwt = storedToken(gate)
          const liveRefresh = storedRefresh(gate)
          const liveAccount =
            liveJwt === undefined ? undefined : tokenAccount(liveJwt)
          const liveSession = liveJwt ? sessionIdOfJwt(liveJwt) : null
          const liveRejected = {
            jwt: liveJwt,
            refresh: liveRefresh,
            serverSignedOut: gate.serverSignedOut === true,
          }
          const canOverwrite = canTurnOverwriteStored(
            liveStore,
            turn,
            liveAccount,
            liveSession,
            account,
            liveRejected
          )
          const replacingRejectedToken =
            canOverwrite &&
            liveAccount !== null &&
            liveAccount !== account &&
            isExactRejectedAlone(turn, liveRejected)
              ? (liveJwt ?? null)
              : null
          const replacingSession =
            canOverwrite &&
            liveAccount !== null &&
            liveAccount !== account &&
            replacingRejectedToken === null
              ? liveSession
              : null

          if (!canOverwrite) {
            lock.release()
            lock.release = null
            await endDroppedSession(gate.url, jwt)
            const afterAccount = tokenAccount(storedToken(gate))
            if (afterAccount === account) {
              settledOutcome = { kind: 'same-account', account }
            } else {
              settledOutcome = {
                kind: 'superseded',
                reason: afterAccount ? 'another-account' : 'signed-out',
                created: createsAccount,
              }
            }
            // Return no tokens so `@convex-dev/auth` writes nothing to storage,
            // emits no storage event, and never mutates in-memory token state.
            return {}
          }

          if (!writeSettledTurn(liveStore, turn, 'in', sessionId)) {
            lock.release()
            lock.release = null
            await endDroppedSession(gate.url, jwt)
            const afterAccount = tokenAccount(storedToken(gate))
            if (afterAccount === account) {
              settledOutcome = { kind: 'same-account', account }
            } else {
              settledOutcome = {
                kind: 'superseded',
                reason: afterAccount ? 'another-account' : 'signed-out',
                created: createsAccount,
              }
            }
            return {}
          }

          if ((replacingSession || replacingRejectedToken) && liveStore)
            clearBrowserReadingAtSignOut(liveStore, { continuing: true })
          clearLegacyTips(liveStore)

          permitRef.current = {
            turn,
            jwt,
            refreshToken,
            sessionId,
            replacingSession,
            replacingRejectedToken,
          }
          setWritePermit(jwtKey, permitRef.current)
          settledOutcome = {
            kind: 'won',
            account,
            jwt,
            refreshToken,
            sessionId,
          }
          // Keep `lock.release` held until `enter()` completes readback right
          // after `@convex-dev/auth`'s `setToken` finishes its two writes.
          return res
        }
      : flow === 'reset-verification'
        ? async (res: unknown): Promise<unknown> => {
            const answer = res as TokensAnswer | null | undefined
            const jwt =
              typeof answer?.tokens?.token === 'string'
                ? answer.tokens.token
                : null
            const sessionId = sessionIdOfJwt(jwt)
            const subject = tokenSubject(jwt)
            if (gate.retired || guestReset) {
              // The page already gave way after the hold, or nobody is signed
              // in: drop the reset's tokens so nothing is written to storage,
              // and end the session.
              resetStoredNothing = guestReset
              if (jwt) await endDroppedSession(gate.url, jwt)
              return {}
            }
            if (jwt && sessionId && subject) {
              gateStoredSession.set(gate, sessionId)
              lastResetSession = { url: gate.url, jwt, subject }
            }
            return res
          }
        : async (res: unknown): Promise<unknown> => res

  const settleQueue = (gate.settleSignInQueue ??= [])
  settleQueue.push(mySettle)

  let result: T
  let overlapped = false
  let captured: string | null | undefined
  try {
    const pendingSignIn = signIn(provider, params)
    if (resetRetired) {
      // Avoid unhandled rejection if `retire(gate)` won the race after the hold.
      void pendingSignIn.catch(() => undefined)
      result = await Promise.race([pendingSignIn, resetRetired])
    } else {
      result = await pendingSignIn
    }
    overlapped = flight.overlapped
    captured = gate.signInAccount
    gate.signInAccount = undefined

    const outcome = settledOutcome as SettleOutcome | null
    if (outcome?.kind === 'superseded') {
      clearIntent()
      throw new SupersededSignIn(outcome.reason, outcome.created)
    }
    if (outcome?.kind === 'same-account') {
      clearLegacyTips()
      if (!overlapped) restoreUnsignedIntent(intentSnapshot)
      else clearIntent()
      return {
        signingIn: true,
        ...(overlapped ? {} : { signedInAccount: outcome.account }),
      } as unknown as SignedInResult<T>
    }
    if (outcome?.kind === 'won' && myTurn) {
      if (permitRef.current) {
        clearWritePermit(jwtKey, permitRef.current)
        permitRef.current = null
      }
      const liveStore = readableStorage()
      const liveJwt = liveStore?.getItem(jwtKey) ?? null
      const liveRef = liveStore?.getItem(refKey) ?? null
      const intact =
        liveJwt === outcome.jwt &&
        liveRef === outcome.refreshToken &&
        !hasNewerSettledTurn(liveStore, myTurn)
      if (intact) {
        const settled: SettledTurn = {
          seq: myTurn.seq,
          id: myTurn.id,
          kind: 'in',
          sessionId: outcome.sessionId,
        }
        tabSettled = {
          kind: 'in',
          turn: settled,
          settledAt: Date.now(),
          jwtKey,
          refreshKey: refKey,
          jwt: outcome.jwt,
          refreshToken: outcome.refreshToken,
          sessionId: outcome.sessionId,
        }
        gateBoundTurn.set(gate, settled)
        gateStoredSession.set(gate, outcome.sessionId)
        if (!overlapped && intentSnapshot && !readIntentKind())
          restoreUnsignedIntent(intentSnapshot)
      } else {
        // Another tab (for example an un-reloaded R75 tab without Web Locks)
        // interleaved between lines 46 and 47. The pair guard already blocked
        // a mismatched refresh write; clean up any orphan refresh if JWT went
        // empty, end our dropped session on the server, and report outcome.
        if (liveJwt === null && liveRef === outcome.refreshToken && liveStore) {
          try {
            removeSessionKeyRaw(liveStore, refKey)
          } catch {
            // Storage blocked.
          }
        }
        lock.release?.()
        lock.release = null
        await endDroppedSession(gate.url, outcome.jwt)
        const liveAccount = tokenAccount(liveJwt)
        if (liveAccount === outcome.account) {
          if (!overlapped) restoreUnsignedIntent(intentSnapshot)
          else clearIntent()
          return {
            signingIn: true,
            ...(overlapped ? {} : { signedInAccount: liveAccount }),
          } as unknown as SignedInResult<T>
        }
        clearIntent()
        throw new SupersededSignIn(
          liveAccount ? 'another-account' : 'signed-out',
          createsAccount
        )
      }
    } else if (!outcome && myTurn && flow !== 'reset-verification') {
      // Direct unit-test mock `signIn` that bypassed `GatedConvexClient.action`:
      // still record the settled turn when our token landed cleanly.
      const liveStore = readableStorage()
      const liveJwt = liveStore?.getItem(jwtKey) ?? null
      const landedSession = sessionIdOfJwt(liveJwt)
      if (landedSession) gateStoredSession.set(gate, landedSession)
      if (tokenAccount(liveJwt) && !isTurnStale(liveStore, myTurn))
        writeSettledTurn(liveStore, myTurn, 'in', landedSession)
      clearLegacyTips(liveStore)
    } else if (flow === 'reset-verification') {
      // A reset that stored nothing left no session of its own here.
      const landedSession = resetStoredNothing
        ? null
        : sessionIdOfJwt(storedToken(gate))
      if (landedSession) gateStoredSession.set(gate, landedSession)
      clearLegacyTips()
    }
  } finally {
    if (permitRef.current) {
      clearWritePermit(jwtKey, permitRef.current)
      permitRef.current = null
    }
    const idx = settleQueue.indexOf(mySettle)
    if (idx !== -1) settleQueue.splice(idx, 1)
    lock.release?.()
    lock.release = null
    if (flow === 'reset-verification') flight.onResetRetired = null
    flight.active -= 1
    if (flight.active <= 0) {
      flight.active = 0
      flight.overlapped = false
      flight.onResetRetired = null
      flight.resolve()
      // If another tab signed in while this unbound tab had `enter()` in
      // flight, `checked()` held off authenticating this socket. Now that our
      // `auth:signIn` is done, bind cleanly to the stored account.
      if (!gate.retired && !gate.bound && gate.config && storedAccount(gate))
        gate.setAuth(...gate.config)
    }
  }
  if (reconcile(gate)) {
    // Retired here: the sign-in pages asked for no load, and a load the
    // window held back (or refused on an earlier route) is asked for now,
    // by this sign-in. The reset signs out first and loads the sign-in page
    // itself.
    if (reloadingPath !== currentPath() && flow !== 'reset-verification')
      loadAfresh(storedToken(gate))
    throw new AccountMoved()
  }
  if (overlapped) {
    clearIntent()
    if (result && typeof result === 'object' && 'signedInAccount' in result) {
      const { signedInAccount: _drop, ...rest } = result as Record<
        string,
        unknown
      >
      return rest as SignedInResult<T>
    }
    return result as SignedInResult<T>
  }
  const fromAction = typeof captured === 'string' && captured ? captured : null
  const candidate =
    result && typeof result === 'object'
      ? (result as { signedInAccount?: unknown }).signedInAccount
      : undefined
  const fromResult =
    typeof candidate === 'string' && candidate.length > 0 ? candidate : null
  const account = captured !== undefined ? fromAction : fromResult
  if (account && result && typeof result === 'object') {
    return { ...result, signedInAccount: account } as SignedInResult<T>
  }
  return result as SignedInResult<T>
}

// Maps a one-shot server-confirmation wrapper back to the provider's original
// `onChange` so repeated silent refreshes never nest wrappers.
const originalOnChange = new WeakMap<
  NonNullable<AuthConfig[1]>,
  AuthConfig[1]
>()

// A server retirement is not a voluntary sign-out. Ask the existing SDK
// fetcher once through `checkedWithHold` so:
// 1. A live session pushes its fresh token to the open WebSocket via
//    `gate.setAuth`, keeping private views masked until the server accepts it.
// 2. A network error (or null without clearing storage) never flips
//    `quilltip:shell:signed-in` to `'retired'`.
// 3. Only when the server actually ends the session (clearing storage) does
//    `checkedWithHold` write `'retired'` before retirement/reload.
export async function refreshEndedSession(
  pair: string,
  holdMs = SIGN_IN_ENDED_HOLD_MS
) {
  const gate = page
  if (!gate?.config || gate.retired) return
  // Postpone while an `auth:signIn` action (for example `reset-verification`)
  // is open on this client: the server ends the prior session before answering,
  // and retiring mid-flight would close the socket before ActionResponse arrives.
  // Bounded by `holdMs` so a hung action never leaves an ended session on screen.
  const flight = enterFlights.get(gate)
  if (flight && flight.active > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      flight.done,
      new Promise<void>((done) => {
        timer = setTimeout(done, holdMs)
      }),
    ])
    clearTimeout(timer)
  }
  if (!gate.config || gate.retired) return
  await refreshMatching(
    pair,
    () => (gate.retired ? null : gate.handed),
    () => storedSubject(gate),
    async () => {
      const config = gate.config!
      const next = await checkedWithHold(
        gate,
        config,
        { forceRefreshToken: true },
        true
      )
      if (typeof next === 'string' && next.length > 0 && !gate.retired) {
        const nextPair = tokenSubject(next) ?? pair
        const [fetchToken, maybeWrapped, onRefreshChange] = config
        const onChange =
          (maybeWrapped && originalOnChange.get(maybeWrapped)) ?? maybeWrapped
        let settled = false
        const onAccepted: NonNullable<AuthConfig[1]> = (isAuthenticated) => {
          if (!settled) {
            settled = true
            sessionEnds.serverAnswered(nextPair, next, isAuthenticated)
            if (nextPair !== pair)
              sessionEnds.serverAnswered(pair, next, isAuthenticated)
          }
          onChange?.(isAuthenticated)
        }
        originalOnChange.set(onAccepted, onChange)
        gate.setAuth(fetchToken, onAccepted, onRefreshChange)
      }
    }
  )
}
