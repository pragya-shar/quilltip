/**
 * The bounds this browser signs a balance tip inside
 * (lib/payments/signBounds.ts), and the worst a press can cost when every
 * server answer is chosen against the reader.
 */
import { describe, expect, it } from 'vitest'
import {
  PRICE_MAX_USD,
  PRICE_MIN_USD,
  allowedFactor,
  maxAmountFor,
  notePrice,
  priceForBuildToken,
  priceRefusal,
  readPriceMemory,
  signingBounds,
} from '@/lib/payments/signBounds'
import { baseUnitsToCents } from '@/lib/payments/money'

const DAY = 24 * 60 * 60 * 1000
const NOW = 1_800_000_000_000
const TOKEN = 'C-token'

function memoryStore() {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  }
}

describe('the price', () => {
  it('is refused outside the fixed range, with or without a memory', () => {
    for (const usd of [0, -1, PRICE_MIN_USD / 2, PRICE_MAX_USD * 1.01, NaN])
      expect(priceRefusal(usd, null, NOW)).toBe('price_out_of_bounds')
    expect(priceRefusal(PRICE_MIN_USD, null, NOW)).toBeNull()
    expect(priceRefusal(PRICE_MAX_USD, null, NOW)).toBeNull()
  })

  it('may move 1.5× within a day of the memory, 2× within a week, 4× after', () => {
    const at = (age: number) => ({ usd: 0.1, at: NOW - age })
    expect(priceRefusal(0.1 / 1.5, at(DAY), NOW)).toBeNull()
    expect(priceRefusal(0.1 / 1.51, at(DAY), NOW)).toBe('price_out_of_bounds')
    expect(priceRefusal(0.1 * 1.51, at(DAY), NOW)).toBe('price_out_of_bounds')
    expect(priceRefusal(0.1 / 2, at(7 * DAY), NOW)).toBeNull()
    expect(priceRefusal(0.1 / 2.01, at(7 * DAY), NOW)).toBe(
      'price_out_of_bounds'
    )
    expect(priceRefusal(0.1 / 4, at(8 * DAY), NOW)).toBeNull()
    expect(priceRefusal(0.1 / 4.01, at(8 * DAY), NOW)).toBe(
      'price_out_of_bounds'
    )
    expect(allowedFactor(0)).toBe(1.5)
  })

  it('is remembered per reader only when it passes; a refused price never moves the memory', () => {
    const store = memoryStore()
    notePrice('u', 0.1, NOW, store)
    expect(readPriceMemory('u', store)).toEqual({ usd: 0.1, at: NOW })
    notePrice('u', 0.01, NOW + 1, store)
    expect(readPriceMemory('u', store)).toEqual({ usd: 0.1, at: NOW })
    notePrice('u', 0.12, NOW + 2, store)
    expect(readPriceMemory('u', store)).toEqual({ usd: 0.12, at: NOW + 2 })
    expect(readPriceMemory('v', store)).toBeNull()
  })

  it('reads a stored memory that is not a plausible price as none', () => {
    const store = memoryStore()
    store.setItem('quilltip-price-memory:u', '{"usd":1000,"at":1}')
    expect(readPriceMemory('u', store)).toBeNull()
    store.setItem('quilltip-price-memory:u', 'not json')
    expect(readPriceMemory('u', store)).toBeNull()
  })
})

describe('the token', () => {
  const session = {
    prices: [{ token: 'xlm', usd: 0.12 }],
    tokens: [{ token: 'xlm', contractId: TOKEN }],
  }

  it('is the one this build names, or nothing is priced', () => {
    expect(priceForBuildToken(session, TOKEN)).toEqual({
      usd: 0.12,
      contractId: TOKEN,
    })
    expect(priceForBuildToken(session, 'C-other')).toEqual({
      refused: 'wrong_token',
    })
    expect(priceForBuildToken(session, undefined)).toEqual({
      refused: 'wrong_token',
    })
  })
})

describe('the bounds for a press', () => {
  const entry = {
    amountCents: 100,
    priceUsd: 0.12,
    priceToken: TOKEN,
    payTo: 'GWRITER',
  }
  const build = { tokenContractId: TOKEN }

  it('are the writer from the page and 1.1× the cents at the checked price', () => {
    expect(signingBounds(entry, build, null, NOW)).toEqual({
      maxAmount: maxAmountFor(100, 0.12),
      writer: 'GWRITER',
    })
    // 1.1 × $1.00 at the checked price, floored.
    expect(baseUnitsToCents(maxAmountFor(100, 0.12), 0.12)).toBe(109)
  })

  it('refuse an entry missing any fact (one an earlier build saved)', () => {
    expect(
      signingBounds({ ...entry, priceToken: undefined }, build, null, NOW)
    ).toEqual({ refused: 'wrong_token' })
    expect(
      signingBounds({ ...entry, priceUsd: undefined }, build, null, NOW)
    ).toEqual({ refused: 'price_out_of_bounds' })
    expect(
      signingBounds({ ...entry, payTo: undefined }, build, null, NOW)
    ).toEqual({ refused: 'wrong_writer' })
    expect(
      signingBounds(entry, { tokenContractId: undefined }, null, NOW)
    ).toEqual({ refused: 'wrong_token' })
  })
})

/**
 * The worst a single press can cost, in cents at the true price, when the
 * server names the lowest price this browser still accepts and the largest
 * amount the bound allows. The reader chose $1.00; the true price is the
 * one remembered.
 */
describe('the worst case per press', () => {
  const truePrice = 0.12
  const worst = (lowestAccepted: number) =>
    baseUnitsToCents(maxAmountFor(100, lowestAccepted), truePrice)

  it('with a memory from today: at most $1.65 for a $1.00 tip', () => {
    const memory = { usd: truePrice, at: NOW - DAY }
    const lowest = truePrice / 1.5
    expect(priceRefusal(lowest, memory, NOW)).toBeNull()
    expect(worst(lowest)).toBeLessThanOrEqual(165)
  })

  it('with a memory from this week: at most $2.20', () => {
    const memory = { usd: truePrice, at: NOW - 7 * DAY }
    const lowest = truePrice / 2
    expect(priceRefusal(lowest, memory, NOW)).toBeNull()
    expect(worst(lowest)).toBeLessThanOrEqual(220)
  })

  it('with an older memory: at most $4.40', () => {
    const memory = { usd: truePrice, at: NOW - 30 * DAY }
    const lowest = truePrice / 4
    expect(priceRefusal(lowest, memory, NOW)).toBeNull()
    expect(worst(lowest)).toBeLessThanOrEqual(440)
  })

  it('with no memory: the fixed range alone, at most 1.1 × true price / $0.01', () => {
    expect(priceRefusal(PRICE_MIN_USD, null, NOW)).toBeNull()
    // At $0.12 per XLM: $13.20 for a $1.00 tip.
    expect(worst(PRICE_MIN_USD)).toBeLessThanOrEqual(1320)
  })
})
