import { describe, expect, it } from 'vitest'
import {
  TokenAmountError,
  isConverted,
  sumInDollars,
  toBaseUnits,
  toCents,
  usablePrice,
} from '../../lib/tokens/amounts'
import { registryFor, tokenById } from '../../lib/tokens/registry'
import {
  centsFromBaseUnits,
  centsToStroops,
} from '../../convex/lib/chain/tabLedger'

const testnet = registryFor('TESTNET')
const xlm = tokenById(testnet, 'xlm')!
const usdc = tokenById(testnet, 'usdc')!
const PRICES = [0.1273, 0.09, 0.3333, 1, 12.5, 0.000123]

describe('a dollar token', () => {
  it('converts cents to base units exactly, with no price', () => {
    expect(toBaseUnits(1, usdc)).toBe(BigInt(100_000))
    expect(toBaseUnits(100, usdc)).toBe(BigInt(10_000_000))
    expect(toBaseUnits(500, usdc)).toBe(BigInt(50_000_000))
    expect(toBaseUnits(1_000_000, usdc)).toBe(BigInt(100_000_000_000))
    // A price, even a wrong one, changes nothing.
    expect(toBaseUnits(100, usdc, 0.5)).toBe(BigInt(10_000_000))
    expect(toBaseUnits(100, usdc, null)).toBe(BigInt(10_000_000))
  })

  it('reads base units back as the same cents, never as a conversion', () => {
    for (const cents of [1, 7, 99, 100, 250, 12_345, 1_000_000]) {
      expect(toCents(toBaseUnits(cents, usdc), usdc)).toEqual({
        cents,
        converted: false,
      })
    }
    // The 97.5% share of a $1 tip: 9,750,000 base units, 97.5 cents.
    expect(toCents(BigInt(9_750_000), usdc)!.cents).toBe(97.5)
    expect(toCents(BigInt(-5), usdc)!.cents).toBe(0)
    expect(isConverted(usdc)).toBe(false)
  })

  it('splits 97.5 and 2.5 with no remainder for every whole-cent tip', () => {
    for (let cents = 1; cents <= 2_000; cents++) {
      const gross = toBaseUnits(cents, usdc)
      const fee = (gross * BigInt(250)) / BigInt(10_000)
      expect((gross * BigInt(250)) % BigInt(10_000)).toBe(BigInt(0))
      expect(
        toCents(gross - fee, usdc)!.cents + toCents(fee, usdc)!.cents
      ).toBe(cents)
    }
  })
})

describe('a token whose value moves', () => {
  it('needs a usable price', () => {
    for (const price of [undefined, null, 0, -1, Number.NaN, Infinity]) {
      expect(usablePrice(price)).toBe(false)
      expect(() => toBaseUnits(100, xlm, price)).toThrow(TokenAmountError)
      expect(toCents(BigInt(10_000_000), xlm, price)).toBe(null)
    }
    expect(isConverted(xlm)).toBe(true)
  })

  it('gives the figures the ledger gives, rounded down', () => {
    for (const price of PRICES) {
      for (const cents of [1, 10, 50, 100, 137, 500, 99_999, 1_000_000]) {
        const base = toBaseUnits(cents, xlm, price)
        expect(base).toBe(centsToStroops(cents, price))
        expect(toCents(base, xlm, price)).toEqual({
          cents: centsFromBaseUnits(base, price),
          converted: true,
        })
        // Never more than the dollar amount.
        expect(toCents(base, xlm, price)!.cents).toBeLessThanOrEqual(cents)
      }
    }
  })
})

describe('amount checks', () => {
  it('refuses an amount that is not a whole number of cents in range', () => {
    for (const cents of [0, -1, 0.5, 1_000_001, Number.NaN, Infinity]) {
      for (const token of [usdc, xlm]) {
        const error = (() => {
          try {
            toBaseUnits(cents, token, 0.1273)
          } catch (e) {
            return e
          }
        })()
        expect(error).toBeInstanceOf(TokenAmountError)
        expect((error as TokenAmountError).code).toBe('invalid-amount')
      }
    }
  })
})

describe('the balance as one figure in dollars', () => {
  const prices = { xlm: 0.1273 }
  const units = (n: number) => BigInt(Math.round(n * 10_000_000))

  it('is exact when all the money is in dollar tokens', () => {
    expect(
      sumInDollars(
        [
          { token: usdc, baseUnits: units(18.4) },
          { token: xlm, baseUnits: BigInt(0) },
        ],
        {}
      )
    ).toEqual({ cents: 1840, converted: false, unpriced: [] })
  })

  it('is a conversion as soon as a moving token holds money', () => {
    const sum = sumInDollars(
      [
        { token: usdc, baseUnits: units(5) },
        { token: xlm, baseUnits: units(100) },
      ],
      prices
    )
    expect(sum).toEqual({ cents: 500 + 1273, converted: true, unpriced: [] })
    expect(
      sumInDollars([{ token: xlm, baseUnits: units(100) }], prices)
    ).toEqual({ cents: 1273, converted: true, unpriced: [] })
  })

  it('names a part it cannot price and leaves it out of the sum', () => {
    expect(
      sumInDollars([
        { token: usdc, baseUnits: units(5) },
        { token: xlm, baseUnits: units(100) },
      ])
    ).toEqual({ cents: 500, converted: false, unpriced: ['xlm'] })
  })

  it('is zero and exact with nothing held', () => {
    expect(sumInDollars([])).toEqual({
      cents: 0,
      converted: false,
      unpriced: [],
    })
  })
})
