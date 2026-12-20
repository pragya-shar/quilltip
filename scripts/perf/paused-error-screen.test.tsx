// @vitest-environment happy-dom
// The app's error screen and a paused backend (#663): a live read the paused
// backend refused shows the reading pages' outage words and tries again on
// its own; every other error keeps the error screen and waits for a press.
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

vi.mock('next/link', () => import('../../e2e/fixtures/nft/link'))

/** The paused refusal as a live subscription throws it. */
const PAUSED = `[CONVEX Q(writerPage:isOwn)] ${PAUSED_BODY.errorMessage}`

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function show(error: Error) {
  const reset = vi.fn()
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(AppError, { error, reset })))
  return { reset, host, root }
}

it('a paused backend shows the outage words and tries again on its own', () => {
  const { reset, host, root } = show(new Error(PAUSED))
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

it('an error screen that leaves the page asks nothing more', () => {
  const { reset, root } = show(new Error(PAUSED))
  act(() => root.unmount())
  act(() => vi.advanceTimersByTime(60_000))
  expect(reset).not.toHaveBeenCalled()
})

it.each([
  ['another error', new Error(NEAR_MISS_BODY.errorMessage)],
  ['a ConvexError with the paused text', new ConvexError(PAUSED)],
])('%s keeps the error screen and waits for a press', (_, error) => {
  const { reset, host, root } = show(error)
  expect(host.textContent).toContain('This page did not load')
  expect(host.textContent).not.toContain(UNAVAILABLE_DETAIL)
  expect(console.error).toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(60_000))
  expect(reset).not.toHaveBeenCalled()
  act(() => root.unmount())
})
