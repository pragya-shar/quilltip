// @vitest-environment happy-dom
// A throw in the money layer's lazy code stays in the tip bar: the boundary
// reports it once, draws nothing, and the article around it stays. A live
// read's boundary (`retry`) draws the read again after a rest (#663). The
// code that asks again is here before each case: live-again-late.test.ts has
// the first failure of a page, when it is not.
import {
  act,
  Activity,
  createElement,
  StrictMode,
  type ActivityProps,
} from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import {
  RETRY_MAX_MS,
  RETRY_MS,
  RETRY_UNSEEN,
} from '@/components/read/LiveAgain'
import { LiveBoundary } from '@/components/read/LiveBoundary'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

beforeAll(async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { root } = renderRead(true)
  await act(() => vi.dynamicImportSettled())
  act(() => root.unmount())
  quiet.mockRestore()
})

beforeEach(() => {
  refused.now = true
  refused.draws = 0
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
  /** Draws the boundary again, as its owner does when the read's state
   * changes. */
  const draw = (answered?: boolean) =>
    act(() =>
      root.render(
        createElement(
          LiveBoundary,
          { retry, onError, answered },
          createElement(Read)
        )
      )
    )
  draw()
  return { onError, host, root, draw }
}

/** A sign of the reader, as the page gets it. */
const sign = (type: string) =>
  act(() => void window.dispatchEvent(new Event(type)))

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
  expect(vi.getTimerCount()).toBe(1)
  act(() => root.unmount())
  expect(vi.getTimerCount()).toBe(0)
  refused.draws = 0
  refused.now = false
  act(() => vi.advanceTimersByTime(RETRY_MAX_MS))
  expect(refused.draws).toBe(0)
})

it('after an answer, a new failure starts from the first rest', () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  refused.now = true
  const { onError, host, root, draw } = renderRead(true)
  draw(false)
  act(() => vi.advanceTimersByTime(RETRY_MS))
  expect(onError).toHaveBeenCalledTimes(2)
  refused.now = false
  act(() => vi.advanceTimersByTime(2 * RETRY_MS))
  expect(host.innerHTML).toBe('<span>answered</span>')
  draw(true)
  // Refused again, much later: the first rest, not twice the last one.
  refused.now = true
  draw(true)
  expect(onError).toHaveBeenCalledTimes(3)
  draw(false)
  act(() => vi.advanceTimersByTime(RETRY_MS - 1))
  expect(onError).toHaveBeenCalledTimes(3)
  act(() => vi.advanceTimersByTime(1))
  expect(onError).toHaveBeenCalledTimes(4)
  act(() => root.unmount())
})

it('without an answer, a read drawn again keeps the longer rest', () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  refused.now = true
  const { onError, root, draw } = renderRead(true)
  draw(false)
  act(() => vi.advanceTimersByTime(RETRY_MS))
  expect(onError).toHaveBeenCalledTimes(2)
  // Its owner draws it again with nothing new known: no answer yet.
  draw(false)
  act(() => vi.advanceTimersByTime(2 * RETRY_MS - 1))
  expect(onError).toHaveBeenCalledTimes(2)
  act(() => vi.advanceTimersByTime(1))
  expect(onError).toHaveBeenCalledTimes(3)
  act(() => root.unmount())
})

it('an answer from before the failure does not shorten the rests', () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  refused.now = false
  const { onError, root, draw } = renderRead(true)
  draw(true)
  refused.now = true
  // Its owner still holds the old answer.
  draw(true)
  expect(onError).toHaveBeenCalledTimes(1)
  act(() => vi.advanceTimersByTime(RETRY_MS))
  expect(onError).toHaveBeenCalledTimes(2)
  act(() => vi.advanceTimersByTime(2 * RETRY_MS - 1))
  expect(onError).toHaveBeenCalledTimes(2)
  act(() => vi.advanceTimersByTime(1))
  expect(onError).toHaveBeenCalledTimes(3)
  act(() => root.unmount())
})

