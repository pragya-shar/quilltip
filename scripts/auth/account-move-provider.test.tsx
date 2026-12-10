// @vitest-environment happy-dom
// The app's auth provider reloads the page for a move to another account
// with no sign-out between, in this tab or from another
// (components/providers/AuthSessionProvider.tsx): never for a refresh, a
// new session of the same account, a sign-in or a sign-out.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ token: null as string | null }))
const reloads = vi.hoisted(() => [] as string[])

vi.mock('@convex-dev/auth/react', () => ({ useAuthToken: () => auth.token }))
vi.mock('convex/react', () => ({
  useConvexAuth: () => ({
    isLoading: false,
    isAuthenticated: auth.token !== null,
  }),
}))
vi.mock('next/navigation', () => ({ usePathname: () => '/' }))
vi.mock('@/lib/auth/accountMove', async (original) => ({
  ...(await original<typeof import('@/lib/auth/accountMove')>()),
  reloadOnce: (move: string) => {
    reloads.push(move)
    return true
  },
}))

const { AuthSessionProvider } =
  await import('@/components/providers/AuthSessionProvider')

const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

let root: Root
let host: HTMLElement

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  reloads.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** Renders the provider with each token in turn, one commit each. */
function run(tokens: (string | null)[]) {
  for (const next of tokens) {
    auth.token = next
    act(() => root.render(createElement(AuthSessionProvider, null, 'page')))
  }
}

describe('the session token changes under a live page', () => {
  it('to another account with no sign-out between: one reload', () => {
    run([token('x|s1'), token('y|s2'), token('y|s2')])
    expect(reloads).toEqual(['x>y'])
  })

  it('a refresh, or a new session of the same account: no reload', () => {
    run([token('x|s1'), token('x|s1'), token('x|s2'), token('x|s3')])
    expect(reloads).toEqual([])
  })

  it('a sign-out, then another account: no reload', () => {
    run([token('x|s1'), null, token('y|s2')])
    expect(reloads).toEqual([])
  })

  it('a first sign-in, and a sign-out: no reload', () => {
    run([null, token('x|s1'), null])
    expect(reloads).toEqual([])
  })
})
