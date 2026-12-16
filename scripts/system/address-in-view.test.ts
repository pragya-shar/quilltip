// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isAddressInView,
  isLeaving,
  noteLeaving,
  settleAddressInView,
  settleLeaving,
  whenSettled,
} from '@/shell/address'
import { replaceAddressInView } from '@/shell/renameAddress'
import { modalClosed, modalDepth } from '@/system/modalHistory'

// The router's own fields on a history entry (Next.js 16.4.6). A state that
// carries one of the first two is taken as the router's write and ignored,
// so the router would not follow the new path.
const ROUTER_FIELDS = ['__NA', '_N', '__PRIVATE_NEXTJS_INTERNALS_TREE']

let replace: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  window.history.replaceState(null, '', '/write/l-1')
  replace = vi.spyOn(window.history, 'replaceState')
})

afterEach(() => {
  replace.mockRestore()
  settleAddressInView()
  settleLeaving()
})

const passedState = () =>
  (replace.mock.calls.at(-1)?.[0] ?? null) as Record<string, unknown> | null

describe('replaceAddressInView', () => {
  it('passes none of the router’s fields, so the router follows the new path', () => {
    window.history.replaceState(
      { __NA: true, _N: 1, __PRIVATE_NEXTJS_INTERNALS_TREE: ['tree'] },
      ''
    )
    replaceAddressInView('/write/k17')
    const state = passedState() ?? {}
    for (const field of ROUTER_FIELDS) expect(state).not.toHaveProperty(field)
    expect(window.location.pathname).toBe('/write/k17')
  })

  it('keeps an open sheet’s fields on the entry', () => {
    window.history.replaceState(
      { __NA: true, qtModal: 2, qtModalClosed: false, other: 'x' },
      ''
    )
    replaceAddressInView('/write/k17')
    const state = passedState()
    expect(modalDepth(state)).toBe(2)
    expect(modalClosed(state)).toBe(false)
    expect(state).toEqual({ qtModal: 2, qtModalClosed: false })
  })

  it('adds no history entry', () => {
    const length = window.history.length
    replaceAddressInView('/write/k17')
    expect(window.history.length).toBe(length)
  })

  it('marks the new path as the same page view until the shell settles it', () => {
    replaceAddressInView('/write/k17?from=desk')
    expect(isAddressInView('/write/k17')).toBe(true)
    expect(isAddressInView('/write/l-1')).toBe(false)
    settleAddressInView()
    expect(isAddressInView('/write/k17')).toBe(false)
  })

  it('refuses another site’s address', () => {
    expect(() =>
      replaceAddressInView('https://example.org/write/k17')
    ).toThrow()
    expect(window.location.pathname).toBe('/write/l-1')
  })
})

describe('while the person is leaving the page', () => {
  it('makes no rename, until the navigation has arrived', () => {
    noteLeaving('/shelf')
    replaceAddressInView('/write/k17')
    expect(replace).not.toHaveBeenCalled()
    expect(window.location.pathname).toBe('/write/l-1')
    expect(isAddressInView('/write/k17')).toBe(false)
    settleLeaving()
    replaceAddressInView('/write/k17')
    expect(window.location.pathname).toBe('/write/k17')
  })

  it('counts Back, Forward and a push with no known target as leaving', () => {
    noteLeaving()
    replaceAddressInView('/write/k17')
    expect(replace).not.toHaveBeenCalled()
  })

  it('does not count a link to this same path as leaving', () => {
    noteLeaving('/write/l-1#title')
    noteLeaving(`${window.location.origin}/write/l-1?again=1`)
    replaceAddressInView('/write/k17')
    expect(window.location.pathname).toBe('/write/k17')
  })
})

describe('a navigation that ends on this same page', () => {
  it('makes the rename skipped while leaving', () => {
    vi.useFakeTimers()
    try {
      noteLeaving('/shelf')
      replaceAddressInView('/write/l-2')
      expect(window.location.pathname).toBe('/write/l-1')
      // A Back over an open sheet cancelled the navigation: the person stays.
      settleLeaving({ stayed: true })
      vi.runAllTimers()
      expect(window.location.pathname).toBe('/write/l-2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a link to this same path while leaving ends it as a stay', () => {
    vi.useFakeTimers()
    try {
      noteLeaving('/shelf')
      replaceAddressInView('/write/l-2')
      // The link replaces the navigation that was loading.
      noteLeaving('/write/l-1#top')
      expect(isLeaving()).toBe(false)
      vi.runAllTimers()
      expect(window.location.pathname).toBe('/write/l-2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a page restored from the back-forward cache ends it', () => {
    vi.useFakeTimers()
    const pageshow = (persisted: boolean) => {
      const event = new Event('pageshow')
      Object.defineProperty(event, 'persisted', { value: persisted })
      window.dispatchEvent(event)
    }
    try {
      noteLeaving('/shelf')
      const waiting = vi.fn()
      whenSettled(waiting)
      // A page shown on a load of its own is no restore.
      pageshow(false)
      expect(isLeaving()).toBe(true)
      pageshow(true)
      expect(isLeaving()).toBe(false)
      vi.runAllTimers()
      expect(waiting).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops it when the navigation arrived elsewhere', () => {
    vi.useFakeTimers()
    try {
      noteLeaving('/shelf')
      replaceAddressInView('/write/l-2')
      settleLeaving()
      vi.runAllTimers()
      expect(replace).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops it when the page has another address by then', () => {
    vi.useFakeTimers()
    try {
      noteLeaving('/shelf')
      replaceAddressInView('/write/l-2')
      settleLeaving({ stayed: true })
      window.history.pushState(null, '', '/shelf')
      replace.mockClear()
      vi.runAllTimers()
      expect(replace).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
