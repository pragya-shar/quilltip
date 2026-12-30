// @vitest-environment happy-dom
/**
 * Whether the page's client reads as its session token says
 * (lib/auth/tokenConfirmed.ts), as AuthSessionProvider gives it: kept
 * reads keep nothing while it is false (lib/convex/useSteadyQuery.ts).
 */
import { Suspense, act, createElement, useContext } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  token: null as string | null,
  auth: { isLoading: false, isAuthenticated: false },
}))
vi.mock('convex/react', async (original) => ({
  ...(await original<typeof import('convex/react')>()),
  useConvexAuth: () => h.auth,
}))
vi.mock('@convex-dev/auth/react', () => ({ useAuthToken: () => h.token }))
vi.mock('next/navigation', () => ({ usePathname: () => '/write' }))

const { AuthSessionProvider } =
  await import('@/components/providers/AuthSessionProvider')
const { useTokenConfirmed } = await import('@/lib/auth/tokenConfirmed')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let seen: boolean | undefined
function Probe() {
  seen = useTokenConfirmed()
  return null
}
const draw = (inside = true) =>
  act(() =>
    root.render(
      inside
        ? createElement(AuthSessionProvider, null, createElement(Probe))
        : createElement(Probe)
    )
  )

beforeEach(() => {
  h.token = null
  h.auth = { isLoading: false, isAuthenticated: false }
  seen = undefined
  root = createRoot(document.createElement('div'))
})
afterEach(() => act(() => root.unmount()))

describe('the client reads as the token says', () => {
  it('signed out: yes', () => {
    draw()
    expect(seen).toBe(true)
  })

  it('a sign-in on the page, before the backend confirms it: no', () => {
    h.token = 'a session token'
    draw()
    expect(seen).toBe(false)
  })

  it('a page load whose stored token waits for its first answer: no', () => {
    h.token = 'a session token'
    h.auth = { isLoading: true, isAuthenticated: false }
    draw()
    expect(seen).toBe(false)
  })

  it('the backend confirmed the session: yes', () => {
    h.token = 'a session token'
    h.auth = { isLoading: false, isAuthenticated: true }
    draw()
    expect(seen).toBe(true)
  })

  it('outside the provider (a test page): yes', () => {
    h.token = 'a session token'
    draw(false)
    expect(seen).toBe(true)
  })
})

it.each([7200000, 300000, -300000])(
  'a fresh token uses server lifetime despite clock skew %i and sleep',
  async (skew) => {
    const { checked } = await import('@/lib/auth/accountMove')
    const clock = await import('@/lib/auth/sessionClock')
    const monitor = vi.spyOn(clock, 'monitorToken')
    const gate = {
      url: 'https://clock.convex.cloud',
      keepsToken: false,
      retired: false,
      setAuth: vi.fn(),
      close: vi.fn(),
    }
    const fetchToken = (forceRefreshToken: boolean) =>
      checked(gate, [async () => h.token, vi.fn()], { forceRefreshToken })
    const { shellRuntime } = await import('@/lib/payments/runtime')
    const { paymentsStore } = await import('@/lib/payments/store')
    const pair = 'reader|clock' + skew
    const start = 1700000000000
    const token = (iat: number) =>
      'fixture.' +
      btoa(JSON.stringify({ sub: pair, iat, exp: iat + 3600 })) +
      '.fixture'
    const states: string[] = []
    function Balance() {
      states.push(shellRuntime.useBalance().status)
      return createElement(Probe)
    }
    const paint = () =>
      act(() =>
        root.render(
          createElement(AuthSessionProvider, null, createElement(Balance))
        )
      )
    vi.useFakeTimers()
    try {
      vi.setSystemTime(start + skew)
      h.token = token(start / 1000)
      h.auth = { isAuthenticated: true, isLoading: false }
      paymentsStore.set({
        auth: 'signed-in',
        session: pair,
        owner: pair,
        balance: { status: 'ready' } as never,
      })
      // No estimate from a restored token alone.
      expect(await fetchToken(false)).toBe(h.token)
      expect(monitor).not.toHaveBeenCalled()
      paint()
      expect(seen).toBe(true)
      h.token = token(start / 1000 + 1)
      expect(await fetchToken(true)).toBe(h.token)
      expect(monitor).toHaveBeenCalledWith(h.token)
      paint()
      expect(states.at(-1)).toBe('ready')
      act(() => vi.advanceTimersByTime(3600000 + 9000))
      expect(seen).toBe(true)
      vi.setSystemTime(start + skew + 3650000)
      act(() => {
        window.dispatchEvent(new Event('pageshow'))
      })
      expect(seen).toBe(false)
      expect(states.at(-1)).toBe('loading')
      h.token = token(start / 1000 + 3650)
      expect(await fetchToken(true)).toBe(h.token)
      expect(monitor).toHaveBeenCalledWith(h.token)
      paint()
      expect(states.at(-1)).toBe('ready')
      h.auth = { isLoading: false, isAuthenticated: false }
      h.token = null
      paint()
      expect(states.at(-1)).toBe('signed-out')
    } finally {
      gate.retired = true
      clock.stopMonitoring()
      monitor.mockRestore()
      paymentsStore.setAuth('signed-out')
      vi.useRealTimers()
    }
  }
)

