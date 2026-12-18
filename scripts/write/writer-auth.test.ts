// @vitest-environment happy-dom
/**
 * Who is writing, as the sign-out warning (which runs outside React) learns
 * it from Write.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { currentWriter } from '../../lib/drafts/currentWriter'
import { useWriterAuth } from '../../hooks/write/useWriterAuth'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  auth: { isLoading: true, isAuthenticated: false },
  user: undefined as { _id: string } | null | undefined,
}))
vi.mock('convex/react', async () => {
  const { answeredBy, followable } = await import('./query-answers')
  return {
    useConvex: () => followable({}),
    useConvexAuth: () => h.auth,
    useQuery_experimental: answeredBy(() => h.user),
  }
})

function Probe() {
  useWriterAuth()
  return null
}

describe('the writer Write saw', () => {
  it('is set once the account answers, and cleared on sign-out', async () => {
    const root = createRoot(document.createElement('div'))
    const render = () => act(() => root.render(createElement(Probe)))
    await render()
    expect(currentWriter()).toBeNull()
    h.auth = { isLoading: false, isAuthenticated: true }
    await render()
    // Signed in, the account has not answered: not known yet.
    expect(currentWriter()).toBeNull()
    h.user = { _id: 'u1' }
    await render()
    expect(currentWriter()).toBe('u1')
    h.auth = { isLoading: false, isAuthenticated: false }
    h.user = undefined
    await render()
    expect(currentWriter()).toBeNull()
    await act(() => root.unmount())
  })
})
