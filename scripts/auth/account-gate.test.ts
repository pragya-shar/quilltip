// @vitest-environment happy-dom
// The account check on the session token the Convex client hands its
// connection (components/providers/AuthSessionProvider.tsx, lib/auth/accountMove.ts): the
// connection acts as the account it took, or as nobody. A token that names
// another account, with no sign-out between, is never handed over; a token
// another tab stores is checked at once; a sign-out starts afresh.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

let reloads: ReturnType<typeof vi.fn<() => void>>
let recheck: typeof import('@/lib/auth/accountMove').recheck
/** The page listeners each test added, removed after it: a client from
 * one test must not hear the next test's storage. */
let added: [string, EventListenerOrEventListenerObject][] = []

beforeEach(() => {
  vi.resetModules()
  sessionStorage.clear()
  reloads = vi.fn<() => void>()
  vi.spyOn(window.location, 'reload').mockImplementation(reloads)
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?) => {
      added.push([type, listener])
      add(type, listener, options)
    }
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const [type, listener] of added)
    window.removeEventListener(type, listener)
  added = []
})

/** A client with a fake socket that never opens: the token fetch and the
 * signed-out answer run, nothing reaches a server. */
async function client() {
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  ;({ recheck } = await import('@/lib/auth/accountMove'))
  class Closed {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSING = 2
    static CLOSED = 3
    readyState = 0
    send() {}
    close() {}
    addEventListener() {}
    removeEventListener() {}
  }
  return new GatedConvexClient('https://local.convex.cloud', {
    webSocketConstructor: Closed as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
}

/** Gives the client a fetcher that answers `stored.token`, as Convex Auth's
 * provider does, and records its authenticated answers. */
async function connect(c: Awaited<ReturnType<typeof client>>) {
  const stored = { token: null as string | null }
  const answers: boolean[] = []
  c.setAuth(
    async () => stored.token,
    (on) => answers.push(on)
  )
  await vi.waitFor(() => expect(c.config).toBeDefined())
  // The first fetch found no session yet: its answer is not the test's.
  await new Promise((done) => setTimeout(done, 20))
  answers.length = 0
  return { stored, answers }
}

describe('the token the client hands its connection', () => {
  it('a first token, a refresh and a new session of the same account: handed over', async () => {
    const c = await client()
    const { stored } = await connect(c)
    for (const next of [token('x|s1'), token('x|s1'), token('x|s2')]) {
      stored.token = next
      recheck(c)
      await vi.waitFor(() => expect(c.handed).toBe(next))
    }
    expect(c.moved).toBeFalsy()
    expect(reloads).not.toHaveBeenCalled()
    c.close()
  })

  it('another account with no sign-out between: none, the client reports signed out, and the page asks to load once', async () => {
    const c = await client()
    const { stored, answers } = await connect(c)
    stored.token = token('x|s1')
    recheck(c)
    await vi.waitFor(() => expect(c.handed).toBe(token('x|s1')))
    stored.token = token('y|s2')
    recheck(c)
    await vi.waitFor(() => expect(answers).toContain(false))
    expect(c.handed).toBe(token('x|s1'))
    expect(c.moved).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)
    // A later fetch, even for the first account, stays held back.
    stored.token = token('x|s1')
    recheck(c)
    await new Promise((done) => setTimeout(done, 20))
    expect(c.handed).toBe(token('x|s1'))
    expect(c.moved).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)
    // Signed out: its later asks stop (they would reach the next test).
    c.clearAuth()
    c.close()
  })

  it('a sign-out, then another account: handed over', async () => {
    const c = await client()
    const { stored } = await connect(c)
    stored.token = token('x|s1')
    recheck(c)
    await vi.waitFor(() => expect(c.handed).toBe(token('x|s1')))
    c.clearAuth()
    stored.token = token('y|s2')
    recheck(c)
    await vi.waitFor(() => expect(c.handed).toBe(token('y|s2')))
    expect(c.moved).toBeFalsy()
    expect(reloads).not.toHaveBeenCalled()
    c.close()
  })
})

