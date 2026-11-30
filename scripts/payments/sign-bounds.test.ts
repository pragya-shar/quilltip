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
  minAmountFor,
  notePrice,
  priceForBuildToken,
  priceRefusal,
  pricePausedUntil,
  readPriceMemory,
  signingBounds,
  type PriceMemory,
} from '@/lib/payments/signBounds'
import { baseUnitsToCents, centsToBaseUnits } from '@/lib/payments/money'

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
    // A day on, a price near it takes its place.
    notePrice('GREADER', 0.12, NOW + DAY, store)
    expect(readPriceMemory('GREADER', store)).toEqual({
      usd: 0.12,
      at: NOW + DAY,
    })
  })

  it('moves at most 1.5× at each note, whatever the memory’s age', () => {
    for (const age of [DAY, 2 * DAY, 8 * DAY, 30 * DAY]) {
      const store = memoryStore()
      notePrice('GREADER', 0.12, NOW, store)
      notePrice('GREADER', 0.01, NOW + age, store)
      expect(readPriceMemory('GREADER', store)?.usd).toBeCloseTo(0.12 / 1.5, 10)
      const up = memoryStore()
      notePrice('GREADER', 0.12, NOW, up)
      notePrice('GREADER', 9, NOW + age, up)
      expect(readPriceMemory('GREADER', up)?.usd).toBeCloseTo(0.12 * 1.5, 10)
    }
  })

  it('never moves for a price outside the fixed range', () => {
    const store = memoryStore()
    notePrice('GREADER', 0.12, NOW, store)
    notePrice('GREADER', 0.001, NOW + 2 * DAY, store)
    expect(readPriceMemory('GREADER', store)).toEqual({ usd: 0.12, at: NOW })
  })

  it('dates a memory from the future now, so it ends a day later, not never', () => {
    const store = memoryStore()
    notePrice('GREADER', 0.12, NOW + 10 * DAY, store)
    notePrice('GREADER', 0.05, NOW, store)
    expect(readPriceMemory('GREADER', store)).toEqual({ usd: 0.12, at: NOW })
    notePrice('GREADER', 0.1, NOW + DAY, store)
    expect(readPriceMemory('GREADER', store)).toEqual({
      usd: 0.1,
      at: NOW + DAY,
    })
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

  it('are the writer from the page and 1.1× the cents at the checked price, either way', () => {
    expect(signingBounds(entry, build, null, NOW)).toEqual({
      maxAmount: maxAmountFor(100, 0.12),
      minAmount: minAmountFor(100, 0.12),
      writer: 'GWRITER',
    })
    // 1.1 × $1.00 at the checked price, floored.
    expect(baseUnitsToCents(maxAmountFor(100, 0.12), 0.12)).toBe(109)
    // $1.00 ÷ 1.1 at the checked price, floored.
    expect(baseUnitsToCents(minAmountFor(100, 0.12), 0.12)).toBe(90)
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
 * The worst a $1.00 press can cost, at the true price, when every answer is
 * chosen against the reader: each day the server notes the lowest price the
 * memory may move to (1.5× a note), and the press is at the lowest price the
 * memory accepts (1.5× within its day), down to the fixed floor.
 */
describe('the worst case per press', () => {
  const truePrice = 0.127328
  const worstOnDay = (day: number) => {
    const store = memoryStore()
    notePrice('GREADER', truePrice, NOW, store)
    let usd = truePrice
    for (let d = 1; d < day; d++) {
      usd = Math.max(PRICE_MIN_USD, usd / 1.5)
      notePrice('GREADER', usd, NOW + d * DAY, store)
    }
    const memory = readPriceMemory('GREADER', store)!
    const at = NOW + (day - 1) * DAY + 1000
    const lowest = Math.max(PRICE_MIN_USD, memory.usd / 1.5)
    expect(priceRefusal(lowest, memory, at)).toBeNull()
    return baseUnitsToCents(maxAmountFor(100, lowest), truePrice)
  }

  it('is $1.64 on the first day, $3.71 on the third, $14.00 on the seventh, and $14.00 with no memory', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(worstOnDay)).toEqual([
      164, 247, 371, 556, 835, 1252, 1400,
    ])
    expect(priceRefusal(PRICE_MIN_USD, null, NOW)).toBeNull()
    expect(baseUnitsToCents(maxAmountFor(100, PRICE_MIN_USD), truePrice)).toBe(
      1400
    )
  })
})

/**
 * The least a $1.00 press can sign, at the true price, when every answer is
 * chosen against the writer: each day the server notes the highest price the
 * memory may move to (1.5× a note), the press is at the highest price the
 * memory accepts (1.5× within its day), up to the fixed ceiling, and the
 * prepare names the least the floor lets through.
 */
describe('the least per press', () => {
  const truePrice = 0.127328
  const leastOnDay = (day: number) => {
    const store = memoryStore()
    notePrice('GREADER', truePrice, NOW, store)
    let usd = truePrice
    for (let d = 1; d < day; d++) {
      usd = Math.min(PRICE_MAX_USD, usd * 1.5)
      notePrice('GREADER', usd, NOW + d * DAY, store)
    }
    const memory = readPriceMemory('GREADER', store)!
    const at = NOW + (day - 1) * DAY + 1000
    const highest = Math.min(PRICE_MAX_USD, memory.usd * 1.5)
    expect(priceRefusal(highest, memory, at)).toBeNull()
    return baseUnitsToCents(minAmountFor(100, highest), truePrice)
  }

  it('is $0.60 on the first day, $0.26 on the third, $0.05 on the seventh, and $0.01 with no memory', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(leastOnDay)).toEqual([
      60, 40, 26, 17, 11, 7, 5,
    ])
    expect(priceRefusal(PRICE_MAX_USD, null, NOW)).toBeNull()
    expect(baseUnitsToCents(minAmountFor(100, PRICE_MAX_USD), truePrice)).toBe(
      1
    )
  })
})

