// @vitest-environment happy-dom
// When the connection asks for a new session token
// (components/providers/AuthSessionProvider.tsx), on a real Convex client
// with a fake socket the test answers for the server. A page that starts
// signed out keeps the token of its own sign-in until shortly before it
// ends. A page that starts with a stored token asks for a new one at once,
// which is how it finds that its session was ended on another device. So does
// a page whose storage cannot be read: it cannot tell how it started.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'

const ADDRESS = 'https://local.convex.cloud'
const KEY = `__convexAuthJWT_${ADDRESS.replace(/[^a-zA-Z0-9]/g, '')}`
/** The client asks this long before a token ends (its own default). */
const LEEWAY_SECONDS = 10

const now = () => Date.now() / 1000
/** A token of one account that ends `seconds` from now. */
const token = (name: string, seconds = 3600) =>
  `h.${Buffer.from(
    JSON.stringify({
      sub: 'x|s1',
      name,
      iat: now() + seconds - 3600,
      exp: now() + seconds,
    })
  ).toString('base64url')}.s`

type Frame = { type: string; tokenType?: string; value?: string }
let sockets: FakeSocket[] = []
class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  frames: Frame[] = []
  onopen?: () => void
  onclose?: (event: { code: number; reason: string }) => void
  onmessage?: (event: { data: string }) => void
  onerror?: unknown
  constructor() {
    sockets.push(this)
    setTimeout(() => {
      if (this.readyState !== 0) return
      this.readyState = 1
      this.onopen?.()
    }, 0)
  }
  send(data: string) {
    this.frames.push(JSON.parse(data) as Frame)
  }
  close() {
    this.readyState = 3
    setTimeout(() => this.onclose?.({ code: 1000, reason: '' }), 0)
  }
  addEventListener() {}
  removeEventListener() {}
}

/** The tokens sent on every socket, in order; undefined for none. */
const sent = () =>
  sockets
    .flatMap((socket) => socket.frames)
    .filter((frame) => frame.type === 'Authenticate')
    .map((frame) => frame.value)

const version = (identity: number) => ({
  querySet: 0,
  identity,
  ts: 'AAAAAAAAAAA=',
})
const say = (message: object) =>
  sockets.at(-1)!.onmessage!({ data: JSON.stringify(message) })
/** The server takes the token it was sent. */
const accept = () =>
  say({
    type: 'Transition',
    startVersion: version(0),
    endVersion: version(1),
    modifications: [],
    clientClockSkew: 0,
  })
/** The server refuses the token it was sent. */
const refuse = () =>
  say({
    type: 'AuthError',
    error: 'the token is refused',
    baseVersion: 0,
    authUpdateAttempted: true,
  })

const clients: GatedConvexClient[] = []
/** What a page that lets its account go replaces
 * (lib/auth/retiredSessionWrites.ts). */
const setItem = Storage.prototype.setItem
beforeEach(async () => {
  vi.resetModules()
  sockets = []
  localStorage.clear()
  // What the client loads its account check through, loaded once ahead.
  await import('@/shell/signOut/session')
}, 20_000)
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Storage.prototype.setItem = setItem
  for (const client of clients.splice(0)) {
    // Its listener stays on the window: it hears nothing of a later test.
    client.storage = undefined
    await client.close()
  }
})

/** A page's client, its socket the fake one. */
async function open() {
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  const client = new GatedConvexClient(ADDRESS, {
    webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
    logger: false,
  })
  clients.push(client)
  return client
}

/**
 * A page load with `stored` in storage, then `held` as its session (the
 * stored one, or the one a sign-in on the page stored), sent to the server.
 * `renewed` is what a request for a new token answers.
 */
async function load(
  stored: string | null,
  held: string,
  renewed: () => string | null | Promise<string | null>
) {
  if (stored) localStorage.setItem(KEY, stored)
  const client = await open()
  localStorage.setItem(KEY, held)
  const asked: number[] = []
  const signedIn: boolean[] = []
  client.setAuth(
    async ({ forceRefreshToken }) => {
      if (!forceRefreshToken) return held
      asked.push(Date.now())
      return renewed()
    },
    (is) => signedIn.push(is)
  )
  await vi.waitFor(() => expect(sent()).toEqual([held]), { timeout: 5_000 })
  return { asked, signedIn, client }
}

/** Time on a moved clock, on a connection the server keeps up: the client
 * reconnects when it hears nothing for a while. */
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 10_000) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 10_000))
    say({ type: 'Ping' })
  }
}