it('offers a retry after session end and asks again on focus and online', async () => {
  const { sessionEnds } = await import('@/lib/auth/sessionEnd')
  const refresh = vi.spyOn(sessionEnds, 'retry').mockImplementation(() => {})
  const pair = 'reader|offline'
  const host = document.createElement('div')
  const localRoot = createRoot(host)
  try {
    h.auth = { isAuthenticated: true, isLoading: false }
    h.token = 'fixture.' + btoa(JSON.stringify({ sub: pair })) + '.fixture'
    sessionEnds.report(pair)
    await act(async () => {
      localRoot.render(
        createElement(AuthSessionProvider, null, createElement(Probe))
      )
    })
    const button = host.querySelector('button')
    expect(button?.textContent).toContain('Check sign-in')
    await vi.waitFor(() => {
      refresh.mockClear()
      window.dispatchEvent(new Event('online'))
      expect(refresh).toHaveBeenCalledWith(pair)
    })
    refresh.mockClear()
    window.dispatchEvent(new Event('focus'))
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })
    document.dispatchEvent(new Event('visibilitychange'))
    button!.click()
    expect(refresh).toHaveBeenCalledTimes(3)
  } finally {
    act(() => localRoot.unmount())
    refresh.mockRestore()
  }
})

it('returning past JWT expiry pushes the fresh token through gate.setAuth and opens private views only after the server accepts it', async () => {
  const { checked } = await import('@/lib/auth/accountMove')
  const clock = await import('@/lib/auth/sessionClock')
  const { SIGNED_IN_MARKER } = await import('@/shell/signOut/state')
  const pair = 'reader|return-live'
  const start = 1700000000000
  const jwt = (iat: number) =>
    'fixture.' +
    btoa(JSON.stringify({ sub: pair, iat, exp: iat + 3600 })) +
    '.fixture'
  const url = 'https://return-live.convex.cloud'
  const storageKey = `__convexAuthJWT_${url.replace(/[^a-zA-Z0-9]/g, '')}`
  const initial = jwt(start / 1000)
  const renewed = jwt(start / 1000 + 3650)
  let refreshCalls = 0
  let onServerAnswer: ((accepted: boolean) => void) | undefined
  const gate = {
    url,
    keepsToken: true,
    retired: false,
    setAuth: vi.fn((_fetch, onChange) => {
      onServerAnswer = onChange
    }),
    close: vi.fn(),
  }
  const fetcher = async ({
    forceRefreshToken,
  }: {
    forceRefreshToken: boolean
  }) => {
    if (!forceRefreshToken) return initial
    refreshCalls += 1
    h.token = renewed
    window.localStorage.setItem(storageKey, renewed)
    return renewed
  }
  const providerOnChange = vi.fn()
  vi.useFakeTimers()
  try {
    vi.setSystemTime(start)
    h.token = initial
    h.auth = { isAuthenticated: true, isLoading: false }
    window.localStorage.setItem(storageKey, initial)
    window.localStorage.setItem(SIGNED_IN_MARKER, '1')
    expect(
      await checked(gate, [fetcher, providerOnChange], {
        forceRefreshToken: false,
      })
    ).toBe(initial)
    draw()
    expect(seen).toBe(true)

    // Sleep past exp + 10 s and wake up: overdue triggers refresh and calls gate.setAuth.
    vi.setSystemTime(start + 3650_000)
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'))
      await Promise.resolve()
      await Promise.resolve()
    })
    vi.useRealTimers()
    await vi.waitFor(() => {
      expect(refreshCalls).toBe(1)
      expect(gate.setAuth).toHaveBeenCalledTimes(1)
    })
    // Private views MUST stay closed until the server confirms the new token.
    draw()
    expect(seen).toBe(false)
    expect(window.localStorage.getItem(SIGNED_IN_MARKER)).toBe('1')

    // Once the server accepts the token over the open connection, private views open.
    act(() => onServerAnswer?.(true))
    draw()
    expect(providerOnChange).toHaveBeenCalledWith(true)
    expect(seen).toBe(true)
  } finally {
    gate.retired = true
    clock.stopMonitoring()
    window.localStorage.removeItem(storageKey)
    window.localStorage.removeItem(SIGNED_IN_MARKER)
    vi.useRealTimers()
  }
})