describe('the pause before a press agrees with the signer', () => {
  const sign = (
    usd: number | undefined,
    memory: PriceMemory | null,
    at: number
  ) =>
    signingBounds(
      {
        amountCents: 100,
        priceToken: TOKEN,
        payTo: 'GWRITER',
        ...(usd === undefined ? {} : { priceUsd: usd }),
      },
      { tokenContractId: TOKEN },
      memory,
      at
    )

  it('pauses exactly when the signer refuses the price, at every age of the memory', () => {
    const prices = [
      0.005,
      0.01,
      0.03,
      0.06,
      0.08,
      0.1,
      0.12,
      0.17,
      0.19,
      0.25,
      0.3,
      0.5,
      9,
      10,
      11,
      Number.NaN,
    ]
    const memories: (PriceMemory | null)[] = [null, { usd: 0.12, at: NOW }]
    const ages = [0, 1, DAY - 1, DAY, DAY + 1, 7 * DAY, 7 * DAY + 1, 30 * DAY]
    for (const usd of prices)
      for (const memory of memories)
        for (const age of ages) {
          const refused = 'refused' in sign(usd, memory, NOW + age)
          expect(
            pricePausedUntil(usd, memory, NOW + age) !== null,
            `${usd} against ${memory?.usd ?? 'none'} at ${age} ms`
          ).toBe(refused)
        }
  })

  it('names the memory’s day end only while the memory holds', () => {
    const memory = { usd: 0.12, at: NOW }
    expect(pricePausedUntil(0.3, memory, NOW + 1)).toBe(NOW + DAY)
    // Past its day: 2.5 times is still refused, with no end known here.
    expect(pricePausedUntil(0.3, memory, NOW + DAY + 1)).toBe(
      Number.POSITIVE_INFINITY
    )
    // An implausible price, with or without a memory.
    expect(pricePausedUntil(20, memory, NOW + 1)).toBe(Number.POSITIVE_INFINITY)
    expect(pricePausedUntil(20, null, NOW)).toBe(Number.POSITIVE_INFINITY)
  })
})

