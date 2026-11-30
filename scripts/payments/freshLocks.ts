import { createWebLocks } from '../browser/webLocks'

/**
 * A new stand-in on `navigator.locks`, as a new browser would start: a test
 * whose tip never ends would otherwise hold its lock into the next test.
 */
export function freshWebLocks(): void {
  Object.defineProperty(globalThis.navigator, 'locks', {
    value: createWebLocks(),
    configurable: true,
  })
}
