// @vitest-environment happy-dom
// The sign-in every screen uses (hooks/auth/useSignInAfterSignOut.ts): with
// a session held, the app's sign-out runs first and the sign-in starts only
// after the page's Convex client has dropped the session, so the sign-in
// never goes out on the earlier account's connection. The provider here
// stands in for Convex's: it drops the session in an effect cleanup, as
// ConvexProviderWithAuth does (`clearAuth`).
import {
  act,
  createContext,
  createElement,
  useContext,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  token: null as string | null,
  /** The session the page's Convex client sends with each call. */
  client: null as string | null,
  steps: [] as string[],
  /** What the server's sign-out does to the token: erase it, or not. */
  erases: true,
  outcome: 'confirmed' as 'confirmed' | 'this-device' | 'unverified',
  listeners: new Set<() => void>(),
}))

const setToken = (next: string | null) => {
  state.token = next
  for (const listener of state.listeners) listener()
}
const useToken = () =>
  useSyncExternalStore(
    (listener) => {
      state.listeners.add(listener)
      return () => state.listeners.delete(listener)
    },
    () => state.token
  )

vi.mock('@convex-dev/auth/react', () => ({
  useAuthToken: () => useToken(),
  useAuthActions: () => actions,
}))
const actions = {
  signIn: async (provider: string) => {
    state.steps.push(`sign in ${provider} on ${state.client ?? 'no session'}`)
    setToken('y')
    return { signingIn: true }
  },
  signOut: async () => {
    state.steps.push(`sign out ${state.client ?? 'no session'}`)
    if (!state.erases) return
    localStorage.clear()
    setToken(null)
  },
}
const Signed = createContext({ isLoading: false, isAuthenticated: false })
vi.mock('convex/react', () => ({ useConvexAuth: () => useContext(Signed) }))
vi.mock('@/shell/signOut/session', () => ({
  markSignedIn: () => {},
  signOutHere: async (signOut: () => Promise<void>) => {
    await signOut()
    return state.outcome
  },
}))

const { useSignInAfterSignOut, CLIENT_SIGN_OUT_LIMIT_MS } =
  await import('@/hooks/auth/useSignInAfterSignOut')
const { SignOutUnfinished } = await import('@/lib/auth/signOutFirst')

/** Convex's provider, as far as sessions go: the client takes the token
 * in an effect and drops it in that effect's cleanup. */
function Provider({ children }: { children: ReactNode }) {
  const token = useToken()
  useEffect(() => {
    if (token === null) return
    state.client = token
    return () => {
      state.client = null
      state.steps.push('client dropped the session')
    }
  }, [token])
  return createElement(
    Signed.Provider,
    { value: { isLoading: false, isAuthenticated: token !== null } },
    children
  )
}

let signIn: ReturnType<typeof useSignInAfterSignOut>
function Screen() {
  signIn = useSignInAfterSignOut()
  return null
}

let root: Root
let host: HTMLElement

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(state, {
    token: null,
    client: null,
    steps: [],
    erases: true,
    outcome: 'confirmed',
  })
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

function mount(token: string | null) {
  state.token = token
  act(() => root.render(createElement(Provider, null, createElement(Screen))))
}

type Box = { outcome: { value: unknown } | null }

/** Starts a sign-in; its outcome lands in the box. */
function start(): Box {
  const box: Box = { outcome: null }
  act(() => {
    void signIn('password', {}).then(
      (value) => (box.outcome = { value }),
      (value) => (box.outcome = { value })
    )
  })
  return box
}

/**
 * Lets the page run, a turn at a time, until the sign-in ends: React's
 * test `act` holds renders and effects until its callback returns, so each
 * turn is its own `act`, as the browser's scheduler would run them.
 */
async function run(box: Box, step: () => Promise<unknown>, turns = 50) {
  for (let turn = 0; turn < turns && box.outcome === null; turn++)
    await act(step)
  return box.outcome
}
const realTurn = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('signing in as Y while X is held', () => {
  it('signs X out, then signs in on no session', async () => {
    mount('x')
    expect(state.client).toBe('x')
    expect(await run(start(), realTurn)).toEqual({
      value: { signingIn: true },
    })
    expect(state.steps).toEqual([
      'sign out x',
      'client dropped the session',
      'sign in password on no session',
    ])
    expect(state.client).toBe('y')
  })

  it('a sign-out that ended on this device only: no sign-in', async () => {
    mount('x')
    state.outcome = 'this-device'
    const ended = await run(start(), realTurn)
    expect(ended?.value).toBeInstanceOf(SignOutUnfinished)
    expect(state.steps.filter((step) => step.startsWith('sign in'))).toEqual([])
  })

  it('a client that never drops the session: no sign-in, at the limit', async () => {
    vi.useFakeTimers()
    mount('x')
    state.erases = false
    const box = start()
    const tick = () => vi.advanceTimersByTimeAsync(100)
    // Short of the limit: still waiting, nothing signed in.
    await run(box, tick, CLIENT_SIGN_OUT_LIMIT_MS / 100 - 1)
    expect(box.outcome).toBeNull()
    expect(state.steps).toEqual(['sign out x'])
    // Past it: stopped.
    await run(box, tick, 2)
    expect(box.outcome?.value).toBeInstanceOf(SignOutUnfinished)
    expect(state.client).toBe('x')
    expect(state.steps).toEqual(['sign out x'])
  })
})

describe('a session token in storage that this page never took', () => {
  it('is signed out too, before the sign-in', async () => {
    localStorage.setItem('__convexAuthJWT_local', 'x')
    mount(null)
    expect(await run(start(), realTurn)).toEqual({
      value: { signingIn: true },
    })
    expect(state.steps).toEqual([
      'sign out no session',
      'sign in password on no session',
    ])
  })
})

describe('signing in with no session held', () => {
  it('signs in at once, with no sign-out', async () => {
    mount(null)
    expect(await run(start(), realTurn)).toEqual({
      value: { signingIn: true },
    })
    expect(state.steps).toEqual(['sign in password on no session'])
  })
})