/**
 * The floor refuses a prepare priced more than 1.1 times above the press's
 * price. The session and the prepare read the same cached price, and Convex
 * gives the session a new price before the answer of a prepare that read it:
 * when the floor refuses, the engine already holds the prepare's price.
 * There the pause agrees with the signer: it is on, or a press at that price
 * is signed.
 */
describe('the floor and the pause before a press', () => {
  const press = { priceToken: TOKEN, payTo: 'GWRITER' }
  const build = { tokenContractId: TOKEN }
  const bounds = (
    usd: number,
    cents: number,
    memory: PriceMemory | null,
    at: number
  ) =>
    signingBounds(
      { ...press, amountCents: cents, priceUsd: usd },
      build,
      memory,
      at
    )
  const admits = (b: ReturnType<typeof bounds>, amount: bigint) =>
    !('refused' in b) && amount >= b.minAmount && amount <= b.maxAmount

  it('never refuses a prepare made at the press’s own price', () => {
    const prices = [0.01, 0.0123, 0.05, 0.121279, 0.127328, 0.3, 1, 9.99, 10]
    for (const usd of prices)
      for (const cents of [1, 10, 99, 100, 101, 500, 5000])
        expect(
          admits(bounds(usd, cents, null, NOW), centsToBaseUnits(cents, usd)),
          `${cents} cents at ${usd}`
        ).toBe(true)
  })

  it('refuses only past 1.1 times the press’s price; at that price the engine pauses, or a press is signed', () => {
    const memories: (PriceMemory | null)[] = [
      null,
      { usd: 0.12, at: NOW },
      { usd: 0.12, at: NOW - 2 * DAY },
    ]
    const ratios = [1.05, 1.1, 1.11, 1.2, 1.45, 1.5, 1.51, 2, 3, 10, 100]
    const seen = { refused: 0, paused: 0, signed: 0 }
    const at = NOW + 1000
    for (const memory of memories)
      for (const usd of [0.08, 0.1, 0.12, 0.15, 0.17])
        for (const ratio of ratios) {
          const label = `${usd} × ${ratio} against ${memory?.usd ?? 'none'}`
          const pressed = bounds(usd, 100, memory, at)
          // Refused at the press already: paused before it (the table above).
          if ('refused' in pressed) continue
          const later = usd * ratio
          const named = centsToBaseUnits(100, later)
          if (named >= pressed.minAmount) {
            expect(ratio, label).toBeLessThanOrEqual(1.1)
            continue
          }
          seen.refused++
          expect(ratio, label).toBeGreaterThan(1.1)
          const paused = pricePausedUntil(later, memory, at) !== null
          const signed = admits(bounds(later, 100, memory, at), named)
          expect(paused, label).toBe(!signed)
          if (paused) seen.paused++
          else seen.signed++
        }
    expect(seen.refused).toBeGreaterThan(0)
    expect(seen.paused).toBeGreaterThan(0)
    expect(seen.signed).toBeGreaterThan(0)
  })

  it('a press at the remembered price whose prepare comes back at three times it: refused, with the pause already on', () => {
    const memory = { usd: 0.121279, at: NOW }
    const at = NOW + 1000
    // At the press: the remembered price, no pause.
    expect(pricePausedUntil(0.121279, memory, at)).toBeNull()
    const pressed = bounds(0.121279, 100, memory, at)
    const named = centsToBaseUnits(100, 0.363837)
    expect(named).toBe(BigInt(27_484_835))
    expect(pressed).toMatchObject({
      minAmount: BigInt(74_958_640),
      maxAmount: BigInt(90_699_955),
    })
    expect(admits(pressed, named)).toBe(false)
    // The session's new price, held before the prepare's answer: paused.
    expect(pricePausedUntil(0.363837, memory, at)).toBe(NOW + DAY)
  })
})
