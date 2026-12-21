import { describe, expect, it } from 'vitest'
import { usedLine } from '@/components/pocket/money/QuickTipsPanel'
import { centsToBaseUnits } from '@/lib/payments/money'

const XLM = 10_000_000
const xlm = (n: number) => String(n * XLM)

describe('how much of a quick-tips limit is used', () => {
  for (const price of [0.07, 0.123, 0.1235, 0.1273, 0.33, 0.6])
    it(`a $50 limit used in full reads as $50.00 of $50.00 at ${price} dollars a Lumen`, () => {
      // The limit as it is set: $50 in stroops, floored.
      const limit = centsToBaseUnits(5000, price).toString()
      expect(usedLine(limit, limit, price)).toMatch(
        /\(≈ \$50\.00 of \$50\.00\)$/
      )
    })

  it('a stroop short of the whole limit still reads by the same rule', () => {
    const limit = centsToBaseUnits(5000, 0.123)
    expect(
      usedLine((limit - BigInt(1)).toString(), limit.toString(), 0.123)
    ).toMatch(/\(≈ \$50\.00 of \$50\.00\)$/)
  })

  it('reads a part used and the limit at today’s price', () => {
    expect(usedLine(xlm(3), xlm(50), 0.1273)).toBe(
      'Used 3 of 50 XLM (≈ $0.38 of $6.37)'
    )
    // 12 XLM is $1.5276: the nearest cent, as the limit beside it.
    expect(usedLine(xlm(12), xlm(50), 0.1273)).toBe(
      'Used 12 of 50 XLM (≈ $1.53 of $6.37)'
    )
    expect(usedLine('0', xlm(50), 0.1273)).toBe(
      'Used 0 of 50 XLM (≈ $0.00 of $6.37)'
    )
  })

  it('states lumens alone without a price, and nothing without both amounts', () => {
    expect(usedLine(xlm(3), xlm(50), null)).toBe('Used 3 of 50 XLM')
    expect(usedLine(xlm(3), xlm(50), 0)).toBe('Used 3 of 50 XLM')
    expect(usedLine(null, xlm(50), 0.1273)).toBeNull()
    expect(usedLine(xlm(3), null, 0.1273)).toBeNull()
  })
})
