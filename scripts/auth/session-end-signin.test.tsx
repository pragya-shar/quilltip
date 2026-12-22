// @vitest-environment happy-dom
// Session ending by itself in an open page (lib/auth/accountMove.ts),
// through the real @convex-dev/auth/react provider, GatedConvexClient,
// useSignIn, and accountMove. Only the socket and HTTP transport are local.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexAuthProvider, useAuthToken } from '@convex-dev/auth/react'
import { useConvex } from 'convex/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import type { useSignIn as UseSignIn } from '@/hooks/auth/useSignIn'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const ADDRESS = 'https://local.convex.cloud'
const KEY = `__convexAuthJWT_${ADDRESS.replace(/[^a-zA-Z0-9]/g, '')}`
const REFRESH = `__convexAuthRefreshToken_${ADDRESS.replace(/[^a-zA-Z0-9]/g, '')}`
const setItem = Storage.prototype.setItem

const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

type WireFrame = {
  type: string
  value?: string
  baseVersion?: number
}

let sockets: FakeSocket[] = []
class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  frames: WireFrame[] = []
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
    this.frames.push(JSON.parse(data) as WireFrame)
  }
  close() {
    this.readyState = 3
    setTimeout(() => this.onclose?.({ code: 1000, reason: '' }), 0)
  }
  addEventListener() {}
  removeEventListener() {}
}

let loads: string[]
let added: [
  string,
  EventListenerOrEventListenerObject,
  boolean | AddEventListenerOptions | undefined,
][] = []
let roots: Root[] = []
let clients: GatedConvexClient[] = []
let refreshHandler: () => Promise<Response>

beforeEach(async () => {
  vi.resetModules()
  sockets = []
  roots = []
  clients = []
  loads = []
  sessionStorage.clear()
  localStorage.clear()
  window.history.replaceState(null, '', '/article/one')
  vi.spyOn(window.location, 'reload').mockImplementation(() => {
    loads.push('reload')
  })
  vi.spyOn(window.location, 'assign').mockImplementation((to) => {
    loads.push(`assign ${new URL(String(to), location.origin).pathname}`)
  })
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?) => {
      added.push([type, listener, options])
      add(type, listener, options)
    }
  )
  refreshHandler = async () =>
    new Response(
      JSON.stringify({ status: 'success', value: { tokens: null } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => refreshHandler())
  )
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (_key: string, fn: () => Promise<unknown>) => fn(),
    },
  })
  await import('@/shell/signOut/session')
}, 20_000)

afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount())
  roots = []
  for (const client of clients) void client.close()
  clients = []
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Storage.prototype.setItem = setItem
  for (const [type, listener, options] of added)
    window.removeEventListener(type, listener, options)
  added = []
})

const settle = () => new Promise((done) => setTimeout(done, 30))