it('offline wake keeps the signed-in marker intact and retries automatically on online without Retry mounted', async () => {
  const { checked } = await import('@/lib/auth/accountMove')
  const clock = await import('@/lib/auth/sessionClock')
  const { sessionEnds } = await import('@/lib/auth/sessionEnd')
  const { retirementPending } = await import('@/shell/signOut/retirement')
  const { SIGNED_IN_MARKER } = await import('@/shell/signOut/state')
  const pair = 'reader|return-offline'
  const start = 1700000000000
  const jwt = (iat: number) =>
    'fixture.' +
    btoa(JSON.stringify({ sub: pair, iat, exp: iat + 3600 })) +
    '.fixture'
  const url = 'https://return-offline.convex.cloud'
  const storageKey = `__convexAuthJWT_${url.replace(/[^a-zA-Z0-9]/g, '')}`
  const initial = jwt(start / 1000)
  const renewed = jwt(start / 1000 + 3700)
  let offline = true
  let refreshCalls = 0
  let onServerAnswer: ((accepted: boolean) => void) | undefined
  const gate = {
    url,
    keepsToken: true,
    retired: false,
    setAuth: vi.fn((_fetch, onChange) => {
      onServerAnswer = onChange
    }),
    close: vi.fn(),
  }
  const fetcher = async ({
    forceRefreshToken,
  }: {
    forceRefreshToken: boolean
  }) => {
    if (!forceRefreshToken) return initial
    refreshCalls += 1
    // Even mid-flight before the server answers, the marker must NOT flip to 'retired'.
    expect(window.localStorage.getItem(SIGNED_IN_MARKER)).toBe('1')
    if (offline) throw new TypeError('Failed to fetch')
    h.token = renewed
    window.localStorage.setItem(storageKey, renewed)
    return renewed
  }
  vi.useFakeTimers()
  try {
    vi.setSystemTime(start)
    h.token = initial
    h.auth = { isAuthenticated: false, isLoading: false }
    window.localStorage.setItem(storageKey, initial)
    window.localStorage.setItem(SIGNED_IN_MARKER, '1')
    expect(
      await checked(gate, [fetcher, vi.fn()], { forceRefreshToken: false })
    ).toBe(initial)

    // Wake past exp + 10 s while offline (with NO <Retry> mounted!).
    vi.setSystemTime(start + 3650_000)
    window.dispatchEvent(new Event('pageshow'))
    vi.useRealTimers()
    await vi.waitFor(() => {
      expect(refreshCalls).toBe(1)
    })
    await new Promise((r) => setTimeout(r, 20))

    // Network failure did NOT mark the session retired.
    expect(sessionEnds.checking(pair, initial)).toBe(true)
    expect(retirementPending(window.localStorage)).toBe(false)
    expect(window.localStorage.getItem(SIGNED_IN_MARKER)).toBe('1')
    expect(gate.setAuth).not.toHaveBeenCalled()

    // Coming back online without <Retry> mounted retries automatically!
    offline = false
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => {
      expect(refreshCalls).toBe(2)
      expect(gate.setAuth).toHaveBeenCalledTimes(1)
    })
    expect(sessionEnds.checking(pair, renewed)).toBe(true)
    onServerAnswer?.(true)
    expect(sessionEnds.checking(pair, renewed)).toBe(false)
    expect(window.localStorage.getItem(SIGNED_IN_MARKER)).toBe('1')
  } finally {
    gate.retired = true
    clock.stopMonitoring()
    window.localStorage.removeItem(storageKey)
    window.localStorage.removeItem(SIGNED_IN_MARKER)
    vi.useRealTimers()
  }
})

