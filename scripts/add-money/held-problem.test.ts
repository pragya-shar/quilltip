// @vitest-environment happy-dom
/**
 * The sheets' screen while another Quilltip tab holds the reader's quick
 * tips setup: Try again is unavailable until the time the refusal gives,
 * then opens with no countdown, and the words, in a polite live region,
 * say "now".
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HeldProblem } from '@/components/pocket/money/HeldProblem'

let root: Root
let host: HTMLElement

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(Date.UTC(2026, 10, 30, 10, 30))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('a setup another tab holds, in the sheet', () => {
  it('keeps Try again unavailable until the time, then opens it and says now', async () => {
    const until = Date.now() + 60_000
    const onRetry = vi.fn()
    act(() =>
      root.render(
        createElement(HeldProblem, { until, onRetry, onCancel: () => {} })
      )
    )
    const words = () => host.querySelector('p')!
    const retry = () =>
      [...host.querySelectorAll('button')].find(
        (b) => b.textContent === 'Try again'
      )!
    expect(words().getAttribute('aria-live')).toBe('polite')
    expect(words().textContent).toMatch(
      /^Quick tips are being set up in another Quilltip tab\. Finish there, or try again here after \d\d:\d\d\. This new request sent no money\.$/
    )
    expect(retry().getAttribute('aria-disabled')).toBe('true')
    act(() => retry().click())
    expect(onRetry).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000 - 1)
    })
    expect(retry().getAttribute('aria-disabled')).toBe('true')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(words().textContent).toBe(
      'Quick tips are being set up in another Quilltip tab. Finish there, or try again here now. This new request sent no money.'
    )
    expect(retry().getAttribute('aria-disabled')).not.toBe('true')
    act(() => retry().click())
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('opens at the time also when its timer fires a moment early', async () => {
    // The timer that waits for the time fires 1 ms before it.
    const set = globalThis.setTimeout
    let early = 0
    const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      run: () => void,
      ms = 0
    ) => {
      if (ms !== 60_000) return set(run, ms)
      early++
      return set(run, ms - 1)
    }) as typeof setTimeout)
    const onRetry = vi.fn()
    act(() =>
      root.render(
        createElement(HeldProblem, {
          until: Date.now() + 60_000,
          onRetry,
          onCancel: () => {},
        })
      )
    )
    const retry = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Try again'
    )!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000 - 1)
    })
    expect(early).toBe(1)
    expect(retry.getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    timers.mockRestore()
    expect(retry.getAttribute('aria-disabled')).not.toBe('true')
    expect(host.textContent).toContain('try again here now')
    act(() => retry.click())
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('opens at once when the time has already passed', () => {
    const onRetry = vi.fn()
    act(() =>
      root.render(
        createElement(HeldProblem, {
          until: Date.now() - 1,
          onRetry,
          onCancel: () => {},
        })
      )
    )
    expect(host.textContent).toContain('try again here now')
    const retry = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Try again'
    )!
    expect(retry.getAttribute('aria-disabled')).not.toBe('true')
  })
})
