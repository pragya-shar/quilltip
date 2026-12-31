// @vitest-environment happy-dom
// Option A: disarming a retired Convex client's `beforeunload` guard in
// `lib/auth/accountMove.ts:retire()` without clearing `inflightRequests` and
// without touching any other `beforeunload` listener (such as an unsaved draft).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexAuthProvider, useAuthActions } from '@convex-dev/auth/react'
import { ConvexProvider } from 'convex/react'
import { makeFunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import type { DraftSession } from '@/lib/drafts/session'
import { FakeAccount, MemoryStorage, doc, freshStore } from '../write/helpers'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const hoisted = vi.hoisted(() => ({
  store: null as Awaited<ReturnType<typeof freshStore>>['store'] | null,
  storage: null as MemoryStorage | null,
  blockAccountSave: false,
}))

vi.mock('@/lib/drafts/openStore', () => ({
  newDraftStore: async () => hoisted.store!,
  writeStore: async () => hoisted.store!,
}))

vi.mock('@/lib/drafts/deviceStore', async (original) => ({
  ...(await original<typeof import('@/lib/drafts/deviceStore')>()),
  safeLocalStorage: () => hoisted.storage!,
}))

vi.mock('@/lib/drafts/maintenance', () => ({
  holdOpen: () => () => {},
}))

vi.mock('@/hooks/write/accountPort', () => ({
  makeAccountPort: () => {
    const account = new FakeAccount('x')
    if (hoisted.blockAccountSave) account.mode = 'hang'
    return account
  },
}))

vi.mock('@/lib/addMoney/signOut', () => ({
  stopBeforeSignOut: async () => {},
  forgetOnSignOut: async () => {},
}))

const ADDRESS = 'https://retire-silent.convex.cloud'
const KEY = `__convexAuthJWT_${ADDRESS.replace(/[^a-zA-Z0-9]/g, '')}`
const REFRESH = `__convexAuthRefreshToken_${ADDRESS.replace(/[^a-zA-Z0-9]/g, '')}`
const origSetItem = Storage.prototype.setItem
const origRemoveItem = Storage.prototype.removeItem

const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  onopen?: () => void
  onclose?: (event: { code: number; reason: string }) => void
  onmessage?: unknown
  onerror?: unknown
  constructor() {
    setTimeout(() => {
      if (this.readyState !== 0) return
      this.readyState = 1
      this.onopen?.()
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

let reloads: ReturnType<typeof vi.fn<() => void>>
let addedWindow: [
  string,
  EventListenerOrEventListenerObject,
  boolean | AddEventListenerOptions | undefined,
][] = []
let addedDocument: [
  string,
  EventListenerOrEventListenerObject,
  boolean | AddEventListenerOptions | undefined,
][] = []
let roots: Root[] = []
let clients: GatedConvexClient[] = []

function dispatchBeforeUnload(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

function storedElsewhere(value: string | null) {
  if (value === null) localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, value)
  window.dispatchEvent(
    new StorageEvent('storage', {
      key: KEY,
      newValue: value,
      storageArea: localStorage,
    })
  )
}

beforeEach(async () => {
  vi.resetModules()
  roots = []
  clients = []
  hoisted.blockAccountSave = false
  sessionStorage.clear()
  localStorage.clear()
  window.history.replaceState(null, '', '/you')
  reloads = vi.fn<() => void>()
  vi.spyOn(window.location, 'reload').mockImplementation(reloads)
  const addW = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?) => {
      addedWindow.push([type, listener, options])
      addW(type, listener, options)
    }
  )
  const addD = document.addEventListener.bind(document)
  vi.spyOn(document, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?) => {
      addedDocument.push([type, listener, options])
      addD(type, listener, options)
    }
  )
  await import('@/shell/signOut/session')
}, 20_000)

afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount())
  roots = []
  for (const client of clients) void client.close()
  clients = []
  vi.useRealTimers()
  vi.restoreAllMocks()
  Storage.prototype.setItem = origSetItem
  Storage.prototype.removeItem = origRemoveItem
  for (const [type, listener, options] of addedWindow)
    window.removeEventListener(type, listener, options)
  addedWindow = []
  for (const [type, listener, options] of addedDocument)
    document.removeEventListener(type, listener, options)
  addedDocument = []
})