const settle = (ms = 50) => new Promise((done) => setTimeout(done, ms))

describe('a page that starts signed out', () => {
  it('sends the token of its sign-in once and asks for no other', async () => {
    const { asked, signedIn, client } = await load(null, token('a'), () =>
      token('b')
    )
    expect(client.keepsToken).toBe(true)
    accept()
    await settle()
    expect(signedIn).toEqual([true])
    expect(asked).toEqual([])
    expect(sent()).toHaveLength(1)
  })

  it('asks for a new token before the one it holds ends', async () => {
    const next = token('b')
    const held = token('a', LEEWAY_SECONDS + 0.4)
    const { asked, signedIn } = await load(null, held, () => next)
    accept()
    await settle()
    expect(asked).toEqual([])
    await vi.waitFor(() => expect(sent()).toEqual([held, next]), {
      timeout: 2_000,
    })
    expect(asked).toHaveLength(1)
    expect(signedIn).toEqual([true])
  })

  it('asks at once when the server refuses the token', async () => {
    const next = token('b')
    const { asked } = await load(null, token('a'), () => next)
    refuse()
    await vi.waitFor(() => expect(sent()).toContain(next))
    expect(asked).toHaveLength(1)
  })

  it('whose one refresh, just before the hour, is under way when another tab signs out: the answer is neither stored nor sent, and the page loads once', async () => {
    vi.useFakeTimers()
    const reload = vi
      .spyOn(window.location, 'reload')
      .mockImplementation(() => {})
    let release!: () => void
    const free = new Promise<void>((done) => (release = done))
    const next = token('b')
    let stored = 0
    const held = token('a')
    const { asked, client } = await load(null, held, async () => {
      await free
      // The auth library stores a refresh's answer before it hands it on.
      Storage.prototype.setItem.call(localStorage, KEY, next)
      stored += 1
      return next
    })
    accept()
    await pass(59 * 60_000)
    expect(asked).toEqual([])
    await pass(60_000 - LEEWAY_SECONDS * 1000)
    expect(asked).toHaveLength(1)

    localStorage.removeItem(KEY)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: null,
        storageArea: localStorage,
      })
    )
    expect(client.retired).toBe(true)
    release()
    await vi.waitFor(() => expect(stored).toBe(1))
    await vi.advanceTimersByTimeAsync(2 * 3_600_000)
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(sent()).toEqual([held])
    expect(sockets).toHaveLength(1)
    expect(asked).toHaveLength(1)
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('a page that cannot tell how it started', () => {
  it('asks for a new token as soon as the server takes the one it holds, where the browser refuses storage', async () => {
    const refused = vi
      .spyOn(window, 'localStorage', 'get')
      .mockImplementationOnce(() => {
        throw new DOMException('refused', 'SecurityError')
      })
    const held = token('a')
    const next = token('b')
    const { asked, client } = await load(null, held, () => next)
    expect(refused).toHaveBeenCalled()
    expect(client.keepsToken).toBe(false)
    accept()
    await vi.waitFor(() => expect(sent()).toEqual([held, next]))
    expect(asked).toHaveLength(1)
  })

  it('keeps no token on the server, where there is no window', async () => {
    await import('@/components/providers/AuthSessionProvider')
    vi.stubGlobal('window', undefined)
    expect((await open()).keepsToken).toBe(false)
  })
})

describe('a page that starts with a stored token', () => {
  it('asks for a new one as soon as the server takes it', async () => {
    const held = token('a')
    const next = token('b')
    const { asked, signedIn, client } = await load(held, held, () => next)
    expect(client.keepsToken).toBe(false)
    accept()
    await vi.waitFor(() => expect(sent()).toEqual([held, next]))
    expect(asked).toHaveLength(1)
    expect(signedIn).toEqual([true])
  })

  it('is signed out at once when its session was ended elsewhere, though the token has not ended', async () => {
    const held = token('a')
    const { signedIn } = await load(held, held, () => null)
    accept()
    await vi.waitFor(() => expect(signedIn).toEqual([true, false]))
    // The last one carries no token: the connection is nobody's.
    expect(sent()).toEqual([held, undefined])
  })

  it('is signed out when the server refuses the token and none comes in its place', async () => {
    const held = token('a', -60)
    const { asked, signedIn } = await load(held, held, () => null)
    refuse()
    await vi.waitFor(() => expect(signedIn).toEqual([false]))
    expect(asked).toHaveLength(1)
  })
})
