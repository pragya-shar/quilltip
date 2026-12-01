// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeToken } from '../payments/sessionToken'

/**
 * A first tip opening when the page is reloaded: the new page knows it (a
 * record made at the press, cleared at its end), says the tip was not sent
 * and the reader was not charged, sends nothing, and offers no "Add money"
 * while the practice money may still land.
 */

const opening = (id = 'run-1', articleId = 'a1') =>
  ({
    phase: 'opening',
    id,
    articleId,
    passage: null,
    amount: { cents: 100, display: '$1.00', short: '$1' },
    detail: 'Opening your account',
  }) as const

/** A page load: every module fresh, the browser's storage kept. */
async function page(user: string | null = null) {
  vi.resetModules()
  // Signed in as Convex Auth keeps it: the new page reads it.
  writeToken(user ? `${user}|s1` : null)
  return import('@/shell/firstTip')
}

const onWay = () => document.documentElement.hasAttribute('data-gift-on-way')

beforeEach(() => {
  vi.useFakeTimers()
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-gift-on-way')
  document.documentElement.removeAttribute('data-first-tip-end')
})
afterEach(() => {
  vi.useRealTimers()
  window.localStorage.clear()
})

// Each page loads the store and its imports afresh: slow when every unit
// file runs at once.
describe('a reload while the first tip opens', { timeout: 30_000 }, () => {
  it('the new page says not sent, not charged, sends nothing, and holds "Add money" until the gift may no longer land', async () => {
    const before = await page()
    before.firstTipWriter.set(opening())
    const kept = window.localStorage.getItem(before.STARTED_KEY) !== null
    // Reloaded 10 s in, signed in now as the new account.
    vi.advanceTimersByTime(10_000)
    const after = await page('reader-1')
    const restored = after.firstTip.get()
    const heldAtFirst = onWay()
    vi.advanceTimersByTime(after.GIFT_WAIT_MS - 10_000 - 1)
    const heldNearEnd = onWay()
    vi.advanceTimersByTime(2)
    expect({
      kept,
      restored,
      heldAtFirst,
      heldNearEnd,
      heldAfter: onWay(),
      record: window.localStorage.getItem(after.STARTED_KEY),
    }).toEqual({
      kept: true,
      restored: {
        phase: 'refused',
        id: 'run-1',
        articleId: 'a1',
        notSent: true,
        unconfirmed: true,
      },
      heldAtFirst: true,
      heldNearEnd: true,
      heldAfter: false,
      record: null,
    })
  })

  it('a first tip that ended on its page leaves nothing for the next one', async () => {
    const before = await page()
    before.firstTipWriter.set(opening())
    before.firstTipWriter.set({
      phase: 'refused',
      id: 'run-1',
      articleId: 'a1',
    })
    const after = await page('reader-1')
    expect({ state: after.firstTip.get().phase, held: onWay() }).toEqual({
      state: 'idle',
      held: false,
    })
  })

  it('another reader signed in here is told nothing of it', async () => {
    const before = await page('reader-1')
    before.firstTipWriter.set(opening())
    const after = await page('reader-2')
    expect({ state: after.firstTip.get().phase, held: onWay() }).toEqual({
      state: 'idle',
      held: false,
    })
  })

  it('a tip sent after the reload ends the wait', async () => {
    const before = await page()
    before.firstTipWriter.set(opening())
    const after = await page('reader-1')
    const held = onWay()
    after.firstTip.tipSent()
    expect({ held, after: onWay() }).toEqual({ held: true, after: false })
  })
})
