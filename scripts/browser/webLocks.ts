/**
 * A stand-in for a browser's Web Locks (`navigator.locks`) for unit tests:
 * exclusive locks by name, `ifAvailable`, `signal` for a wait, the callback
 * started in a later task, released when the callback ends or throws. One manager stands for every tab of one browser.
 * happy-dom's `navigator.locks` is null, so suites that run browser code
 * there install this one (`installWebLocks`).
 */
type Callback = (lock: { name: string } | null) => Promise<unknown> | unknown

export function createWebLocks() {
  const held = new Set<string>()
  const waiting = new Map<string, (() => void)[]>()
  const release = (name: string) => {
    const next = waiting.get(name)?.shift()
    if (next) next()
    else held.delete(name)
  }
  return {
    held,
    async request(
      name: string,
      options: { ifAvailable?: boolean; signal?: AbortSignal },
      callback: Callback
    ): Promise<unknown> {
      // As Web Locks do: a signal never goes with ifAvailable.
      if (options.signal && options.ifAvailable)
        throw new DOMException(
          'signal cannot be used with steal or ifAvailable',
          'NotSupportedError'
        )
      if (options.signal?.aborted)
        throw new DOMException('aborted', 'AbortError')
      if (held.has(name)) {
        if (options.ifAvailable) {
          await Promise.resolve()
          return callback(null)
        }
        await new Promise<void>((resolve, reject) => {
          const wake = () => resolve()
          waiting.set(name, [...(waiting.get(name) ?? []), wake])
          options.signal?.addEventListener('abort', () => {
            waiting.set(
              name,
              (waiting.get(name) ?? []).filter((w) => w !== wake)
            )
            reject(new DOMException('aborted', 'AbortError'))
          })
        })
      } else held.add(name)
      try {
        // As Web Locks do, the callback starts in a later task.
        await new Promise((r) => setTimeout(r, 0))
        return await callback({ name })
      } finally {
        release(name)
      }
    },
  }
}

/** Puts a stand-in on `navigator.locks` when the environment has none. */
export function installWebLocks(): void {
  const nav = globalThis.navigator as { locks?: unknown } | undefined
  if (nav && nav.locks) return
  const locks = createWebLocks()
  if (nav)
    Object.defineProperty(nav, 'locks', { value: locks, configurable: true })
  else
    Object.defineProperty(globalThis, 'navigator', {
      value: { locks },
      configurable: true,
    })
}
