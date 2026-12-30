/**
 * Browser-wide press turn ordering for sign-in, sign-up, and sign-out
 * ("the latest press wins, never the latest answer").
 *
 * - `PRESS_SEQ_KEY` allocates strictly increasing integer turn numbers across
 *   all tabs of this browser, with no clock.
 * - Each turn carries a 64-bit random lowercase hex `id` so two tabs that
 *   read the same old counter value still have a deterministic total order,
 *   plus `startedEmpty` recording whether no session was stored at the press.
 * - `SETTLED_TURN_KEY` records only the last *finished* step (`in:<sessionId>`
 *   once a sign-in/sign-up stored its session, or `out` at a sign-out press),
 *   and is never cleared on sign-out. A failed password or cancelled passkey
 *   bumps `PRESS_SEQ_KEY` only and never settles, so it never drops an earlier
 *   in-flight valid sign-in.
 * - Overwrite rule (`canTurnOverwriteStored`): the later press wins even when
 *   an earlier press finished first, ONLY when nothing was stored when the
 *   later press's turn was taken (`startedEmpty`) AND the stored token's
 *   session id matches the `<sessionId>` of a strictly lower settled `'in'`
 *   record. If another account is stored without a matching lower settled
 *   `'in'` session id (for example a page of 75 signed in after the press, or
 *   an older record without a session id), or the browser was already signed
 *   in when the press was taken, the answer is dropped so that account stays.
 */
import { SignInStorageUnavailable } from './moved'
import {
  PRESS_SEQ_KEY,
  SETTLED_TURN_KEY,
  formatSettledTurn,
  parseSeq,
  parseSettledTurn,
  randomTurnId,
  readSettledTurn,
  recordSignOutTurn,
  setLocalSignOutListener,
  type SettledKind,
  type SettledTurn,
  type SignOutTurnStorage,
  type TurnOrder,
} from './signOutTurn'

export {
  PRESS_SEQ_KEY,
  SETTLED_TURN_KEY,
  formatSettledTurn,
  parseSettledTurn,
  readSettledTurn,
  recordSignOutTurn,
  setLocalSignOutListener,
  type SettledKind,
  type SettledTurn,
  type TurnOrder,
}

export const REDIRECT_TURN_KEY = 'quilltip:auth-redirect-turn'
export const AUTH_STORAGE_LOCK = 'quilltip:auth-storage'

const AUTH_STORAGE_LOCK_WAIT_MS = 5_000
const DROP_SESSION_TIMEOUT_MS = 5_000

export type PressTurn = TurnOrder & {
  /** True only when no session token was stored when this turn was taken. */
  readonly startedEmpty: boolean
  /**
   * Exact text of this deployment's session token when all of these held at
   * the press: this page had already read signed out from the server's answer,
   * and this deployment's token was stored with no refresh token beside it.
   * Null otherwise (and never carried across a redirect).
   */
  readonly rejectedAlone?: string | null
}

export type AllocatePressTurnOptions = {
  /** This client's deployment URL (defaults to `NEXT_PUBLIC_CONVEX_URL`). */
  readonly deploymentUrl?: string
  /** True only when this page read signed out from the server's answer. */
  readonly serverSignedOut?: boolean
}

export type LiveRejectedCheck = {
  /** Live value of this deployment's JWT key (`''` when empty, `undefined` when unreadable). */
  readonly jwt: string | undefined
  /** Live value of this deployment's refresh key (`''` when empty, `undefined` when unreadable). */
  readonly refresh: string | undefined
  /** True only when this page still reads signed out (with no unconfirmed token) at the answer. */
  readonly serverSignedOut: boolean
}

type ReadWriteStorage = SignOutTurnStorage
type ReadStorage = Pick<Storage, 'getItem'>

const TURN_PATTERN = /^([1-9]\d*):([0-9a-f]{16})(?::([01]))?$/
const JWT_PREFIX = '__convexAuthJWT'
const REFRESH_PREFIX = '__convexAuthRefreshToken_'

