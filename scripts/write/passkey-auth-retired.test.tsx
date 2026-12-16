// @vitest-environment happy-dom
/**
 * The passkey hook of the Publish sheet (hooks/auth/usePasskeyAuth.ts)
 * hands the ceremony the page's own client as its `retired` check: a page
 * whose client another account's session retired makes no passkey, and the
 * client the provider swaps in after that is read, not a copy taken before.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  client: { url: 'http://127.0.0.1:3210' } as {
    url: string
    retired?: boolean
  },
  deps: [] as { retired?: () => boolean }[],
}))
vi.mock('convex/react', () => ({
  useConvex: () => h.client,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: false }),
}))
vi.mock('convex/browser', () => ({ ConvexHttpClient: class {} }))
vi.mock('@/hooks/auth/useSignIn', () => ({ useSignIn: () => vi.fn() }))
vi.mock('@/lib/passkey/support', () => ({ passkeysSupported: () => true }))
vi.mock('@/lib/passkey/flow', () => ({
  createPasskeyFlow: (_kind: string, deps: { retired?: () => boolean }) => {
    h.deps.push(deps)
    return {
      prepare: async () => ({}),
      hasFresh: () => true,
      run: () => null,
      dispose: () => {},
    }
  },
}))

const { usePasskeyAuth } = await import('@/hooks/auth/usePasskeyAuth')

let root: Root | null = null

async function mount() {
  function Page() {
    usePasskeyAuth('register')
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(createElement(Page)))
  await vi.waitFor(() => expect(h.deps.length).toBeGreaterThan(0))
}

beforeEach(() => {
  h.client = { url: 'http://127.0.0.1:3210' }
  h.deps = []
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
})

describe('the passkey hook reads the page client for retirement', () => {
  it('a client that is not retired: the check says no', async () => {
    await mount()
    expect(h.deps[0]!.retired!()).toBe(false)
  })

  it('a retired client: the check says yes', async () => {
    h.client = { url: 'http://127.0.0.1:3210', retired: true }
    await mount()
    expect(h.deps[0]!.retired!()).toBe(true)
  })

  it('reads the client as it is at the check, not as it was at the load', async () => {
    const client = { url: 'http://127.0.0.1:3210' } as {
      url: string
      retired?: boolean
    }
    h.client = client
    await mount()
    expect(h.deps[0]!.retired!()).toBe(false)
    client.retired = true
    expect(h.deps[0]!.retired!()).toBe(true)
  })
})
