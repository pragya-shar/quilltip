/**
 * Named bypass for our own verified session-key erasers (`eraseStoredSession`,
 * `refuseOwnSession`, `restoreSettledUnderLock`, orphan refresh cleanup, and
 * `dropRejectedToken`) so the synchronous `Storage.prototype.removeItem` guard
 * (`lib/auth/sessionStorageGuard.ts`) can block unverified library removals
 * while keeping our own checked erasers working — without pulling the guard or
 * turn machinery into first-load pages that import `lib/auth/rejectedToken.ts`.
 *
 * Uses a shared global symbol so the bypass stays coherent across split chunks
 * and test module resets.
 */
const RAW_REMOVE = Symbol.for('quilltip:rawSessionRemove')

type RawRemoveGlobal = typeof globalThis & { [RAW_REMOVE]?: number }

export function isRawSessionRemove(): boolean {
  return ((globalThis as RawRemoveGlobal)[RAW_REMOVE] ?? 0) > 0
}

export function removeSessionKeyRaw(
  storage: Pick<Storage, 'removeItem'>,
  key: string
): void {
  const g = globalThis as RawRemoveGlobal
  g[RAW_REMOVE] = (g[RAW_REMOVE] ?? 0) + 1
  try {
    storage.removeItem(key)
  } finally {
    g[RAW_REMOVE] = Math.max(0, (g[RAW_REMOVE] ?? 1) - 1)
  }
}
