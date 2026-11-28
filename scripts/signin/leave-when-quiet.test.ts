import { describe, expect, it, vi } from 'vitest'
import {
  UNLOAD_PROBE,
  leaveWhenQuiet,
  wouldWarn,
} from '@/lib/auth/leaveWhenQuiet'

/** A page with an unload guard that warns while `busy()` is true. */
function pageWithGuard(busy: () => boolean) {
  const target = new EventTarget()
  target.addEventListener('beforeunload', (event) => {
    if (busy()) event.preventDefault()
  })
  return target
}

describe('leaving the sign-in page', () => {
  it('waits while a guard on the page would warn, then goes', async () => {
    let busy = true
    setTimeout(() => (busy = false), 120)
    const go = vi.fn()
    const started = Date.now()
    await leaveWhenQuiet(
      go,
      2_000,
      pageWithGuard(() => busy)
    )
    expect(go).toHaveBeenCalledTimes(1)
    expect(Date.now() - started).toBeGreaterThanOrEqual(100)
  })

  it('goes at the limit if a guard never stops warning', async () => {
    const go = vi.fn()
    const started = Date.now()
    await leaveWhenQuiet(
      go,
      150,
      pageWithGuard(() => true)
    )
    expect(go).toHaveBeenCalledTimes(1)
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('goes at once when nothing would warn, or with no page', async () => {
    const go = vi.fn()
    await leaveWhenQuiet(
      go,
      2_000,
      pageWithGuard(() => false)
    )
    await leaveWhenQuiet(go, 2_000, null)
    expect(go).toHaveBeenCalledTimes(2)
  })

  it('waiting for a guard, a page quiet so far waits for it to begin and end', async () => {
    // The refresh begins 60 ms in and runs 80 ms: quiet at the start is
    // not enough.
    const t0 = Date.now()
    const busy = () => {
      const at = Date.now() - t0
      return at >= 60 && at < 140
    }
    const go = vi.fn()
    await leaveWhenQuiet(go, 2_000, pageWithGuard(busy), 600)
    expect(go).toHaveBeenCalledTimes(1)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140)
    expect(Date.now() - t0).toBeLessThan(600)
  })

  it('waiting for a guard, sees a refresh of about 10 ms and goes after it, not at the end of the wait', async () => {
    const t0 = Date.now()
    const busy = () => {
      const at = Date.now() - t0
      return at >= 20 && at < 32
    }
    const go = vi.fn()
    await leaveWhenQuiet(go, 2_000, pageWithGuard(busy), 600)
    expect(go).toHaveBeenCalledTimes(1)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(32)
    expect(Date.now() - t0).toBeLessThan(300)
  })

  it('waiting for a guard that never begins, goes once the wait is over', async () => {
    const go = vi.fn()
    const t0 = Date.now()
    await leaveWhenQuiet(
      go,
      2_000,
      pageWithGuard(() => false),
      120
    )
    expect(go).toHaveBeenCalledTimes(1)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(100)
    expect(Date.now() - t0).toBeLessThan(1_000)
  })

  it('asks without silencing anything: the guard still warns on a real unload', () => {
    const target = pageWithGuard(() => true)
    expect(wouldWarn(target)).toBe(true)
    expect(wouldWarn(target)).toBe(true)
  })

  it('marks each event it dispatches, so a listener can tell it from a real unload', () => {
    const target = new EventTarget()
    const seen: boolean[] = []
    target.addEventListener('beforeunload', (event) =>
      seen.push(UNLOAD_PROBE in event)
    )
    wouldWarn(target)
    target.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    expect(seen).toEqual([true, false])
  })
})
