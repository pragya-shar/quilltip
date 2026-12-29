// @vitest-environment happy-dom
// A tab that learns it is signed out (another tab signed out) drops what it
// kept for a return; an intent kept while signed out from the start stays.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ isAuthenticated: false, isLoading: false }))
vi.mock('convex/react', () => ({
  useConvexAuth: () => auth,
  useConvex: () => ({ bound: auth.isAuthenticated ? 'u1' : null }),
}))
// What the router says the path is; the address itself is the window's.
const at = vi.hoisted(() => ({ pathname: '/tomas/ledger' }))
vi.mock('next/navigation', () => ({
  usePathname: () => at.pathname,
  useRouter: () => ({ push: () => {} }),
}))

import { useResumedIntent } from '@/hooks/read/useResumedIntent'
import {
  intentWaitsFor,
  markIntentSignedIn,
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
  at.pathname = '/tomas/ledger'
  window.history.replaceState(null, '', '/tomas/ledger')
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

describe('a page that renames its own address in place', () => {
  it('takes the intent saved at the address, whatever the router says', () => {
    const seen: unknown[] = []
    function Taker() {
      seen.push(useResumedIntent('tip'))
      return null
    }
    // The router still says where the page was before it renamed itself.
    at.pathname = '/tomas/an-earlier-address'
    window.history.replaceState(null, '', '/tomas/ledger')
    auth.isAuthenticated = false
    expect(kept()).toBe(true)
    markIntentSignedIn('u1')
    auth.isAuthenticated = true
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Taker)))
    expect(seen.at(-1)).toMatchObject({ kind: 'tip', path: '/tomas/ledger' })
    act(() => root.unmount())
  })
})

describe("an article opened at a shared line's address", () => {
  it("takes the intent saved for the article's own page", () => {
    const seen: unknown[] = []
    function Taker({ page }: { page?: string }) {
      seen.push(useResumedIntent('tip', page))
      return null
    }
    at.pathname = '/p/qudmvvz9'
    window.history.replaceState(null, '', '/p/qudmvvz9')
    auth.isAuthenticated = false
    expect(kept()).toBe(true)
    markIntentSignedIn('u1')
    auth.isAuthenticated = true
    // By the address alone it is another page's, and stays.
    const byAddress = createRoot(document.createElement('div'))
    act(() => byAddress.render(createElement(Taker, {})))
    expect(seen.at(-1)).toBeNull()
    expect(intentWaitsFor('/tomas/ledger')).toBe(true)
    act(() => byAddress.unmount())
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Taker, { page: '/tomas/ledger' })))
    expect(seen.at(-1)).toMatchObject({ kind: 'tip', path: '/tomas/ledger' })
    act(() => root.unmount())
  })
})
