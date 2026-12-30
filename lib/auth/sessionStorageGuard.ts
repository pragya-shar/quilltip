/**
 * Synchronous browser-storage guard on `Storage.prototype.setItem` and
 * `Storage.prototype.removeItem` for Convex Auth's two session keys only
 * (`__convexAuthJWT_<ns>` and `__convexAuthRefreshToken_<ns>`). Every other
 * key passes through after a single prefix check with zero extra reads.
 *
 * Enforces:
 * 1. While `enter()` holds an active write permit for a winning sign-in turn,
 *    a JWT write is still re-checked against live `settled` and live JWT so an
 *    interleaved write from another tab cannot be overwritten.
 * 2. Page-lifetime renewal guard (active even before any `storage` event
 *    reaches this tab): a non-permit renewal for this tab's bound account is
 *    allowed ONLY when storage still holds the same account and the exact same
 *    `<sessionId>` and no newer sign-out turn (`:out`) is recorded.
 *    - If storage is empty or holds another account, the renewal is refused
 *      and the tab is notified to retire.
 *    - If storage holds the same account with a newer `<sessionId>` (same
 *      account, two sessions), the old session's renewal is refused and the
 *      tab silently adopts the newer session without signing anyone out.
 * 3. Every refresh token write (`<tokId>|<sessionId>`) must match the
 *    `<sessionId>` of the JWT currently stored for the same deployment key,
 *    closing the `await` gap between `@convex-dev/auth`'s two `setItem` calls
 *    (`client.js:46-47`) so a torn `(JWT_B, refreshToken_A)` pair can never
 *    land in storage.
 * 4. Every unverified `removeItem` on either session key (for example a stale
 *    renewal answered `{ tokens: null }` by the server) is refused whenever
 *    the stored session is not the exact `<sessionId>` this unretired page is
 *    removing. Our own checked erasers go through `removeSessionKeyRaw`.
 */
import {
  compareTurns,
  hasNewerSettledTurn,
  readSettledTurn,
  type PressTurn,
  type SettledTurn,
} from './pressTurn'
import { isRawSessionRemove } from './rawSessionRemove'
import { tokenAccount, tokenSubject } from './tokenSubject'

const JWT_PREFIX = '__convexAuthJWT_'
const REFRESH_PREFIX = '__convexAuthRefreshToken_'

export type WritePermit = {
  readonly turn: PressTurn
  readonly jwt: string
  readonly refreshToken: string
  readonly sessionId: string
  /** Exact session id of another account this permit is allowed to replace, or null. */
  readonly replacingSession: string | null
  /** Exact text of a rejected-alone JWT this permit may overwrite when no refresh token is stored beside it. */
  readonly replacingRejectedToken?: string | null
}

export type SessionObserver = {
  readonly boundAccount: () => string | undefined
  readonly boundTurn: () => SettledTurn | null
  readonly ownsSession: (sessionId: string) => boolean
  readonly isRetired: () => boolean
  readonly onDisplaced: () => void
  readonly onNewerSameAccountSession: () => void
  readonly onOwnRenewal?: (update: {
    jwt?: string
    refreshToken?: string
    sessionId: string
  }) => void
}

