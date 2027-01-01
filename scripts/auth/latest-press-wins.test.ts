// @vitest-environment happy-dom
// Latest press wins across tabs (release 76): finished-press turn gate,
// atomic (JWT, refreshToken) pair guard, server cleanup of dropped sessions,
// same-account kept intent preservation, and disconnected-socket protection.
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

const jwt = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

const sessionOf = (sub: string) => sub.split('|')[1]!

type ActionAnswer =
  | { tokens: { token: string; refreshToken: string } }
  | { tokens: null }
  | { redirect: string; verifier: string }

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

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

/**
 * Mirrors `@convex-dev/auth`'s `signIn()` (`client.js:46-47, 134-152`):
 * calls `gate.action('auth:signIn', ...)` and, when `res.tokens` is returned,
 * stores JWT then awaits a microtask then stores refreshToken via
 * `Storage.prototype.setItem`.
 */
function sdkSignIn(gate: GatedConvexClient) {
  return async (provider: string, params?: Record<string, unknown>) => {
    const res = (await gate.action(
      'auth:signIn' as never,
      {
        provider,
        params: params ?? {},
      } as never
    )) as ActionAnswer | undefined
    if (res && 'tokens' in res && res.tokens !== undefined) {
      if (res.tokens === null) {
        localStorage.removeItem(JWT_KEY)
        localStorage.removeItem(REFRESH_KEY)
        return { signingIn: false }
      }
      await Promise.resolve(
        Storage.prototype.setItem.call(localStorage, JWT_KEY, res.tokens.token)
      )
      await Promise.resolve(
        Storage.prototype.setItem.call(
          localStorage,
          REFRESH_KEY,
          res.tokens.refreshToken
        )
      )
      return { signingIn: true }
    }
    return { signingIn: false }
  }
}

let added: [
  string,
  EventListenerOrEventListenerObject,
  boolean | AddEventListenerOptions | undefined,
][] = []
let signOutBearers: string[] = []
let nextAction: Array<() => Promise<ActionAnswer>> = []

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

