// @vitest-environment happy-dom
// The account check on the session token the Convex client hands its
// connection (lib/auth/gatedClient.ts, lib/auth/accountMove.ts), and the
// app's auth provider that makes the connection fetch again when the stored
// token moves (components/providers/AuthSessionProvider.tsx). The connection
// acts as the account it took, or as nobody: a token that names another
// account, with no sign-out between, is never handed over.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ token: null as string | null }))
const gate = vi.hoisted(() => ({
  handed: null as string | null,
  moved: false,
  rechecks: 0,
  drops: 0,
  forgets: 0,
  recheck(drop = false) {
    gate.rechecks++
    if (drop) gate.drops++
  },
  forget() {
    gate.forgets++
  },
}))

vi.mock('@convex-dev/auth/react', () => ({ useAuthToken: () => auth.token }))
vi.mock('convex/react', async (original) => ({
  ...(await original<typeof import('convex/react')>()),
  useConvex: () => gate,
  useConvexAuth: () => ({
    isLoading: false,
    isAuthenticated: auth.token !== null,
  }),
}))
vi.mock('next/navigation', () => ({ usePathname: () => '/' }))

const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

let reloads: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  vi.resetModules()
  sessionStorage.clear()
  reloads = vi.fn<() => void>()
  vi.spyOn(window.location, 'reload').mockImplementation(reloads)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** A client with a fake socket that never opens: the token fetch and the
 * signed-out answer run, nothing reaches a server. */
async function client() {
  const { GatedConvexClient } = await import('@/lib/auth/gatedClient')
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
function connect(c: Awaited<ReturnType<typeof client>>) {
  const stored = { token: null as string | null }
  const answers: boolean[] = []
  c.setAuth(
    async () => stored.token,
    (on) => answers.push(on)
  )
  return { stored, answers }
}

describe('the token the client hands its connection', () => {
  it('a first token, a refresh and a new session of the same account: handed over', async () => {
    const c = await client()
    const { stored } = connect(c)
    for (const next of [token('x|s1'), token('x|s1'), token('x|s2')]) {
      stored.token = next
      c.recheck()
      await vi.waitFor(() => expect(c.handed).toBe(next))
    }
    expect(c.moved).toBe(false)
    expect(reloads).not.toHaveBeenCalled()
    c.close()
  })

  it('another account with no sign-out between: none, the client reports signed out, and the page asks to load once', async () => {
    const c = await client()
    const { stored, answers } = connect(c)
    stored.token = token('x|s1')
    c.recheck()
    await vi.waitFor(() => expect(c.handed).toBe(token('x|s1')))
    stored.token = token('y|s2')
    c.recheck()
    await vi.waitFor(() => expect(answers).toContain(false))
    expect(c.handed).toBe(token('x|s1'))
    expect(c.moved).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)
    // A later fetch, even for the first account, stays held back.
    stored.token = token('x|s1')
    c.recheck()
    await new Promise((done) => setTimeout(done, 20))
    expect(c.handed).toBe(token('x|s1'))
    expect(c.moved).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)
    // Signed out: its later asks stop (they would reach the next test).
    c.forget()
    c.close()
  })

  it('a sign-out, then another account: handed over', async () => {
    const c = await client()
    const { stored } = connect(c)
    stored.token = token('x|s1')
    c.recheck()
    await vi.waitFor(() => expect(c.handed).toBe(token('x|s1')))
    c.forget()
    stored.token = token('y|s2')
    c.recheck()
    await vi.waitFor(() => expect(c.handed).toBe(token('y|s2')))
    expect(c.moved).toBe(false)
    expect(reloads).not.toHaveBeenCalled()
    c.close()
  })
})

describe('a fetch again for another account', () => {
  it('ends the connection’s session before the fetch, so no paused clear is lost', async () => {
    const c = await client()
    const { stored } = connect(c)
    const order: string[] = []
    const clear = c.clearAuth.bind(c)
    c.clearAuth = () => {
      order.push('clear')
      clear()
    }
    stored.token = token('x|s1')
    c.recheck()
    await vi.waitFor(() => expect(c.handed).toBe(token('x|s1')))
    expect(order).toEqual([])
    stored.token = token('y|s2')
    c.recheck(true)
    order.push('fetch')
    expect(order).toEqual(['clear', 'fetch'])
    await vi.waitFor(() => expect(c.moved).toBe(true))
    c.forget()
    c.close()
  })
})

describe('a reload the reader refused', () => {
  it('the page stays signed out here and asks again when it is next focused or shown', async () => {
    const { admit } = await import('@/lib/auth/accountMove')
    const g = { handed: token('x|s1'), moved: false, recheck: () => {} }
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

describe('the provider, as the stored token changes under a live page', () => {
  let root: Root
  let host: HTMLElement

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    Object.assign(gate, {
      handed: null,
      moved: false,
      rechecks: 0,
      drops: 0,
      forgets: 0,
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  /** Renders the provider with each token in turn; the connection takes
   * each token the provider does not hold back. */
  async function run(tokens: (string | null)[]) {
    const { AuthSessionProvider } =
      await import('@/components/providers/AuthSessionProvider')
    for (const next of tokens) {
      auth.token = next
      await act(async () =>
        root.render(createElement(AuthSessionProvider, null, 'page'))
      )
      await act(() => new Promise((done) => setTimeout(done, 0)))
      // The connection takes a token of the account it holds, or a first.
      const held = gate.handed?.split('.')[1]
      const holds = held
        ? (JSON.parse(atob(held)) as { sub: string }).sub.split('|')[0]
        : null
      const names = next?.split('.')[1]
      const account = names
        ? (JSON.parse(atob(names)) as { sub: string }).sub.split('|')[0]
        : null
      if (next !== null && (holds === null || holds === account))
        gate.handed = next
    }
  }

  it('to another account with no sign-out between: the connection ends its session, then fetches again through the check', async () => {
    await run([token('x|s1'), token('y|s2')])
    expect(gate.rechecks).toBe(1)
    expect(gate.drops).toBe(1)
  })

  it('a refresh: no new fetch', async () => {
    await run([token('x|s1'), `${token('x|s1')}2`, token('x|s1')])
    expect(gate.rechecks).toBe(0)
  })

  it('a new session of the same account: the connection fetches it at once', async () => {
    await run([token('x|s1'), token('x|s2'), token('x|s3')])
    expect(gate.rechecks).toBe(2)
    expect(gate.drops).toBe(0)
  })

  it('a sign-out: the next account starts afresh', async () => {
    await run([token('x|s1'), null])
    expect(gate.forgets).toBe(1)
    expect(gate.rechecks).toBe(0)
  })

  it('once moved: no new fetch', async () => {
    gate.moved = true
    gate.handed = token('x|s1')
    await run([token('y|s2')])
    expect(gate.rechecks).toBe(0)
  })
})