type StorageProto = {
  setItem(key: string, value: string): void
  getItem(key: string): string | null
  removeItem?(key: string): void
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
const observers = new Map<string, Set<SessionObserver>>()

export function setWritePermit(jwtKey: string, permit: WritePermit): void {
  permits.set(jwtKey, permit)
}

export function clearWritePermit(jwtKey: string, permit?: WritePermit): void {
  if (!permit || permits.get(jwtKey) === permit) permits.delete(jwtKey)
}

export function registerSessionObserver(
  jwtKey: string,
  observer: SessionObserver
): () => void {
  let set = observers.get(jwtKey)
  if (!set) {
    set = new Set()
    observers.set(jwtKey, set)
  }
  set.add(observer)
  return () => {
    set?.delete(observer)
    if (set?.size === 0) observers.delete(jwtKey)
  }
}

const GUARD_SLOT = Symbol.for('quilltip:sessionStorageGuard')

type GuardSlot = {
  rawSetItem: StorageProto['setItem']
  rawGetItem: StorageProto['getItem']
  rawRemoveItem?: StorageProto['removeItem']
  wrappedSetItem: StorageProto['setItem']
  wrappedRemoveItem?: StorageProto['removeItem']
  permits: Map<string, WritePermit>
  observers: Map<string, Set<SessionObserver>>
}

type GuardedProto = StorageProto & { [GUARD_SLOT]?: GuardSlot }

const boundTargets = new WeakSet<object>()
let capturedRawSetItem: StorageProto['setItem'] | null = null

/**
 * Synchronously writes a verified `(jwt, refreshToken)` pair using the
 * captured native `setItem`. Used solely by the one-shot cross-process
 * restore under `AUTH_STORAGE_LOCK`.
 */
export function writeSessionPairRaw(
  storage: Storage,
  jwtKey: string,
  refreshKey: string,
  jwt: string,
  refreshToken: string
): void {
  const slotSetter =
    typeof Storage === 'function'
      ? (Storage.prototype as unknown as GuardedProto)[GUARD_SLOT]?.rawSetItem
      : undefined
  const setter =
    slotSetter ??
    capturedRawSetItem ??
    (typeof Storage === 'function' ? Storage.prototype.setItem : null)
  if (setter) {
    setter.call(storage, jwtKey, jwt)
    setter.call(storage, refreshKey, refreshToken)
    return
  }
  storage.setItem(jwtKey, jwt)
  storage.setItem(refreshKey, refreshToken)
}

function activeObserversFor(
  map: Map<string, Set<SessionObserver>>,
  jwtKey: string,
  account: string | null
): SessionObserver[] {
  if (!account) return []
  const set = map.get(jwtKey)
  if (!set || set.size === 0) return []
  const active: SessionObserver[] = []
  for (const obs of set) {
    if (!obs.isRetired() && obs.boundAccount() === account) active.push(obs)
  }
  return active
}

function boundOrRetiredObserversFor(
  map: Map<string, Set<SessionObserver>>,
  jwtKey: string
): SessionObserver[] {
  const set = map.get(jwtKey)
  if (!set || set.size === 0) return []
  const matched: SessionObserver[] = []
  for (const obs of set) {
    if (obs.boundAccount() !== undefined || obs.isRetired()) matched.push(obs)
  }
  return matched
}

function blockedBySignOut(
  active: SessionObserver[],
  settled: SettledTurn | null
): boolean {
  if (settled?.kind !== 'out') return false
  return active.some((obs) => {
    const bound = obs.boundTurn()
    return bound === null || compareTurns(settled, bound) > 0
  })
}

/**
 * Installs the synchronous session-key guard once on `proto` (defaults to
 * `Storage.prototype`). Keeps a single shared slot on `proto` under
 * `Symbol.for(...)` so reloading the module replaces the active permit and
 * observer maps cleanly instead of stacking stale wrappers on the prototype.
 */
export function installSessionStorageGuard(proto?: StorageProto | null): void {
  const target = (
    proto === undefined
      ? typeof Storage === 'function'
        ? (Storage.prototype as unknown as GuardedProto)
        : null
      : proto
  ) as GuardedProto | null
  if (!target || boundTargets.has(target)) return
  boundTargets.add(target)

  const existing = target[GUARD_SLOT]
  if (existing) {
    existing.permits = permits
    existing.observers = observers
    if (target.setItem !== existing.wrappedSetItem) {
      existing.rawSetItem = target.setItem
      target.setItem = existing.wrappedSetItem
    }
    if (
      existing.wrappedRemoveItem &&
      typeof target.removeItem === 'function' &&
      target.removeItem !== existing.wrappedRemoveItem
    ) {
      existing.rawRemoveItem = target.removeItem
      target.removeItem = existing.wrappedRemoveItem
    }
    if (
      proto === undefined ||
      (typeof Storage === 'function' &&
        target === (Storage.prototype as unknown as GuardedProto))
    ) {
      capturedRawSetItem = existing.rawSetItem
    }
    return
  }

  const slot: GuardSlot = {
    rawSetItem: target.setItem,
    rawGetItem: target.getItem,
    rawRemoveItem: target.removeItem,
    wrappedSetItem: target.setItem,
    permits,
    observers,
  }
  if (
    proto === undefined ||
    (typeof Storage === 'function' &&
      target === (Storage.prototype as unknown as GuardedProto))
  ) {
    capturedRawSetItem = slot.rawSetItem
  }

  slot.wrappedSetItem = function (this: unknown, key: string, value: string) {
    const k = String(key)
    const isJwt = k.startsWith(JWT_PREFIX)
    const isRefresh = !isJwt && k.startsWith(REFRESH_PREFIX)
    if (!isJwt && !isRefresh) return slot.rawSetItem.call(this, key, value)

    const v = String(value)
    const rawStore = {
      getItem: (name: string): string | null => {
        try {
          return slot.rawGetItem.call(this, name)
        } catch {
          return null
        }
      },
    }

    if (isJwt) {
      const sub = tokenSubject(v)
      const nextAccount = tokenAccount(v)
      const nextSession = sessionIdOfJwt(v)
      if (!sub || !nextAccount || !nextSession) return

      const permit = slot.permits.get(k)
      if (permit && permit.jwt === v) {
        if (hasNewerSettledTurn(rawStore, permit.turn)) return
        let liveJwt: string | null = null
        try {
          liveJwt = slot.rawGetItem.call(this, k)
        } catch {
          return
        }
        const liveAccount = tokenAccount(liveJwt)
        const liveSession = sessionIdOfJwt(liveJwt)
        if (liveAccount !== null && liveAccount !== nextAccount) {
          const mayReplaceSession =
            permit.replacingSession !== null &&
            liveSession === permit.replacingSession
          let mayReplaceRejected = false
          if (
            !mayReplaceSession &&
            typeof permit.replacingRejectedToken === 'string' &&
            permit.replacingRejectedToken.length > 0 &&
            liveJwt === permit.replacingRejectedToken
          ) {
            try {
              const refKey = `${REFRESH_PREFIX}${k.slice(JWT_PREFIX.length)}`
              mayReplaceRejected = !slot.rawGetItem.call(this, refKey)
            } catch {
              mayReplaceRejected = false
            }
          }
          if (!mayReplaceSession && !mayReplaceRejected) return
        }
        return slot.rawSetItem.call(this, key, value)
      }

      const active = activeObserversFor(slot.observers, k, nextAccount)
      if (active.length > 0) {
        let liveJwt: string | null = null
        try {
          liveJwt = slot.rawGetItem.call(this, k)
        } catch {
          return
        }
        const liveAccount = tokenAccount(liveJwt)
        const liveSession = sessionIdOfJwt(liveJwt)
        if (!liveJwt || liveAccount !== nextAccount) {
          for (const obs of active) queueMicrotask(() => obs.onDisplaced())
          return
        }
        if (liveSession !== nextSession) {
          for (const obs of active)
            queueMicrotask(() => obs.onNewerSameAccountSession())
          return
        }
        const settled = readSettledTurn(rawStore)
        if (blockedBySignOut(active, settled)) return
        slot.rawSetItem.call(this, key, value)
        for (const obs of active)
          obs.onOwnRenewal?.({ jwt: v, sessionId: nextSession })
        return
      }

      return slot.rawSetItem.call(this, key, value)
    }

    // Refresh token write: require exact <sessionId> match with the live JWT
    // currently in this storage for the same deployment namespace.
    const refreshSession = sessionIdOfRefresh(v)
    if (!refreshSession) return
    const jwtKey = `${JWT_PREFIX}${k.slice(REFRESH_PREFIX.length)}`
    let liveJwt: string | null = null
    try {
      liveJwt = slot.rawGetItem.call(this, jwtKey)
    } catch {
      return
    }
    const liveSession = sessionIdOfJwt(liveJwt)
    if (!liveSession || liveSession !== refreshSession) return

    const permit = slot.permits.get(jwtKey)
    if (permit && permit.refreshToken === v) {
      if (hasNewerSettledTurn(rawStore, permit.turn)) return
      return slot.rawSetItem.call(this, key, value)
    }

    const liveAccount = tokenAccount(liveJwt)
    const active = activeObserversFor(slot.observers, jwtKey, liveAccount)
    if (active.length > 0) {
      const settled = readSettledTurn(rawStore)
      if (blockedBySignOut(active, settled)) return
      slot.rawSetItem.call(this, key, value)
      for (const obs of active)
        obs.onOwnRenewal?.({ refreshToken: v, sessionId: refreshSession })
      return
    }

    return slot.rawSetItem.call(this, key, value)
  }

  target.setItem = slot.wrappedSetItem

  if (typeof slot.rawRemoveItem === 'function') {
    slot.wrappedRemoveItem = function (this: unknown, key: string) {
      const rawRemove = slot.rawRemoveItem!
      if (isRawSessionRemove()) return rawRemove.call(this, key)
      const k = String(key)
      const isJwt = k.startsWith(JWT_PREFIX)
      const isRefresh = !isJwt && k.startsWith(REFRESH_PREFIX)
      if (!isJwt && !isRefresh) return rawRemove.call(this, key)

      const jwtKey = isJwt
        ? k
        : `${JWT_PREFIX}${k.slice(REFRESH_PREFIX.length)}`
      const tracked = boundOrRetiredObserversFor(slot.observers, jwtKey)
      if (tracked.length === 0) return rawRemove.call(this, key)

      let liveValue: string | null = null
      try {
        liveValue = slot.rawGetItem.call(this, k)
      } catch {
        return
      }
      if (liveValue === null) return

      const liveSession = isJwt
        ? sessionIdOfJwt(liveValue)
        : sessionIdOfRefresh(liveValue)
      if (
        liveSession !== null &&
        tracked.some((obs) => obs.ownsSession(liveSession))
      ) {
        return rawRemove.call(this, key)
      }

      if (isJwt) {
        const liveAccount = tokenAccount(liveValue)
        for (const obs of tracked) {
          if (obs.isRetired()) continue
          const bound = obs.boundAccount()
          if (bound && liveAccount !== bound) {
            queueMicrotask(() => obs.onDisplaced())
          } else if (
            bound &&
            liveAccount === bound &&
            liveSession !== null &&
            !obs.ownsSession(liveSession)
          ) {
            queueMicrotask(() => obs.onNewerSameAccountSession())
          }
        }
      }
    }
    target.removeItem = slot.wrappedRemoveItem
  }

  target[GUARD_SLOT] = slot
}
