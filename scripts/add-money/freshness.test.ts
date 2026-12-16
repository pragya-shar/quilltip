import { describe, expect, it } from 'vitest'
import {
  MAX_TIME_MARGIN_MS,
  STALE_MS,
  needsNewRequest,
} from '@/lib/addMoney/freshness'

const AT = Date.UTC(2026, 10, 28, 12, 0, 0)
const prepared = { maxTime: Math.floor(AT / 1000) + 300 }

describe('a request is prepared again before the wallet is asked', () => {
  it('when the review is older than its limit', () => {
    expect(needsNewRequest(prepared, AT, AT + STALE_MS)).toBe(false)
    expect(needsNewRequest(prepared, AT, AT + STALE_MS + 1)).toBe(true)
  })

  it('when the request is close to its time bound, however recent the review', () => {
    // Shown again a moment ago (a wallet connected), prepared long before.
    const shownAgain = prepared.maxTime * 1000 - MAX_TIME_MARGIN_MS
    expect(needsNewRequest(prepared, shownAgain, shownAgain)).toBe(false)
    expect(needsNewRequest(prepared, shownAgain, shownAgain + 1)).toBe(true)
  })

  it('when the time bound has passed', () => {
    expect(
      needsNewRequest(prepared, AT, prepared.maxTime * 1000 + 600_000)
    ).toBe(true)
  })
})
