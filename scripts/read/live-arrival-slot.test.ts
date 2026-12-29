// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Id } from '@/convex/_generated/dataModel'
import { JUST_PUBLISHED_LINE_KEY } from '@/components/read/liveArrival'
import { LiveArrivalSlot } from '@/components/read/LiveArrivalSlot'

const h = vi.hoisted(() => ({ query: vi.fn(), load: vi.fn() }))
vi.mock('@/lib/auth/privateView', () => ({
  useVisibleAuth: () => ({ isAuthenticated: true }),
}))
vi.mock('@/lib/convex/useQueryState', () => ({ useQueryState: h.query }))
vi.mock('@/components/read/liveArrivalLoader', () => ({
  loadLiveArrival: h.load,
}))

for (const state of ['error', 'other account', 'pending']) {
  it(
    'keeps the published article readable when the account check reports ' +
      state,
    async () => {
      ;(
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
      ).IS_REACT_ACT_ENVIRONMENT = true
      h.query.mockReturnValue(
        state === 'other account'
          ? { status: 'success', data: { _id: 'other' } }
          : { status: state, error: new Error('offline') }
      )
      const host = document.body.appendChild(document.createElement('div'))
      const root = createRoot(host)
      const done = vi.fn()
      sessionStorage.setItem(JUST_PUBLISHED_LINE_KEY, 'only for this tab')
      try {
        await act(async () =>
          root.render(
            createElement(
              'article',
              null,
              'The rain stopped.',
              createElement(LiveArrivalSlot, {
                article: {
                  id: 'a1' as Id<'articles'>,
                  href: '/writer/rain',
                  writer: { id: 'u1' as Id<'users'> },
                  version: { contentVersion: 1 },
                },
                armed: true,
                own: true,
                onDone: done,
              })
            )
          )
        )
        expect(host.textContent).toBe('The rain stopped.')
        expect(done).toHaveBeenCalledTimes(state === 'pending' ? 0 : 1)
        expect(sessionStorage.getItem(JUST_PUBLISHED_LINE_KEY)).toBeNull()
        expect(h.load).not.toHaveBeenCalled()
      } finally {
        await act(async () => root.unmount())
        host.remove()
      }
    }
  )
}