describe('a fetch again for another account', () => {
  it('ends the connection’s session before the fetch, so no paused clear is lost', async () => {
    const c = await client()
    const { stored } = await connect(c)
    const order: string[] = []
    const clear = c.clearAuth.bind(c)
    c.clearAuth = () => {
      order.push('clear')
      clear()
    }
    stored.token = token('x|s1')
    recheck(c)
    await vi.waitFor(() => expect(c.handed).toBe(token('x|s1')))
    expect(order).toEqual([])
    stored.token = token('y|s2')
    recheck(c, true)
    order.push('fetch')
    expect(order).toEqual(['clear', 'fetch'])
    await vi.waitFor(() => expect(c.moved).toBe(true))
    c.clearAuth()
    c.close()
  })
})

describe('a reload the reader refused', () => {
  it('the page stays signed out here and asks again when it is next focused or shown', async () => {
    const { admit } = await import('@/lib/auth/accountMove')
    const g = {
      handed: token('x|s1'),
      moved: false,
      setAuth: () => {},
      clearAuth: () => {},
    }
    expect(admit(token('y|s2'), g)).toBeNull()
    expect(reloads).toHaveBeenCalledTimes(1)
    // The reader stayed ("Leave page?"): every fetch answers none.
    expect(admit(token('y|s2'), g)).toBeNull()
    expect(admit(token('x|s1'), g)).toBeNull()
    window.dispatchEvent(new Event('focus'))
    expect(reloads).toHaveBeenCalledTimes(2)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(reloads).toHaveBeenCalledTimes(3)
    // Signed out since: no more asking.
    g.moved = false
    window.dispatchEvent(new Event('focus'))
    expect(reloads).toHaveBeenCalledTimes(3)
  })
})

describe('what the client learns from the page', () => {
  /** A client that has handed X's session to its connection. */
  async function holdingX() {
    const c = await client()
    const wire = await connect(c)
    wire.stored.token = token('x|s1')
    recheck(c)
    await vi.waitFor(() => expect(c.handed).toBe(token('x|s1')))
    const fetches = vi.spyOn(c, 'setAuth')
    return { c, ...wire, fetches }
  }
  const stores = (value: string) =>
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: '__convexAuthJWT_example',
        newValue: value,
      })
    )

  it('another tab stores another account: the connection ends its session, then drops the token, at once', async () => {
    const { ConvexReactClient } = await import('convex/react')
    const order: string[] = []
    const clear = vi
      .spyOn(ConvexReactClient.prototype, 'clearAuth')
      .mockImplementation(() => void order.push('clear'))
    const { c, stored, answers, fetches } = await holdingX()
    const gated = Object.getPrototypeOf(c) as typeof c
    fetches.mockImplementation((...config) => {
      order.push('fetch')
      gated.setAuth.apply(c, config)
    })
    stored.token = token('y|s2')
    stores(token('y|s2'))
    await vi.waitFor(() => expect(answers).toContain(false))
    // The clear goes before the fetch, which pauses the connection: a clear
    // made while it is paused never reaches the server.
    expect(order).toEqual(['clear', 'fetch'])
    clear.mockRestore()
    expect(c.moved).toBe(true)
    expect(c.handed).toBe(token('x|s1'))
    expect(reloads).toHaveBeenCalledTimes(1)
    c.clearAuth()
    c.close()
  })

  it('another tab stores a new session of the same account: the connection takes it at once', async () => {
    const { c, stored } = await holdingX()
    stored.token = token('x|s2')
    stores(token('x|s2'))
    await vi.waitFor(() => expect(c.handed).toBe(token('x|s2')))
    expect(c.moved).toBeFalsy()
    c.close()
  })

  it('a refresh stored by another tab: no fetch out of turn', async () => {
    const { c, fetches } = await holdingX()
    stores(`${token('x|s1')}2`)
    await new Promise((done) => setTimeout(done, 20))
    expect(fetches).not.toHaveBeenCalled()
    c.close()
  })

  it('a sign-out here (the provider clears the connection): the next account starts afresh', async () => {
    const { c, stored } = await holdingX()
    c.moved = true
    c.clearAuth()
    expect(c.handed).toBeNull()
    expect(c.moved).toBe(false)
    stored.token = token('y|s2')
    recheck(c)
    await vi.waitFor(() => expect(c.handed).toBe(token('y|s2')))
    expect(reloads).not.toHaveBeenCalled()
    c.close()
  })
})