async function makeClient(
  options?: ConstructorParameters<typeof GatedConvexClient>[1]
) {
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  const gate = new GatedConvexClient(ADDRESS, {
    webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
    ...options,
  })
  clients.push(gate)
  const swaps: GatedConvexClient[] = []
  gate.swap = (fresh) => swaps.push(fresh)
  return { gate, swaps }
}

async function signInGate(gate: GatedConvexClient, sub: string) {
  const [, sessionId] = sub.split('|')
  localStorage.setItem(KEY, token(sub))
  if (sessionId) localStorage.setItem(REFRESH, `r1|${sessionId}`)
  gate.setAuth(async () => localStorage.getItem(KEY))
  await vi.waitFor(() => expect(gate.handed).toBe(token(sub)), {
    timeout: 5_000,
  })
  await new Promise((done) => setTimeout(done, 10))
}

async function withMemoryLocks<T>(run: () => Promise<T>): Promise<T> {
  const lockQueues = new Map<string, Promise<unknown>>()
  const origLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (
        name: string,
        optsOrCb: unknown,
        maybeCb?: () => Promise<unknown> | unknown
      ) => {
        const cb = (
          typeof optsOrCb === 'function' ? optsOrCb : maybeCb
        ) as () => Promise<unknown> | unknown
        const prev = lockQueues.get(name) ?? Promise.resolve()
        const next = prev.then(() => cb())
        lockQueues.set(
          name,
          next.catch(() => {})
        )
        return next
      },
    },
  })
  try {
    return await run()
  } finally {
    if (origLocks) Object.defineProperty(navigator, 'locks', origLocks)
    else delete (navigator as unknown as { locks?: unknown }).locks
  }
}

