/**
 * One lock across every tab of this site in this browser (Web Locks,
 * `navigator.locks`). Used so two tabs never run the same queued tip
 * (`quilltip:tip:<id>`, lib/payments/send-queue.ts) and never reserve the
 * same device key (`quilltip:tab-key:<tab>|<reader>`, Add money).
 *
 * - `ran: true`: `fn` ran while this tab held the lock; its value.
 * - `ran: false, reason: 'held'`: only with `ifAvailable`: another tab holds
 *   it now, and `fn` did not run.
 * - `ran: false, reason: 'unsupported'`: this browser has no Web Locks, or
 *   the request itself failed: `fn` did not run. Callers send nothing then.
 *
 * No timeout: the browser releases a lock when its tab closes. A throw in
 * `fn` releases the lock and rejects.
 *
 * A browser without Web Locks (`crossTabLocksSupported()` false) cannot
 * keep two tabs apart, so it gets no quick tips: the balance tip queue
 * sends nothing there (an unsent tip reads "not sent"; one signed by an
 * earlier page stays "checking" until the server answers for it), and Add
 * money offers money only, with no device key.
 */
export type CrossTabLockResult<T> =
  | { ran: true; value: T }
  | { ran: false; reason: 'held' | 'unsupported' }

export type LockManagerLike = {
  request(
    name: string,
    options: { mode?: 'exclusive'; ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<unknown> | unknown
  ): Promise<unknown>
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

export async function withCrossTabLock<T>(
  name: string,
  fn: () => Promise<T>,
  options: {
    ifAvailable?: boolean
    /** The browser's lock manager; a stand-in in tests. */
    locks?: LockManagerLike | null
  } = {}
): Promise<CrossTabLockResult<T>> {
  const locks = options.locks === undefined ? lockManager() : options.locks
  if (!locks) return { ran: false, reason: 'unsupported' }
  let ran = false
  let value: T | undefined
  // A throw in `fn` is kept apart from a failure of the request itself.
  let failed: { error: unknown } | null = null
  try {
    await locks.request(
      name,
      { mode: 'exclusive', ifAvailable: options.ifAvailable === true },
      async (lock) => {
        if (lock === null) return
        ran = true
        try {
          value = await fn()
        } catch (error) {
          failed = { error }
        }
      }
    )
  } catch {
    if (!ran) return { ran: false, reason: 'unsupported' }
  }
  if (failed) throw (failed as { error: unknown }).error
  if (!ran) return { ran: false, reason: 'held' }
  return { ran: true, value: value as T }
}
