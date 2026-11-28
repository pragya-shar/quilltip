import type { TabLock } from './flow'

/** Shared by every tab of this browser. */
export const LOCK_KEY = 'quilltip:first-tip'

/** A lock older than this was left by a tab that went away. */
export const LOCK_STALE_MS = 120_000

/** While held, the lock is renewed this often, so a slow account keeps it. */
export const LOCK_RENEW_MS = 30_000

/** No first tip holds the lock longer than this: renewal stops, and the
 * stamp ages out. */
export const LOCK_MAX_MS = 300_000

/**
 * One account at a time per browser: a second tab that presses "Create a
 * passkey" while the first is still making the account is told so, and
 * nothing is sent there. Storage that throws (some private windows) takes
 * no lock and refuses nothing. A stamp from the future (a clock moved back,
 * a corrupt value) is stale; the page releases its lock when it goes away
 * (`release` on pagehide, ./pageFlow). A page that ends without pagehide (a
 * crash, a tab the phone ends in the background) leaves its stamp: another
 * tab is told "another tab" until it is LOCK_STALE_MS old. Accepted.
 */
export function tabLock(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
  tab: string = Math.random().toString(36).slice(2),
  now: () => number = () => Date.now()
): TabLock {
  let held = false
  let takenAt = 0
  let renew: ReturnType<typeof setInterval> | null = null
  const stamp = () => {
    if (now() - takenAt > LOCK_MAX_MS) {
      if (renew) clearInterval(renew)
      renew = null
      return
    }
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
          const age = typeof other.at === 'number' ? now() - other.at : NaN
          if (
            other.tab !== tab &&
            age < LOCK_STALE_MS &&
            // From the future: no tab wrote that.
            age > -LOCK_RENEW_MS
          )
            return false
        }
        if (!held) takenAt = now()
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