function deploymentTokenKeys(
  deploymentUrl: string | undefined = process.env.NEXT_PUBLIC_CONVEX_URL
): { jwtKey: string; refreshKey: string } | null {
  if (!deploymentUrl) return null
  const ns = deploymentUrl.replace(/[^a-zA-Z0-9]/g, '')
  return ns
    ? {
        jwtKey: `${JWT_PREFIX}_${ns}`,
        refreshKey: `${REFRESH_PREFIX}${ns}`,
      }
    : null
}

/**
 * Reads this deployment's stored JWT ONLY when it is non-empty and this
 * deployment has no refresh token stored beside it. Fails closed (returns
 * `null`) when absent, when a refresh token is stored, when no deployment URL
 * is known, or when reading either key throws.
 */
export function readRejectedTokenAlone(
  store: ReadStorage | null,
  deploymentUrl?: string
): string | null {
  if (!store) return null
  const keys = deploymentTokenKeys(deploymentUrl)
  if (!keys) return null
  try {
    const jwt = store.getItem(keys.jwtKey)
    if (!jwt) return null
    const refresh = store.getItem(keys.refreshKey)
    if (refresh) return null
    return jwt
  } catch {
    return null
  }
}

function hasStoredSessionToken(store: ReadWriteStorage): boolean {
  try {
    if (typeof store.length === 'number' && typeof store.key === 'function') {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i)
        if (key && key.startsWith(JWT_PREFIX) && store.getItem(key)) return true
      }
      return false
    }
    const keys = deploymentTokenKeys()
    return keys ? Boolean(store.getItem(keys.jwtKey)) : false
  } catch {
    return true
  }
}

export function formatPressTurn(turn: PressTurn): string {
  return `${turn.seq}:${turn.id}:${turn.startedEmpty ? '1' : '0'}`
}

export function parsePressTurn(raw: string | null): PressTurn | null {
  if (!raw) return null
  const match = TURN_PATTERN.exec(raw)
  if (!match) return null
  const seq = Number(match[1])
  if (!Number.isSafeInteger(seq) || seq <= 0) return null
  return { seq, id: match[2]!, startedEmpty: match[3] === '1' }
}