describe('retired client stops asking "Leave page?"', () => {
  it('1. a retired client with an open request asks nothing; a live one with an open request still asks', async () => {
    const { gate } = await makeClient()
    await signInGate(gate, 'x|s1')

    expect(dispatchBeforeUnload()).toBe(false)
    // Open request on the live client still warns before unload.
    void gate
      .action(makeFunctionReference<'action'>('auth:signOut'), {})
      .catch(() => {})
    await new Promise((done) => setTimeout(done, 10))
    expect(dispatchBeforeUnload()).toBe(true)

    // Retiring that client disarms only its own leave check.
    const { signedOut } = await import('@/lib/auth/accountMove')
    signedOut()
    expect(gate.retired).toBe(true)
    expect(dispatchBeforeUnload()).toBe(false)

    // A separate live client with its own open request still asks.
    const { gate: live } = await makeClient()
    void live
      .action(makeFunctionReference<'action'>('fixture:live'), {})
      .catch(() => {})
    await new Promise((done) => setTimeout(done, 10))
    expect(dispatchBeforeUnload()).toBe(true)
  })

  it('2. an unsaved draft on /write still asks after the retirement', async () => {
    window.history.replaceState(null, '', '/write/new')
    const blockedStorage = new MemoryStorage()
    blockedStorage.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    const { store } = await freshStore(blockedStorage)
    store.write = () => new Promise(() => {})
    hoisted.store = store
    hoisted.storage = blockedStorage
    hoisted.blockAccountSave = true

    const { gate } = await makeClient()
    await signInGate(gate, 'x|s1')
    const { useDraft } = await import('@/hooks/write/useDraft')

    let liveSession: DraftSession | null = null
    function Harness() {
      const handle = useDraft(
        { kind: 'new' },
        { loading: false, userId: 'x', holds: 'x' }
      )
      liveSession = handle.session
      return null
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    roots.push(root)
    await act(async () => {
      root.render(
        <ConvexProvider client={gate}>
          <Harness />
        </ConvexProvider>
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    await act(async () => {
      await new Promise((done) => setTimeout(done, 10))
    })

    await act(async () => {
      liveSession!.change({
        title: 'Unsaved',
        doc: doc('Words not stored yet.'),
      })
    })
    expect(liveSession!.needsLeaveGuard).toBe(true)
    void gate
      .action(makeFunctionReference<'action'>('auth:signOut'), {})
      .catch(() => {})
    await new Promise((done) => setTimeout(done, 10))

    // Retiring disarms only the closed client; `useDraft`'s own guard stays.
    const { signedOut } = await import('@/lib/auth/accountMove')
    signedOut()
    expect(gate.retired).toBe(true)
    expect(dispatchBeforeUnload()).toBe(true)

    // Unmounting `useDraft` removes the draft's guard; nothing warns after.
    await act(async () => root.unmount())
    roots = roots.filter((r) => r !== root)
    host.remove()
    expect(dispatchBeforeUnload()).toBe(false)
  })

  it('3a. a sign-out that hangs, then the own retirement: one load, no question', async () => {
    const { gate, swaps } = await makeClient()
    await signInGate(gate, 'x|s1')
    const { signOutEverywhere } = await import('@/shell/signOut/session')

    const warnedAtReload: boolean[] = []
    reloads.mockImplementation(() => {
      warnedAtReload.push(dispatchBeforeUnload())
    })

    // Start a hung sign-out (ActionResponse never arrives).
    void signOutEverywhere(
      () =>
        gate
          .action(makeFunctionReference<'action'>('auth:signOut'), {})
          .then(() => {}),
      'x',
      localStorage,
      async () => {}
    )
    await vi.waitFor(() => expect(dispatchBeforeUnload()).toBe(true), {
      timeout: 5_000,
    })

    // Own retirement arrives while sign-out is still hanging.
    storedElsewhere(null)
    expect(gate.retired).toBe(true)
    expect(swaps).toHaveLength(1)
    expect(reloads).toHaveBeenCalledTimes(1)
    expect(warnedAtReload).toEqual([false])
    expect(dispatchBeforeUnload()).toBe(false)
  })

  it('3b. a sign-out that hangs past the 4,000 ms limit with no earlier retirement leaves with no question', async () => {
    const { gate, swaps } = await makeClient()
    await signInGate(gate, 'x|s1')
    const { signOutEverywhere, SIGN_OUT_SERVER_LIMIT_MS } =
      await import('@/shell/signOut/session')

    vi.useFakeTimers()
    let started = false
    const outcomePromise = signOutEverywhere(
      () => {
        started = true
        return gate
          .action(makeFunctionReference<'action'>('auth:signOut'), {})
          .then(() => {})
      },
      'x',
      localStorage,
      async () => {}
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(started).toBe(true)
    expect(dispatchBeforeUnload()).toBe(true)

    await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS)
    const outcome = await outcomePromise
    expect(outcome).toBe('this-device')
    expect(gate.retired).toBe(true)
    expect(swaps).toHaveLength(1)
    expect(reloads).not.toHaveBeenCalled()
    expect(dispatchBeforeUnload()).toBe(false)
  })

  it('3c. real ConvexAuthProvider, order 1 (own refresh comes back empty during held sign-out): direct reload asks nothing', async () => {
    await withMemoryLocks(async () => {
      localStorage.setItem(KEY, token('x|s1'))
      localStorage.setItem(REFRESH, 'r1|s1')
      const { gate } = await makeClient()

      let resolveRefresh!: (value: Response) => void
      const refreshReached = new Promise<void>((resolve) => {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
          if (String(input).includes('/api/action')) {
            resolve()
            return new Promise<Response>((done) => {
              resolveRefresh = done
            })
          }
          return new Response(
            JSON.stringify({ status: 'success', value: {} }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          )
        })
      })

      let capturedSignOut: (() => Promise<void>) | null = null
      function Harness() {
        const [client, setClient] = useState<GatedConvexClient>(gate)
        client.swap = (fresh) => setClient(fresh)
        function Inner() {
          const { signOut } = useAuthActions()
          capturedSignOut = signOut
          return null
        }
        return (
          <ConvexAuthProvider client={client} storage={localStorage}>
            <Inner />
          </ConvexAuthProvider>
        )
      }

      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      roots.push(root)
      await act(async () => {
        root.render(<Harness />)
      })
      await vi.waitFor(
        () => {
          expect(gate.handed).toBe(token('x|s1'))
          expect(capturedSignOut).not.toBeNull()
        },
        { timeout: 5_000 }
      )

      const { signOutEverywhere } = await import('@/shell/signOut/session')
      const { checked } = await import('@/lib/auth/accountMove')

      const warnedAtReload: boolean[] = []
      reloads.mockImplementation(() => {
        warnedAtReload.push(dispatchBeforeUnload())
      })

      void signOutEverywhere(
        capturedSignOut!,
        'x',
        localStorage,
        async () => {}
      )
      await vi.waitFor(() => expect(dispatchBeforeUnload()).toBe(true), {
        timeout: 5_000,
      })

      let refreshPromise!: Promise<string | null | undefined>
      await act(async () => {
        refreshPromise = checked(gate, gate.config!, {
          forceRefreshToken: true,
        })
        await refreshReached
        await new Promise((done) => setTimeout(done, 15))
      })
      // Confirm Convex Auth's own `isRefreshingToken` beforeunload guard was
      // active during the refresh (not only BaseConvexClient's guard).
      const authRefreshListener = addedWindow
        .filter(([type]) => type === 'beforeunload')
        .at(-1)?.[1]
      expect(typeof authRefreshListener).toBe('function')
      const probeDuringRefresh = new Event('beforeunload', { cancelable: true })
      ;(authRefreshListener as EventListener)(probeDuringRefresh)
      expect(probeDuringRefresh.defaultPrevented).toBe(true)
      ;(
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
      ).IS_REACT_ACT_ENVIRONMENT = false
      try {
        resolveRefresh(
          new Response(
            JSON.stringify({ status: 'success', value: { tokens: null } }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        )
        await refreshPromise
        expect(gate.retired).toBe(true)
        expect(reloads).toHaveBeenCalledTimes(1)
        expect(warnedAtReload).toEqual([false])
      } finally {
        ;(
          globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
        ).IS_REACT_ACT_ENVIRONMENT = true
      }
      host.remove()
    })
  })

  it('3d. real ConvexAuthProvider, order 2 (another tab signs out while refresh is still in flight): retired client is silent, auth library refresh guard still asks (named limit)', async () => {
    await withMemoryLocks(async () => {
      localStorage.setItem(KEY, token('x|s1'))
      localStorage.setItem(REFRESH, 'r1|s1')
      const { gate } = await makeClient()

      let resolveRefresh!: (value: Response) => void
      const refreshReached = new Promise<void>((resolve) => {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
          if (String(input).includes('/api/action')) {
            resolve()
            return new Promise<Response>((done) => {
              resolveRefresh = done
            })
          }
          return new Response(
            JSON.stringify({ status: 'success', value: {} }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          )
        })
      })

      function Harness() {
        const [client, setClient] = useState<GatedConvexClient>(gate)
        client.swap = (fresh) => setClient(fresh)
        return (
          <ConvexAuthProvider client={client} storage={localStorage}>
            <div />
          </ConvexAuthProvider>
        )
      }

      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      roots.push(root)
      await act(async () => {
        root.render(<Harness />)
      })
      await vi.waitFor(() => expect(gate.handed).toBe(token('x|s1')), {
        timeout: 5_000,
      })

      const { checked } = await import('@/lib/auth/accountMove')

      const warnedAtReload: boolean[] = []
      reloads.mockImplementation(() => {
        warnedAtReload.push(dispatchBeforeUnload())
      })

      // Start an in-flight token refresh on this tab (HTTP answer not back yet).
      let refreshPromise!: Promise<string | null | undefined>
      await act(async () => {
        refreshPromise = checked(gate, gate.config!, {
          forceRefreshToken: true,
        })
        await refreshReached
        await new Promise((done) => setTimeout(done, 15))
      })
      const authRefreshListener = addedWindow
        .filter(([type]) => type === 'beforeunload')
        .at(-1)?.[1]
      expect(typeof authRefreshListener).toBe('function')
      const probeDuringRefresh = new Event('beforeunload', { cancelable: true })
      ;(authRefreshListener as EventListener)(probeDuringRefresh)
      expect(probeDuringRefresh.defaultPrevented).toBe(true)

      // Also open a request on the Convex client so we confirm the client's
      // own guard is disarmed on retirement while only the auth library's
      // in-flight refresh guard remains active.
      const sync = (
        gate as unknown as {
          sync: { requestManager: { hasIncompleteRequests: () => boolean } }
        }
      ).sync
      void gate
        .action(makeFunctionReference<'action'>('fixture:open'), {})
        .catch(() => {})
      await new Promise((done) => setTimeout(done, 10))
      expect(sync.requestManager.hasIncompleteRequests()).toBe(true)
      ;(
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
      ).IS_REACT_ACT_ENVIRONMENT = false
      try {
        // Another tab signs out while this tab's refresh is still in flight.
        storedElsewhere(null)
        expect(gate.retired).toBe(true)
        expect(reloads).toHaveBeenCalledTimes(1)
        expect(sync.requestManager.hasIncompleteRequests()).toBe(false)
        // Named limit: `@convex-dev/auth`'s `isRefreshingToken` guard is still
        // true at direct reload because the HTTP refresh has not settled yet.
        expect(warnedAtReload).toEqual([true])

        // Once that refresh settles, the auth library's guard drops too.
        resolveRefresh(
          new Response(
            JSON.stringify({ status: 'success', value: { tokens: null } }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        )
        await refreshPromise
        await new Promise((done) => setTimeout(done, 25))
        expect(dispatchBeforeUnload()).toBe(false)
      } finally {
        ;(
          globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
        ).IS_REACT_ACT_ENVIRONMENT = true
      }
      host.remove()
    })
  })

  it('4. pins the installed convex package: BaseConvexClient beforeunload checks this.requestManager.hasIncompleteRequests()', async () => {
    const clientPath = path.join(
      process.cwd(),
      'node_modules/convex/dist/esm/browser/sync/client.js'
    )
    const managerPath = path.join(
      process.cwd(),
      'node_modules/convex/dist/esm/browser/sync/request_manager.js'
    )
    const clientSource = readFileSync(clientPath, 'utf8')
    const managerSource = readFileSync(managerPath, 'utf8')

    expect(clientSource).toMatch(
      /addEventListener\(\s*["']beforeunload["'][\s\S]{0,200}this\.requestManager\.hasIncompleteRequests\(\)/
    )
    expect(managerSource).toMatch(/\bhasIncompleteRequests\s*\(\s*\)/)

    // Live runtime check on an actual GatedConvexClient -> BaseConvexClient.
    const { gate } = await makeClient()
    const sync = (
      gate as unknown as {
        sync: {
          requestManager?: {
            hasIncompleteRequests?: () => boolean
            inflightRequests?: Map<unknown, unknown>
          }
        }
      }
    ).sync
    expect(sync.requestManager).toBeDefined()
    expect(typeof sync.requestManager?.hasIncompleteRequests).toBe('function')
    expect(sync.requestManager?.inflightRequests).toBeInstanceOf(Map)
  })

  it('5. a request open at retirement keeps inflightRequests intact and what waits on it behaves as before', async () => {
    const { gate } = await makeClient()
    await signInGate(gate, 'x|s1')

    const sync = (
      gate as unknown as {
        sync: {
          requestManager: {
            inflightRequests: Map<unknown, unknown>
            inflightActionsCount: number
            hasIncompleteRequests: () => boolean
          }
        }
      }
    ).sync

    let settled: 'pending' | 'resolved' | 'rejected' = 'pending'
    const pendingAction = gate
      .action(makeFunctionReference<'action'>('auth:signOut'), {})
      .then(
        () => {
          settled = 'resolved'
        },
        () => {
          settled = 'rejected'
        }
      )
    await new Promise((done) => setTimeout(done, 10))
    const sizeBefore = sync.requestManager.inflightRequests.size
    const countBefore = sync.requestManager.inflightActionsCount
    expect(sizeBefore).toBeGreaterThan(0)
    expect(countBefore).toBeGreaterThan(0)
    expect(sync.requestManager.hasIncompleteRequests()).toBe(true)

    const { signedOut } = await import('@/lib/auth/accountMove')
    signedOut()

    // Only `hasIncompleteRequests` was overridden; `inflightRequests` and
    // counts stay untouched, and the caller's promise behaves as before.
    expect(sync.requestManager.hasIncompleteRequests()).toBe(false)
    expect(sync.requestManager.inflightRequests.size).toBe(sizeBefore)
    expect(sync.requestManager.inflightActionsCount).toBe(countBefore)
    await new Promise((done) => setTimeout(done, 25))
    expect(settled).toBe('pending')
    void pendingAction
  })
})