it('a page out of view asks nothing, and asks once it is seen again', () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  refused.now = true
  const { onError, host, root } = renderRead(true)
  act(() => vi.advanceTimersByTime(10 * RETRY_MAX_MS))
  expect(onError).toHaveBeenCalledTimes(1)
  // A sign while still out of view (a scroll restored in the background).
  sign('scroll')
  expect(onError).toHaveBeenCalledTimes(1)
  refused.now = false
  hidden.mockReturnValue(false)
  sign('visibilitychange')
  expect(host.innerHTML).toBe('<span>answered</span>')
  act(() => root.unmount())
})

it('a read that keeps failing is asked again only while a reader is there', () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  refused.now = true
  const { onError, host, root } = renderRead(true)
  let rest = RETRY_MS
  for (let calls = 2; calls <= RETRY_UNSEEN + 1; calls++) {
    act(() => vi.advanceTimersByTime(rest))
    expect(onError).toHaveBeenCalledTimes(calls)
    rest = Math.min(rest * 2, RETRY_MAX_MS)
  }
  const calls = RETRY_UNSEEN + 1
  // During the rest a sign asks nothing; after it, the clock alone asks
  // nothing either.
  sign('pointerdown')
  act(() => vi.advanceTimersByTime(10 * RETRY_MAX_MS))
  expect(onError).toHaveBeenCalledTimes(calls)
  sign('scroll')
  expect(onError).toHaveBeenCalledTimes(calls + 1)
  // One ask for one sign: the next waits for its own rest and its own sign.
  sign('scroll')
  sign('keydown')
  expect(onError).toHaveBeenCalledTimes(calls + 1)
  act(() => vi.advanceTimersByTime(RETRY_MAX_MS))
  expect(onError).toHaveBeenCalledTimes(calls + 1)
  refused.now = false
  sign('keydown')
  expect(host.innerHTML).toBe('<span>answered</span>')
  act(() => root.unmount())
})

it('a boundary that leaves the page while it waits for the reader asks nothing more', () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const listen = vi.spyOn(window, 'addEventListener')
  const unlisten = vi.spyOn(window, 'removeEventListener')
  refused.now = true
  const { root } = renderRead(true)
  act(() => vi.advanceTimersByTime(RETRY_MS))
  const signs = listen.mock.calls.map(([type]) => type)
  expect(signs).toContain('scroll')
  act(() => root.unmount())
  // Every listener it added is taken off again, the same way.
  expect(unlisten.mock.calls).toEqual(listen.mock.calls)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  refused.draws = 0
  refused.now = false
  sign('visibilitychange')
  expect(refused.draws).toBe(0)
})

it('a failed boundary that React hides and shows again asks at once', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const onError = vi.fn()
  const host = document.createElement('div')
  const root = createRoot(host)
  const draw = (mode: 'visible' | 'hidden') =>
    act(async () =>
      root.render(
        createElement(
          Activity,
          { mode } as ActivityProps,
          createElement(
            LiveBoundary,
            { retry: true, onError },
            createElement(Read)
          )
        )
      )
    )
  await draw('visible')
  // The first failure rests as usual: being put on the page asks nothing.
  expect(onError).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(1)
  await draw('hidden')
  expect(vi.getTimerCount()).toBe(0)
  await act(async () => vi.advanceTimersByTime(10 * RETRY_MAX_MS))
  expect(onError).toHaveBeenCalledTimes(1)
  refused.now = false
  await draw('visible')
  expect(host.textContent).toBe('answered')
  // Shown again with nothing owed: nothing is asked.
  refused.draws = 0
  await draw('hidden')
  await draw('visible')
  await act(async () => vi.advanceTimersByTime(10 * RETRY_MAX_MS))
  expect(onError).toHaveBeenCalledTimes(1)
  act(() => root.unmount())
})

it('in Strict Mode, which runs each effect twice, the first rest is kept', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const onError = vi.fn()
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () =>
    root.render(
      createElement(
        StrictMode,
        null,
        createElement(
          LiveBoundary,
          { retry: true, onError },
          createElement(Read)
        )
      )
    )
  )
  const calls = onError.mock.calls.length
  await act(async () => vi.advanceTimersByTime(RETRY_MS - 1))
  expect(onError).toHaveBeenCalledTimes(calls)
  refused.now = false
  await act(async () => vi.advanceTimersByTime(1))
  expect(host.innerHTML).toBe('<span>answered</span>')
  act(() => root.unmount())
})
