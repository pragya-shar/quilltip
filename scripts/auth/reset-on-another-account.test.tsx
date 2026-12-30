// @vitest-environment happy-dom
// Password reset with the real ConvexAuthProvider, GatedConvexClient, and
// usePasswordReset hook: resetting B's password on a page that holds A retires
// the page when B's reset session lands, and sign-out still removes B so the
// browser is signed out at the end (E1 nobody, E2 same account, E3 another).
import { createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexReactClient } from 'convex/react'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'

const ADDRESS = 'https://local.convex.cloud'
const NS = ADDRESS.replace(/[^a-zA-Z0-9]/g, '')
const JWT_KEY = `__convexAuthJWT_${NS}`
const REFRESH_KEY = `__convexAuthRefreshToken_${NS}`

const origStorage = globalThis.Storage
const origLocalStorage = globalThis.localStorage
const origSessionStorage = globalThis.sessionStorage

/** Fresh prototype-backed Storage class per case (like real browsers; avoids
 * happy-dom keeping methods across cases or bypassing Storage.prototype). */
function freshStorageClass() {
  const data = new WeakMap<object, Map<string, string>>()
  class FakeStorage {
    constructor() {
      data.set(this, new Map())
    }
    get length() {
      return data.get(this)!.size
    }
    key(n: number) {
      return [...data.get(this)!.keys()][n] ?? null
    }
    getItem(k: string) {
      return data.get(this)!.get(String(k)) ?? null
    }
    setItem(k: string, v: string) {
      data.get(this)!.set(String(k), String(v))
    }
    removeItem(k: string) {
      data.get(this)!.delete(String(k))
    }
    clear() {
      data.get(this)!.clear()
    }
  }
  return FakeStorage
}

let rawSet: (k: string, v: string) => void

const jwt = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

const tokens = (user: string, session: string) => ({
  tokens: { token: jwt(`${user}|${session}`), refreshToken: `r1|${session}` },
})

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  onopen?: () => void
  onclose?: (event: { code: number; reason: string }) => void
  constructor() {
    setTimeout(() => {
      if (this.readyState === 0) {
        this.readyState = 1
        this.onopen?.()
      }
    }, 0)
  }
  send() {}
  close() {
    this.readyState = 3
    setTimeout(() => this.onclose?.({ code: 1000, reason: '' }), 0)
  }
  addEventListener() {}
  removeEventListener() {}
}

let added: [
  string,
  EventListenerOrEventListenerObject,
  boolean | AddEventListenerOptions | undefined,
][] = []
let nextAction: Array<() => Promise<unknown>> = []
let unmount: (() => void) | null = null
let clients: GatedConvexClient[] = []

function defineStorageGlobals(
  storageCtor: unknown,
  lasting: unknown,
  tab: unknown
) {
  for (const [name, value] of [
    ['Storage', storageCtor],
    ['localStorage', lasting],
    ['sessionStorage', tab],
  ] as const) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    })
    if ((window as unknown) !== globalThis) {
      Object.defineProperty(window, name, {
        configurable: true,
        writable: true,
        value,
      })
    }
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', ADDRESS)
  const Fresh = freshStorageClass()
  rawSet = Fresh.prototype.setItem
  defineStorageGlobals(Fresh, new Fresh(), new Fresh())
  nextAction = []
  window.history.replaceState(null, '', '/signin/reset')
  vi.spyOn(window.location, 'reload').mockImplementation(() => {})
  vi.spyOn(window.location, 'assign').mockImplementation(() => {})
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?) => {
      added.push([type, listener, options])
      add(type, listener, options)
    }
  )
  vi.spyOn(ConvexReactClient.prototype, 'action').mockImplementation((() => {
    const fn = nextAction.shift()
    if (!fn) throw new Error('Unexpected action in password reset test')
    return fn()
  }) as unknown as ConvexReactClient['action'])
}, 20_000)

afterEach(async () => {
  for (const gate of clients) gate.retired = true
  unmount?.()
  unmount = null
  await Promise.all(clients.map((gate) => gate.close().catch(() => {})))
  clients = []
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  defineStorageGlobals(origStorage, origLocalStorage, origSessionStorage)
  for (const [type, listener, options] of added)
    window.removeEventListener(type, listener, options)
  added = []
})

async function mountResetPage(initialSub: string | null) {
  if (initialSub) {
    rawSet.call(localStorage, JWT_KEY, jwt(initialSub))
    rawSet.call(localStorage, REFRESH_KEY, `r1|${initialSub.split('|')[1]}`)
  }
  const { GatedConvexClient: Client } =
    await import('@/components/providers/AuthSessionProvider')
  const { ConvexAuthProvider } = await import('@convex-dev/auth/react')
  const { usePasswordReset } = await import('@/hooks/auth/usePasswordReset')
  const gate = new Client(ADDRESS, {
    webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
  clients.push(gate)
  const seen: { reset: ReturnType<typeof usePasswordReset> | null } = {
    reset: null,
  }
  function Harness() {
    seen.reset = usePasswordReset()
    return null
  }
  function App() {
    const [client, swap] = useState<GatedConvexClient>(gate)
    client.swap = swap
    return createElement(ConvexAuthProvider, {
      client,
      storage: localStorage,
      children: createElement(Harness),
    })
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  root.render(createElement(App))
  unmount = () => {
    root.unmount()
    host.remove()
  }
  if (initialSub) {
    await vi.waitFor(() => expect(gate.handed).toBe(jwt(initialSub)), {
      timeout: 5_000,
    })
  } else {
    await vi.waitFor(() => expect(seen.reset).not.toBeNull(), {
      timeout: 5_000,
    })
  }
  return { gate, seen }
}

const storedPair = () => [
  localStorage.getItem(JWT_KEY),
  localStorage.getItem(REFRESH_KEY),
]

describe('password reset on a real ConvexAuthProvider page', () => {
  it('E1 on a signed-out page: removes the reset session at the end', async () => {
    const { seen } = await mountResetPage(null)
    nextAction.push(
      async () => tokens('userA', 'sA1'),
      async () => null
    )
    const outcome = await seen.reset!.setNewPassword({
      email: 'a@example.test',
      code: '12345678',
      password: 'new-passphrase-1',
    })
    expect(outcome).toBe('done')
    expect(storedPair()).toEqual([null, null])
  })

  it('E2 on a page signed in to the same account: removes the reset session at the end', async () => {
    const { seen } = await mountResetPage('userA|sA1')
    nextAction.push(
      async () => tokens('userA', 'sA2'),
      async () => null
    )
    const outcome = await seen.reset!.setNewPassword({
      email: 'a@example.test',
      code: '12345678',
      password: 'new-passphrase-2',
    })
    expect(outcome).toBe('done')
    expect(storedPair()).toEqual([null, null])
  })

  it('E3 on a page signed in to another account: retires the page and still signs out B so nothing stays stored', async () => {
    const { gate, seen } = await mountResetPage('userA|sA1')
    nextAction.push(
      async () => tokens('userB', 'sB1'),
      async () => null
    )
    const outcome = await seen.reset!.setNewPassword({
      email: 'b@example.test',
      code: '12345678',
      password: 'new-passphrase-3',
    })
    expect(outcome).toBe('done')
    expect(gate.retired).toBe(true)
    expect(storedPair()).toEqual([null, null])
  })
})