/** Deterministic total order on turns (higher wins). No clock. */
export function compareTurns(a: TurnOrder, b: TurnOrder): number {
  if (a.seq !== b.seq) return a.seq - b.seq
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * Allocates the next press turn from `store` and confirms that storage
 * persisted it. Throws `SignInStorageUnavailable` if `store` cannot write or
 * read back the incremented sequence number. Never writes `SETTLED_TURN_KEY`.
 */
export function allocatePressTurn(
  store: ReadWriteStorage | null,
  options?: AllocatePressTurnOptions
): PressTurn {
  if (!store) throw new SignInStorageUnavailable()
  const startedEmpty = !hasStoredSessionToken(store)
  const rejectedAlone =
    !startedEmpty && options?.serverSignedOut === true
      ? readRejectedTokenAlone(store, options?.deploymentUrl)
      : null
  let nextSeq: number
  try {
    const pressSeq = parseSeq(store.getItem(PRESS_SEQ_KEY))
    const settledSeq = readSettledTurn(store)?.seq ?? 0
    nextSeq = Math.max(pressSeq, settledSeq, 0) + 1
    store.setItem(PRESS_SEQ_KEY, String(nextSeq))
    const readBack = parseSeq(store.getItem(PRESS_SEQ_KEY))
    if (readBack < nextSeq) throw new SignInStorageUnavailable()
  } catch (error) {
    if (error instanceof SignInStorageUnavailable) throw error
    throw new SignInStorageUnavailable()
  }
  return { seq: nextSeq, id: randomTurnId(), startedEmpty, rejectedAlone }
}

/**
 * True when a strictly newer (or already settled) step has finished since
 * `myTurn` was pressed.
 */
export function isTurnStale(
  store: ReadStorage | null,
  myTurn: TurnOrder
): boolean {
  const settled = readSettledTurn(store)
  return settled !== null && compareTurns(myTurn, settled) <= 0
}

/**
 * True only when a strictly newer step has settled after `myTurn`. Used after
 * `myTurn` itself has been written to `SETTLED_TURN_KEY` so `myTurn` does not
 * treat itself as stale while writing its own session pair.
 */
export function hasNewerSettledTurn(
  store: ReadStorage | null,
  myTurn: TurnOrder
): boolean {
  const settled = readSettledTurn(store)
  return settled !== null && compareTurns(myTurn, settled) < 0
}

/**
 * True ONLY when all five conditions hold:
 * 1. At the press, this page had read signed out by the server's answer and
 *    this deployment's token was stored with no refresh token beside it
 *    (`myTurn.rejectedAlone` is non-empty).
 * 2. At the answer, this deployment's JWT key is readable and still holds the
 *    exact same text (`live.jwt === myTurn.rejectedAlone`).
 * 3. At the answer, this deployment's refresh key is readable and still empty
 *    (`live.refresh === ''`).
 */
export function isExactRejectedAlone(
  myTurn: Pick<PressTurn, 'rejectedAlone'>,
  live?: LiveRejectedCheck
): boolean {
  return (
    typeof myTurn.rejectedAlone === 'string' &&
    myTurn.rejectedAlone.length > 0 &&
    live !== undefined &&
    live.serverSignedOut === true &&
    live.jwt === myTurn.rejectedAlone &&
    live.refresh === ''
  )
}

/**
 * Decides whether `myTurn` may claim browser storage when settling `nextAccount`:
 * - Refuses when storage is unreadable or a settled step `>= myTurn` exists.
 * - Allows when storage is empty or already holds `nextAccount`.
 * - Allows when the exact same rejected token of this deployment was stored
 *   with no refresh token at both the press (while the page read signed out)
 *   and the answer (`isExactRejectedAlone`).
 * - When another account is stored, allows ONLY if nothing was stored when
 *   `myTurn` was allocated (`myTurn.startedEmpty`) AND a strictly lower
 *   settled `'in'` record carries the exact `liveSessionId` currently stored.
 *   Any unexplained session (a page of 75, or an older record without a
 *   session id) is never overwritten.
 */
export function canTurnOverwriteStored(
  store: ReadStorage | null,
  myTurn: PressTurn,
  liveAccount: string | null | undefined,
  liveSessionId: string | null,
  nextAccount: string,
  liveRejected?: LiveRejectedCheck
): boolean {
  if (liveAccount === undefined) return false
  const settled = readSettledTurn(store)
  if (settled !== null && compareTurns(myTurn, settled) <= 0) return false
  if (liveAccount === null || liveAccount === nextAccount) return true
  if (isExactRejectedAlone(myTurn, liveRejected)) return true
  return (
    myTurn.startedEmpty &&
    settled !== null &&
    settled.kind === 'in' &&
    compareTurns(settled, myTurn) < 0 &&
    settled.sessionId !== null &&
    liveSessionId !== null &&
    liveSessionId === settled.sessionId
  )
}

/**
 * Records `turn` as the latest settled step if no strictly newer turn has
 * already settled. Returns whether `turn` is now the settled turn.
 */
export function writeSettledTurn(
  store: ReadWriteStorage | null,
  turn: TurnOrder,
  kind: SettledKind,
  sessionId: string | null = null
): boolean {
  if (!store) return false
  try {
    const current = readSettledTurn(store)
    if (current && compareTurns(turn, current) < 0) return false
    const settled: SettledTurn = {
      seq: turn.seq,
      id: turn.id,
      kind,
      sessionId: kind === 'in' ? sessionId : null,
    }
    const formatted = formatSettledTurn(settled)
    store.setItem(SETTLED_TURN_KEY, formatted)
    const after = readSettledTurn(store)
    return after !== null && compareTurns(after, turn) === 0
  } catch {
    return false
  }
}

/** Carries a press turn allocated at a passkey tap (`lib/passkey/ceremony.ts`)
 * into `enter()` without mutating the `params` sent to Convex. */
const paramsTurns = new WeakMap<object, PressTurn>()

export function bindParamsTurn(params: object, turn: PressTurn): void {
  paramsTurns.set(params, turn)
}

export function takeParamsTurn(params: unknown): PressTurn | null {
  if (typeof params !== 'object' || params === null) return null
  const turn = paramsTurns.get(params) ?? null
  if (turn) paramsTurns.delete(params)
  return turn
}

/** Carries a press turn across a same-tab redirect flow via `sessionStorage`. */
export function saveRedirectTurn(
  turn: PressTurn,
  tab?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const store =
      tab === undefined
        ? typeof window === 'undefined'
          ? null
          : window.sessionStorage
        : tab
    store?.setItem(REDIRECT_TURN_KEY, formatPressTurn(turn))
  } catch {
    // No session storage: redirect fallback allocates on return.
  }
}