it('server-retired wake keeps the retired marker when storage is cleared by the server', async () => {
  const { checked } = await import('@/lib/auth/accountMove')
  const clock = await import('@/lib/auth/sessionClock')
  const { retirementPending } = await import('@/shell/signOut/retirement')
  const { SIGNED_IN_MARKER } = await import('@/shell/signOut/state')
  const pair = 'retiredUser|return-ended'
  const start = 1700000000000
  const jwt = (iat: number) =>
    'fixture.' +
    btoa(JSON.stringify({ sub: pair, iat, exp: iat + 3600 })) +
    '.fixture'
  const url = 'https://return-ended.convex.cloud'
  const storageKey = `__convexAuthJWT_${url.replace(/[^a-zA-Z0-9]/g, '')}`
  const initial = jwt(start / 1000)
  let refreshCalls = 0
  class FakeGate {
    url = url
    keepsToken = true
    retired = false
    sync = { close: vi.fn(async () => undefined) }
    setAuth = vi.fn()
    close = vi.fn(async () => undefined)
    swap = vi.fn()
  }
  const gate = new FakeGate()
  const fetcher = async ({
    forceRefreshToken,
  }: {
    forceRefreshToken: boolean
  }) => {
    if (!forceRefreshToken) return initial
    refreshCalls += 1
    // Server says session is over: Convex Auth removes the stored token and returns null.
    window.localStorage.removeItem(storageKey)
    return null
  }
  vi.useFakeTimers()
  try {
    vi.setSystemTime(start)
    h.token = initial
    h.auth = { isAuthenticated: true, isLoading: false }
    window.localStorage.setItem(storageKey, initial)
    window.localStorage.setItem(SIGNED_IN_MARKER, '1')
    expect(
      await checked(gate, [fetcher, vi.fn()], { forceRefreshToken: false })
    ).toBe(initial)

    vi.setSystemTime(start + 3650_000)
    window.dispatchEvent(new Event('pageshow'))
    vi.useRealTimers()
    await vi.waitFor(() => {
      expect(refreshCalls).toBe(1)
      expect(gate.retired).toBe(true)
    })
    expect(retirementPending(window.localStorage)).toBe(true)
    expect(window.localStorage.getItem(SIGNED_IN_MARKER)).toBe('retired')
    expect(gate.setAuth).not.toHaveBeenCalled()
  } finally {
    gate.retired = true
    clock.stopMonitoring()
    window.localStorage.removeItem(storageKey)
    window.localStorage.removeItem(SIGNED_IN_MARKER)
    vi.useRealTimers()
  }
})

