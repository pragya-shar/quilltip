// @vitest-environment happy-dom
// A throw in the money layer's lazy code stays in the tip bar: the boundary
// reports it once, draws nothing, and the article around it stays.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { LiveBoundary } from '@/components/read/LiveBoundary'

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
})

function Throws(): null {
  throw new Error('the lazy tip code failed')
}

it('a throw while the tip code draws is reported once, and the page stays', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const onError = vi.fn()
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() =>
    root.render(
      createElement(
        'main',
        null,
        createElement('p', null, 'The article text.'),
        createElement(LiveBoundary, { onError }, createElement(Throws))
      )
    )
  )
  expect(onError).toHaveBeenCalledTimes(1)
  expect(host.textContent).toBe('The article text.')
  act(() => root.unmount())
})

it('draws its child unchanged when nothing throws', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() =>
    root.render(
      createElement(
        LiveBoundary,
        { onError: () => {} },
        createElement('span', null, 'live')
      )
    )
  )
  expect(host.innerHTML).toBe('<span>live</span>')
  act(() => root.unmount())
})
