/**
 * The words for tips paused by a price that moved too far
 * (lib/payments/pricePause.ts), in the reader's own time.
 */
import { describe, expect, it } from 'vitest'
import {
  PRICE_PAUSE_NOT_SENT,
  pricePauseWords,
} from '@/lib/payments/pricePause'

describe('the price pause', () => {
  it('names the time it ends, today or tomorrow', () => {
    const now = new Date(2026, 10, 30, 9, 0).getTime()
    const today = pricePauseWords(new Date(2026, 10, 30, 14, 20).getTime(), now)
    expect(today).toMatch(
      /^Tips from your balance are paused on this device until .+, because the XLM price moved sharply\.$/
    )
    expect(today).not.toContain('tomorrow')
    expect(
      pricePauseWords(new Date(2026, 11, 1, 8, 5).getTime(), now)
    ).toContain(' tomorrow, because')
    expect(PRICE_PAUSE_NOT_SENT).toBe('Nothing was sent. You were not charged.')
  })
})
