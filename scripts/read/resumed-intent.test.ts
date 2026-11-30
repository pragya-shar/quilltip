// @vitest-environment happy-dom
// A tab that learns it is signed out (another tab signed out) drops what it
// kept for a return; an intent kept while signed out from the start stays.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ isAuthenticated: false, isLoading: false }))
vi.mock('convex/react', () => ({ useConvexAuth: () => auth }))
vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))

import { useResumedIntent } from '@/hooks/read/useResumedIntent'
import {
  intentWaitsFor,
  saveIntent,
  tipIntent,
} from '@/components/read/signInIntent'

function Probe() {
  useResumedIntent('keep')
  return null
}

const kept = () =>
  saveIntent(
    tipIntent({
      path: '/tomas/ledger',
      articleId: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
      passage: { text: 'A line.', startOffset: 10, endOffset: 17 },
      amount: { cents: 100, display: '$1.00', short: '$1' },
      writer: 'Tomás Reyes',
    })!
  )

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  sessionStorage.clear()
})

describe('a tab that learns it is signed out', () => {
  it('drops the kept intent', () => {
    const root = createRoot(document.createElement('div'))
    auth.isAuthenticated = true
    act(() => root.render(createElement(Probe)))
    // Kept while signed in (a set-up), then signed out elsewhere.
    expect(kept()).toBe(true)
    expect(intentWaitsFor('/tomas/ledger')).toBe(true)
    auth.isAuthenticated = false
    act(() => root.render(createElement(Probe)))
    expect(intentWaitsFor('/tomas/ledger')).toBe(false)
    act(() => root.unmount())
  })

  it('keeps an intent kept while signed out from the start', () => {
    const root = createRoot(document.createElement('div'))
    auth.isAuthenticated = false
    expect(kept()).toBe(true)
    act(() => root.render(createElement(Probe)))
    act(() => root.render(createElement(Probe)))
    expect(intentWaitsFor('/tomas/ledger')).toBe(true)
    act(() => root.unmount())
  })
})
