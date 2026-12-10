// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

/**
 * The live services' bridge hands the grant the session's token only while
 * a bridge is mounted, and only the current one: signed out, or with no
 * bridge, the getter answers null and the grant goes through the page's
 * client.
 */

const auth = vi.hoisted(() => ({ token: 'session-a' as string | null }))
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signIn: async () => undefined }),
  useAuthToken: () => auth.token,
}))
vi.mock('convex/react', () => ({
  useConvex: () => ({ url: 'https://x' }),
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: false }),
}))
vi.mock('@/components/newcomer/live/services', () => ({
  joinLiveServices: () => {},
}))
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

describe('the bridge token', () => {
  it('is the session token while mounted, null once signed out, and null with no bridge mounted', async () => {
    const { default: LiveBridge, bridgeToken } =
      await import('@/components/newcomer/live/LiveBridge')
    const el = document.createElement('div')
    const root = createRoot(el)
    await act(async () => root.render(h(LiveBridge)))
    const mounted = bridgeToken()
    auth.token = null
    await act(async () => root.render(h(LiveBridge)))
    const signedOut = bridgeToken()
    auth.token = 'session-b'
    await act(async () => root.render(h(LiveBridge)))
    const nextReader = bridgeToken()
    await act(async () => root.unmount())
    expect({
      mounted,
      signedOut,
      nextReader,
      unmounted: bridgeToken(),
    }).toEqual({
      mounted: 'session-a',
      signedOut: null,
      nextReader: 'session-b',
      unmounted: null,
    })
  })
})
