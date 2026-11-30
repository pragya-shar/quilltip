import type { TabLock } from './flow'

/** Shared by every tab of this browser. */
export const LOCK_KEY = 'quilltip:first-tip'

/** A stamp older than this was left by a tab that went away. */
export const LOCK_STALE_MS = 120_000

/** While held, the stamp is renewed this often, so a slow account keeps it. */
export const LOCK_RENEW_MS = 30_000

type Locks = {
  request(
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<unknown> | unknown
  ): Promise<unknown>
  query?(): Promise<{ held?: { name?: string }[] }>
}

const browserLocks = (): Locks | null => {
  try {
    const locks = (globalThis.navigator as { locks?: Locks } | undefined)?.locks
    return locks && typeof locks.request === 'function' ? locks : null
  } catch {
    return null
  }
}

/**
 * One account at a time per browser: a second tab that presses "Create a
 * passkey" while the first is still making the account is told so, and
 * nothing is sent there.
 *
 * The press needs its answer at once (the system prompt must be the tap's
 * first await), so the check is a stamp in storage, written and read back:
 * of two tabs that write in the same moment, only the one whose stamp
 * stays goes on. The holder renews it for as long as it holds it, and it
 * holds a Web Lock of the same name meanwhile: when a sheet opens (`prime`),
 * a stamp that no live page holds that lock for (a crash, a tab the phone
 * ended) is cleared, so the next tab is never told "another tab" for a
 * page that is gone. Storage that throws (some private windows) takes no
 * lock and refuses nothing; a browser without Web Locks makes no passkey
 * here at all (`keySupport`). A stamp from the future (a clock moved back,
 * a corrupt value) is stale.
 */
export function tabLock(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
  tab: string = Math.random().toString(36).slice(2),
  now: () => number = () => Date.now(),
  locks: () => Locks | null = browserLocks
): TabLock & { prime(): void } {
  let held = false
  let renew: ReturnType<typeof setInterval> | null = null
  let letGo: (() => void) | null = null
  const read = (): { tab?: string; at?: number } | null => {
    const raw = storage?.getItem(LOCK_KEY)
    return raw ? (JSON.parse(raw) as { tab?: string; at?: number }) : null
  }
  const stamp = () => {
    try {
      storage?.setItem(LOCK_KEY, JSON.stringify({ tab, at: now() }))
    } catch {
      // Nothing to renew without storage.
    }
  }
  const someoneElse = (other: { tab?: string; at?: number } | null) => {
    if (!other || other.tab === tab) return false
    const age = typeof other.at === 'number' ? now() - other.at : NaN
    // From the future: no tab wrote that.
    return age < LOCK_STALE_MS && age > -LOCK_RENEW_MS
  }
  return {
    take() {
      if (!storage) return true
      try {
        if (someoneElse(read())) return false
        stamp()
        // Read back: another tab that wrote in the same moment wins or
        // loses here, never both.
        if (read()?.tab !== tab) return false
        if (!held) {
          held = true
          locks()
            ?.request(LOCK_KEY, { ifAvailable: true }, (lock) =>
              lock
                ? new Promise<void>((resolve) => {
                    letGo = resolve
                  })
                : undefined
            )
            .catch(() => {})
        }
        renew ??= setInterval(stamp, LOCK_RENEW_MS)
        return true
      } catch {
        return true
      }
    },
    release() {
      if (renew) clearInterval(renew)
      renew = null
      letGo?.()
      letGo = null
      if (!held || !storage) return
      held = false
      try {
        if (read()?.tab === tab) storage.removeItem(LOCK_KEY)
      } catch {
        // Nothing to undo.
      }
    },
    prime() {
      const manager = locks()
      if (!storage || held || !manager?.query) return
      void manager
        .query()
        .then((state) => {
          const alive = (state.held ?? []).some((l) => l.name === LOCK_KEY)
          const other = read()
          if (!alive && other && other.tab !== tab) storage.removeItem(LOCK_KEY)
        })
        .catch(() => {})
    },
  }
}
