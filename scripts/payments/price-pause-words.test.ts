/**
 * The words for tips paused by a price too far from the remembered one
 * (lib/payments/pricePause.ts): no time, no cause, no word of loss or gain.
 */
import { describe, expect, it } from 'vitest'
import {
  PRICE_PAUSE_AT_PRESS,
  PRICE_PAUSE_BALANCE_WORDS,
  PRICE_PAUSE_FIGURE,
  PRICE_PAUSE_NOT_SENT,
  PRICE_PAUSE_WORDS,
} from '@/lib/payments/pricePause'

const ALL = [
  PRICE_PAUSE_WORDS,
  PRICE_PAUSE_BALANCE_WORDS,
  PRICE_PAUSE_AT_PRESS,
  PRICE_PAUSE_NOT_SENT,
  PRICE_PAUSE_FIGURE,
]

describe('the price pause words', () => {
  it('are the ruled sentences', () => {
    expect(PRICE_PAUSE_WORDS).toBe(
      'Tips from your balance are paused on this device for now.'
    )
    expect(PRICE_PAUSE_FIGURE).toBe(
      'This figure uses the last price this device accepted.'
    )
    expect(PRICE_PAUSE_BALANCE_WORDS).toBe(
      'Tips from your balance are paused on this device for now. This figure uses the last price this device accepted.'
    )
    expect(PRICE_PAUSE_AT_PRESS).toBe(
      'Tips from your balance are paused on this device for now. Nothing was sent. You were not charged.'
    )
  })

  it('say nothing about sending before a press', () => {
    expect(PRICE_PAUSE_WORDS).not.toMatch(/sent|charged/i)
  })

  it('name no time, no cause, and no word of loss or gain', () => {
    for (const words of ALL) {
      expect(words).not.toMatch(/\d|until|tomorrow|because/i)
      expect(words).not.toMatch(/dropped|rose|lost|gained/i)
    }
  })
})