async function makeTab() {
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  const move = await import('@/lib/auth/accountMove')
  const gate = new GatedConvexClient(ADDRESS, {
    webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
  gate.swap = () => {}
  return { gate, move, signIn: sdkSignIn(gate) }
}

describe('latest press wins: finished-press gate and pair check', () => {
  it('delayed first sign-in A does not overwrite settled later sign-in B, ends only A on server, and rejects as superseded', async () => {
    const tab1 = await makeTab()
    const tab2 = await makeTab()

    const ansA = deferred<ActionAnswer>()
    const ansB = deferred<ActionAnswer>()
    nextAction.push(
      () => ansA.promise,
      () => ansB.promise
    )

    // Tab 1 presses sign-in as A first (held).
    const pA = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
      flow: 'signIn',
    })
    // Tab 2 presses sign-in as B second and finishes first.
    const pB = tab2.move.enter(tab2.gate, tab2.signIn, 'password', {
      flow: 'signIn',
    })
    ansB.resolve({
      tokens: { token: jwt('userB|sB1'), refreshToken: 'rB1|sB1' },
    })
    await expect(pB).resolves.toMatchObject({
      signingIn: true,
      signedInAccount: 'userB',
    })
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB1'))
    expect(localStorage.getItem(REFRESH_KEY)).toBe('rB1|sB1')

    // Track every write to localStorage after B settled.
    const writesAfterB: Array<[string, string]> = []
    const currentSet = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      writesAfterB.push([String(key), String(value)])
      return currentSet.call(this, key, value)
    }

    // Tab 1's earlier sign-in A answers late.
    ansA.resolve({
      tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
    })
    await expect(pA).rejects.toMatchObject({
      name: 'SupersededSignIn',
      data: {
        code: 'SUPERSEDED_SIGN_IN',
        reason: 'another-account',
        created: false,
      },
    })

    // B stays completely untouched; zero auth writes for A; only A's session ended on server.
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB1'))
    expect(localStorage.getItem(REFRESH_KEY)).toBe('rB1|sB1')
    expect(
      writesAfterB.filter(([k]) => k === JWT_KEY || k === REFRESH_KEY)
    ).toEqual([])
    expect(signOutBearers).toEqual([jwt('userA|sA1')])
  })

  it('a later failed sign-in (wrong password) does NOT drop an earlier valid sign-in', async () => {
    const tab1 = await makeTab()
    const tab2 = await makeTab()

    const ansA = deferred<ActionAnswer>()
    const ansB = deferred<ActionAnswer>()
    nextAction.push(
      () => ansA.promise,
      () => ansB.promise
    )

    const pA = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
      flow: 'signIn',
    })
    const pB = tab2.move.enter(tab2.gate, tab2.signIn, 'password', {
      flow: 'signIn',
    })

    // Tab 2 fails with wrong password: bumps press-seq only, never settles.
    ansB.reject(
      Object.assign(new Error('invalid'), { data: 'INVALID_CREDENTIALS' })
    )
    await expect(pB).rejects.toMatchObject({ data: 'INVALID_CREDENTIALS' })

    // Tab 1's earlier valid sign-in still wins cleanly!
    ansA.resolve({
      tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
    })
    await expect(pA).resolves.toMatchObject({
      signingIn: true,
      signedInAccount: 'userA',
    })
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userA|sA1'))
    expect(localStorage.getItem(REFRESH_KEY)).toBe('rA1|sA1')
    expect(signOutBearers).toEqual([])
  })

  it('sign-out in another tab after press drops an earlier in-flight sign-in and keeps settled turn across sign-out', async () => {
    const tab1 = await makeTab()
    const { signOutEverywhere } = await import('@/shell/signOut/session')

    const ansA = deferred<ActionAnswer>()
    nextAction.push(() => ansA.promise)

    const pA = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
      flow: 'signIn',
    })

    // Another tab presses sign-out while Tab 1's sign-in is in flight.
    await signOutEverywhere(
      async () => {},
      'userX',
      localStorage,
      async () => {}
    )
    const settledAfterSignOut = localStorage.getItem(SETTLED_KEY)
    expect(settledAfterSignOut).toBeTruthy()

    // Tab 1's earlier sign-in returns late: must NOT resurrect a session.
    ansA.resolve({
      tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
    })
    await expect(pA).rejects.toMatchObject({
      name: 'SupersededSignIn',
      data: {
        code: 'SUPERSEDED_SIGN_IN',
        reason: 'signed-out',
        created: false,
      },
    })
    expect(localStorage.getItem(JWT_KEY)).toBeNull()
    expect(localStorage.getItem(REFRESH_KEY)).toBeNull()
    expect(localStorage.getItem(SETTLED_KEY)).toBe(settledAfterSignOut)
    expect(signOutBearers).toEqual([jwt('userA|sA1')])
  })

  it('same account in both tabs preserves kept intent in its own tab and ends only the duplicate session', async () => {
    const tab1 = await makeTab()
    const tab2 = await makeTab()
    const { followIntent, saveIntent, readIntent } =
      await import('@/lib/auth/intent')
    const { onStorageChange } = await import('@/lib/auth/intentStore')

    const intent = followIntent({
      path: '/writer-a/post-1',
      writerId: 'writer1',
      writer: 'Writer A',
    })!
    expect(saveIntent(intent)).toBe(true)

    const ansA1 = deferred<ActionAnswer>()
    const ansA2 = deferred<ActionAnswer>()
    nextAction.push(
      () => ansA1.promise,
      () => ansA2.promise
    )

    const p1 = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
      flow: 'signIn',
    })
    const p2 = tab2.move.enter(tab2.gate, tab2.signIn, 'password', {
      flow: 'signIn',
    })
    ansA2.resolve({
      tokens: { token: jwt('userA|sA2'), refreshToken: 'rA2|sA2' },
    })
    await expect(p2).resolves.toMatchObject({
      signingIn: true,
      signedInAccount: 'userA',
    })

    // Simulate Tab 1 receiving Tab 2's storage event before Tab 1's own answer returns.
    onStorageChange({
      key: JWT_KEY,
      oldValue: null,
      newValue: jwt('userA|sA2'),
    })
    // Cleared in sessionStorage while still in flight (safe on reload).
    expect(readIntent()).toBeNull()

    // Tab 1's own sign-in for the same account A finishes.
    ansA1.resolve({
      tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
    })
    await expect(p1).resolves.toMatchObject({
      signingIn: true,
      signedInAccount: 'userA',
    })

    // Tab 2's session stays untouched; only Tab 1's duplicate session ended;
    // Tab 1's unsigned kept intent is restored for its caller to stamp and run once.
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userA|sA2'))
    expect(localStorage.getItem(REFRESH_KEY)).toBe('rA2|sA2')
    expect(signOutBearers).toEqual([jwt('userA|sA1')])
    expect(readIntent()).toMatchObject({ kind: 'follow', writerId: 'writer1' })
  })

  it('forced interleave between JWT write (line 46) and refreshToken write (line 47) never leaves a torn pair', async () => {
    const tab1 = await makeTab()
    const ansA = deferred<ActionAnswer>()
    nextAction.push(() => ansA.promise)

    // Wrap Storage.prototype.setItem so the exact moment A's JWT lands, another
    // tab (simulating an un-reloaded R75 tab without Web Locks) writes B's full pair
    // BEFORE A's refreshToken write runs.
    let injected = false
    const pA = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
      flow: 'signIn',
    })
    const installedSet = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      const res = installedSet.call(this, key, value)
      if (
        !injected &&
        String(key) === JWT_KEY &&
        String(value) === jwt('userA|sA1')
      ) {
        injected = true
        rawSetItem.call(localStorage, JWT_KEY, jwt('userB|sB9'))
        rawSetItem.call(localStorage, REFRESH_KEY, 'rB9|sB9')
      }
      return res
    }

    ansA.resolve({
      tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
    })

    await expect(pA).rejects.toMatchObject({
      name: 'SupersededSignIn',
      data: {
        code: 'SUPERSEDED_SIGN_IN',
        reason: 'another-account',
        created: false,
      },
    })
    // Pair in storage MUST be coherent (both sB9, never JWT_B + rA1|sA1!).
    const liveJwt = localStorage.getItem(JWT_KEY)!
    const liveRef = localStorage.getItem(REFRESH_KEY)!
    expect(liveJwt).toBe(jwt('userB|sB9'))
    expect(liveRef).toBe('rB9|sB9')
    expect(
      sessionOf(
        JSON.parse(Buffer.from(liveJwt.split('.')[1]!, 'base64url').toString())
          .sub
      )
    ).toBe(liveRef.split('|')[1])
    expect(signOutBearers).toEqual([jwt('userA|sA1')])
  })

  it('disconnected signed-out tab with in-flight signIn(A) never hands Tab 2 token B to its socket before signIn finishes', async () => {
    const tab1 = await makeTab()
    const ansA = deferred<ActionAnswer>()
    nextAction.push(() => ansA.promise)

    const pA = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
      flow: 'signIn',
    })
    // Tab 2 signs in as B while Tab 1's signIn(A) is still pending (e.g. socket offline).
    rawSetItem.call(localStorage, JWT_KEY, jwt('userB|sB1'))
    rawSetItem.call(localStorage, REFRESH_KEY, 'rB1|sB1')

    // Convex Auth's storage listener in Tab 1 asks `checked()` for a token to
    // authenticate Tab 1's socket on reconnect. While signIn(A) is in flight,
    // `checked()` MUST return null so Authenticate(B) never precedes Action(auth:signIn(A)).
    const handed = await tab1.move.checked(
      tab1.gate,
      [async () => jwt('userB|sB1')],
      { forceRefreshToken: false }
    )
    expect(handed).toBeNull()
    expect(tab1.gate.bound).toBeUndefined()

    ansA.resolve({
      tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
    })
    await expect(pA).rejects.toMatchObject({
      name: 'SupersededSignIn',
      data: { reason: 'another-account', created: false },
    })
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB1'))
    expect(signOutBearers).toEqual([jwt('userA|sA1')])
  })

  it('dropped sign-up sets created=true, while dropped EMAIL_IN_USE fallback sign-in sets created=false', async () => {
    // 1. Real sign-up (flow: 'signUp') superseded by B -> created: true.
    {
      const tab1 = await makeTab()
      const tab2 = await makeTab()
      const ansSignUp = deferred<ActionAnswer>()
      const ansB = deferred<ActionAnswer>()
      nextAction.push(
        () => ansSignUp.promise,
        () => ansB.promise
      )
      const pUp = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
        flow: 'signUp',
      })
      const pB = tab2.move.enter(tab2.gate, tab2.signIn, 'password', {
        flow: 'signIn',
      })
      ansB.resolve({
        tokens: { token: jwt('userB|sB1'), refreshToken: 'rB1|sB1' },
      })
      await pB
      ansSignUp.resolve({
        tokens: { token: jwt('userNew|sN1'), refreshToken: 'rN1|sN1' },
      })
      await expect(pUp).rejects.toMatchObject({
        name: 'SupersededSignIn',
        data: {
          code: 'SUPERSEDED_SIGN_IN',
          reason: 'another-account',
          created: true,
        },
      })
      expect(signOutBearers).toEqual([jwt('userNew|sN1')])
    }

    // 2. EMAIL_IN_USE fallback: signUp fails EMAIL_IN_USE, then fallback signIn
    //    is superseded by B -> created MUST be false.
    {
      localStorage.clear()
      signOutBearers = []
      const tab1 = await makeTab()
      const tab2 = await makeTab()
      const ansFallback = deferred<ActionAnswer>()
      const ansB = deferred<ActionAnswer>()
      nextAction.push(
        () =>
          Promise.reject(
            Object.assign(new Error('in use'), { data: 'EMAIL_IN_USE' })
          ),
        () => ansFallback.promise,
        () => ansB.promise
      )
      await expect(
        tab1.move.enter(tab1.gate, tab1.signIn, 'password', { flow: 'signUp' })
      ).rejects.toMatchObject({ data: 'EMAIL_IN_USE' })

      const pIn = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
        flow: 'signIn',
      })
      const pB = tab2.move.enter(tab2.gate, tab2.signIn, 'password', {
        flow: 'signIn',
      })
      ansB.resolve({
        tokens: { token: jwt('userB|sB2'), refreshToken: 'rB2|sB2' },
      })
      await pB
      ansFallback.resolve({
        tokens: { token: jwt('userA|sA2'), refreshToken: 'rA2|sA2' },
      })
      await expect(pIn).rejects.toMatchObject({
        name: 'SupersededSignIn',
        data: {
          code: 'SUPERSEDED_SIGN_IN',
          reason: 'another-account',
          created: false,
        },
      })
      expect(signOutBearers).toEqual([jwt('userA|sA2')])
    }
  })

  it('three tabs racing: only the latest settled press C survives, both A and B are dropped on server', async () => {
    const tab1 = await makeTab()
    const tab2 = await makeTab()
    const tab3 = await makeTab()
    const ansA = deferred<ActionAnswer>()
    const ansB = deferred<ActionAnswer>()
    const ansC = deferred<ActionAnswer>()
    nextAction.push(
      () => ansA.promise,
      () => ansB.promise,
      () => ansC.promise
    )

    const pA = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
      flow: 'signIn',
    })
    const pB = tab2.move.enter(tab2.gate, tab2.signIn, 'password', {
      flow: 'signIn',
    })
    const pC = tab3.move.enter(tab3.gate, tab3.signIn, 'password', {
      flow: 'signIn',
    })

    ansC.resolve({
      tokens: { token: jwt('userC|sC1'), refreshToken: 'rC1|sC1' },
    })
    await expect(pC).resolves.toMatchObject({ signedInAccount: 'userC' })

    ansB.resolve({
      tokens: { token: jwt('userB|sB1'), refreshToken: 'rB1|sB1' },
    })
    await expect(pB).rejects.toMatchObject({
      name: 'SupersededSignIn',
      data: { reason: 'another-account', created: false },
    })

    ansA.resolve({
      tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
    })
    await expect(pA).rejects.toMatchObject({
      name: 'SupersededSignIn',
      data: { reason: 'another-account', created: false },
    })

    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userC|sC1'))
    expect(localStorage.getItem(REFRESH_KEY)).toBe('rC1|sC1')
    expect(signOutBearers).toEqual([jwt('userB|sB1'), jwt('userA|sA1')])
  })

  it('equal-seq tie-breaker picks a deterministic winner by random id without a clock', async () => {
    const { compareTurns, isTurnStale, writeSettledTurn } =
      await import('@/lib/auth/pressTurn')
    const lower = { seq: 5, id: '000000000000000a' }
    const higher = { seq: 5, id: '000000000000000f' }
    expect(compareTurns(lower, higher)).toBeLessThan(0)
    expect(compareTurns(higher, lower)).toBeGreaterThan(0)
    expect(compareTurns(higher, higher)).toBe(0)

    // Higher settles first -> lower is stale and refused.
    expect(writeSettledTurn(localStorage, higher, 'in')).toBe(true)
    expect(isTurnStale(localStorage, lower)).toBe(true)
    expect(writeSettledTurn(localStorage, lower, 'in')).toBe(false)

    // Lower settles first -> higher is strictly newer and wins deterministically.
    localStorage.clear()
    expect(writeSettledTurn(localStorage, lower, 'in')).toBe(true)
    expect(isTurnStale(localStorage, higher)).toBe(false)
    expect(writeSettledTurn(localStorage, higher, 'in')).toBe(true)
    expect(isTurnStale(localStorage, lower)).toBe(true)
  })

  it('refuses with SignInStorageUnavailable before calling signIn when storage cannot persist the turn', async () => {
    const tab1 = await makeTab()
    const { SignInStorageUnavailable } = await import('@/lib/auth/moved')
    const signIn = vi.fn(async () => ({ signingIn: true }))
    const setSpy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError')
    })
    try {
      await expect(
        tab1.move.enter(tab1.gate, signIn, 'password', { flow: 'signIn' })
      ).rejects.toBeInstanceOf(SignInStorageUnavailable)
      expect(signIn).not.toHaveBeenCalled()
    } finally {
      setSpy.mockRestore()
    }
  })

  it('carries the press turn across a redirect and drops the returning session if a newer turn settled meanwhile', async () => {
    const tab1 = await makeTab()
    const tab2 = await makeTab()
    const ansRedirect = deferred<ActionAnswer>()
    const ansB = deferred<ActionAnswer>()
    nextAction.push(
      () => ansRedirect.promise,
      () => ansB.promise
    )

    // Tab 1 starts a redirect sign-in (turn 1).
    const p1 = tab1.move.enter(tab1.gate, tab1.signIn, 'oauth', {
      flow: 'signIn',
    })
    ansRedirect.resolve({
      redirect: 'https://provider.example/auth',
      verifier: 'v1',
    })
    await p1

    // While Tab 1 is away at the provider, Tab 2 signs in as B (turn 2).
    const pB = tab2.move.enter(tab2.gate, tab2.signIn, 'password', {
      flow: 'signIn',
    })
    ansB.resolve({
      tokens: { token: jwt('userB|sB1'), refreshToken: 'rB1|sB1' },
    })
    await pB

    // Tab 1 returns with ?code=... and Convex Auth calls settleRedirectSignIn.
    const settled = await tab1.move.settleRedirectSignIn(tab1.gate, {
      tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
    })
    expect(settled).toEqual({})
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB1'))
    expect(signOutBearers).toEqual([jwt('userA|sA1')])
  })

  it('acquires the cross-tab auth storage Web Lock across check, storage writes, and readback', async () => {
    const tab1 = await makeTab()
    const events: string[] = []
    const requestMock = vi.fn(
      async (name: string, _opts: unknown, cb: () => Promise<void> | void) => {
        events.push(`lock:acquire:${name}`)
        try {
          await cb()
        } finally {
          events.push(`lock:release:${name}`)
        }
      }
    )
    Object.defineProperty(globalThis.navigator, 'locks', {
      value: { request: requestMock },
      configurable: true,
    })
    try {
      const ansA = deferred<ActionAnswer>()
      nextAction.push(() => ansA.promise)
      const pA = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
        flow: 'signIn',
      })
      const baseProtoSet = Storage.prototype.setItem
      Storage.prototype.setItem = function (key: string, value: string) {
        if (String(key) === JWT_KEY) events.push('write:jwt')
        if (String(key) === REFRESH_KEY) events.push('write:refresh')
        return baseProtoSet.call(this, key, value)
      }
      const origLocalSet = localStorage.setItem.bind(localStorage)
      const localSetSpy = vi
        .spyOn(localStorage, 'setItem')
        .mockImplementation((key: string, value: string) => {
          if (key === SETTLED_KEY) events.push('write:settled')
          return origLocalSet(key, value)
        })
      try {
        ansA.resolve({
          tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
        })
        await pA
        expect(events).toEqual([
          'lock:acquire:quilltip:auth-storage',
          'write:settled',
          'write:jwt',
          'write:refresh',
          'lock:release:quilltip:auth-storage',
        ])
      } finally {
        localSetSpy.mockRestore()
      }
    } finally {
      Object.defineProperty(globalThis.navigator, 'locks', {
        value: undefined,
        configurable: true,
      })
    }
  })

  it.each(['password', 'redirect'])(
    'a later %s sign-in clears the old reading place and lets this page continue',
    async (kind) => {
      const first = await makeTab()
      const next = await makeTab()
      const { readingStopped, readingGeneration } =
        await import('@/hooks/read/clearReading')
      const original = readingGeneration()
      const stopped = readingStopped()
      const earlier = deferred<ActionAnswer>()
      const later = deferred<ActionAnswer>()
      nextAction.push(
        () => earlier.promise,
        () => later.promise
      )
      const a = first.move.enter(first.gate, first.signIn, 'password', {
        flow: 'signIn',
      })
      const b = next.move.enter(
        next.gate,
        next.signIn,
        kind === 'redirect' ? 'oauth' : 'password',
        { flow: 'signIn' }
      )
      if (kind === 'redirect') {
        later.resolve({
          redirect: 'https://provider.example/auth',
          verifier: 'v1',
        })
        await b
      }
      earlier.resolve({
        tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
      })
      await expect(a).resolves.toMatchObject({ signedInAccount: 'userA' })
      localStorage.setItem('quilltip:reading-position:v2', '{"a":120}')
      const result = {
        tokens: { token: jwt('userB|sB1'), refreshToken: 'rB1|sB1' },
      }
      if (kind === 'redirect') {
        await expect(
          next.move.settleRedirectSignIn(next.gate, result)
        ).resolves.toEqual(result)
      } else {
        later.resolve(result)
        await expect(b).resolves.toMatchObject({ signedInAccount: 'userB' })
      }
      expect(localStorage.getItem('quilltip:reading-position:v2')).toBeNull()
      expect(readingGeneration()).toBeGreaterThan(original)
      expect(stopped()).toBe(false)
    }
  )

  it('P1: earlier press finishes first, later press answers second -> later press wins, clears reading places before replacing, and does not end replaced session on server', async () => {
    const tab1 = await makeTab()
    const tab2 = await makeTab()
    const ansA = deferred<ActionAnswer>()
    const ansB = deferred<ActionAnswer>()
    nextAction.push(
      () => ansA.promise,
      () => ansB.promise
    )

    const pA = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
      flow: 'signIn',
    })
    const pB = tab2.move.enter(tab2.gate, tab2.signIn, 'password', {
      flow: 'signIn',
    })

    // Earlier press A finishes first -> settles with its session id sA1.
    ansA.resolve({
      tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
    })
    await expect(pA).resolves.toMatchObject({ signedInAccount: 'userA' })
    expect(localStorage.getItem(SETTLED_KEY)).toMatch(/^1:[0-9a-f]{16}:in:sA1$/)

    // A creates a browser-wide reading place and first-tip mark before B answers.
    localStorage.setItem('quilltip:reading-position:v2', '{"a":120}')
    localStorage.setItem('quilltip:tip-accepted-here', '1')

    // Later press B answers second -> replaces A cleanly, clears reading place
    // and first-tip mark, and never ends A's already-finished session on server.
    ansB.resolve({
      tokens: { token: jwt('userB|sB1'), refreshToken: 'rB1|sB1' },
    })
    await expect(pB).resolves.toMatchObject({ signedInAccount: 'userB' })
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB1'))
    expect(localStorage.getItem(REFRESH_KEY)).toBe('rB1|sB1')
    expect(localStorage.getItem(SETTLED_KEY)).toMatch(/^2:[0-9a-f]{16}:in:sB1$/)
    expect(localStorage.getItem('quilltip:reading-position:v2')).toBeNull()
    expect(localStorage.getItem('quilltip:tip-accepted-here')).toBeNull()
    expect(signOutBearers).toEqual([])
  })

  it('canTurnOverwriteStored refuses unexplained 75 sessions, legacy 3-part settled records, and turns taken while already signed in', async () => {
    const { canTurnOverwriteStored, allocatePressTurn, writeSettledTurn } =
      await import('@/lib/auth/pressTurn')

    // 1. A signs in on 76 (turn 5, sA1), signs out on 75, C signs in on 75 (sC1).
    //    B's press 6 (startedEmpty: true) must NOT overwrite C because sC1 !== sA1.
    writeSettledTurn(
      localStorage,
      { seq: 5, id: '000000000000000a' },
      'in',
      'sA1'
    )
    expect(
      canTurnOverwriteStored(
        localStorage,
        { seq: 6, id: '000000000000000b', startedEmpty: true },
        'userC',
        'sC1',
        'userB'
      )
    ).toBe(false)

    // 2. Legacy 3-part settled record (no session id) counts as not explained.
    rawSetItem.call(localStorage, SETTLED_KEY, '5:000000000000000a:in')
    expect(
      canTurnOverwriteStored(
        localStorage,
        { seq: 6, id: '000000000000000b', startedEmpty: true },
        'userA',
        'sA1',
        'userB'
      )
    ).toBe(false)

    // 3. Turn allocated while a session is already stored has startedEmpty=false
    //    and must never push out that signed-in account (e.g. passkey resend or redirect return).
    localStorage.clear()
    writeSettledTurn(
      localStorage,
      { seq: 5, id: '000000000000000a' },
      'in',
      'sA1'
    )
    rawSetItem.call(localStorage, JWT_KEY, jwt('userA|sA1'))
    const signedInTurn = allocatePressTurn(localStorage)
    expect(signedInTurn.startedEmpty).toBe(false)
    expect(
      canTurnOverwriteStored(
        localStorage,
        signedInTurn,
        'userA',
        'sA1',
        'userB'
      )
    ).toBe(false)

    // Redirect return with no saved turn while A is already stored must drop.
    const tab = await makeTab()
    const redirectRes = await tab.move.settleRedirectSignIn(tab.gate, {
      tokens: { token: jwt('userB|sB9'), refreshToken: 'rB9|sB9' },
    })
    expect(redirectRes).toEqual({})
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userA|sA1'))
    expect(signOutBearers).toEqual([jwt('userB|sB9')])
  })

  it('O1/O2: two overlapping sign-ins on one client each settle with their own turn and release the storage lock as soon as the first finishes', async () => {
    let openLocks = 0
    Object.defineProperty(globalThis.navigator, 'locks', {
      configurable: true,
      value: {
        request: async (
          name: string,
          _opts: unknown,
          cb: () => Promise<void> | void
        ) => {
          if (name === 'quilltip:auth-storage') openLocks += 1
          try {
            return await cb()
          } finally {
            if (name === 'quilltip:auth-storage') openLocks -= 1
          }
        },
      },
    })
    try {
      const tab = await makeTab()
      // Also mirror real @convex-dev/auth's pre-action async storageGet/storageRemove.
      const asyncSdkSignIn = async (
        provider: string,
        params?: Record<string, unknown>
      ) => {
        await Promise.resolve()
        await Promise.resolve()
        return tab.signIn(provider, params)
      }
      const ans1 = deferred<ActionAnswer>()
      const ans2 = deferred<ActionAnswer>()
      nextAction.push(
        () => ans1.promise,
        () => ans2.promise
      )

      const first = tab.move.enter(tab.gate, asyncSdkSignIn, 'password', {
        flow: 'signIn',
      })
      const second = tab.move.enter(tab.gate, asyncSdkSignIn, 'password', {
        flow: 'signUp',
      })

      ans1.resolve({
        tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
      })
      await expect(first).resolves.toMatchObject({ signingIn: true })
      // O2: storage lock MUST already be released while second is still on the network.
      expect(openLocks).toBe(0)
      expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userA|sA1'))

      // O1: second answers next -> wins cleanly without false SupersededSignIn.
      ans2.resolve({
        tokens: { token: jwt('userB|sB1'), refreshToken: 'rB1|sB1' },
      })
      await expect(second).resolves.toMatchObject({ signingIn: true })
      expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB1'))
      expect(localStorage.getItem(REFRESH_KEY)).toBe('rB1|sB1')
      expect(openLocks).toBe(0)
    } finally {
      Object.defineProperty(globalThis.navigator, 'locks', {
        configurable: true,
        value: undefined,
      })
    }
  })

  it('when SETTLED_TURN_KEY cannot be written during a replacing press, the stored account keeps both its session and its reading places', async () => {
    const tab1 = await makeTab()
    const tab2 = await makeTab()
    const ansA = deferred<ActionAnswer>()
    const ansB = deferred<ActionAnswer>()
    nextAction.push(
      () => ansA.promise,
      () => ansB.promise
    )

    const pA = tab1.move.enter(tab1.gate, tab1.signIn, 'password', {
      flow: 'signIn',
    })
    const pB = tab2.move.enter(tab2.gate, tab2.signIn, 'password', {
      flow: 'signIn',
    })

    ansA.resolve({
      tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
    })
    await expect(pA).resolves.toMatchObject({ signedInAccount: 'userA' })

    localStorage.setItem('quilltip:reading-position:v2', '{"a":120}')
    localStorage.setItem('quilltip:tip-accepted-here', '1')

    // Simulate storage refusing only the SETTLED_TURN_KEY write when B tries to settle.
    const origLocalSet = localStorage.setItem.bind(localStorage)
    const setSpy = vi
      .spyOn(localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (key === SETTLED_KEY) throw new DOMException('QuotaExceededError')
        return origLocalSet(key, value)
      })
    try {
      ansB.resolve({
        tokens: { token: jwt('userB|sB1'), refreshToken: 'rB1|sB1' },
      })
      await expect(pB).rejects.toMatchObject({
        name: 'SupersededSignIn',
        data: { reason: 'another-account', created: false },
      })
    } finally {
      setSpy.mockRestore()
    }

    // A keeps both its session AND its browser-wide reading places and tip mark.
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userA|sA1'))
    expect(localStorage.getItem(REFRESH_KEY)).toBe('rA1|sA1')
    expect(localStorage.getItem('quilltip:reading-position:v2')).toBe(
      '{"a":120}'
    )
    expect(localStorage.getItem('quilltip:tip-accepted-here')).toBe('1')
    expect(signOutBearers).toEqual([jwt('userB|sB1')])
  })

  describe('rejected token stored alone (no refresh token) at press and answer', () => {
    const REJECTED = jwt('rejectedUser|rejectedSess')
    const OTHER_REJECTED = jwt('otherRejected|otherSess')
    const OTHER_DEPLOYMENT_JWT_KEY = '__convexAuthJWT_httpsotherconvexcloud'

    it('same token alone at press and answer on a server-signed-out page allows passkey sign-up, writes the new pair, and clears earlier reading places', async () => {
      rawSetItem.call(localStorage, JWT_KEY, REJECTED)
      localStorage.setItem('quilltip:reading-position:v2', '{"a":42}')
      localStorage.setItem('quilltip:tip-accepted-here', '1')
      sessionStorage.setItem('quilltip:reading-visits:v1', '[{"slug":"a"}]')
      const tab = await makeTab()
      tab.gate.serverSignedOut = true
      const ans = deferred<{
        tokens: { token: string; refreshToken: string }
      }>()
      nextAction.push(() => ans.promise)

      const signingUp = tab.move.enter(tab.gate, tab.signIn, 'passkey', {
        flow: 'register',
      })
      ans.resolve({
        tokens: { token: jwt('userNew|sNew1'), refreshToken: 'rNew1|sNew1' },
      })

      await expect(signingUp).resolves.toMatchObject({
        signedInAccount: 'userNew',
      })
      expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userNew|sNew1'))
      expect(localStorage.getItem(REFRESH_KEY)).toBe('rNew1|sNew1')
      expect(localStorage.getItem('quilltip:reading-position:v2')).toBeNull()
      expect(localStorage.getItem('quilltip:tip-accepted-here')).toBeNull()
      expect(sessionStorage.getItem('quilltip:reading-visits:v1')).toBeNull()
      expect(signOutBearers).toEqual([])
      // No rejected token value is ever persisted into press/settled/redirect keys.
      const { formatPressTurn, PRESS_SEQ_KEY, REDIRECT_TURN_KEY } =
        await import('@/lib/auth/pressTurn')
      expect(localStorage.getItem(PRESS_SEQ_KEY)).not.toContain(REJECTED)
      expect(localStorage.getItem(SETTLED_KEY)).not.toContain(REJECTED)
      expect(sessionStorage.getItem(REDIRECT_TURN_KEY)).toBeNull()
      expect(
        formatPressTurn({
          seq: 1,
          id: '0000000000000001',
          startedEmpty: false,
          rejectedAlone: REJECTED,
        })
      ).toBe('1:0000000000000001:0')
    })

    it('different deployment token stored alone never grants rejectedAlone for this deployment', async () => {
      const { allocatePressTurn, readRejectedTokenAlone } =
        await import('@/lib/auth/pressTurn')
      rawSetItem.call(localStorage, OTHER_DEPLOYMENT_JWT_KEY, REJECTED)

      expect(readRejectedTokenAlone(localStorage, ADDRESS)).toBeNull()
      const turn = allocatePressTurn(localStorage, {
        deploymentUrl: ADDRESS,
        serverSignedOut: true,
      })
      expect(turn.startedEmpty).toBe(false)
      expect(turn.rejectedAlone).toBeNull()
    })

    it('refuses when the token changed between press and answer (even still without a refresh token)', async () => {
      rawSetItem.call(localStorage, JWT_KEY, REJECTED)
      const tab = await makeTab()
      tab.gate.serverSignedOut = true
      const ans = deferred<{
        tokens: { token: string; refreshToken: string }
      }>()
      nextAction.push(() => ans.promise)

      const signingUp = tab.move.enter(tab.gate, tab.signIn, 'passkey', {
        flow: 'register',
      })
      // Token changes while sign-up is in flight (still no refresh token).
      rawSetItem.call(localStorage, JWT_KEY, OTHER_REJECTED)
      ans.resolve({
        tokens: { token: jwt('userNew|sNew2'), refreshToken: 'rNew2|sNew2' },
      })

      await expect(signingUp).rejects.toMatchObject({
        name: 'SupersededSignIn',
        data: { reason: 'another-account', created: true },
      })
      expect(localStorage.getItem(JWT_KEY)).toBe(OTHER_REJECTED)
      expect(localStorage.getItem(REFRESH_KEY)).toBeNull()
      expect(localStorage.getItem(SETTLED_KEY)).toBeNull()
      expect(signOutBearers).toEqual([jwt('userNew|sNew2')])
    })

    it('refuses when a refresh token arrives beside the token between press and answer', async () => {
      rawSetItem.call(localStorage, JWT_KEY, REJECTED)
      const tab = await makeTab()
      tab.gate.serverSignedOut = true
      const ans = deferred<{
        tokens: { token: string; refreshToken: string }
      }>()
      nextAction.push(() => ans.promise)

      const signingUp = tab.move.enter(tab.gate, tab.signIn, 'passkey', {
        flow: 'register',
      })
      // Refresh token arrives before the answer (two-step write from another tab).
      rawSetItem.call(localStorage, REFRESH_KEY, 'rLive|rejectedSess')
      ans.resolve({
        tokens: { token: jwt('userNew|sNew3'), refreshToken: 'rNew3|sNew3' },
      })

      await expect(signingUp).rejects.toMatchObject({
        name: 'SupersededSignIn',
        data: { reason: 'another-account', created: true },
      })
      expect(localStorage.getItem(JWT_KEY)).toBe(REJECTED)
      expect(localStorage.getItem(REFRESH_KEY)).toBe('rLive|rejectedSess')
      // Must refuse in mySettle BEFORE writing SETTLED_TURN_KEY.
      expect(localStorage.getItem(SETTLED_KEY)).toBeNull()
      expect(signOutBearers).toEqual([jwt('userNew|sNew3')])
    })

    it('refuses when a refresh token was already present at press (even if removed before answer)', async () => {
      rawSetItem.call(localStorage, JWT_KEY, REJECTED)
      rawSetItem.call(localStorage, REFRESH_KEY, 'rLive|rejectedSess')
      const tab = await makeTab()
      tab.gate.serverSignedOut = true
      const ans = deferred<{
        tokens: { token: string; refreshToken: string }
      }>()
      nextAction.push(() => ans.promise)

      const signingUp = tab.move.enter(tab.gate, tab.signIn, 'passkey', {
        flow: 'register',
      })
      localStorage.removeItem(REFRESH_KEY)
      ans.resolve({
        tokens: { token: jwt('userNew|sNew4'), refreshToken: 'rNew4|sNew4' },
      })

      await expect(signingUp).rejects.toMatchObject({
        name: 'SupersededSignIn',
        data: { reason: 'another-account', created: true },
      })
      expect(localStorage.getItem(JWT_KEY)).toBe(REJECTED)
      expect(localStorage.getItem(SETTLED_KEY)).toBeNull()
      expect(signOutBearers).toEqual([jwt('userNew|sNew4')])
    })

    it('refuses when this page had not read signed out by the server answer at press (even if serverSignedOut turns true before answer)', async () => {
      rawSetItem.call(localStorage, JWT_KEY, REJECTED)
      const tab = await makeTab()
      tab.gate.serverSignedOut = false
      const ans = deferred<{
        tokens: { token: string; refreshToken: string }
      }>()
      nextAction.push(() => ans.promise)

      const signingUp = tab.move.enter(tab.gate, tab.signIn, 'passkey', {
        flow: 'register',
      })
      // Even if the page later reads signed out before the answer arrives,
      // the turn was taken before the server answered so it must stay refused.
      tab.gate.serverSignedOut = true
      ans.resolve({
        tokens: { token: jwt('userNew|sNew5'), refreshToken: 'rNew5|sNew5' },
      })

      await expect(signingUp).rejects.toMatchObject({
        name: 'SupersededSignIn',
        data: { reason: 'another-account', created: true },
      })
      expect(localStorage.getItem(JWT_KEY)).toBe(REJECTED)
      expect(localStorage.getItem(SETTLED_KEY)).toBeNull()
      expect(signOutBearers).toEqual([jwt('userNew|sNew5')])
    })

    it('refuses when serverSignedOut turns false between press and answer', async () => {
      rawSetItem.call(localStorage, JWT_KEY, REJECTED)
      const tab = await makeTab()
      tab.gate.serverSignedOut = true
      const ans = deferred<{
        tokens: { token: string; refreshToken: string }
      }>()
      nextAction.push(() => ans.promise)

      const signingUp = tab.move.enter(tab.gate, tab.signIn, 'passkey', {
        flow: 'register',
      })
      // Page learns of an unconfirmed token / auth change while sign-up is in flight.
      tab.gate.serverSignedOut = false
      ans.resolve({
        tokens: { token: jwt('userNew|sNew5b'), refreshToken: 'rNew5b|sNew5b' },
      })

      await expect(signingUp).rejects.toMatchObject({
        name: 'SupersededSignIn',
        data: { reason: 'another-account', created: true },
      })
      expect(localStorage.getItem(JWT_KEY)).toBe(REJECTED)
      expect(localStorage.getItem(SETTLED_KEY)).toBeNull()
      expect(signOutBearers).toEqual([jwt('userNew|sNew5b')])
    })

    it('confirmed second account signing in from another tab between press and answer still wins', async () => {
      rawSetItem.call(localStorage, JWT_KEY, REJECTED)
      const tab1 = await makeTab()
      tab1.gate.serverSignedOut = true
      const tab2 = await makeTab()
      tab2.gate.serverSignedOut = true
      const ans1 = deferred<{
        tokens: { token: string; refreshToken: string }
      }>()
      const ans2 = deferred<{
        tokens: { token: string; refreshToken: string }
      }>()
      nextAction.push(
        () => ans1.promise,
        () => ans2.promise
      )

      const p1 = tab1.move.enter(tab1.gate, tab1.signIn, 'passkey', {
        flow: 'register',
      })
      const p2 = tab2.move.enter(tab2.gate, tab2.signIn, 'passkey', {
        flow: 'register',
      })

      // Tab 2 confirms account B first.
      ans2.resolve({
        tokens: { token: jwt('userB|sB1'), refreshToken: 'rB1|sB1' },
      })
      await expect(p2).resolves.toMatchObject({ signedInAccount: 'userB' })

      // Tab 1 answers later and must drop cleanly, leaving B intact.
      ans1.resolve({
        tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
      })
      await expect(p1).rejects.toMatchObject({
        name: 'SupersededSignIn',
        data: { reason: 'another-account', created: true },
      })
      expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userB|sB1'))
      expect(localStorage.getItem(REFRESH_KEY)).toBe('rB1|sB1')
      expect(signOutBearers).toEqual([jwt('userA|sA1')])
    })

    it('unreadable storage at press or at answer (including refresh key read failure) fails closed', async () => {
      const { allocatePressTurn, canTurnOverwriteStored } =
        await import('@/lib/auth/pressTurn')
      rawSetItem.call(localStorage, JWT_KEY, REJECTED)

      // 1. Throwing on refreshKey read at press produces rejectedAlone = null.
      const origGet = localStorage.getItem.bind(localStorage)
      const pressSpy = vi
        .spyOn(localStorage, 'getItem')
        .mockImplementation((key: string) => {
          if (key === REFRESH_KEY) throw new DOMException('SecurityError')
          return origGet(key)
        })
      let turnAtPress
      try {
        turnAtPress = allocatePressTurn(localStorage, {
          deploymentUrl: ADDRESS,
          serverSignedOut: true,
        })
      } finally {
        pressSpy.mockRestore()
      }
      expect(turnAtPress.rejectedAlone).toBeNull()
      expect(
        canTurnOverwriteStored(
          localStorage,
          turnAtPress,
          'rejectedUser',
          'rejectedSess',
          'userNew',
          { jwt: REJECTED, refresh: '', serverSignedOut: true }
        )
      ).toBe(false)

      // 2. Throwing on refreshKey read at answer refuses overwrite and ends dropped session.
      const tab = await makeTab()
      tab.gate.serverSignedOut = true
      const ans = deferred<{
        tokens: { token: string; refreshToken: string }
      }>()
      nextAction.push(() => ans.promise)
      const signingUp = tab.move.enter(tab.gate, tab.signIn, 'passkey', {
        flow: 'register',
      })
      const answerSpy = vi
        .spyOn(localStorage, 'getItem')
        .mockImplementation((key: string) => {
          if (key === REFRESH_KEY) throw new DOMException('SecurityError')
          return origGet(key)
        })
      try {
        ans.resolve({
          tokens: { token: jwt('userNew|sNew6'), refreshToken: 'rNew6|sNew6' },
        })
        await expect(signingUp).rejects.toMatchObject({
          name: 'SupersededSignIn',
          data: { reason: 'another-account', created: true },
        })
      } finally {
        answerSpy.mockRestore()
      }
      expect(localStorage.getItem(JWT_KEY)).toBe(REJECTED)
      expect(signOutBearers).toEqual([jwt('userNew|sNew6')])
    })

    it('sessionStorageGuard rejects a replacingRejectedToken write if the stored token changed or a refresh token arrived right before setItem', async () => {
      const { installSessionStorageGuard, setWritePermit, clearWritePermit } =
        await import('@/lib/auth/sessionStorageGuard')
      installSessionStorageGuard()
      const newJwt = jwt('userNew|sNew7')
      const permit = {
        turn: {
          seq: 1,
          id: '0000000000000001',
          startedEmpty: false,
          rejectedAlone: REJECTED,
        },
        jwt: newJwt,
        refreshToken: 'rNew7|sNew7',
        sessionId: 'sNew7',
        replacingSession: null,
        replacingRejectedToken: REJECTED,
      }
      setWritePermit(JWT_KEY, permit)
      try {
        // Refresh token appeared before setItem -> guard blocks write.
        rawSetItem.call(localStorage, JWT_KEY, REJECTED)
        rawSetItem.call(localStorage, REFRESH_KEY, 'rLive|rejectedSess')
        localStorage.setItem(JWT_KEY, newJwt)
        expect(localStorage.getItem(JWT_KEY)).toBe(REJECTED)

        // Token changed before setItem -> guard blocks write.
        localStorage.removeItem(REFRESH_KEY)
        rawSetItem.call(localStorage, JWT_KEY, OTHER_REJECTED)
        localStorage.setItem(JWT_KEY, newJwt)
        expect(localStorage.getItem(JWT_KEY)).toBe(OTHER_REJECTED)

        // Exact same rejected token with no refresh token -> guard permits write.
        rawSetItem.call(localStorage, JWT_KEY, REJECTED)
        localStorage.setItem(JWT_KEY, newJwt)
        expect(localStorage.getItem(JWT_KEY)).toBe(newJwt)
      } finally {
        clearWritePermit(JWT_KEY, permit)
      }
    })
  })
})

