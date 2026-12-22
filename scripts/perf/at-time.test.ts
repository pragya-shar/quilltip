import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { atTime } from '@/lib/scheduling/atTime'

const AT = Date.UTC(2026, 11, 22, 8, 0)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(AT - 1_000)
})
afterEach(() => vi.useRealTimers())

describe('a step that waits for a time', () => {
  it('runs once, at that time', () => {
    const run = vi.fn()
    atTime(AT, () => Date.now(), run)
    vi.advanceTimersByTime(999)
    expect(run).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10_000)
    expect(run).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([1, 3, 250])(
    'waits again when the timer fires %i ms early',
    (early) => {
      const set = globalThis.setTimeout
      const timers = vi
        .spyOn(globalThis, 'setTimeout')
        .mockImplementationOnce(((run: () => void, ms = 0) =>
          set(run, ms - early)) as typeof setTimeout)
      const run = vi.fn()
      atTime(AT, () => Date.now(), run)
      vi.advanceTimersByTime(999)
      expect(timers).toHaveBeenCalledTimes(2)
      expect(run).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(run).toHaveBeenCalledTimes(1)
      timers.mockRestore()
    }
  )

  it('waits again when the clock is set back while it waits', () => {
    const run = vi.fn()
    let back = 0
    atTime(AT, () => Date.now() - back, run)
    vi.advanceTimersByTime(500)
    back = 5_000
    vi.advanceTimersByTime(5_499)
    expect(run).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('runs at once, not in the same step, for a time that has passed', () => {
    const run = vi.fn()
    atTime(AT - 2_000, () => Date.now(), run)
    expect(run).not.toHaveBeenCalled()
    vi.advanceTimersByTime(0)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('never runs once it is ended, also after a timer that fired early', () => {
    const run = vi.fn()
    const end = atTime(AT, () => Date.now() - 10, run)
    vi.advanceTimersByTime(1_005)
    end()
    vi.advanceTimersByTime(10_000)
    expect(run).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits past the longest time a timer keeps', () => {
    const month = 40 * 24 * 60 * 60_000
    const later = vi.fn()
    const set = vi.spyOn(globalThis, 'setTimeout')
    atTime(AT + month, () => Date.now(), later)
    for (const [, ms] of set.mock.calls)
      expect(ms).toBeLessThanOrEqual(2 ** 31 - 1)
    vi.advanceTimersByTime(month + 999)
    expect(later).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(later).toHaveBeenCalledTimes(1)
    set.mockRestore()
  })

  it.each([Infinity, -Infinity, NaN])(
    'sets no timer for a time that never comes (%d)',
    (at) => {
      const run = vi.fn()
      const end = atTime(at, () => Date.now(), run)
      expect(vi.getTimerCount()).toBe(0)
      end()
      vi.advanceTimersByTime(60_000)
      expect(run).not.toHaveBeenCalled()
    }
  )
})
