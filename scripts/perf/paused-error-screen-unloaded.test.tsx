// @vitest-environment happy-dom
// The app error screen when its pause part cannot load (#663): a paused or
// failing network is when this screen shows. The plain words and Try again
// stay, never a blank screen, and the error is logged.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AppError from '../../app/(app)/error'
import { PAUSED_BODY } from './paused-deployment-fixture'

vi.mock('next/link', () => import('../../e2e/fixtures/nft/link'))
// The pause part's chunk does not load.
vi.mock('../../components/error/PausedPageNotice', () => {
  throw new Error('the chunk did not load')
})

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

it('shows the plain error screen at once, and keeps it with Try again', async () => {
  const reset = vi.fn()
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() =>
    root.render(createElement(AppError, { error: new Error(PAUSED), reset }))
  )
  // At once, before the part could arrive.
  expect(host.textContent).toContain('This page did not load')
  await act(async () => {
    await vi.dynamicImportSettled()
  })
  expect(host.textContent).toContain('This page did not load')
  expect(host.textContent).toContain(
    'Your balance and anything you sent are unaffected.'
  )
  expect(console.error).toHaveBeenCalled()
  // No try on its own without the part; Try again still works.
  act(() => vi.advanceTimersByTime(60_000))
  expect(reset).not.toHaveBeenCalled()
  const button = [...host.querySelectorAll('button')].find(
    (b) => b.textContent === 'Try again'
  )
  expect(button).toBeDefined()
  act(() => button!.click())
  expect(reset).toHaveBeenCalledTimes(1)
  act(() => root.unmount())
})
