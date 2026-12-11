// @vitest-environment happy-dom
// The sign-out a sign-in runs first (hooks/auth/useSignInAfterSignOut.ts),
// with the shell's real sign-out (shell/signOut/session.ts) and its real
// cleanup lists (shell/signOut/index.ts): the earlier account's state is
// cleared even when only its stored session says it was here, the sign-in
// waits while the client is still loading, and a first tip's own sign-in
// keeps that tip's record. Only the first tip's clearing itself is recorded
// here (shell/signOut/newcomerClear.ts).
import {
  act,
  createContext,
  createElement,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  token: null as string | null,
  steps: [] as string[],
  /** What the client reports once the sign-out erased the token. */
  after: { isLoading: false, isAuthenticated: false },
  listeners: new Set<() => void>(),
}))

const KEY = '__convexAuthJWT_local'
const TIP_ACCEPTED_KEY = 'quilltip:tip-accepted-here'
const TIP_ACCEPTED_ATTR = 'data-tip-accepted-here'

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
    state.steps.push(`sign in ${provider}`)
    return { signingIn: true }
  },
  signOut: async () => {
    state.steps.push('sign out')
    localStorage.removeItem(KEY)
    setToken(null)
  },
}
const Client = createContext({ isLoading: false, isAuthenticated: true })
vi.mock('convex/react', () => ({ useConvexAuth: () => useContext(Client) }))
vi.mock('@/shell/signOut/newcomerClear', () => ({
  clearNewcomer: async () => {
    state.steps.push('first tip cleared')
  },
}))

const { useSignInAfterSignOut } =
  await import('@/hooks/auth/useSignInAfterSignOut')

let client = { isLoading: false, isAuthenticated: true }
function Provider({ children }: { children: ReactNode }) {
  const token = useToken()
  const value =
    token === null ? client : { isLoading: false, isAuthenticated: true }
  return createElement(Client.Provider, { value }, children)
}

let signIn: ReturnType<typeof useSignInAfterSignOut>
let keepFirstTip = false
function Screen() {
  signIn = useSignInAfterSignOut({ keepFirstTip })
  return null
}

let root: Root
let host: HTMLElement

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(state, { token: null, steps: [] })
  client = { isLoading: false, isAuthenticated: false }
  keepFirstTip = false
  localStorage.clear()
  document.documentElement.removeAttribute(TIP_ACCEPTED_ATTR)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

/** A browser where X signed in, as storage holds it: the session token and
 * the mark of a tip X accepted, and no signed-in marker. */
function mount() {
  localStorage.setItem(KEY, 'x')
  localStorage.setItem(TIP_ACCEPTED_KEY, '1')
  document.documentElement.setAttribute(TIP_ACCEPTED_ATTR, '')
  state.token = 'x'
  act(() => root.render(createElement(Provider, null, createElement(Screen))))
}

type Box = { outcome: { value: unknown } | null }
function start(): Box {
  const box: Box = { outcome: null }
  act(() => {
    void signIn('passkey', {}).then(
      (value) => (box.outcome = { value }),
      (value) => (box.outcome = { value })
    )
  })
  return box
}
/** Lets the page run until the sign-in ends or `ms` pass: the real
 * cleanups load their modules first. */
async function run(box: Box, ms = 15_000) {
  const end = Date.now() + ms
  while (box.outcome === null && Date.now() < end)
    await act(() => new Promise((done) => setTimeout(done, 5)))
  return box.outcome
}

describe('the earlier account’s state, on a sign-in after sign-out', () => {
  it('is cleared with only its stored session here (no signed-in marker)', async () => {
    mount()
    expect(await run(start())).toEqual({ value: { signingIn: true } })
    expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBeNull()
    expect(document.documentElement.hasAttribute(TIP_ACCEPTED_ATTR)).toBe(false)
    expect(state.steps).toEqual([
      'sign out',
      'first tip cleared',
      'sign in passkey',
    ])
  })

  it('for a first tip’s own sign-in: cleared, except that tip’s record and flow', async () => {
    keepFirstTip = true
    mount()
    expect(await run(start())).toEqual({ value: { signingIn: true } })
    expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBeNull()
    expect(state.steps).toEqual(['sign out', 'sign in passkey'])
  })
})

describe('the client still loading after the sign-out', () => {
  it('is not signed out: no sign-in until it has answered', async () => {
    client = { isLoading: true, isAuthenticated: false }
    mount()
    const box = start()
    await run(box, 300)
    expect(box.outcome).toBeNull()
    expect(state.steps).not.toContain('sign in passkey')
    client = { isLoading: false, isAuthenticated: false }
    act(() => root.render(createElement(Provider, null, createElement(Screen))))
    expect(await run(box)).toEqual({ value: { signingIn: true } })
    expect(state.steps.at(-1)).toBe('sign in passkey')
  })
})
