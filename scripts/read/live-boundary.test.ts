// @vitest-environment happy-dom
// A throw in the money layer's lazy code stays in the tip bar: the boundary
// reports it once, draws nothing, and the article around it stays. A live
// read's boundary (`retry`) draws the read again after a rest (#663).
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  LiveBoundary,
  RETRY_MAX_MS,
  RETRY_MS,
} from '@/components/read/LiveBoundary'

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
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

/** A live read that throws while `refused.now` holds (a paused backend). */
const refused = { now: true, draws: 0 }
function Read() {
  refused.draws += 1
  if (refused.now) throw new Error('paused')
  return createElement('span', null, 'answered')
}

function renderRead(retry: boolean) {
  const onError = vi.fn()
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() =>
    root.render(
      createElement(LiveBoundary, { retry, onError }, createElement(Read))
    )
  )
  return { onError, host, root }
}

it('with retry, a read that threw is drawn again after a rest, and answers once it can', () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  refused.now = true
  const { onError, host, root } = renderRead(true)
  expect(onError).toHaveBeenCalledTimes(1)
  expect(host.innerHTML).toBe('')
  // Still refused at the first rest: reported again, and the next rest is
  // twice as long.
  act(() => vi.advanceTimersByTime(RETRY_MS))
  expect(onError).toHaveBeenCalledTimes(2)
  act(() => vi.advanceTimersByTime(2 * RETRY_MS - 1))
  expect(onError).toHaveBeenCalledTimes(2)
  refused.now = false
  act(() => vi.advanceTimersByTime(1))
  expect(host.innerHTML).toBe('<span>answered</span>')
  expect(onError).toHaveBeenCalledTimes(2)
  act(() => root.unmount())
})

it('with retry, the rest stops growing at its ceiling', () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  refused.now = true
  const { onError, root } = renderRead(true)
  let rest = RETRY_MS
  for (let calls = 2; calls <= 8; calls++) {
    act(() => vi.advanceTimersByTime(rest))
    expect(onError).toHaveBeenCalledTimes(calls)
    rest = Math.min(rest * 2, RETRY_MAX_MS)
  }
  expect(rest).toBe(RETRY_MAX_MS)
  act(() => root.unmount())
})

it('without retry, a throw is final', () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  refused.now = true
  refused.draws = 0
  const { onError, host, root } = renderRead(false)
  const draws = refused.draws
  refused.now = false
  act(() => vi.advanceTimersByTime(10 * RETRY_MAX_MS))
  expect(refused.draws).toBe(draws)
  expect(onError).toHaveBeenCalledTimes(1)
  expect(host.innerHTML).toBe('')
  act(() => root.unmount())
})

it('a boundary that leaves the page asks nothing more', () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  refused.now = true
  const { root } = renderRead(true)
  act(() => root.unmount())
  refused.draws = 0
  refused.now = false
  act(() => vi.advanceTimersByTime(RETRY_MAX_MS))
  expect(refused.draws).toBe(0)
})
