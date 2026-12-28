import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STOOD_STILL_MS, watchSleep } from '@/components/newcomer/asleep'

const after = (ms: number, run: () => void) => {
  const id = setTimeout(run, ms)
  return () => clearTimeout(id)
}
const watch = () => {
  const onWaking = vi.fn()
  return { onWaking, sleep: watchSleep({ now: Date.now, after }, onWaking) }
}
const sleeps = (ms: number) => vi.setSystemTime(Date.now() + ms)

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('a page that stood still', () => {
  it('awake for minutes: never told of a waking', async () => {
    const { onWaking, sleep } = watch()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect([onWaking.mock.calls.length, sleep.woke()]).toEqual([0, false])
  })

  it.each([
    ['just under the least time', STOOD_STILL_MS - 1, false],
    ['the least time', STOOD_STILL_MS, true],
  ])('still for %s', (_name, ms, woke) => {
    const { sleep } = watch()
    sleeps(ms)
    expect(sleep.woke()).toBe(woke)
  })

  it('told within a second of the waking, and at each look until it was acted on', async () => {
    const { onWaking, sleep } = watch()
    sleeps(60_000)
    await vi.advanceTimersByTimeAsync(1_000)
    const first = onWaking.mock.calls.length
    await vi.advanceTimersByTimeAsync(2_000)
    const waits = onWaking.mock.calls.length
    sleep.done()
    await vi.advanceTimersByTimeAsync(60_000)
    expect([first, waits, onWaking.mock.calls.length]).toEqual([1, 3, 3])
  })

  it('a clock that went back tells no sleep from then on', () => {
    const { sleep } = watch()
    sleeps(-1)
    const back = sleep.woke()
    sleeps(60_000)
    expect([back, sleep.woke()]).toEqual([false, false])
  })

  it('closed: no look is left', async () => {
    const { onWaking, sleep } = watch()
    await vi.advanceTimersByTimeAsync(3_000)
    sleep.close()
    expect(vi.getTimerCount()).toBe(0)
    sleeps(60_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(onWaking).not.toHaveBeenCalled()
  })
})
