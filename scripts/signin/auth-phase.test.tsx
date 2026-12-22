// @vitest-environment happy-dom
// The moment after a sign-in that the backend never answers
// (hooks/auth/useAuthPhase.ts): "confirming" ends by itself after its limit,
// also when the timer that waits for it fires early.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ isLoading: false, isAuthenticated: false }))
vi.mock('convex/react', async (real) => ({
  ...(await real<typeof import('convex/react')>()),
  useConvexAuth: () => ({ ...auth }),
}))

const { useAuthPhase } = await import('@/hooks/auth/useAuthPhase')
const { CONFIRM_MS, signInSession } = await import('@/lib/auth/session')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

function Phase() {
  return useAuthPhase()
}

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  auth.isAuthenticated = false
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  signInSession.settle()
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
/** A sign-in now, with the first long timer `early` ms before its time. */
function signIn(early: number) {
  const set = globalThis.setTimeout
  let first = true
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
    run: () => void,
    ms = 0
  ) => {
    const long = first && ms >= CONFIRM_MS
    if (long) first = false
    return set(run, long ? ms - early : ms)
  }) as typeof setTimeout)
  signInSession.markSignedIn()
  act(() => root.render(createElement(Phase)))
  expect(first).toBe(false)
}

describe('a sign-in the backend does not answer', () => {
  it.each([0, 1, 2, 250])(
    'reads signed out after the limit, with a timer %i ms early',
    async (early) => {
      signIn(early)
      expect(host.textContent).toBe('confirming')
      await pass(CONFIRM_MS - 1)
      expect(host.textContent).toBe('confirming')
      await pass(2)
      expect(host.textContent).toBe('signed-out')
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('answered after an early timer: signed in, and no timer is left', async () => {
    signIn(250)
    await pass(CONFIRM_MS - 100)
    expect(host.textContent).toBe('confirming')
    auth.isAuthenticated = true
    act(() => root.render(createElement(Phase)))
    expect(host.textContent).toBe('signed-in')
    expect(vi.getTimerCount()).toBe(0)
  })
})
