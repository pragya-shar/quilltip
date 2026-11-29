/**
 * A stand-in for a browser's Web Locks (`navigator.locks`) for unit tests:
 * exclusive locks by name, `ifAvailable`, released when the callback ends
 * or throws. One manager stands for every tab of one browser.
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
      options: { ifAvailable?: boolean },
      callback: Callback
    ): Promise<unknown> {
      if (held.has(name)) {
        if (options.ifAvailable) return callback(null)
        await new Promise<void>((resolve) =>
          waiting.set(name, [...(waiting.get(name) ?? []), resolve])
        )
      } else held.add(name)
      try {
        return await callback({ name })
      } finally {
        release(name)
      }
    },
  }
}

/** Puts a stand-in on `navigator.locks` when the environment has none.
 * `fresh`: replace it even then, as a new browser would start (a test whose
 * tip never ends would otherwise hold its lock into the next test). */
export function installWebLocks(fresh = false): void {
  const nav = globalThis.navigator as { locks?: unknown } | undefined
  if (nav && nav.locks && !fresh) return
  const locks = createWebLocks()
  if (nav)
    Object.defineProperty(nav, 'locks', { value: locks, configurable: true })
  else
    Object.defineProperty(globalThis, 'navigator', {
      value: { locks },
      configurable: true,
    })
}
