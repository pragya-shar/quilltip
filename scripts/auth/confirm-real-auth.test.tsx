// @vitest-environment happy-dom
// Passkey confirmation through the real @convex-dev/auth/react provider,
// GatedConvexClient, useSignIn and lib/auth/accountMove. Only the network
// transport (a fake WebSocket and a stubbed auth:signIn action) is local.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexAuthProvider, useAuthToken } from '@convex-dev/auth/react'
import { useConvex } from 'convex/react'
import { makeFunctionReference } from 'convex/server'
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
const store = (key: string, value: string) =>
  Storage.prototype.setItem.call(localStorage, key, value)

const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

type WireFrame = {
  type: string
  value?: string
  udfPath?: string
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
  onmessage?: unknown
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

let reloads: ReturnType<typeof vi.fn<() => void>>
let added: [
  string,
  EventListenerOrEventListenerObject,
  boolean | AddEventListenerOptions | undefined,
][] = []
let roots: Root[] = []
let clients: GatedConvexClient[] = []

beforeEach(async () => {
  vi.resetModules()
  sockets = []
  roots = []
  clients = []
  sessionStorage.clear()
  localStorage.clear()
  window.history.replaceState(null, '', '/article/one')
  reloads = vi.fn<() => void>()
  vi.spyOn(window.location, 'reload').mockImplementation(reloads)
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?) => {
      added.push([type, listener, options])
      add(type, listener, options)
    }
  )
  await import('@/shell/signOut/session')
}, 20_000)

afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount())
  roots = []
  for (const client of clients) void client.close()
  clients = []
  vi.restoreAllMocks()
  Storage.prototype.setItem = setItem
  for (const [type, listener, options] of added)
    window.removeEventListener(type, listener, options)
  added = []
})

const settle = () => new Promise((done) => setTimeout(done, 25))

