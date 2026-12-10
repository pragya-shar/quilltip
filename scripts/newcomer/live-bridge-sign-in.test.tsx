// @vitest-environment happy-dom
// The first tip's sign-ins (a passkey made or chosen in the first-tip
// sheet, components/newcomer/live/services.ts) go through the bridge's
// `signIn`, which is the app's sign-in that signs a held session out first
// (hooks/auth/useSignInAfterSignOut.ts), never Convex Auth's own.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({
  calls: [] as string[],
  joined: null as null | {
    signIn?: (provider: 'passkey', params: Record<string, string>) => unknown
  },
}))

vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({
    signIn: async () => seen.calls.push('Convex Auth signIn'),
  }),
  useAuthToken: () => 'x',
}))
vi.mock('convex/react', () => ({ useConvex: () => ({ url: 'https://x' }) }))
vi.mock('@/hooks/auth/useSignInAfterSignOut', () => ({
  useSignInAfterSignOut:
    () => async (provider: string, params: Record<string, string>) =>
      seen.calls.push(`signed out first, then ${provider} ${params.step}`),
}))
vi.mock('@/components/newcomer/live/services', () => ({
  joinLiveServices: (deps: typeof seen.joined) => {
    seen.joined = deps
  },
}))
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

describe('the first tip’s sign-in', () => {
  it('is the one that signs a held session out first', async () => {
    const { default: LiveBridge } =
      await import('@/components/newcomer/live/LiveBridge')
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(LiveBridge)))
    await seen.joined!.signIn!('passkey', { step: 'verify' })
    expect(seen.calls).toEqual(['signed out first, then passkey verify'])
    act(() => root.unmount())
  })
})