describe('old tip entries at a real sign-in', () => {
  const OLD = [
    'quilltip:tip-basket:v2:userX',
    'quilltip:tip-pending:v2:userY:article:a',
    'quilltip:pendingTipIntent',
  ]
  const PRESENT = 'quilltip-balance-tips'
  const seed = () => {
    for (const key of OLD) rawSetItem.call(localStorage, key, '{}')
    rawSetItem.call(sessionStorage, 'quilltip:pendingTipIntent', '{}')
    rawSetItem.call(localStorage, PRESENT, '[{"requestId":"r1"}]')
  }
  const expectOnlyOldGone = () => {
    for (const key of OLD) expect(localStorage.getItem(key), key).toBeNull()
    expect(sessionStorage.getItem('quilltip:pendingTipIntent')).toBeNull()
    expect(localStorage.getItem(PRESENT)).toBe('[{"requestId":"r1"}]')
  }

  it('go when a password sign-in is answered with its tokens', async () => {
    seed()
    const tab = await makeTab()
    nextAction.push(async () => ({
      tokens: { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' },
    }))
    await expect(
      tab.move.enter(tab.gate, tab.signIn, 'password', { flow: 'signIn' })
    ).resolves.toMatchObject({ signingIn: true, signedInAccount: 'userA' })
    expect(localStorage.getItem(JWT_KEY)).toBe(jwt('userA|sA1'))
    expectOnlyOldGone()
  })

  it('go when a browser comes back from a provider with its tokens', async () => {
    seed()
    const tab = await makeTab()
    const tokens = { token: jwt('userA|sA1'), refreshToken: 'rA1|sA1' }
    await expect(
      tab.move.settleRedirectSignIn(tab.gate, { tokens })
    ).resolves.toMatchObject({ tokens })
    expectOnlyOldGone()
  })
})