async function mountTab(
  initialSub: string,
  answer?: () => Promise<Record<string, unknown>>
) {
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  const { useSignIn } = await import('@/hooks/auth/useSignIn')
  localStorage.setItem(KEY, token(initialSub))
  localStorage.setItem(REFRESH, `r1|${initialSub.split('|')[1]}`)

  const gate = new GatedConvexClient(ADDRESS, {
    webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
  clients.push(gate)

  const actionCalls: { fn: unknown; args: unknown }[] = []
  if (answer) {
    vi.spyOn(gate, 'action').mockImplementation((async (
      fn: unknown,
      args: unknown
    ) => {
      actionCalls.push({ fn, args })
      return answer()
    }) as never)
  }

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
  await vi.waitFor(
    () =>
      expect(
        sockets
          .flatMap((s) => s.frames)
          .some(
            (f) => f.type === 'Authenticate' && f.value === token(initialSub)
          )
      ).toBe(true),
    { timeout: 5_000 }
  )

  return {
    gate,
    swaps,
    actionCalls,
    signIn: () => latestSignIn,
    token: () => latestToken,
    client: () => latestClient,
  }
}

describe('passkey confirmation with real ConvexAuthProvider', () => {
  it('same account: replaces the session in place and sends Authenticate(x|s2) before the next mutation', async () => {
    const tab = await mountTab('x|s1', async () => ({
      tokens: { token: token('x|s2'), refreshToken: 'r2|s2' },
    }))
    const socket = sockets[0]!
    const before = socket.frames.length

    await act(async () => {
      const res = await tab.signIn()('passkey', {
        flow: 'signIn',
        challengeId: 'c1',
        response: '{}',
      })
      expect(res).toEqual({ signingIn: true })
      // Start a mutation immediately on the same tick after signIn resolves.
      void tab.gate
        .mutation(
          makeFunctionReference<'mutation'>('practiceStore:renewalChallenge'),
          {}
        )
        .catch(() => {})
    })

    await vi.waitFor(() => expect(tab.gate.handed).toBe(token('x|s2')), {
      timeout: 5_000,
    })
    await vi.waitFor(
      () => {
        const after = socket.frames.slice(before)
        const authIndex = after.findIndex(
          (f) => f.type === 'Authenticate' && f.value === token('x|s2')
        )
        const mutIndex = after.findIndex((f) => f.type === 'Mutation')
        expect(authIndex).toBeGreaterThanOrEqual(0)
        expect(mutIndex).toBeGreaterThan(authIndex)
      },
      { timeout: 5_000 }
    )
    expect(tab.token()).toBe(token('x|s2'))
    expect(tab.gate.retired).toBeUndefined()
    expect(tab.swaps).toEqual([])
    expect(reloads).not.toHaveBeenCalled()
    expect(tab.actionCalls).toHaveLength(1)
  })

  it('second tab of the same account adopts x|s2 on the storage event without retiring or reloading', async () => {
    const tab2 = await mountTab('x|s1')
    const socket = sockets[0]!
    const before = socket.frames.length

    await act(async () => {
      localStorage.setItem(KEY, token('x|s2'))
      localStorage.setItem(REFRESH, 'r2|s2')
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: KEY,
          newValue: token('x|s2'),
          storageArea: localStorage,
        })
      )
    })

    await vi.waitFor(() => expect(tab2.gate.handed).toBe(token('x|s2')), {
      timeout: 5_000,
    })
    await vi.waitFor(
      () =>
        expect(
          socket.frames
            .slice(before)
            .some((f) => f.type === 'Authenticate' && f.value === token('x|s2'))
        ).toBe(true),
      { timeout: 5_000 }
    )
    await vi.waitFor(() => expect(tab2.token()).toBe(token('x|s2')))
    expect(tab2.gate.retired).toBeUndefined()
    expect(tab2.swaps).toEqual([])
    expect(reloads).not.toHaveBeenCalled()
  })

  it('another account answers: retires synchronously, never sends Authenticate(y|s9), swaps to retired client, reloads once, and keeps Y stored', async () => {
    const tab = await mountTab('x|s1', async () => ({
      tokens: { token: token('y|s9'), refreshToken: 'r9|s9' },
    }))
    const socket = sockets[0]!
    const before = socket.frames.length

    await act(async () => {
      await expect(
        tab.signIn()('passkey', {
          flow: 'signIn',
          challengeId: 'c1',
          response: '{}',
        })
      ).rejects.toThrow('moved')
    })
    await settle()

    expect(tab.gate.retired).toBe(true)
    expect(tab.swaps).toHaveLength(1)
    expect(tab.swaps[0]!.retired).toBe(true)
    expect(tab.client()).toBe(tab.swaps[0])
    expect(reloads).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(KEY)).toBe(token('y|s9'))
    // Neither the earlier socket nor any replacement socket sent Y's token.
    const allFrames = sockets.flatMap((s) => s.frames)
    expect(
      allFrames.some(
        (f) => f.type === 'Authenticate' && f.value === token('y|s9')
      )
    ).toBe(false)
    expect(socket.frames.slice(before)).toEqual([])
    expect(socket.readyState).toBe(FakeSocket.CLOSED)
    // A late refresh of X on the retired page cannot overwrite Y's session.
    store(KEY, token('x|s3'))
    expect(localStorage.getItem(KEY)).toBe(token('y|s9'))
  })

  it('null tokens answer: retires, closes the socket, swaps to retired client, and reloads once', async () => {
    const tab = await mountTab('x|s1', async () => ({ tokens: null }))
    const socket = sockets[0]!
    const before = socket.frames.length

    await act(async () => {
      await expect(
        tab.signIn()('passkey', {
          flow: 'signIn',
          challengeId: 'c1',
          response: '{}',
        })
      ).rejects.toThrow('moved')
    })
    await settle()

    expect(tab.gate.retired).toBe(true)
    expect(tab.swaps).toHaveLength(1)
    expect(tab.swaps[0]!.retired).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(socket.frames.slice(before)).toEqual([])
    expect(socket.readyState).toBe(FakeSocket.CLOSED)
  })
})
