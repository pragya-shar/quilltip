// @vitest-environment happy-dom
/**
 * Whether the page's client reads as its session token says
 * (lib/auth/tokenConfirmed.ts), as AuthSessionProvider gives it: kept
 * reads keep nothing while it is false (lib/convex/useSteadyQuery.ts).
 */
import { act, createElement } from 'react'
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
