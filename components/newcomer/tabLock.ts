import type { TabLock } from './flow'

/** Shared by every tab of this browser. */
export const LOCK_KEY = 'quilltip:first-tip'

/** A lock older than this was left by a tab that went away. */
export const LOCK_STALE_MS = 120_000

/** While held, the lock is renewed this often, so a slow account keeps it. */
export const LOCK_RENEW_MS = 30_000

/**
 * One account at a time per browser: a second tab that presses "Create a
 * passkey" while the first is still making the account is told so, and
 * nothing is sent there. Storage that throws (some private windows) takes
 * no lock and refuses nothing.
 */
export function tabLock(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
  tab: string = Math.random().toString(36).slice(2),
  now: () => number = () => Date.now()
): TabLock {
  let held = false
  let renew: ReturnType<typeof setInterval> | null = null
  const stamp = () => {
    try {
      storage?.setItem(LOCK_KEY, JSON.stringify({ tab, at: now() }))
    } catch {
      // Nothing to renew without storage.
    }
  }
  return {
    take() {
      if (!storage) return true
      try {
        const raw = storage.getItem(LOCK_KEY)
        if (raw) {
          const other = JSON.parse(raw) as { tab?: string; at?: number }
          if (
            other.tab !== tab &&
            typeof other.at === 'number' &&
            now() - other.at < LOCK_STALE_MS
          )
            return false
        }
        stamp()
        held = true
        renew ??= setInterval(stamp, LOCK_RENEW_MS)
        return true
      } catch {
        return true
      }
    },
    release() {
      if (renew) clearInterval(renew)
      renew = null
      if (!held || !storage) return
      held = false
      try {
        const raw = storage.getItem(LOCK_KEY)
        if (raw && (JSON.parse(raw) as { tab?: string }).tab === tab)
          storage.removeItem(LOCK_KEY)
      } catch {
        // Nothing to undo.
      }
    },
  }
}