it('online arriving mid-flight during a failing offline refresh queues one follow-up retry and restarts a stopped socket', async () => {
  const { checked } = await import('@/lib/auth/accountMove')
  const clock = await import('@/lib/auth/sessionClock')
  const { sessionEnds } = await import('@/lib/auth/sessionEnd')
  const { SIGNED_IN_MARKER } = await import('@/shell/signOut/state')
  const pair = 'reader|return-midflight'
  const start = 1700000000000
  const jwt = (iat: number) =>
    'fixture.' +
    btoa(JSON.stringify({ sub: pair, iat, exp: iat + 3600 })) +
    '.fixture'
  const url = 'https://return-midflight.convex.cloud'
  const storageKey = `__convexAuthJWT_${url.replace(/[^a-zA-Z0-9]/g, '')}`
  const initial = jwt(start / 1000)
  const renewed = jwt(start / 1000 + 3700)
  let refreshCalls = 0
  let rejectFirst!: (error: Error) => void
  const tryRestart = vi.fn()
  let onServerAnswer: ((accepted: boolean) => void) | undefined
  const gate = {
    url,
    keepsToken: true,
    retired: false,
    sync: { webSocketManager: { tryRestart } },
    setAuth: vi.fn((fetchToken, onChange) => {
      onServerAnswer = onChange
      // Mimic Convex AuthenticationManager.setConfig calling checked(..., { forceRefreshToken: false })
      void checked(gate, [fetchToken, onChange], { forceRefreshToken: false })
    }),
    close: vi.fn(),
  }
  const fetcher = async ({
    forceRefreshToken,
  }: {
    forceRefreshToken: boolean
  }) => {
    if (!forceRefreshToken) return h.token
    refreshCalls += 1
    if (refreshCalls === 1) {
      return await new Promise<string>((_resolve, reject) => {
        rejectFirst = reject
      })
    }
    h.token = renewed
    window.localStorage.setItem(storageKey, renewed)
    return renewed
  }
  vi.useFakeTimers()
  try {
    vi.setSystemTime(start)
    h.token = initial
    h.auth = { isAuthenticated: false, isLoading: false }
    window.localStorage.setItem(storageKey, initial)
    window.localStorage.setItem(SIGNED_IN_MARKER, '1')
    expect(
      await checked(gate, [fetcher, vi.fn()], { forceRefreshToken: false })
    ).toBe(initial)

    // Wake past exp + 10 s while first offline refresh is still pending.
    vi.setSystemTime(start + 3650_000)
    window.dispatchEvent(new Event('pageshow'))
    vi.useRealTimers()
    await vi.waitFor(() => {
      expect(refreshCalls).toBe(1)
    })

    // Network returns while the first offline attempt is still sleeping/in-flight.
    window.dispatchEvent(new Event('online'))
    // Now the stale offline attempt rejects: the queued retry must run at once.
    rejectFirst(new TypeError('Failed to fetch'))
    await vi.waitFor(() => {
      expect(refreshCalls).toBe(2)
      expect(gate.setAuth).toHaveBeenCalledTimes(1)
      expect(tryRestart).toHaveBeenCalledTimes(1)
    })
    expect(sessionEnds.checking(pair, renewed)).toBe(true)
    onServerAnswer?.(true)
    expect(sessionEnds.checking(pair, renewed)).toBe(false)
    expect(window.localStorage.getItem(SIGNED_IN_MARKER)).toBe('1')
  } finally {
    gate.retired = true
    clock.stopMonitoring()
    window.localStorage.removeItem(storageKey)
    window.localStorage.removeItem(SIGNED_IN_MARKER)
    vi.useRealTimers()
  }
})

it('installed ConvexReactClient exposes sync.webSocketManager.tryRestart', async () => {
  const { ConvexReactClient } = await import('convex/react')
  const client = new ConvexReactClient(
    'https://try-restart-guard.convex.cloud',
    { unsavedChangesWarning: false }
  )
  try {
    const sync = (
      client as unknown as {
        sync?: { webSocketManager?: { tryRestart?: unknown } }
      }
    ).sync
    expect(typeof sync?.webSocketManager?.tryRestart).toBe('function')
  } finally {
    await client.close()
  }
})

