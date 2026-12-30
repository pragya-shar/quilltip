import { createWebLocks } from '../browser/webLocks'

/**
 * One browser's locks, and how a page gets them from it: in the browser's own
 * time. `page` asks for a lock `ms` after the page does, so another tab, which
 * asks `browser` itself, can be given it first.
 */
export function createLateLocks() {
  const browser = createWebLocks()
  const late = { ms: 0 }
  const page: typeof browser = {
    held: browser.held,
    async request(name, options, callback) {
      if (!options.ifAvailable && late.ms > 0)
        await new Promise((resolve) => setTimeout(resolve, late.ms))
      return browser.request(name, options, callback)
    },
  }
  return { browser, page, late }
}

export function browserGives(locks: unknown): void {
  Object.defineProperty(globalThis.navigator, 'locks', {
    value: locks,
    configurable: true,
  })
}
