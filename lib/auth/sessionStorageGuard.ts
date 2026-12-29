/**
 * Synchronous browser-storage guard on `Storage.prototype.setItem` for
 * Convex Auth's two session keys only (`__convexAuthJWT_<ns>` and
 * `__convexAuthRefreshToken_<ns>`). Every other key passes through after a
 * single prefix check with zero extra reads.
 *
 * Enforces:
 * 1. While `enter()` holds an active write permit for a winning sign-in turn,
 *    a JWT write is still re-checked against live `settled` and live JWT so an
 *    interleaved write from another tab cannot be overwritten.
 * 2. Every refresh token write (`<tokId>|<sessionId>`) must match the
 *    `<sessionId>` of the JWT currently stored for the same deployment key,
 *    closing the `await` gap between `@convex-dev/auth`'s two `setItem` calls
 *    (`client.js:46-47`) so a torn `(JWT_B, refreshToken_A)` pair can never
 *    land in storage.
 */
import { isTurnStale, type PressTurn } from './pressTurn'
import { tokenAccount, tokenSubject } from './tokenSubject'

const JWT_PREFIX = '__convexAuthJWT_'
const REFRESH_PREFIX = '__convexAuthRefreshToken_'

export type WritePermit = {
  readonly turn: PressTurn
  readonly jwt: string
  readonly refreshToken: string
  readonly sessionId: string
}

type StorageProto = {
  setItem(key: string, value: string): void
  getItem(key: string): string | null
}

/** Extracts `<sessionId>` from a Convex Auth JWT's `sub` (`<userId>|<sessionId>`). */
export function sessionIdOfJwt(jwt: string | null | undefined): string | null {
  const sub = tokenSubject(jwt)
  if (!sub) return null
  const [, sessionId] = sub.split('|')
  return sessionId || null
}

/** Extracts `<sessionId>` from a Convex Auth refresh token (`<tokenId>|<sessionId>`). */
export function sessionIdOfRefresh(
  refresh: string | null | undefined
): string | null {
  if (!refresh) return null
  const [tokenId, sessionId, ...rest] = refresh.split('|')
  if (!tokenId || !sessionId || rest.length > 0) return null
  return sessionId
}

const permits = new Map<string, WritePermit>()

export function setWritePermit(jwtKey: string, permit: WritePermit): void {
  permits.set(jwtKey, permit)
}

export function clearWritePermit(jwtKey: string, permit?: WritePermit): void {
  if (!permit || permits.get(jwtKey) === permit) permits.delete(jwtKey)
}

const installedOn = new WeakSet<object>()

/**
 * Installs the synchronous session-key guard once on `proto` (defaults to
 * `Storage.prototype`). Idempotent per prototype object.
 */
export function installSessionStorageGuard(proto?: StorageProto | null): void {
  const target =
    proto === undefined
      ? typeof Storage === 'function'
        ? (Storage.prototype as unknown as StorageProto)
        : null
      : proto
  if (!target || installedOn.has(target)) return
  installedOn.add(target)

  const rawSetItem = target.setItem
  const rawGetItem = target.getItem

  target.setItem = function (this: unknown, key: string, value: string) {
    const k = String(key)
    const isJwt = k.startsWith(JWT_PREFIX)
    const isRefresh = !isJwt && k.startsWith(REFRESH_PREFIX)
    if (!isJwt && !isRefresh) return rawSetItem.call(this, key, value)

    const v = String(value)
    const storage = this as Pick<Storage, 'getItem'>

    if (isJwt) {
      const sub = tokenSubject(v)
      if (!sub) return
      const permit = permits.get(k)
      if (permit && permit.jwt === v) {
        if (isTurnStale(storage, permit.turn)) return
        let liveJwt: string | null = null
        try {
          liveJwt = rawGetItem.call(this, k)
        } catch {
          return
        }
        const liveAccount = tokenAccount(liveJwt)
        const nextAccount = tokenAccount(v)
        if (liveAccount !== null && liveAccount !== nextAccount) return
      }
      return rawSetItem.call(this, key, value)
    }

    // Refresh token write: require exact <sessionId> match with the live JWT
    // currently in this storage for the same deployment namespace.
    const refreshSession = sessionIdOfRefresh(v)
    if (!refreshSession) return
    const jwtKey = `${JWT_PREFIX}${k.slice(REFRESH_PREFIX.length)}`
    let liveJwt: string | null = null
    try {
      liveJwt = rawGetItem.call(this, jwtKey)
    } catch {
      return
    }
    const liveSession = sessionIdOfJwt(liveJwt)
    if (!liveSession || liveSession !== refreshSession) return

    return rawSetItem.call(this, key, value)
  }
}
