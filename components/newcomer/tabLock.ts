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
    options: { ifAvailable?: boolean; signal?: AbortSignal },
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
 * The browser answers the ask a moment later: until then this tab does not
 * hold the lock and no other tab is known to (`asking`), and a press waits
 * for the answer. A request that fails answers too, with no lock.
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
): TabLock & {
  prime(): Promise<void>
  asking(): Promise<void> | null
  drop(): void
  onHeld(listener: () => void): void
} {
  // Web Locks: held from the sheet's opening until the flow lets it go.
  let holding = false
  let asking = false
  /** Whether the lock is this tab's is known. */
  let answered: Promise<void> = Promise.resolve()
  let letGo: (() => void) | null = null
  // Another tab had it when this sheet opened: this tab waits for it while
  // the sheet is open, so its next press goes on once that tab lets go.
  let waiting: AbortController | null = null
  let heard: (() => void) | null = null
  /** Let go while its request had no answer yet: a lock it is granted then
   * goes back at once, and nothing waits for it. A new ask wants it again. */
  let unwanted = false
  const hold = () => {
    holding = true
    // Kept until the flow lets it go (`drop`), or the page goes.
    return new Promise<void>((resolve) => {
      letGo = resolve
    })
  }
  const ask = (): Promise<void> => {
    const manager = locks()
    if (asking) unwanted = false
    if (!manager || holding || asking || waiting) return answered
    asking = true
    let answer = () => {}
    answered = new Promise((done) => (answer = done))
    manager
      .request(LOCK_KEY, { ifAvailable: true }, (lock) => {
        asking = false
        answer()
        if (unwanted) {
          unwanted = false
          return undefined
        }
        if (lock) {
          const held = hold()
          // A press that read this tab as without it meanwhile, and said
          // "another tab", hears that it is this tab's.
          heard?.()
          return held
        }
        const wait = new AbortController()
        waiting = wait
        manager
          .request(LOCK_KEY, { signal: wait.signal }, (granted) => {
            // Let go (`drop`) before this grant: it goes back at once.
            if (waiting !== wait) return undefined
            waiting = null
            if (!granted) return undefined
            const held = hold()
            heard?.()
            return held
          })
          .catch(() => {
            if (waiting === wait) waiting = null
          })
        return undefined
      })
      .catch(() => {
        asking = false
        unwanted = false
        answer()
      })
    return answered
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
        void ask()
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
    prime: ask,
    asking: () => (asking ? answered : null),
    onHeld(listener) {
      heard = listener
    },
    drop() {
      if (asking) unwanted = true
      waiting?.abort()
      waiting = null
      holding = false
      letGo?.()
      letGo = null
    },
  }
}
