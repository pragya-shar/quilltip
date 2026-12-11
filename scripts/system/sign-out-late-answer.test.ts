// @vitest-environment happy-dom
// A sign-out erases only the session it was started for
// (shell/signOut/thisDevice.ts): when its server answer comes late, or the
// page goes, after a later sign-in stored another session here, that
// session stays. A refresh of the same session, or a token that cannot be
// read, is erased as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signOutHere } from '@/shell/signOut/session'
import {
  SIGN_OUT_SERVER_LIMIT_MS,
  eraseStoredSession,
  guardLateErase,
} from '@/shell/signOut/thisDevice'

const TOKEN = '__convexAuthJWT_example'
const REFRESH = '__convexAuthRefreshToken_example'
const token = (sub: string, n = 1) =>
  `h.${Buffer.from(JSON.stringify({ sub, n })).toString('base64url')}.s`
/** Storage as a browser has it: the methods on the prototype, called on
 * the one object (happy-dom binds them to the object instead). */
class BrowserStorage {
  #map = new Map<string, string>()
  get length() {
    return this.#map.size
  }
  key(i: number) {
    return [...this.#map.keys()][i] ?? null
  }
  getItem(k: string) {
    return this.#map.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.#map.set(k, String(v))
  }
  removeItem(k: string) {
    this.#map.delete(k)
  }
  clear() {
    this.#map.clear()
  }
}
let localStorage: BrowserStorage
const X = token('x|s1')
const Y = token('y|s2')

beforeEach(() => {
  localStorage = new BrowserStorage()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('an erase for one session', () => {
  it('leaves another session stored since', () => {
    localStorage.setItem(TOKEN, Y)
    localStorage.setItem(REFRESH, 'ry')
    expect(eraseStoredSession(localStorage, X)).toBe(true)
    expect(localStorage.getItem(TOKEN)).toBe(Y)
    expect(localStorage.getItem(REFRESH)).toBe('ry')
  })

  it('erases a refresh of the same session, and a token that cannot be read', () => {
    localStorage.setItem(TOKEN, token('x|s1', 2))
    localStorage.setItem(REFRESH, 'r')
    expect(eraseStoredSession(localStorage, X)).toBe(true)
    expect(localStorage.length).toBe(0)
    localStorage.setItem(TOKEN, 'unreadable')
    expect(eraseStoredSession(localStorage, X)).toBe(true)
    expect(localStorage.length).toBe(0)
  })
})

describe('the library’s erase while a late sign-out is pending', () => {
  it('removes only the session the sign-out was started for, until it settles', async () => {
    localStorage.setItem(TOKEN, X)
    let settle!: () => void
    const settled = new Promise<void>((done) => (settle = done))
    guardLateErase(localStorage, X, settled)
    // A later sign-in stores Y; the late answer's erase leaves it.
    localStorage.setItem(TOKEN, Y)
    localStorage.removeItem(TOKEN)
    expect(localStorage.getItem(TOKEN)).toBe(Y)
    // Other keys are not held.
    localStorage.setItem('other', '1')
    localStorage.removeItem('other')
    expect(localStorage.getItem('other')).toBeNull()
    // Another storage object is not held.
    const other = new BrowserStorage()
    other.setItem(TOKEN, Y)
    other.removeItem(TOKEN)
    expect(other.getItem(TOKEN)).toBeNull()
    settle()
    await vi.advanceTimersByTimeAsync(0)
    localStorage.removeItem(TOKEN)
    expect(localStorage.getItem(TOKEN)).toBeNull()
  })
})

describe('a sign-out past its limit, then a sign-in as another account', () => {
  it('its late answer and the page leaving keep the new session', async () => {
    vi.stubGlobal('navigator', { locks: undefined })
    localStorage.setItem(TOKEN, X)
    localStorage.setItem(REFRESH, 'rx')
    let answer!: () => void
    // Convex Auth's sign-out: on the server's answer, it erases whatever
    // is stored then.
    const signOut = () =>
      new Promise<void>((done) => (answer = done)).then(() => {
        localStorage.removeItem(TOKEN)
        localStorage.removeItem(REFRESH)
      })
    const outcome = signOutHere(
      signOut,
      localStorage,
      { userId: null },
      async () => {},
      null
    )
    await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS + 10)
    expect(await outcome).toBe('this-device')
    expect(localStorage.getItem(TOKEN)).toBeNull()
    // Y signs in here.
    localStorage.setItem(TOKEN, Y)
    localStorage.setItem(REFRESH, 'ry')
    answer()
    await vi.advanceTimersByTimeAsync(0)
    window.dispatchEvent(new Event('pagehide'))
    expect(localStorage.getItem(TOKEN)).toBe(Y)
    expect(localStorage.getItem(REFRESH)).toBe('ry')
  })
})
