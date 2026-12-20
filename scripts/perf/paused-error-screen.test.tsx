// @vitest-environment happy-dom
// The app's error screen and a paused backend (#663): a live read the paused
// backend refused shows the reading pages' outage words and tries again on
// its own; every other error keeps the error screen and waits for a press.
// The pause part loads only when the screen shows (no first-load cost).
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AppError from '../../app/(app)/error'
import {
  UNAVAILABLE_DETAIL,
  unavailableHeading,
} from '../../lib/outage/unavailableCopy'
import { NEAR_MISS_BODY, PAUSED_BODY } from './paused-deployment-fixture'
import {
  PAUSED_RETRY_MAX_MS,
  PAUSED_RETRY_MS,
} from '../../components/error/PausedPageNotice'

vi.mock('next/link', () => import('../../e2e/fixtures/nft/link'))

/** The paused refusal as a live subscription throws it. */
const PAUSED = `[CONVEX Q(writerPage:isOwn)] ${PAUSED_BODY.errorMessage}`

let clock = Date.now()

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  // Each test starts long after the last one's tries: a pause of its own.
  vi.setSystemTime((clock += 3_600_000))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function show(error: Error, reset = vi.fn()) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(createElement(AppError, { error, reset })))
  // The pause part arrives.
  await act(async () => {
    await vi.dynamicImportSettled()
  })
  return { reset, host, root }
}

it('a paused backend shows the outage words and tries again on its own', async () => {
  const { reset, host, root } = await show(new Error(PAUSED))
  expect(host.textContent).toContain(unavailableHeading({ noun: 'This page' }))
  expect(host.textContent).toContain(UNAVAILABLE_DETAIL)
  expect(host.textContent).not.toContain('This page did not load')
  // Nothing in the console: a pause is not a broken page.
  expect(console.error).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(4_999))
  expect(reset).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(1))
  expect(reset).toHaveBeenCalledTimes(1)
  act(() => root.unmount())
})

it('an error screen that leaves the page asks nothing more', async () => {
  const { reset, root } = await show(new Error(PAUSED))
  act(() => root.unmount())
  act(() => vi.advanceTimersByTime(60_000))
  expect(reset).not.toHaveBeenCalled()
})

it.each([
  ['another error', new Error(NEAR_MISS_BODY.errorMessage)],
  ['a ConvexError with the paused text', new ConvexError(PAUSED)],
])('%s keeps the error screen and waits for a press', async (_, error) => {
  const { reset, host, root } = await show(error)
  expect(host.textContent).toContain('This page did not load')
  expect(host.textContent).not.toContain(UNAVAILABLE_DETAIL)
  expect(console.error).toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(60_000))
  expect(reset).not.toHaveBeenCalled()
  act(() => root.unmount())
})

it('once loaded, an error screen drawn again for the pause shows its words at once', async () => {
  const first = await show(new Error(PAUSED))
  act(() => first.root.unmount())
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() =>
    root.render(
      createElement(AppError, { error: new Error(PAUSED), reset: () => {} })
    )
  )
  // No frame with the plain words between two tries.
  expect(host.textContent).toContain(unavailableHeading({ noun: 'This page' }))
  expect(host.textContent).not.toContain('This page did not load')
  act(() => root.unmount())
})

it('once loaded, another error is logged once and keeps the plain screen', async () => {
  const first = await show(new Error(PAUSED))
  act(() => first.root.unmount())
  vi.mocked(console.error).mockClear()
  const { host, root } = await show(new Error(NEAR_MISS_BODY.errorMessage))
  expect(host.textContent).toContain('This page did not load')
  expect(console.error).toHaveBeenCalledTimes(1)
  act(() => root.unmount())
})

it('the rest doubles from 5 s to 60 s while tries fail, and starts at 5 s again after a quiet spell', async () => {
  const reset = vi.fn()
  const rests = [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]
  expect(rests[0]).toBe(PAUSED_RETRY_MS)
  expect(rests.at(-1)).toBe(PAUSED_RETRY_MAX_MS)
  for (const [i, rest] of rests.entries()) {
    // The screen for this pause: the first, or the one a failed try drew.
    const { root } = await show(new Error(PAUSED), reset)
    act(() => vi.advanceTimersByTime(rest - 1))
    expect(reset).toHaveBeenCalledTimes(i)
    act(() => vi.advanceTimersByTime(1))
    expect(reset).toHaveBeenCalledTimes(i + 1)
    act(() => root.unmount())
  }
  // The page answered; a pause two minutes later starts again at 5 s.
  act(() => vi.advanceTimersByTime(2 * PAUSED_RETRY_MAX_MS))
  reset.mockClear()
  const { root } = await show(new Error(PAUSED), reset)
  act(() => vi.advanceTimersByTime(PAUSED_RETRY_MS))
  expect(reset).toHaveBeenCalledTimes(1)
  act(() => root.unmount())
})

it('Try again asks at once, and keeps keyboard focus on the screen a failed try draws', async () => {
  const reset = vi.fn()
  const first = await show(new Error(PAUSED), reset)
  const button = () =>
    [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Try again'
    )!
  act(() => button().focus())
  act(() => button().click())
  expect(reset).toHaveBeenCalledTimes(1)
  // The try failed: Next draws a new screen in place of the old one.
  act(() => first.root.unmount())
  first.host.remove()
  const second = await show(new Error(PAUSED), reset)
  expect(document.activeElement).toBe(button())
  act(() => second.root.unmount())
  second.host.remove()
})
