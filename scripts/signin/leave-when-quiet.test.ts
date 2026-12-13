import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AWAIT_PROBE_EVERY_MS,
  PROBE_EVERY_MS,
  QUIET_WAIT_MS,
  REFRESH_START_WAIT_MS,
  UNLOAD_PROBE,
  leaveWhenQuiet,
  wouldWarn,
} from '@/lib/auth/leaveWhenQuiet'
import { goBackPlan } from '@/components/signin/goBack'

// Every wait here is on a fake clock: a loaded machine cannot stretch a
// check past the moment it should see.
beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** Runs the fake clock until a wait ends; how long it took, in ms. */
async function timeOf(wait: Promise<void>): Promise<number | null> {
  const started = Date.now()
  let took: number | null = null
  void wait.then(() => (took = Date.now() - started))
  await vi.advanceTimersByTimeAsync(3_000)
  return took
}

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
    const took = await timeOf(
      leaveWhenQuiet(
        go,
        2_000,
        pageWithGuard(() => busy)
      )
    )
    expect(go).toHaveBeenCalledTimes(1)
    expect(took).toBeGreaterThanOrEqual(120)
    expect(took).toBeLessThanOrEqual(120 + PROBE_EVERY_MS)
  })

  it('goes at the limit if a guard never stops warning', async () => {
    const go = vi.fn()
    const took = await timeOf(
      leaveWhenQuiet(
        go,
        150,
        pageWithGuard(() => true)
      )
    )
    expect(go).toHaveBeenCalledTimes(1)
    expect(took).toBe(150)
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
    const took = await timeOf(
      leaveWhenQuiet(go, 2_000, pageWithGuard(busy), 600)
    )
    expect(go).toHaveBeenCalledTimes(1)
    expect(took).toBeGreaterThanOrEqual(140)
    expect(took).toBeLessThan(600)
  })

  it('waiting for a guard, sees a refresh of about 10 ms and goes after it, not at the end of the wait', async () => {
    // On the suite's fake clock: a loaded machine cannot stretch the 10 ms
    // window past the checks that should see it.
    vi.useFakeTimers()
    try {
      const t0 = Date.now()
      const busy = () => {
        const at = Date.now() - t0
        // About 10 ms, between two checks PROBE_EVERY_MS apart.
        return at >= 26 && at < 36
      }
      let wentAt: number | null = null
      const go = vi.fn(() => (wentAt = Date.now() - t0))
      const left = leaveWhenQuiet(go, 2_000, pageWithGuard(busy), 600)
      await vi.advanceTimersByTimeAsync(2_000)
      await left
      expect(go).toHaveBeenCalledTimes(1)
      // After the refresh ends: at the first check once it is over, long
      // before the 600 ms wait would end.
      expect(wentAt).toBeGreaterThanOrEqual(36)
      expect(wentAt).toBeLessThanOrEqual(
        36 + PROBE_EVERY_MS + AWAIT_PROBE_EVERY_MS
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('waiting for a guard that never begins, goes once the wait is over', async () => {
    const go = vi.fn()
    const took = await timeOf(
      leaveWhenQuiet(
        go,
        2_000,
        pageWithGuard(() => false),
        120
      )
    )
    expect(go).toHaveBeenCalledTimes(1)
    expect(took).toBe(120)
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

describe('going back after a sign-in', () => {
  it('is decided and navigated on the resolved path', () => {
    const shell = (path: string) => path === '/pocket'
    expect(goBackPlan('/today/../pocket', shell)).toEqual({
      kind: 'in-app',
      target: '/pocket',
    })
    expect(goBackPlan('/pocket/%2e%2e/dashboard/stats?x=1', shell)).toEqual({
      kind: 'full-load',
      target: '/dashboard/stats?x=1',
      limitMs: 2_000,
      awaitGuardMs: 600,
    })
    expect(goBackPlan('//evil.example/x', shell).target).toBe('/')
    // Resolved, these would be "//evil.example": the plan goes home.
    for (const path of [
      '/..//evil.example/x',
      '/%2e%2e//evil.example/x',
      '/a/..//evil.example',
      '/.//evil.example',
    ]) {
      const plan = goBackPlan(path, shell)
      expect(plan.target, path).toBe('/')
    }
    // Shell paths are not the only ones checked.
    expect(goBackPlan('/..//evil.example/x', () => true)).toEqual({
      kind: 'in-app',
      target: '/',
    })
  })

  it('waits 600 ms for the refresh to begin and 2 s in all', () => {
    expect(REFRESH_START_WAIT_MS).toBe(600)
    expect(QUIET_WAIT_MS).toBe(2_000)
  })
})

describe('asking every 4 ms while waiting for the refresh to begin', () => {
  it('sees a refresh of 4 ms that 25 ms questions would miss', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    try {
      vi.setSystemTime(0)
      // The refresh runs from 5 ms to 9 ms.
      const busy = () => {
        const at = Date.now()
        return at >= 5 && at < 9
      }
      const go = vi.fn()
      const done = leaveWhenQuiet(go, 2_000, pageWithGuard(busy), 600)
      await vi.advanceTimersByTimeAsync(100)
      await done
      expect(go).toHaveBeenCalledTimes(1)
      // Seen, so it left just after the refresh, not at 600 ms.
      expect(Date.now()).toBeLessThan(600)
      expect(AWAIT_PROBE_EVERY_MS).toBe(4)
    } finally {
      vi.useRealTimers()
    }
  })
})