async function mountSignedIn(
  initialSub: string,
  options: { path?: string; refreshToken?: string | null } = {}
) {
  if (options.path) window.history.replaceState(null, '', options.path)
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  const { useSignIn } = await import('@/hooks/auth/useSignIn')
  const move = await import('@/lib/auth/accountMove')
  localStorage.setItem(KEY, token(initialSub))
  if (options.refreshToken !== null) {
    localStorage.setItem(
      REFRESH,
      options.refreshToken ?? `r1|${initialSub.split('|')[1]}`
    )
  }

  const gate = new GatedConvexClient(ADDRESS, {
    webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
  clients.push(gate)

  let latestSignIn!: ReturnType<typeof UseSignIn>
  let latestToken: string | null = null
  let latestClient: GatedConvexClient = gate
  const swaps: GatedConvexClient[] = []

  function Probe() {
    latestSignIn = useSignIn()
    latestToken = useAuthToken()
    latestClient = useConvex() as GatedConvexClient
    return null
  }

  function App() {
    const [client, setClient] = useState<GatedConvexClient>(gate)
    client.swap = (fresh) => {
      swaps.push(fresh)
      clients.push(fresh)
      setClient(fresh)
    }
    return (
      <ConvexAuthProvider client={client}>
        <Probe />
      </ConvexAuthProvider>
    )
  }

  const root = createRoot(document.createElement('div'))
  roots.push(root)
  await act(async () => root.render(<App />))

  await vi.waitFor(() => expect(gate.handed).toBe(token(initialSub)), {
    timeout: 5_000,
  })
  await vi.waitFor(() => expect(gate.config).toBeDefined(), { timeout: 5_000 })

  return {
    gate,
    swaps,
    move,
    signIn: () => latestSignIn,
    token: () => latestToken,
    client: () => latestClient,
  }
}

describe('checked() when a bound page holds no token', () => {
  it('session ends on an article: real refresh erases storage, retires the page, reloads once, and never reloads a second time', async () => {
    const tab = await mountSignedIn('x|s1', { path: '/article/one' })

    await act(async () => {
      const result = await tab.move.checked(tab.gate, tab.gate.config!, {
        forceRefreshToken: true,
      })
      expect(result).toBeNull()
    })
    await settle()

    expect(localStorage.getItem(KEY)).toBeNull()
    expect(localStorage.getItem(REFRESH)).toBeNull()
    expect(tab.gate.retired).toBe(true)
    expect(tab.swaps).toHaveLength(1)
    expect(tab.swaps[0]!.retired).toBe(true)
    expect(loads).toEqual(['reload'])

    // No second reload on repeated checks, visibility, pageshow, or storage.
    await act(async () => {
      await tab.move.checked(tab.gate, tab.gate.config!, {
        forceRefreshToken: true,
      })
      await tab.move.checked(tab.swaps[0]!, tab.gate.config!, {
        forceRefreshToken: false,
      })
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(
        Object.assign(new Event('pageshow'), { persisted: true })
      )
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: KEY,
          newValue: null,
          storageArea: localStorage,
        })
      )
    })
    await settle()
    expect(loads).toEqual(['reload'])
  })

  it('dropped network during refresh leaves storage intact and reloads nothing', async () => {
    const tab = await mountSignedIn('x|s1', { path: '/article/one' })
    refreshHandler = async () => {
      throw new TypeError('Failed to fetch')
    }

    // Also cover a fetcher that catches network failure and returns null
    // while the stored token is still present.
    await act(async () => {
      const caught = await tab.move.checked(tab.gate, [async () => null], {
        forceRefreshToken: true,
      })
      expect(caught).toBeNull()
    })
    await settle()

    expect(localStorage.getItem(KEY)).toBe(token('x|s1'))
    expect(tab.gate.retired).toBeUndefined()
    expect(tab.swaps).toEqual([])
    expect(loads).toEqual([])
  })

  it('slow refresh still in flight reloads nothing while storage keeps the session', async () => {
    const tab = await mountSignedIn('x|s1', { path: '/article/one' })
    let release!: () => void
    refreshHandler = () =>
      new Promise<Response>((resolve) => {
        release = () =>
          resolve(
            new Response(
              JSON.stringify({
                status: 'success',
                value: {
                  tokens: { token: token('x|s1'), refreshToken: 'r2|s1' },
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          )
      })

    let inflight!: Promise<string | null | undefined>
    await act(async () => {
      inflight = tab.move.checked(tab.gate, tab.gate.config!, {
        forceRefreshToken: true,
      })
      await settle()
    })

    expect(tab.gate.retired).toBeUndefined()
    expect(tab.swaps).toEqual([])
    expect(loads).toEqual([])

    await act(async () => {
      release()
      expect(await inflight).toBe(token('x|s1'))
    })
    expect(tab.gate.retired).toBeUndefined()
    expect(loads).toEqual([])
  })

  it('rejected token still in storage with no refresh token reloads nothing', async () => {
    const tab = await mountSignedIn('rejected|s1', {
      path: '/write/new',
      refreshToken: null,
    })

    await act(async () => {
      const result = await tab.move.checked(tab.gate, tab.gate.config!, {
        forceRefreshToken: true,
      })
      expect(result).toBeNull()
    })
    await settle()

    expect(localStorage.getItem(KEY)).toBe(token('rejected|s1'))
    expect(tab.gate.retired).toBeUndefined()
    expect(tab.swaps).toEqual([])
    expect(loads).toEqual([])
  })

  it('another account stored when fetcher answers null retires and reloads once, keeping Y', async () => {
    const tab = await mountSignedIn('x|s1', { path: '/article/one' })
    localStorage.setItem(KEY, token('y|s9'))

    await act(async () => {
      const result = await tab.move.checked(tab.gate, [async () => null], {
        forceRefreshToken: true,
      })
      expect(result).toBeNull()
    })
    await settle()

    expect(tab.gate.retired).toBe(true)
    expect(tab.swaps).toHaveLength(1)
    expect(localStorage.getItem(KEY)).toBe(token('y|s9'))
    expect(loads).toEqual(['reload'])
  })
})

describe('/signin and /signin/reset when a session ends', () => {
  it('/signin reloads its own address (keeping returnTo) as soon as the session ends', async () => {
    const tab = await mountSignedIn('x|s1', {
      path: '/signin?returnTo=%2Farticle%2Fone',
    })

    await act(async () => {
      await tab.move.checked(tab.gate, tab.gate.config!, {
        forceRefreshToken: true,
      })
    })
    await settle()

    expect(tab.gate.retired).toBe(true)
    expect(tab.swaps).toHaveLength(1)
    expect(loads).toEqual(['reload'])
  })

  it('/signin/reset never reloads by itself when the session ends or signedOut runs', async () => {
    const tab = await mountSignedIn('x|s1', {
      path: '/signin/reset?returnTo=%2Farticle%2Fone',
    })

    await act(async () => {
      await tab.move.checked(tab.gate, tab.gate.config!, {
        forceRefreshToken: true,
      })
      tab.move.signedOut()
    })
    await settle()

    expect(tab.gate.retired).toBe(true)
    expect(loads).toEqual([])
  })

  it('/signin second line of defence: a password press with empty storage throws FreshSignInRequired, sends nothing, and never bounces to returnTo', async () => {
    const tab = await mountSignedIn('x|s1', {
      path: '/signin?returnTo=%2Farticle%2Fone',
    })
    const { FreshSignInRequired } = await import('@/lib/auth/moved')
    localStorage.removeItem(KEY)
    localStorage.removeItem(REFRESH)
    const send = vi.fn(async () => ({ signingIn: true }))

    // Bound (not yet retired) with empty storage.
    await expect(
      tab.move.enter(tab.gate, send, 'password', { flow: 'signIn' })
    ).rejects.toBeInstanceOf(FreshSignInRequired)
    await expect(
      tab.move.enter(tab.gate, send, 'password', { flow: 'signUp' })
    ).rejects.toBeInstanceOf(FreshSignInRequired)

    // Retired with empty storage.
    tab.gate.retired = true
    await expect(
      tab.move.enter(tab.gate, send, 'password', { flow: 'signIn' })
    ).rejects.toBeInstanceOf(FreshSignInRequired)

    expect(send).not.toHaveBeenCalled()
    expect(loads).toEqual([])
  })

  it('/signin second line of defence: a passkey press with empty storage reloads /signin instead of bouncing signed-out to returnTo', async () => {
    const tab = await mountSignedIn('x|s1', {
      path: '/signin?returnTo=%2Farticle%2Fone',
    })
    localStorage.removeItem(KEY)
    localStorage.removeItem(REFRESH)
    const send = vi.fn(async () => ({ signingIn: true }))

    await expect(
      tab.move.enter(tab.gate, send, 'passkey', { flow: 'signIn' })
    ).rejects.toThrow('moved')

    expect(send).not.toHaveBeenCalled()
    expect(loads).toEqual(['reload'])
  })

  it('/signin with another account stored in another tab still skips auto-reload and navigates to returnTo on submit', async () => {
    const tab = await mountSignedIn('x|s1', {
      path: '/signin?returnTo=%2Fwrite',
    })
    localStorage.setItem(KEY, token('y|s9'))
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: KEY,
          newValue: token('y|s9'),
          storageArea: localStorage,
        })
      )
    })
    expect(tab.swaps).toHaveLength(1)
    expect(loads).toEqual([])

    const send = vi.fn(async () => ({ signingIn: true }))
    await expect(
      tab.move.enter(tab.swaps[0]!, send, 'password', { flow: 'signIn' })
    ).rejects.toThrow('moved')
    expect(send).not.toHaveBeenCalled()
    expect(loads).toEqual(['assign /write'])
  })
})
