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
const origLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')

function fakeLocks() {
  const queues = new Map<string, Promise<unknown>>()
  return {
    request<T>(
      name: string,
      optsOrCb: unknown,
      maybeCb?: () => Promise<T> | T
    ): Promise<T> {
      const cb = (typeof optsOrCb === 'function' ? optsOrCb : maybeCb) as () =>
        | Promise<T>
        | T
      const prev = queues.get(name) ?? Promise.resolve()
      const next = prev.then(() => cb())
      queues.set(
        name,
        next.catch(() => {})
      )
      return next
    },
  }
}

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
let fetchSignOutBearers: string[] = []
let refreshFetchCount = 0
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
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: fakeLocks(),
  })
  nextAction = []
  fetchSignOutBearers = []
  refreshFetchCount = 0
  window.history.replaceState(null, '', '/signin/reset')
  vi.spyOn(window.location, 'reload').mockImplementation(() => {})
  vi.spyOn(window.location, 'assign').mockImplementation(() => {})
  vi.spyOn(globalThis, 'fetch').mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => {
    const url = String(input)
    if (url === `${ADDRESS}/api/action`) {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
      if (body.path === 'auth:signOut') {
        const auth = new Headers(init?.headers).get('Authorization') ?? ''
        fetchSignOutBearers.push(auth.replace(/^Bearer\s+/i, ''))
        return new Response(
          JSON.stringify({ status: 'success', value: null }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      }
      if (body.path === 'auth:signIn') {
        refreshFetchCount += 1
        return new Response(
          JSON.stringify({ status: 'success', value: { tokens: null } }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      }
    }
    throw new Error(`Unexpected fetch in password reset test: ${url}`)
  }) as typeof fetch)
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
  if (origLocks) Object.defineProperty(navigator, 'locks', origLocks)
  else Reflect.deleteProperty(navigator, 'locks')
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

  it('E4 X resets B while SESSION_RETIRED arrives mid-reset and closed-socket signOut hangs: postpones refresh, ends B via plain HTTP, clears storage', async () => {
    const { gate, seen } = await mountResetPage('userA|sA1')
    const { refreshEndedSession } = await import('@/lib/auth/accountMove')

    let resolveReset!: (value: unknown) => void
    const resetStarted = new Promise<void>((done) => {
      nextAction.push(
        () =>
          new Promise((resolve) => {
            resolveReset = resolve
            done()
          }),
        // Real closed-socket `auth:signOut` never answers.
        () => new Promise(() => {})
      )
    })

    const resetPromise = seen.reset!.setNewPassword({
      email: 'b@example.test',
      code: '12345678',
      password: 'new-passphrase-4',
    })
    await resetStarted

    const endedRefresh = refreshEndedSession('userA|sA1')
    await new Promise((r) => setTimeout(r, 30))

    expect(gate.retired).toBeFalsy()
    expect(refreshFetchCount).toBe(0)

    resolveReset(tokens('userB', 'sB1'))
    const outcome = await resetPromise
    await endedRefresh

    expect(outcome).toBe('done')
    expect(gate.retired).toBe(true)
    expect(storedPair()).toEqual([null, null])
    expect(fetchSignOutBearers).toContain(jwt('userB|sB1'))
  })

  it('E5 X resets X own password while SESSION_RETIRED arrives mid-reset: postpones refresh, ends new X session, clears storage', async () => {
    const { gate, seen } = await mountResetPage('userA|sA1')
    const { refreshEndedSession } = await import('@/lib/auth/accountMove')

    let resolveReset!: (value: unknown) => void
    const resetStarted = new Promise<void>((done) => {
      nextAction.push(
        () =>
          new Promise((resolve) => {
            resolveReset = resolve
            done()
          }),
        async () => null
      )
    })

    const resetPromise = seen.reset!.setNewPassword({
      email: 'a@example.test',
      code: '12345678',
      password: 'new-passphrase-5',
    })
    await resetStarted

    const endedRefresh = refreshEndedSession('userA|sA1')
    await new Promise((r) => setTimeout(r, 30))

    expect(gate.retired).toBeFalsy()
    expect(refreshFetchCount).toBe(0)

    resolveReset(tokens('userA', 'sA2'))
    const outcome = await resetPromise
    await endedRefresh

    expect(outcome).toBe('done')
    expect(storedPair()).toEqual([null, null])
    expect(fetchSignOutBearers).toContain(jwt('userA|sA2'))
  })

  it('E6 reset fails with an error while SESSION_RETIRED arrived: postponed refresh wakes immediately and retires X', async () => {
    const { gate, seen } = await mountResetPage('userA|sA1')
    const { refreshEndedSession } = await import('@/lib/auth/accountMove')

    let rejectReset!: (err: unknown) => void
    const resetStarted = new Promise<void>((done) => {
      nextAction.push(
        () =>
          new Promise((_resolve, reject) => {
            rejectReset = reject
            done()
          })
      )
    })

    const resetPromise = seen.reset!.setNewPassword({
      email: 'b@example.test',
      code: '12345678',
      password: 'new-passphrase-6',
    })
    await resetStarted

    const endedRefresh = refreshEndedSession('userA|sA1')
    await new Promise((r) => setTimeout(r, 20))
    expect(gate.retired).toBeFalsy()

    rejectReset({ data: 'PASSWORD_RESET_INVALID_CODE' })
    const outcome = await resetPromise
    await endedRefresh

    expect(outcome).not.toBe('done')
    expect(refreshFetchCount).toBe(1)
    expect(gate.retired).toBe(true)
    expect(storedPair()).toEqual([null, null])
  })

  it('E7a reset answer never comes while SESSION_RETIRED arrived: after the hold expires, X retires and reader sees uncertain copy (never hangs)', async () => {
    const { gate, seen } = await mountResetPage('userA|sA1')
    const { refreshEndedSession } = await import('@/lib/auth/accountMove')

    const resetStarted = new Promise<void>((done) => {
      nextAction.push(
        () =>
          new Promise(() => {
            done()
          })
      )
    })

    const resetPromise = seen.reset!.setNewPassword({
      email: 'b@example.test',
      code: '12345678',
      password: 'new-passphrase-7',
    })
    await resetStarted

    const endedRefresh = refreshEndedSession('userA|sA1', 80)
    await new Promise((r) => setTimeout(r, 25))
    expect(gate.retired).toBeFalsy()

    await endedRefresh
    const outcome = await resetPromise
    expect(refreshFetchCount).toBe(1)
    expect(gate.retired).toBe(true)
    expect(storedPair()).toEqual([null, null])
    expect(outcome).toEqual({
      field: null,
      uncertain: true,
      message:
        'We couldn’t confirm whether your password changed. Check your connection, then try signing in with your new password.',
    })
  })

  it('E7b reset answer arrives AFTER the hold expires: reader already saw uncertain copy, late tokens are dropped and ended on server', async () => {
    const { gate, seen } = await mountResetPage('userA|sA1')
    const { refreshEndedSession } = await import('@/lib/auth/accountMove')

    let resolveReset!: (value: unknown) => void
    const resetStarted = new Promise<void>((done) => {
      nextAction.push(
        () =>
          new Promise((resolve) => {
            resolveReset = resolve
            done()
          })
      )
    })

    const resetPromise = seen.reset!.setNewPassword({
      email: 'b@example.test',
      code: '12345678',
      password: 'new-passphrase-7b',
    })
    await resetStarted

    await refreshEndedSession('userA|sA1', 60)
    const outcome = await resetPromise
    expect(gate.retired).toBe(true)
    expect(outcome).toEqual({
      field: null,
      uncertain: true,
      message:
        'We couldn’t confirm whether your password changed. Check your connection, then try signing in with your new password.',
    })

    // Now the late reset answer finally resolves: must NOT store B and must end B on server.
    resolveReset(tokens('userB', 'sB9'))
    await new Promise((r) => setTimeout(r, 40))
    expect(storedPair()).toEqual([null, null])
    expect(fetchSignOutBearers).toContain(jwt('userB|sB9'))
  })

  it('E8a another tab signs X out mid-reset (storage event): retires immediately with uncertain copy, drops late reset tokens', async () => {
    const { gate, seen } = await mountResetPage('userA|sA1')
    const { removeSessionKeyRaw } = await import('@/lib/auth/rawSessionRemove')

    let resolveReset!: (value: unknown) => void
    const resetStarted = new Promise<void>((done) => {
      nextAction.push(
        () =>
          new Promise((resolve) => {
            resolveReset = resolve
            done()
          })
      )
    })

    const resetPromise = seen.reset!.setNewPassword({
      email: 'b@example.test',
      code: '12345678',
      password: 'new-passphrase-8a',
    })
    await resetStarted

    removeSessionKeyRaw(localStorage, JWT_KEY)
    removeSessionKeyRaw(localStorage, REFRESH_KEY)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: JWT_KEY,
        oldValue: jwt('userA|sA1'),
        newValue: null,
        storageArea: localStorage,
      })
    )

    const outcome = await resetPromise
    expect(gate.retired).toBe(true)
    expect(outcome).toEqual({
      field: null,
      uncertain: true,
      message:
        'We couldn’t confirm whether your password changed. Check your connection, then try signing in with your new password.',
    })

    // Late answer after retire must NOT store B and must end B on server.
    resolveReset(tokens('userB', 'sB8'))
    await new Promise((r) => setTimeout(r, 40))
    expect(storedPair()).toEqual([null, null])
    expect(fetchSignOutBearers).toContain(jwt('userB|sB8'))
  })

  it('E8b another tab signs in as C mid-reset (storage event): retires immediately with uncertain copy and C stays stored untouched', async () => {
    const { gate, seen } = await mountResetPage('userA|sA1')

    let resolveReset!: (value: unknown) => void
    const resetStarted = new Promise<void>((done) => {
      nextAction.push(
        () =>
          new Promise((resolve) => {
            resolveReset = resolve
            done()
          })
      )
    })

    const resetPromise = seen.reset!.setNewPassword({
      email: 'b@example.test',
      code: '12345678',
      password: 'new-passphrase-8b',
    })
    await resetStarted

    rawSet.call(localStorage, JWT_KEY, jwt('userC|sC1'))
    rawSet.call(localStorage, REFRESH_KEY, 'r1|sC1')
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: JWT_KEY,
        oldValue: jwt('userA|sA1'),
        newValue: jwt('userC|sC1'),
        storageArea: localStorage,
      })
    )

    const outcome = await resetPromise
    expect(gate.retired).toBe(true)
    expect(outcome).toEqual({
      field: null,
      uncertain: true,
      message:
        'We couldn’t confirm whether your password changed. Check your connection, then try signing in with your new password.',
    })

    resolveReset(tokens('userB', 'sB8b'))
    await new Promise((r) => setTimeout(r, 40))
    expect(storedPair()).toEqual([jwt('userC|sC1'), 'r1|sC1'])
    expect(fetchSignOutBearers).not.toContain(jwt('userC|sC1'))
    expect(fetchSignOutBearers).toContain(jwt('userB|sB8b'))
  })

  it('real @convex-dev/auth write order: passkey register overwrites an exact rejected-alone token (JWT then refresh) and refuses if a refresh token arrived', async () => {
    const { AuthSessionProvider, GatedConvexClient: Client } =
      await import('@/components/providers/AuthSessionProvider')
    const { ConvexAuthProvider } = await import('@convex-dev/auth/react')
    const { useSignIn } = await import('@/hooks/auth/useSignIn')
    const gate = new Client(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    clients.push(gate)
    const seen: { signIn: ReturnType<typeof useSignIn> | null } = {
      signIn: null,
    }
    function Harness() {
      seen.signIn = useSignIn()
      return null
    }
    function App() {
      const [client, swap] = useState<GatedConvexClient>(gate)
      client.swap = swap
      return createElement(ConvexAuthProvider, {
        client,
        storage: localStorage,
        children: createElement(AuthSessionProvider, {
          client,
          children: createElement(Harness),
        }),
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
    await vi.waitFor(
      () => {
        expect(seen.signIn).not.toBeNull()
        expect(gate.serverSignedOut).toBe(true)
      },
      { timeout: 5_000 }
    )

    // Store a rejected token alone (no refresh token) and track real library write order.
    const rejected = jwt('rejectedUser|rejectedSess')
    rawSet.call(localStorage, JWT_KEY, rejected)
    const writeOrder: string[] = []
    const origProtoSet = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === JWT_KEY || key === REFRESH_KEY) writeOrder.push(key)
      return origProtoSet.call(this, key, value)
    }
    try {
      nextAction.push(async () => tokens('userNew', 'sReal1'))
      const res = await seen.signIn!('passkey', { flow: 'register' })
      expect(res).toMatchObject({ signedInAccount: 'userNew' })
    } finally {
      Storage.prototype.setItem = origProtoSet
    }

    // Real @convex-dev/auth writes JWT before refresh token; both land cleanly.
    expect(writeOrder).toEqual([JWT_KEY, REFRESH_KEY])
    expect(storedPair()).toEqual([jwt('userNew|sReal1'), 'r1|sReal1'])
    expect(fetchSignOutBearers).toEqual([])
  })
})
