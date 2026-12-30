// @vitest-environment happy-dom
// Page-lifetime renewal guard, same-account two-session refusal, and one-shot
// restore-under-lock for cross-process localStorage lag (release 76, Commit 2).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { ConvexReactClient } from 'convex/react'

const ADDRESS = 'https://local.convex.cloud'
const NS = ADDRESS.replace(/[^a-zA-Z0-9]/g, '')
const JWT_KEY = `__convexAuthJWT_${NS}`
const REFRESH_KEY = `__convexAuthRefreshToken_${NS}`
const SETTLED_KEY = 'quilltip:auth-settled-seq'

const rawSetItem = Storage.prototype.setItem
const rawGetItem = Storage.prototype.getItem
const rawRemoveItem = Storage.prototype.removeItem

const jwt = (sub: string, extra?: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify({ sub, ...extra })).toString('base64url')}.s`

/** Simulates a browser Storage.prototype.setItem call (as real localStorage.setItem does). */
const writeAsBrowser = (key: string, value: string) =>
  Storage.prototype.setItem.call(localStorage, key, value)

/** Simulates a browser Storage.prototype.removeItem call (as real localStorage.removeItem does). */
const removeAsBrowser = (key: string) =>
  Storage.prototype.removeItem.call(localStorage, key)

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  frames: string[] = []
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
  send(data: string) {
    this.frames.push((JSON.parse(data) as { type: string }).type)
  }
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
let signOutBearers: string[] = []
let nextAction: Array<() => Promise<unknown>> = []

beforeEach(async () => {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', ADDRESS)
  Storage.prototype.setItem = rawSetItem
  Storage.prototype.getItem = rawGetItem
  Storage.prototype.removeItem = rawRemoveItem
  localStorage.clear()
  sessionStorage.clear()
  signOutBearers = []
  nextAction = []
  window.history.replaceState(null, '', '/writer-a/post-1')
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
    if (!fn) throw new Error('Unexpected action call in test')
    return fn()
  }) as unknown as ConvexReactClient['action'])
  vi.spyOn(globalThis, 'fetch').mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => {
    const url = String(input)
    if (url === `${ADDRESS}/api/action`) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { path?: string }
      if (body.path === 'auth:signOut') {
        const auth = new Headers(init?.headers).get('Authorization') ?? ''
        signOutBearers.push(auth.replace(/^Bearer\s+/i, ''))
        return new Response(
          JSON.stringify({ status: 'success', value: null }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      }
    }
    throw new Error(`Unexpected fetch: ${url}`)
  }) as typeof fetch)
}, 20_000)

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  Storage.prototype.setItem = rawSetItem
  Storage.prototype.getItem = rawGetItem
  Storage.prototype.removeItem = rawRemoveItem
  for (const [type, listener, options] of added)
    window.removeEventListener(type, listener, options)
  added = []
})

async function makeBoundTab(sub: string, refresh = `r1|${sub.split('|')[1]}`) {
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  const move = await import('@/lib/auth/accountMove')
  const gate = new GatedConvexClient(ADDRESS, {
    webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
  const swaps: GatedConvexClient[] = []
  gate.swap = (fresh) => swaps.push(fresh)

  const tok = jwt(sub)
  rawSetItem.call(localStorage, JWT_KEY, tok)
  rawSetItem.call(localStorage, REFRESH_KEY, refresh)
  gate.setAuth(async () => localStorage.getItem(JWT_KEY))
  await vi.waitFor(() => expect(gate.handed).toBe(tok), { timeout: 5_000 })
  return { gate, move, swaps }
}

describe('page-lifetime renewal guard and cross-process restore-once', () => {
  it('blocks a late renewal of A from overwriting B even BEFORE Tab 1 receives the storage event', async () => {
    const { gate, swaps } = await makeBoundTab('userA|sA1', 'rA1|sA1')

    // Tab 2 signs in as B and updates localStorage; NO storage event has
    // reached Tab 1 yet!
    rawSetItem.call(localStorage, JWT_KEY, jwt('userB|sB1'))
    rawSetItem.call(localStorage, REFRESH_KEY, 'rB1|sB1')
    rawSetItem.call(localStorage, SETTLED_KEY, '2:000000000000000b:in')

    // Tab 1's background unauthenticatedCall renewal of A returns now.
    writeAsBrowser(JWT_KEY, jwt('userA|sA1', { rot: 2 }))
    writeAsBrowser(REFRESH_KEY, 'rA2|sA1')

    // B stays completely untouched; Tab 1 retires cleanly.
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB1'))
    expect(localStorage.getItem(REFRESH_KEY)).toBe('rB1|sB1')
    await vi.waitFor(() => expect(gate.retired).toBe(true))
    expect(swaps).toHaveLength(1)
  })

  it('blocks a late renewal of A after sign-out or user storage clear BEFORE storage event arrives', async () => {
    const { gate, swaps } = await makeBoundTab('userA|sA1', 'rA1|sA1')

    // User clears site storage (or another tab signed out) before any storage event.
    localStorage.clear()

    // Tab 1's late renewal returns and tries to write rotated A tokens.
    writeAsBrowser(JWT_KEY, jwt('userA|sA1', { rot: 2 }))
    writeAsBrowser(REFRESH_KEY, 'rA2|sA1')

    expect(localStorage.getItem(JWT_KEY)).toBeNull()
    expect(localStorage.getItem(REFRESH_KEY)).toBeNull()
    await vi.waitFor(() => expect(gate.retired).toBe(true))
    expect(swaps).toHaveLength(1)
  })

  it('same account, two sessions: old session s1 renewal refuses to overwrite newer session s2 and signs nobody out', async () => {
    const { gate, swaps } = await makeBoundTab('userA|sA1', 'rA1|sA1')

    // Tab 2 signs in again as the SAME account A -> newer session sA2.
    rawSetItem.call(localStorage, JWT_KEY, jwt('userA|sA2'))
    rawSetItem.call(localStorage, REFRESH_KEY, 'rA1|sA2')
    rawSetItem.call(localStorage, SETTLED_KEY, '2:0000000000000002:in')

    // Tab 1's old sA1 renewal returns late (before storage event).
    writeAsBrowser(JWT_KEY, jwt('userA|sA1', { rot: 2 }))
    writeAsBrowser(REFRESH_KEY, 'rA2|sA1')

    // Newer sA2 stays untouched; nobody is retired or signed out; Tab 1 adopts sA2.
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userA|sA2'))
    expect(localStorage.getItem(REFRESH_KEY)).toBe('rA1|sA2')
    await vi.waitFor(() => expect(gate.handed).toBe(jwt('userA|sA2')))
    expect(gate.retired).toBeUndefined()
    expect(swaps).toEqual([])
  })

  it('one tab alone renews 50 times cleanly without signing anyone out', async () => {
    const { gate, swaps } = await makeBoundTab('userA|sA1', 'r0|sA1')

    for (let i = 1; i <= 50; i++) {
      const nextJwt = jwt('userA|sA1', { rot: i })
      const nextRef = `r${i}|sA1`
      writeAsBrowser(JWT_KEY, nextJwt)
      writeAsBrowser(REFRESH_KEY, nextRef)
      expect(localStorage.getItem(JWT_KEY)).toBe(nextJwt)
      expect(localStorage.getItem(REFRESH_KEY)).toBe(nextRef)
    }

    expect(gate.retired).toBeUndefined()
    expect(swaps).toEqual([])
  })

  it('two tabs of the same account renew in turn cleanly without signing anyone out', async () => {
    const tab1 = await makeBoundTab('userA|sA1', 'r0|sA1')
    const tab2 = await makeBoundTab('userA|sA1', 'r0|sA1')

    for (let i = 1; i <= 10; i++) {
      const nextJwt = jwt('userA|sA1', { turn: i })
      const nextRef = `r${i}|sA1`
      writeAsBrowser(JWT_KEY, nextJwt)
      writeAsBrowser(REFRESH_KEY, nextRef)
      expect(localStorage.getItem(JWT_KEY)).toBe(nextJwt)
      expect(localStorage.getItem(REFRESH_KEY)).toBe(nextRef)
    }

    expect(tab1.gate.retired).toBeUndefined()
    expect(tab2.gate.retired).toBeUndefined()
    expect(tab1.swaps).toEqual([])
    expect(tab2.swaps).toEqual([])
  })

  it('leaves non-session keys untouched without extra reads', async () => {
    await makeBoundTab('userA|sA1', 'r1|sA1')
    const getSpy = vi.spyOn(Storage.prototype, 'getItem')
    try {
      writeAsBrowser('quilltip-theme', 'dark')
      writeAsBrowser('__convexAuthOAuthVerifier_local', 'v1')
      writeAsBrowser('quilltip:reading:foo', '42')
      expect(localStorage.getItem('quilltip-theme')).toBe('dark')
      expect(localStorage.getItem('__convexAuthOAuthVerifier_local')).toBe('v1')
      expect(localStorage.getItem('quilltip:reading:foo')).toBe('42')
      expect(getSpy).not.toHaveBeenCalled()
    } finally {
      getSpy.mockRestore()
    }
  })

  it('blocks a late renewal once a sign-out press has recorded settled :out even before JWT is erased', async () => {
    const { gate } = await makeBoundTab('userA|sA1', 'r1|sA1')
    const { recordSignOutTurn } = await import('@/lib/auth/pressTurn')
    recordSignOutTurn(localStorage)

    // Renewal tries to overwrite JWT_A during the sign-out server wait.
    const rotated = jwt('userA|sA1', { rot: 9 })
    writeAsBrowser(JWT_KEY, rotated)
    writeAsBrowser(REFRESH_KEY, 'r9|sA1')

    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userA|sA1'))
    expect(localStorage.getItem(REFRESH_KEY)).toBe('r1|sA1')
    expect(gate.retired).toBeUndefined()
  })

  it('one-shot restore-under-lock: when an older lagged write overwrites a newer settled turn, Tab 2 suppresses propagation, restores its pair ONCE, ends stale session, and never loops', async () => {
    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    const swaps: GatedConvexClient[] = []
    gate.swap = (fresh) => swaps.push(fresh)

    // Register a later storage listener (as @convex-dev/auth does in useEffect).
    const laterListenerSaw: Array<string | null> = []
    window.addEventListener('storage', (ev) => {
      if (ev.key === JWT_KEY) laterListenerSaw.push(ev.newValue)
    })

    // Tab 2 signs in cleanly as B via enter() -> settles turn 1:...:in.
    const jwtB = jwt('userB|sB1')
    const refB = 'rB1|sB1'
    nextAction.push(async () => ({
      tokens: { token: jwtB, refreshToken: refB },
    }))
    const sdkSignIn = async (
      provider: string,
      params?: Record<string, unknown>
    ) => {
      const res = (await gate.action(
        'auth:signIn' as never,
        { provider, params: params ?? {} } as never
      )) as { tokens?: { token: string; refreshToken: string } }
      if (res?.tokens) {
        await Promise.resolve(writeAsBrowser(JWT_KEY, res.tokens.token))
        await Promise.resolve(
          writeAsBrowser(REFRESH_KEY, res.tokens.refreshToken)
        )
        return { signingIn: true }
      }
      return { signingIn: false }
    }
    // Bump press-seq first so Tab 2 settles at seq = 2.
    rawSetItem.call(localStorage, 'quilltip:auth-press-seq', '1')
    await move.enter(gate, sdkSignIn, 'password', { flow: 'signIn' })
    gate.setAuth(async () => localStorage.getItem(JWT_KEY))
    await vi.waitFor(() => expect(gate.handed).toBe(jwtB))
    const settledB = localStorage.getItem(SETTLED_KEY)!
    expect(settledB).toMatch(/^2:[0-9a-f]{16}:in:sB1$/)

    // Simulate a cross-process lagged Tab 1 (older seq = 1) overwriting storage.
    const jwtA = jwt('userA|sA1')
    rawSetItem.call(localStorage, JWT_KEY, jwtA)
    rawSetItem.call(localStorage, REFRESH_KEY, 'rA1|sA1')
    rawSetItem.call(localStorage, SETTLED_KEY, '1:0000000000000001:in')

    window.dispatchEvent(
      new StorageEvent('storage', {
        key: JWT_KEY,
        oldValue: jwtB,
        newValue: jwtA,
        storageArea: localStorage,
      })
    )

    // 1. Later listener (@convex-dev/auth) NEVER saw stale jwtA (zero flash!).
    expect(laterListenerSaw).toEqual([])
    // 2. Tab 2 stayed alive (not retired) and restored (jwtB, refB, settledB).
    expect(gate.retired).toBeUndefined()
    expect(swaps).toEqual([])
    await vi.waitFor(() => {
      expect(localStorage.getItem(JWT_KEY)).toBe(jwtB)
      expect(localStorage.getItem(REFRESH_KEY)).toBe(refB)
      expect(localStorage.getItem(SETTLED_KEY)).toBe(settledB)
    })
    expect(signOutBearers).toEqual([jwtA])

    // 3. No loop: if the SAME offending session sA1 somehow overwrites a second
    //    time, Tab 2 does NOT restore a second time!
    rawSetItem.call(localStorage, JWT_KEY, jwtA)
    rawSetItem.call(localStorage, REFRESH_KEY, 'rA1|sA1')
    rawSetItem.call(localStorage, SETTLED_KEY, '1:0000000000000001:in')
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: JWT_KEY,
        oldValue: jwtB,
        newValue: jwtA,
        storageArea: localStorage,
      })
    )
    // Second time is NOT restored (loop impossible); Tab 2 reconciles normally.
    await vi.waitFor(() => expect(gate.retired).toBe(true))
    expect(signOutBearers).toEqual([jwtA])
  })

  it('a strictly newer turn T3 > T2 is never restored over and retires Tab 2 normally', async () => {
    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    const swaps: GatedConvexClient[] = []
    gate.swap = (fresh) => swaps.push(fresh)

    const jwtB = jwt('userB|sB1')
    nextAction.push(async () => ({
      tokens: { token: jwtB, refreshToken: 'rB1|sB1' },
    }))
    const sdkSignIn = async (
      provider: string,
      params?: Record<string, unknown>
    ) => {
      const res = (await gate.action(
        'auth:signIn' as never,
        { provider, params: params ?? {} } as never
      )) as { tokens?: { token: string; refreshToken: string } }
      if (res?.tokens) {
        await Promise.resolve(writeAsBrowser(JWT_KEY, res.tokens.token))
        await Promise.resolve(
          writeAsBrowser(REFRESH_KEY, res.tokens.refreshToken)
        )
        return { signingIn: true }
      }
      return { signingIn: false }
    }
    await move.enter(gate, sdkSignIn, 'password', { flow: 'signIn' })
    gate.setAuth(async () => localStorage.getItem(JWT_KEY))
    await vi.waitFor(() => expect(gate.handed).toBe(jwtB))

    // Newer turn seq = 9 signs in as C.
    const jwtC = jwt('userC|sC1')
    rawSetItem.call(localStorage, JWT_KEY, jwtC)
    rawSetItem.call(localStorage, REFRESH_KEY, 'rC1|sC1')
    rawSetItem.call(localStorage, SETTLED_KEY, '9:0000000000000009:in')
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: JWT_KEY,
        oldValue: jwtB,
        newValue: jwtC,
        storageArea: localStorage,
      })
    )

    expect(gate.retired).toBe(true)
    expect(swaps).toHaveLength(1)
    expect(localStorage.getItem(JWT_KEY)).toBe(jwtC)
    expect(signOutBearers).toEqual([])
  })

  it('removeItem guard: refused renewal removes own session (R1) but never erases B before storage event (R2), after retire (R3), or newer same-account session (R4)', async () => {
    // R1 control: own session is still stored -> both keys go (refresh judged by its own session id).
    {
      await makeBoundTab('userA|sA1', 'r1|sA1')
      removeAsBrowser(JWT_KEY)
      removeAsBrowser(REFRESH_KEY)
      expect(localStorage.getItem(JWT_KEY)).toBeNull()
      expect(localStorage.getItem(REFRESH_KEY)).toBeNull()
    }

    // R2: B stored before storage event -> refused renewal of A cannot remove B's keys.
    {
      vi.resetModules()
      Storage.prototype.setItem = rawSetItem
      Storage.prototype.getItem = rawGetItem
      Storage.prototype.removeItem = rawRemoveItem
      localStorage.clear()
      const { gate } = await makeBoundTab('userA|sA1', 'r1|sA1')
      rawSetItem.call(localStorage, JWT_KEY, jwt('userB|sB1'))
      rawSetItem.call(localStorage, REFRESH_KEY, 'r1|sB1')
      removeAsBrowser(JWT_KEY)
      removeAsBrowser(REFRESH_KEY)
      expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB1'))
      expect(localStorage.getItem(REFRESH_KEY)).toBe('r1|sB1')
      await vi.waitFor(() => expect(gate.retired).toBe(true))
    }

    // R3: after retirement -> refused renewal cannot remove B's keys, while real sign-out STILL erases.
    {
      vi.resetModules()
      Storage.prototype.setItem = rawSetItem
      Storage.prototype.getItem = rawGetItem
      Storage.prototype.removeItem = rawRemoveItem
      localStorage.clear()
      const { gate } = await makeBoundTab('userA|sA1', 'r1|sA1')
      rawSetItem.call(localStorage, JWT_KEY, jwt('userB|sB1'))
      rawSetItem.call(localStorage, REFRESH_KEY, 'r1|sB1')
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: JWT_KEY,
          oldValue: jwt('userA|sA1'),
          newValue: jwt('userB|sB1'),
          storageArea: localStorage,
        })
      )
      await vi.waitFor(() => expect(gate.retired).toBe(true))
      removeAsBrowser(JWT_KEY)
      removeAsBrowser(REFRESH_KEY)
      expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB1'))
      expect(localStorage.getItem(REFRESH_KEY)).toBe('r1|sB1')

      // Real sign-out (eraseStoredSession via removeSessionKeyRaw) still erases in a retired page.
      const { eraseStoredSession } = await import('@/shell/signOut/thisDevice')
      expect(eraseStoredSession(localStorage, 'userB|sB1')).toBe(true)
      expect(localStorage.getItem(JWT_KEY)).toBeNull()
      expect(localStorage.getItem(REFRESH_KEY)).toBeNull()
    }

    // R4: same account, newer session sA2 stored while sA1 refresh is in flight -> sA2 stays intact.
    {
      vi.resetModules()
      Storage.prototype.setItem = rawSetItem
      Storage.prototype.getItem = rawGetItem
      Storage.prototype.removeItem = rawRemoveItem
      localStorage.clear()
      const { GatedConvexClient } =
        await import('@/components/providers/AuthSessionProvider')
      const gate = new GatedConvexClient(ADDRESS, {
        webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
        unsavedChangesWarning: false,
      })
      gate.swap = () => {}
      rawSetItem.call(localStorage, JWT_KEY, jwt('userA|sA1'))
      rawSetItem.call(localStorage, REFRESH_KEY, 'r1|sA1')
      let releaseRefresh!: () => void
      const refreshWait = new Promise<void>((r) => (releaseRefresh = r))
      gate.setAuth(async ({ forceRefreshToken }) => {
        if (!forceRefreshToken) return localStorage.getItem(JWT_KEY)
        await refreshWait
        removeAsBrowser(JWT_KEY)
        removeAsBrowser(REFRESH_KEY)
        return null
      })
      await vi.waitFor(() => expect(gate.handed).toBe(jwt('userA|sA1')))
      const refreshing = gate.config![0]({ forceRefreshToken: true })
      rawSetItem.call(localStorage, JWT_KEY, jwt('userA|sA2'))
      rawSetItem.call(localStorage, REFRESH_KEY, 'r1|sA2')
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: JWT_KEY,
          oldValue: jwt('userA|sA1'),
          newValue: jwt('userA|sA2'),
          storageArea: localStorage,
        })
      )
      await vi.waitFor(() => expect(gate.handed).toBe(jwt('userA|sA2')))
      releaseRefresh()
      await refreshing
      expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userA|sA2'))
      expect(localStorage.getItem(REFRESH_KEY)).toBe('r1|sA2')
      await gate.close()
    }
  })

  it('removeItem guard allows erasing a session stored by this page (passkey confirm / reset) and dropRejectedToken', async () => {
    const { gate, move } = await makeBoundTab('userA|sA1', 'r1|sA1')
    // Passkey confirmation stores newer session sA2 on this page.
    nextAction.push(async () => ({
      tokens: { token: jwt('userA|sA2'), refreshToken: 'r1|sA2' },
    }))
    const sdkSignIn = async (
      provider: string,
      params?: Record<string, unknown>
    ) => {
      const res = (await gate.action(
        'auth:signIn' as never,
        { provider, params: params ?? {} } as never
      )) as { tokens?: { token: string; refreshToken: string } }
      if (res?.tokens) {
        await Promise.resolve(writeAsBrowser(JWT_KEY, res.tokens.token))
        await Promise.resolve(
          writeAsBrowser(REFRESH_KEY, res.tokens.refreshToken)
        )
        return { signingIn: true }
      }
      return { signingIn: false }
    }
    await move.enter(gate, sdkSignIn, 'passkey', { flow: 'signIn' })
    // Even before gate.handed catches up to sA2, a sign-out straight after passkey confirmation erases sA2.
    removeAsBrowser(JWT_KEY)
    removeAsBrowser(REFRESH_KEY)
    expect(localStorage.getItem(JWT_KEY)).toBeNull()
    expect(localStorage.getItem(REFRESH_KEY)).toBeNull()

    // dropRejectedToken (verified eraser) still removes a lone rejected token.
    const { dropRejectedToken } = await import('@/lib/auth/rejectedToken')
    const lone = jwt('userB|sBad')
    rawSetItem.call(localStorage, JWT_KEY, lone)
    expect(dropRejectedToken(lone, localStorage)).toBe(true)
    expect(localStorage.getItem(JWT_KEY)).toBeNull()
  })

  it('S1/S2 and 2-second wall-clock bound: restore never fights a 75 sign-in (unchanged settled key) and drops its snapshot after 2 seconds', async () => {
    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')

    const makeSdkSignIn =
      (gate: GatedConvexClient) =>
      async (provider: string, params?: Record<string, unknown>) => {
        const res = (await gate.action(
          'auth:signIn' as never,
          { provider, params: params ?? {} } as never
        )) as { tokens?: { token: string; refreshToken: string } }
        if (res?.tokens) {
          await Promise.resolve(writeAsBrowser(JWT_KEY, res.tokens.token))
          await Promise.resolve(
            writeAsBrowser(REFRESH_KEY, res.tokens.refreshToken)
          )
          return { signingIn: true }
        }
        return { signingIn: false }
      }

    // S1: 76 signed in A, then a 75 tab signs out A and signs in B (no SETTLED_KEY change).
    {
      const gate = new GatedConvexClient(ADDRESS, {
        webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
        unsavedChangesWarning: false,
      })
      gate.swap = () => {}
      nextAction.push(async () => ({
        tokens: { token: jwt('userA|sA1'), refreshToken: 'r1|sA1' },
      }))
      await move.enter(gate, makeSdkSignIn(gate), 'password', {
        flow: 'signIn',
      })
      gate.setAuth(async () => localStorage.getItem(JWT_KEY))
      await vi.waitFor(() => expect(gate.handed).toBe(jwt('userA|sA1')))

      rawRemoveItem.call(localStorage, JWT_KEY)
      rawRemoveItem.call(localStorage, REFRESH_KEY)
      rawSetItem.call(localStorage, JWT_KEY, jwt('userB|sB1'))
      rawSetItem.call(localStorage, REFRESH_KEY, 'r1|sB1')
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: JWT_KEY,
          oldValue: jwt('userA|sA1'),
          newValue: null,
          storageArea: localStorage,
        })
      )
      await new Promise((r) => setTimeout(r, 15))
      expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB1'))
      expect(localStorage.getItem(REFRESH_KEY)).toBe('r1|sB1')
      expect(signOutBearers).toEqual([])
      await gate.close()
    }

    // S2: 76 tab signed out and stayed, then a 75 tab signs in B -> B stays kept.
    {
      vi.resetModules()
      Storage.prototype.setItem = rawSetItem
      Storage.prototype.getItem = rawGetItem
      Storage.prototype.removeItem = rawRemoveItem
      localStorage.clear()
      signOutBearers = []
      const { GatedConvexClient: Client2 } =
        await import('@/components/providers/AuthSessionProvider')
      const move2 = await import('@/lib/auth/accountMove')
      const { signOutEverywhere } = await import('@/shell/signOut/session')
      const gate = new Client2(ADDRESS, {
        webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
        unsavedChangesWarning: false,
      })
      gate.swap = () => {}
      nextAction.push(async () => ({
        tokens: { token: jwt('userA|sA1'), refreshToken: 'r1|sA1' },
      }))
      await move2.enter(gate, makeSdkSignIn(gate), 'password', {
        flow: 'signIn',
      })
      gate.setAuth(async () => localStorage.getItem(JWT_KEY))
      await vi.waitFor(() => expect(gate.handed).toBe(jwt('userA|sA1')))
      await signOutEverywhere(
        async () => {
          rawRemoveItem.call(localStorage, JWT_KEY)
          rawRemoveItem.call(localStorage, REFRESH_KEY)
        },
        'userA',
        localStorage,
        async () => {}
      )
      rawSetItem.call(localStorage, JWT_KEY, jwt('userB|sB2'))
      rawSetItem.call(localStorage, REFRESH_KEY, 'r1|sB2')
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: JWT_KEY,
          oldValue: null,
          newValue: jwt('userB|sB2'),
          storageArea: localStorage,
        })
      )
      await new Promise((r) => setTimeout(r, 20))
      expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB2'))
      expect(signOutBearers).toEqual([])
      await gate.close()
    }

    // Wall-clock expiry: past LAGGED_RESTORE_WINDOW_MS (2s), even a strictly lower settled turn is not restored.
    {
      vi.resetModules()
      Storage.prototype.setItem = rawSetItem
      Storage.prototype.getItem = rawGetItem
      Storage.prototype.removeItem = rawRemoveItem
      localStorage.clear()
      signOutBearers = []
      let fakeNow = 1_700_000_000_000
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow)
      try {
        const { GatedConvexClient: Client3 } =
          await import('@/components/providers/AuthSessionProvider')
        const move3 = await import('@/lib/auth/accountMove')
        const gate = new Client3(ADDRESS, {
          webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
          unsavedChangesWarning: false,
        })
        gate.swap = () => {}
        rawSetItem.call(localStorage, 'quilltip:auth-press-seq', '1')
        nextAction.push(async () => ({
          tokens: { token: jwt('userB|sB1'), refreshToken: 'r1|sB1' },
        }))
        await move3.enter(gate, makeSdkSignIn(gate), 'password', {
          flow: 'signIn',
        })
        gate.setAuth(async () => localStorage.getItem(JWT_KEY))
        await vi.waitFor(() => expect(gate.handed).toBe(jwt('userB|sB1')))

        // Advance wall clock past the 2-second restore window.
        fakeNow += move3.LAGGED_RESTORE_WINDOW_MS + 1
        rawSetItem.call(localStorage, JWT_KEY, jwt('userA|sA1'))
        rawSetItem.call(localStorage, REFRESH_KEY, 'r1|sA1')
        rawSetItem.call(localStorage, SETTLED_KEY, '1:0000000000000001:in:sA1')
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: JWT_KEY,
            oldValue: jwt('userB|sB1'),
            newValue: jwt('userA|sA1'),
            storageArea: localStorage,
          })
        )
        await vi.waitFor(() => expect(gate.retired).toBe(true))
        expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userA|sA1'))
        expect(signOutBearers).toEqual([])
        await gate.close()
      } finally {
        nowSpy.mockRestore()
      }
    }
  })
})
