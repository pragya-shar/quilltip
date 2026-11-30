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
  pricePausedUntil,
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

  it('holds its value and time for a day: a note inside the day changes nothing', () => {
    const store = memoryStore()
    notePrice('GREADER', 0.1, NOW, store)
    expect(readPriceMemory('GREADER', store)).toEqual({ usd: 0.1, at: NOW })
    notePrice('GREADER', 0.12, NOW + DAY - 1, store)
    expect(readPriceMemory('GREADER', store)).toEqual({ usd: 0.1, at: NOW })
    // A day on, a price that passes the check against it takes its place.
    notePrice('GREADER', 0.12, NOW + DAY, store)
    expect(readPriceMemory('GREADER', store)).toEqual({
      usd: 0.12,
      at: NOW + DAY,
    })
    // A refused price never moves it.
    notePrice('GREADER', 0.01, NOW + 3 * DAY, store)
    expect(readPriceMemory('GREADER', store)?.usd).toBe(0.12)
  })

  it('cannot be walked down by many answers in a day', () => {
    const store = memoryStore()
    notePrice('GREADER', 0.127328, NOW, store)
    let usd = 0.127328
    for (let k = 1; k <= 7; k++) {
      usd = Math.max(PRICE_MIN_USD, usd / 1.5)
      notePrice('GREADER', usd, NOW + k * 1000, store)
    }
    const memory = readPriceMemory('GREADER', store)
    expect(memory).toEqual({ usd: 0.127328, at: NOW })
    // A press at the walked price is refused.
    expect(
      signingBounds(
        {
          amountCents: 100,
          priceUsd: usd,
          priceToken: TOKEN,
          payTo: 'GWRITER',
        },
        { tokenContractId: TOKEN },
        memory,
        NOW + 8000
      )
    ).toEqual({ refused: 'price_out_of_bounds' })
  })

  it('is kept per reader address: another address finds none', () => {
    const store = memoryStore()
    notePrice('GREADER', 0.1, NOW, store)
    expect(readPriceMemory('GOTHER', store)).toBeNull()
  })

  it('pauses tips until the memory’s day ends when an honest price moves too far, then lets them through', () => {
    const memory = { usd: 0.12, at: NOW }
    for (const hours of [1, 12, 23.9])
      expect(pricePausedUntil(0.07, memory, NOW + hours * 3_600_000)).toBe(
        NOW + DAY
      )
    expect(pricePausedUntil(0.07, memory, NOW + DAY + 1)).toBeNull()
    expect(pricePausedUntil(0.11, memory, NOW + 1)).toBeNull()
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
 * What bounds one press when every server answer is chosen against the
 * reader: the memory, which the server's answers can move at most once a
 * day, and with no memory the fixed range alone.
 */
describe('the bound per press', () => {
  const truePrice = 0.12
  const worth = (price: number) =>
    baseUnitsToCents(maxAmountFor(100, price), truePrice)

  it('with a memory from today, a price 1.5× lower is the lowest accepted: $1.65 for a $1.00 tip', () => {
    const memory = { usd: truePrice, at: NOW - 1000 }
    expect(priceRefusal(truePrice / 1.5, memory, NOW)).toBeNull()
    expect(priceRefusal(truePrice / 1.51, memory, NOW)).toBe(
      'price_out_of_bounds'
    )
    expect(worth(truePrice / 1.5)).toBeLessThanOrEqual(165)
  })

  it('with no memory, the fixed range alone: 1.1 × true price ÷ $0.01', () => {
    expect(priceRefusal(PRICE_MIN_USD, null, NOW)).toBeNull()
    // At $0.12 per XLM: $13.20 for a $1.00 tip.
    expect(worth(PRICE_MIN_USD)).toBeLessThanOrEqual(1320)
  })
})