it('AuthSessionProvider marks client.serverSignedOut true only on committed signed-out views and resets on pending confirmation, client swap, and unmount', async () => {
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  const client1 = new GatedConvexClient(
    'https://server-signed-out-1.convex.cloud'
  )
  const client2 = new GatedConvexClient(
    'https://server-signed-out-2.convex.cloud'
  )
  const host = document.createElement('div')
  const localRoot = createRoot(host)
  const renderWith = async (active: typeof client1) => {
    await act(async () => {
      localRoot.render(
        createElement(AuthSessionProvider, {
          client: active,
          children: createElement(Probe),
        })
      )
    })
  }
  try {
    // 1. Still checking on initial load with a stored token: not signed out yet.
    const rejected = 'x.' + btoa(JSON.stringify({ sub: 'uR|sR' })) + '.y'
    h.token = rejected
    h.auth = { isLoading: true, isAuthenticated: false }
    await renderWith(client1)
    expect(client1.serverSignedOut).toBe(false)

    // 2. Server rejects that token (loading -> signed-out): now serverSignedOut is true.
    h.auth = { isLoading: false, isAuthenticated: false }
    await renderWith(client1)
    expect(client1.serverSignedOut).toBe(true)

    // 3. Another tab stores a different token not yet answered: awaitingConfirmation -> false.
    const live = 'x.' + btoa(JSON.stringify({ sub: 'uB|sB' })) + '.y'
    h.token = live
    await renderWith(client1)
    expect(client1.serverSignedOut).toBe(false)

    // 4. Signed in: false.
    h.auth = { isLoading: false, isAuthenticated: true }
    await renderWith(client1)
    expect(client1.serverSignedOut).toBe(false)

    // 5. Clean signed out with no token: true.
    h.token = null
    h.auth = { isLoading: false, isAuthenticated: false }
    await renderWith(client1)
    expect(client1.serverSignedOut).toBe(true)

    // 6. Client swap resets previous client to false and updates the new client.
    await renderWith(client2)
    expect(client1.serverSignedOut).toBe(false)
    expect(client2.serverSignedOut).toBe(true)

    // 7. Unmount resets the active client to false.
    await act(async () => localRoot.unmount())
    expect(client2.serverSignedOut).toBe(false)
  } finally {
    await act(async () => localRoot.unmount())
    await client1.close()
    await client2.close()
  }
})

it('AuthSessionProvider leaves client.serverSignedOut unset when a signed-out render suspends and never commits', async () => {
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  const client = new GatedConvexClient('https://abandoned-render.convex.cloud')
  const never = new Promise<never>(() => {})
  function SuspendForever(): never {
    throw never
  }
  const host = document.createElement('div')
  const localRoot = createRoot(host)
  try {
    h.token = null
    h.auth = { isLoading: false, isAuthenticated: false }
    await act(async () => {
      localRoot.render(
        createElement(Suspense, {
          fallback: null,
          children: createElement(AuthSessionProvider, {
            client,
            children: createElement(SuspendForever),
          }),
        })
      )
    })
    expect(Boolean(client.serverSignedOut)).toBe(false)
  } finally {
    await act(async () => localRoot.unmount())
    await client.close()
  }
})

it('AuthSessionProvider keeps client.serverSignedOut false even after a silent 16 s confirmation timeout', async () => {
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  const { AuthSessionContext } = await import('@/lib/auth/privateView')
  const client = new GatedConvexClient('https://silent-timeout.convex.cloud')
  let awaiting: boolean | undefined
  function WatchAwaiting() {
    awaiting = useContext(AuthSessionContext)?.awaitingConfirmation
    return null
  }
  const host = document.createElement('div')
  const localRoot = createRoot(host)
  vi.useFakeTimers()
  try {
    h.token = 'x.' + btoa(JSON.stringify({ sub: 'uSilent|sSilent' })) + '.y'
    h.auth = { isLoading: false, isAuthenticated: false }
    await act(async () => {
      localRoot.render(
        createElement(AuthSessionProvider, {
          client,
          children: createElement(WatchAwaiting),
        })
      )
    })
    expect(awaiting).toBe(true)
    expect(client.serverSignedOut).toBe(false)

    // After 16 s of silence, awaitingConfirmation times out to false, but
    // serverSignedOut must stay false because the server never answered.
    await act(async () => {
      vi.advanceTimersByTime(16_000)
    })
    expect(awaiting).toBe(false)
    expect(client.serverSignedOut).toBe(false)
  } finally {
    await act(async () => localRoot.unmount())
    await client.close()
    vi.useRealTimers()
  }
})