export function takeRedirectTurn(
  tab?: Pick<Storage, 'getItem' | 'removeItem'> | null
): PressTurn | null {
  try {
    const store =
      tab === undefined
        ? typeof window === 'undefined'
          ? null
          : window.sessionStorage
        : tab
    if (!store) return null
    const raw = store.getItem(REDIRECT_TURN_KEY)
    store.removeItem(REDIRECT_TURN_KEY)
    return parsePressTurn(raw)
  } catch {
    return null
  }
}

type LockManagerLike = {
  request: <T>(
    name: string,
    options: { signal?: AbortSignal },
    run: () => Promise<T> | T
  ) => Promise<T>
}

function browserLocks(): LockManagerLike | null {
  try {
    const locks = (
      globalThis.navigator as { locks?: LockManagerLike } | undefined
    )?.locks
    return typeof locks?.request === 'function' ? locks : null
  } catch {
    return null
  }
}

let inTabTail: Promise<void> = Promise.resolve()

/**
 * Acquires the cross-tab auth storage lock (`quilltip:auth-storage`) and
 * returns a `release()` callback that holds the lock until called. Kept
 * strictly around local check + storage write + readback, never across network
 * calls. Falls back to an in-tab promise queue when Web Locks is unavailable
 * or times out.
 */
export async function acquireAuthStorageLock(
  timeoutMs = AUTH_STORAGE_LOCK_WAIT_MS,
  locks: LockManagerLike | null = browserLocks()
): Promise<() => void> {
  if (locks) {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let granted!: () => void
    let failed!: (error: unknown) => void
    const ready = new Promise<void>((resolve, reject) => {
      granted = resolve
      failed = reject
    })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    void locks
      .request(AUTH_STORAGE_LOCK, { signal: controller.signal }, () => {
        clearTimeout(timer)
        granted()
        return held
      })
      .catch((error) => {
        clearTimeout(timer)
        failed(error)
      })
    try {
      await ready
      let released = false
      return () => {
        if (released) return
        released = true
        release()
      }
    } catch {
      // Lock timed out or refused: fall through to in-tab queue below.
    }
  }
  const previous = inTabTail
  let done!: () => void
  inTabTail = new Promise<void>((resolve) => {
    done = resolve
  })
  await previous
  let released = false
  return () => {
    if (released) return
    released = true
    done()
  }
}

/**
 * Ends only the dropped session on the server over plain HTTP with its own
 * bearer token, never touching the page's WebSocket or importing
 * `convex/browser`. Best-effort and bounded so a dropped sign-in never hangs.
 */
export async function endDroppedSession(
  deploymentUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  if (!deploymentUrl || !token) return false
  const signal =
    typeof AbortSignal !== 'undefined' &&
    typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(DROP_SESSION_TIMEOUT_MS)
      : undefined
  try {
    const response = await fetchImpl(`${deploymentUrl}/api/action`, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      ...(signal ? { signal } : {}),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        path: 'auth:signOut',
        format: 'convex_encoded_json',
        args: [{}],
      }),
    })
    return response.ok
  } catch {
    return false
  }
}
