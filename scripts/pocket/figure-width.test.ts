import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CENTS_SIZE,
  figureWidthStyle,
  moneyWidth,
  tokenWidth,
  TRACK,
} from '@/components/pocket/figureWidth'

const money = (display: string, converted = false) => ({
  cents: 0,
  display,
  converted,
})

/** A receipt's room for its amount at 200% text on a 320 px screen, and the
 * size an amount has there (pocket.css). */
const ROOM = 198
const SIZE = 44

describe('the width of a large amount', () => {
  it('leaves a short amount its size on the narrowest screen', () => {
    for (const amount of ['$0.70', '$0.6825', '$0.975', '$12.50', '$12.1875'])
      expect(ROOM / moneyWidth(money(amount))!, amount).toBeGreaterThan(SIZE)
  })

  it('makes a long amount smaller there', () => {
    expect(ROOM / moneyWidth(money('$0.24375'))!).toBeLessThan(SIZE)
  })

  it('is at least the width in a wide serif', () => {
    // Measured in DejaVu Serif at a weight of 600, with the letter spacing.
    expect(moneyWidth(money('$0.24375'))).toBeGreaterThan(4.98)
    // Measured in Verdana, which has the widest figures.
    expect(tokenWidth('119.9484795 XLM')).toBeGreaterThan(7.47)
  })

  it('counts the sign of a conversion, and small cents at their own size', () => {
    const exact = moneyWidth(money('$1,234.56'))!
    expect(moneyWidth(money('$1,234.56', true))).toBeCloseTo(exact + 0.6)
    expect(exact).toBeLessThan(moneyWidth(money('$123,456'))!)
  })

  it('counts a token amount without the token’s name', () => {
    expect(tokenWidth('119.9484795 XLM')).toBe(tokenWidth('119.9484795'))
  })

  it('says nothing of an amount that is not known', () => {
    expect(figureWidthStyle(moneyWidth(null))).toBeUndefined()
    expect(figureWidthStyle(moneyWidth(money('soon')))).toBeUndefined()
  })

  it('uses the sizes the style draws with', () => {
    const tokens = readFileSync('system/tokens.css', 'utf8')
    expect(tokens).toContain(`--qt-money-cents-size: ${CENTS_SIZE}em;`)
    expect(tokens).toContain(`--qt-track-money: ${TRACK}em;`)
  })
})
