/**
 * One lock across every tab of this site in this browser (Web Locks,
 * `navigator.locks`). Used so two tabs never run the same queued tip
 * (`tipLockName`, lib/payments/send-queue.ts) and never reserve the same
 * device key (Add money). Build every name with `crossTabLockName`.
 *
 * - `ran: true`: `fn` ran to its end while this tab held the lock; its value.
 * - `ran: false, reason: 'held'`: only with `ifAvailable`: another tab holds
 *   it now, and `fn` did not run. Another tab owns the work: not a failure.
 * - `ran: false, reason: 'unsupported'`: this browser has no Web Locks, or
 *   the request itself failed before `fn` started: `fn` did not run.
 *   Callers then do nothing that needs the lock.
 * - `ran: false, reason: 'aborted'`: `signal` ended the wait; `fn` did not
 *   run. With `ifAvailable` the signal is not passed on (Web Locks refuse
 *   the two together; such a request never waits), but it is still
 *   honoured: aborted before the grant starts `fn`, `fn` never runs.
 * - `ran: false, reason: 'lost'`: the lock was taken away after `fn`
 *   started (another context stole it, or the page is being torn down).
 *   `fn` may still be running: its outcome is not known here.
 *
 * Rules for callers:
 * - The lock stops two runs at once, not one run after another: a plain
 *   waiter (no `ifAvailable`) runs `fn` again after the holder ends. Use
 *   `ifAvailable`, or read the work's stored state again inside `fn`.
 * - Never nest the same name in one tab: the inner call waits for ever.
 * - No timeout: the browser releases a lock when its tab closes; a frozen
 *   tab keeps it. Never wait without a bound: use `ifAvailable` or `signal`.
 * - A throw in `fn` releases the lock and rejects.
 *
 * A browser without Web Locks (`crossTabLocksSupported()` false) cannot
 * keep two tabs apart, so it gets no quick tips: the balance tip queue
 * sends nothing there (an unsent tip reads "not sent"; one signed by an
 * earlier page stays "checking" until the server answers for it), and Add
 * money offers money only, with no device key.
 */
export type CrossTabLockResult<T> =
  | { ran: true; value: T }
  | { ran: false; reason: 'held' | 'unsupported' | 'aborted' | 'lost' }

export type LockManagerLike = {
  request(
    name: string,
    options: {
      mode?: 'exclusive'
      ifAvailable?: boolean
      /** Takes the lock from its holder, whose request then rejects. */
      steal?: boolean
      signal?: AbortSignal
    },
    callback: (lock: unknown) => Promise<unknown> | unknown
  ): Promise<unknown>
}

/**
 * A lock name: `quilltip:<kind>:<part>|<part>…`, each part encoded, so no
 * two different sets of parts give one name.
 */
export function crossTabLockName(kind: string, ...parts: string[]): string {
  return `quilltip:${encodeURIComponent(kind)}:${parts
    .map(encodeURIComponent)
    .join('|')}`
}

function lockManager(): LockManagerLike | null {
  try {
    const locks = (globalThis.navigator as { locks?: LockManagerLike })?.locks
    return locks && typeof locks.request === 'function' ? locks : null
  } catch {
    return null
  }
}

/** Whether this browser can hold a lock across tabs. */
export function crossTabLocksSupported(): boolean {
  return lockManager() !== null
}

/** This browser's lock manager, or null when it has none. */
export function crossTabLocks(): LockManagerLike | null {
  return lockManager()
}

export async function withCrossTabLock<T>(
  name: string,
  fn: () => Promise<T>,
  options: {
    ifAvailable?: boolean
    /** Ends a wait for the lock; never ends `fn` once it started. */
    signal?: AbortSignal
    /** The browser's lock manager; a stand-in in tests. */
    locks?: LockManagerLike | null
  } = {}
): Promise<CrossTabLockResult<T>> {
  const locks = options.locks === undefined ? lockManager() : options.locks
  if (!locks || typeof locks.request !== 'function')
    return { ran: false, reason: 'unsupported' }
  // Cancelled before anything started: in every mode, `fn` never runs.
  if (options.signal?.aborted) return { ran: false, reason: 'aborted' }
  let cancelled = false
  let ran = false
  let done = false
  let value: T | undefined
  // A throw in `fn` is kept apart from a failure of the request itself.
  let failed: { error: unknown } | null = null
  try {
    await locks.request(
      name,
      {
        mode: 'exclusive',
        ifAvailable: options.ifAvailable === true,
        // Web Locks refuse a signal beside `ifAvailable` (NotSupportedError);
        // such a request never waits, so there is nothing to abort.
        ...(options.signal && !options.ifAvailable
          ? { signal: options.signal }
          : {}),
      },
      async (lock) => {
        if (lock === null) return
        // The caller's cancellation, honoured here too: with `ifAvailable`
        // the signal is not given to the browser.
        if (options.signal?.aborted) {
          cancelled = true
          return
        }
        ran = true
        try {
          value = await fn()
        } catch (error) {
          failed = { error }
        } finally {
          done = true
        }
      }
    )
  } catch {
    if (ran) return { ran: false, reason: 'lost' }
    return {
      ran: false,
      reason: options.signal?.aborted ? 'aborted' : 'unsupported',
    }
  }
  if (failed) throw (failed as { error: unknown }).error
  if (cancelled) return { ran: false, reason: 'aborted' }
  if (!ran) return { ran: false, reason: 'held' }
  // The request ended before `fn` did: the lock was not held to the end.
  if (!done) return { ran: false, reason: 'lost' }
  return { ran: true, value: value as T }
}

/** Names this page holds, per lock manager (one per page in a browser). */
const holdings = new WeakMap<LockManagerLike, Map<string, () => void>>()

function heldBy(locks: LockManagerLike): Map<string, () => void> {
  let names = holdings.get(locks)
  if (!names) holdings.set(locks, (names = new Map()))
  return names
}

/**
 * Takes `name` if no other tab holds it, and keeps it until this page
 * closes or `releaseCrossTabLock(name)`: a claim between open pages.
 * - `taken`: this call took it. Only such a caller may release it.
 * - `mine`: this page held it already, from an earlier call.
 * - `held`: another page holds it.
 * - `unsupported`: no Web Locks, or the request failed.
 * A closed page's claim must be kept elsewhere (storage). Never waits.
 */
export async function holdCrossTabLock(
  name: string,
  locks: LockManagerLike | null = lockManager()
): Promise<'taken' | 'mine' | 'held' | 'unsupported'> {
  if (!locks || typeof locks.request !== 'function') return 'unsupported'
  const holding = heldBy(locks)
  if (holding.has(name)) return 'mine'
  return new Promise((resolve) => {
    try {
      locks
        .request(name, { mode: 'exclusive', ifAvailable: true }, (lock) => {
          if (lock === null) return resolve('held')
          return new Promise<void>((release) => {
            holding.set(name, release)
            resolve('taken')
          })
        })
        .catch(() => {
          // Refused before it was granted, or taken away since.
          holding.delete(name)
          resolve('unsupported')
        })
    } catch {
      resolve('unsupported')
    }
  })
}

/** Frees a name this page holds with `holdCrossTabLock`. */
export function releaseCrossTabLock(
  name: string,
  locks: LockManagerLike | null = lockManager()
): void {
  if (!locks) return
  const holding = heldBy(locks)
  const release = holding.get(name)
  holding.delete(name)
  release?.()
}
