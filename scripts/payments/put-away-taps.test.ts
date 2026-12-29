// @vitest-environment happy-dom
/**
 * A press that waits in the page's store for the payments code
 * (`lib/payments/storeActions.ts`), when the page is put away and comes back:
 * the code that is ready later takes none of them, and each control says that
 * nothing was sent, until its next press.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paymentsStore, TAP_WAIT_MS } from '@/lib/payments/store'
import { paymentsActions } from '@/lib/payments/storeActions'
import { tokenNames } from './sessionToken'

const PAIR = 'reader-1|s1'
const away = () =>
  window.dispatchEvent(
    Object.assign(new Event('pagehide'), { persisted: true })
  )
const back = () =>
  window.dispatchEvent(
    Object.assign(new Event('pageshow'), { persisted: true })
  )
const tap = (requestId: string) => ({
  requestId,
  at: Date.now(),
  pair: PAIR,
})

beforeEach(() => {
  vi.useFakeTimers()
  tokenNames(PAIR)
  paymentsStore.setAuth('signed-in')
  paymentsActions.claim(PAIR)
})
afterEach(() => {
  back()
  paymentsStore.setAuth('signed-out')
  vi.useRealTimers()
})

describe('a tap that waits for the payments code', () => {
  it('stays on its page: taken once', () => {
    paymentsActions.queueTap('bar', tap('press-1') as never)
    expect(paymentsActions.takeTap('bar', PAIR)?.requestId).toBe('press-1')
    expect(paymentsActions.takeTap('bar', PAIR)).toBeUndefined()
  })

  it('the page was put away: never taken, each control says so once, and a new press is taken', () => {
    paymentsActions.queueTap('bar', tap('press-1') as never)
    paymentsActions.queueTap('dock', tap('press-2') as never)
    away()
    expect(paymentsStore.get().queuedTaps).toEqual({})
    back()
    expect(paymentsActions.takeTap('bar', PAIR)).toBeUndefined()
    expect(paymentsActions.takeTap('dock', PAIR)).toBeUndefined()
    expect(paymentsStore.get().missedTaps).toEqual({ bar: true, dock: true })
    paymentsActions.queueTap('bar', tap('press-3') as never)
    expect(paymentsStore.get().missedTaps).toEqual({ dock: true })
    vi.advanceTimersByTime(1_000)
    expect(paymentsActions.takeTap('bar', PAIR)?.requestId).toBe('press-3')
  })

  it('the time limit of the dropped press ends nothing of the next one', () => {
    paymentsActions.queueTap('bar', tap('press-1') as never)
    vi.advanceTimersByTime(1_000)
    away()
    back()
    paymentsActions.queueTap('bar', tap('press-2') as never)
    // The limit of the first press would have ended here.
    vi.advanceTimersByTime(TAP_WAIT_MS - 500)
    expect(Object.keys(paymentsStore.get().queuedTaps)).toEqual(['bar'])
  })
})

describe('"Send" on a tip that waits for its reader', () => {
  it('pressed before the page was put away: no engine sends it', () => {
    paymentsActions.sendWaiting('w-1')
    expect(paymentsStore.get().waitingSends).toHaveLength(1)
    away()
    back()
    expect(paymentsStore.get().waitingSends).toEqual([])
    paymentsActions.sendWaiting('w-1')
    expect(paymentsStore.get().waitingSends).toHaveLength(1)
  })
})
