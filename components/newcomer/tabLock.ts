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
 * passkey" while another tab has the first tip is told so, and nothing is
 * sent there.
 *
 * With Web Locks (every browser that makes a passkey here, `keySupport`):
 * the sheet's opening asks for the lock if it is free (`prime`) and keeps it
 * until the flow lets it go (`drop`: the sheet closed before a passkey, the
 * run ended, sign-out); the press only reads, at once, whether this tab
 * holds it, so the system prompt stays the tap's first await. Two tabs can
 * never both hold it, and a tab that goes away lets it go with the page.
 *
 * Without Web Locks (and in tests that give none): a stamp in storage,
 * renewed while held and read back after its write. Storage that throws
 * (some private windows) takes no lock and refuses nothing. A stamp from
 * the future (a clock moved back, a corrupt value) is stale.
 */
export function tabLock(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
  tab: string = Math.random().toString(36).slice(2),
  now: () => number = () => Date.now(),
  locks: () => Locks | null = browserLocks
): TabLock & { prime(): void; drop(): void } {
  // Web Locks: held from the sheet's opening for as long as the page lives.
  let holding = false
  let asking = false
  let letGo: (() => void) | null = null
  const ask = () => {
    const manager = locks()
    if (!manager || holding || asking) return
    asking = true
    manager
      .request(LOCK_KEY, { ifAvailable: true }, (lock) => {
        asking = false
        if (!lock) return undefined
        holding = true
        // Kept until the flow lets it go (`drop`), or the page goes.
        return new Promise<void>((resolve) => {
          letGo = resolve
        })
      })
      .catch(() => {
        asking = false
      })
  }

  // The stamp, where there are no Web Locks.
  let held = false
  let renew: ReturnType<typeof setInterval> | null = null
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
      if (locks()) {
        // Asked for when the sheet opened; a press never waits for it.
        ask()
        return holding
      }
      if (!storage) return true
      try {
        if (someoneElse(read())) return false
        stamp()
        if (read()?.tab !== tab) return false
        held = true
        renew ??= setInterval(stamp, LOCK_RENEW_MS)
        return true
      } catch {
        return true
      }
    },
    release() {
      // A Web Lock stays while the sheet may offer Try again (`drop` lets
      // it go); only the stamp is given back.
      if (renew) clearInterval(renew)
      renew = null
      if (!held || !storage) return
      held = false
      try {
        if (read()?.tab === tab) storage.removeItem(LOCK_KEY)
      } catch {
        // Nothing to undo.
      }
    },
    prime() {
      ask()
    },
    drop() {
      holding = false
      letGo?.()
      letGo = null
    },
  }
}
