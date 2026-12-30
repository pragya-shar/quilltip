// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
const h = vi.hoisted(() => ({
  up: true,
  status: 'exact',
  listeners: new Set<() => void>(),
}))
vi.mock('convex/react', () => ({
  useConvex: () => ({
    connectionState: () => ({ isWebSocketConnected: h.up }),
    subscribeToConnectionState: (f: () => void) => (
      h.listeners.add(f),
      () => h.listeners.delete(f)
    ),
    mutation: async () => ({ code: 'qtabcdea' }),
    watchQuery: () => ({
      onUpdate: () => () => {},
      localQueryResult: () => ({
        status: h.status,
        article: { id: 'a1', contentVersion: 1 },
        passage: { startOffset: 0, endOffset: 5, text: 'Wait.' },
      }),
    }),
  }),
}))
import { PublishedLinks } from '@/components/write/PublishedLinks'
for (const status of ['exact', 'moved'])
  for (const drop of [false, true])
    it(`focus after a ${status} copy, connection lost: ${drop}`, async () => {
      h.status = status
      h.up = true
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async () => {} },
      })
      Object.defineProperty(window, 'isSecureContext', {
        configurable: true,
        value: true,
      })
      const host = document.body.appendChild(document.createElement('div'))
      const root = createRoot(host)
      await act(async () =>
        root.render(
          createElement(PublishedLinks, {
            compact: true,
            articleId: 'a1',
            contentVersion: 1,
            title: 'T',
            url: '/k/t',
            passage: { text: 'Wait.', startOffset: 0, endOffset: 5 },
          })
        )
      )
      const button = host.querySelector('button')!
      button.focus()
      await act(async () => {
        button.click()
        await new Promise((r) => setTimeout(r, 30))
      })
      expect(host.textContent).toContain('Line link copied')
      expect(document.activeElement).toBe(button)
      if (drop)
        await act(async () => {
          h.up = false
          h.listeners.forEach((f) => f())
        })
      const state = {
        words: host.textContent,
        sameButton: host.querySelector('button') === button,
        focus: document.activeElement?.tagName,
      }
      await act(async () => root.unmount())
      host.remove()
      expect(state).toEqual({
        words: expect.not.stringContaining('Check this line again'),
        sameButton: true,
        focus: 'BUTTON',
      })
    })
