import { describe, expect, it } from 'vitest'
import {
  FEE_MARGIN_STROOPS,
  amountOffer,
  checkOther,
  depositStroops,
  parseDollars,
} from '@/lib/addMoney/amounts'
import { addOperation } from '@/lib/addMoney/operation'
import { baseUnitsToCents, centsToBaseUnits } from '@/lib/payments/money'

const XLM = BigInt(10_000_000)
const xlm = (n: number) => (BigInt(n) * XLM).toString()
// $0.10 a Lumen: 10 XLM is $1.
const base = {
  priceUsd: 0.1,
  balance: '0',
  limits: { minDeposit: xlm(10), maxBalance: xlm(1000) },
  spendable: xlm(10_000),
}

describe('the amounts offered', () => {
  it('shows the segments inside the range, then Other', () => {
    const offer = amountOffer(base)
    expect(offer).toMatchObject({
      kind: 'amounts',
      // The floor is 10 XLM = $1.00; a quarter above it, in whole dollars.
      minCents: 200,
      maxCents: 10_000,
      segments: [1000, 2000, 5000],
      other: true,
      chosen: 1000,
      walletLimited: false,
    })
  })

  it('chooses the segment that covers the tip', () => {
    expect(amountOffer({ ...base, needCents: 1500 })).toMatchObject({
      chosen: 2000,
    })
    expect(amountOffer({ ...base, needCents: 100 })).toMatchObject({
      chosen: 1000,
    })
  })

  it('leaves out amounts the wallet cannot spend, keeping a margin for the fee', () => {
    // 150 XLM spendable, less the margin: about $14.99.
    const offer = amountOffer({ ...base, spendable: xlm(150) })
    expect(offer).toMatchObject({
      kind: 'amounts',
      segments: [1000],
      walletLimited: true,
    })
    if (offer.kind !== 'amounts') throw new Error()
    expect(offer.maxCents).toBe(
      Math.floor(
        (Number(BigInt(xlm(150)) - FEE_MARGIN_STROOPS) / 1e7) * 0.1 * 100
      )
    )
    // The room a deposit is held to is the wallet's, the smaller of the two.
    expect(offer.maxStroops).toBe(
      (BigInt(xlm(150)) - FEE_MARGIN_STROOPS).toString()
    )
  })

  it('leaves out amounts the balance has no room for', () => {
    const offer = amountOffer({ ...base, balance: xlm(850) })
    expect(offer).toMatchObject({
      segments: [1000],
      maxCents: 1500,
      // The balance's room, the smaller of the two here.
      maxStroops: xlm(150),
    })
  })

  it('says the wallet is short when it cannot cover the smallest deposit', () => {
    expect(amountOffer({ ...base, spendable: xlm(5) })).toMatchObject({
      kind: 'wallet-short',
      spendable: xlm(5),
      spendableCents: 50,
    })
    // An account that does not exist yet can spend nothing.
    expect(amountOffer({ ...base, spendable: '0' })).toMatchObject({
      kind: 'wallet-short',
    })
  })

  it('says the balance is full when it cannot take the smallest whole-dollar amount', () => {
    // 15 XLM of room is $1.50, below the $2 smallest amount.
    expect(amountOffer({ ...base, balance: xlm(985) })).toMatchObject({
      kind: 'full',
    })
  })

  it('says the balance is full at its limit', () => {
    expect(amountOffer({ ...base, balance: xlm(995) })).toEqual({
      kind: 'full',
      maxBalanceCents: 10_000,
    })
  })

  it('offers no amount without a price or the limits', () => {
    expect(amountOffer({ ...base, priceUsd: null })).toEqual({
      kind: 'price-unknown',
    })
    expect(amountOffer({ ...base, limits: null })).toEqual({
      kind: 'limits-unknown',
    })
  })

  it('makes the smallest amount a whole dollar a quarter above the floor', () => {
    // 10 XLM at $0.1273 is $1.273; a quarter above is $1.59: the smallest is $2.
    const offer = amountOffer({ ...base, priceUsd: 0.1273 })
    if (offer.kind !== 'amounts') throw new Error()
    expect(offer.minCents).toBe(200)
    // At $0.50 the floor is $5.00; a quarter above is $6.25: $7.
    const high = amountOffer({ ...base, priceUsd: 0.5 })
    if (high.kind !== 'amounts') throw new Error()
    expect(high.minCents).toBe(700)
    expect(
      BigInt(depositStroops(offer.minCents, 0.1273)!)
    ).toBeGreaterThanOrEqual(BigInt(xlm(10)))
  })
})

describe('a typed amount', () => {
  it('reads dollars with up to two decimals', () => {
    expect(parseDollars('12')).toBe(1200)
    expect(parseDollars('$12.5')).toBe(1250)
    expect(parseDollars('12,05')).toBe(1205)
    expect(parseDollars('0')).toBeNull()
    expect(parseDollars('1.234')).toBeNull()
    expect(parseDollars('abc')).toBeNull()
  })

  it('is checked against the range', () => {
    const offer = amountOffer(base)
    if (offer.kind !== 'amounts') throw new Error()
    expect(checkOther(null, offer)).toBe('empty')
    expect(checkOther(199, offer)).toBe('below')
    expect(checkOther(10_001, offer)).toBe('above')
    expect(checkOther(2500, offer)).toBeNull()
  })
})

describe('the deposit for a dollar amount', () => {
  // Every price from $0.08 to $0.60 a Lumen in steps of $0.000137, each
  // with $1, $10, $20 and $50.
  const PRICES: number[] = []
  for (let price = 0.08; price <= 0.6; price += 0.000137) PRICES.push(price)
  const AMOUNTS = [100, 1000, 2000, 5000]
  const pairs = PRICES.flatMap((price) =>
    AMOUNTS.map((cents) => ({ price, cents }))
  )
  const readBack = (stroops: string | bigint, price: number) =>
    baseUnitsToCents(BigInt(stroops), price)
  /** The deposit, where there must be one. */
  const sized = (cents: number, price: number, max?: string | null) => {
    const stroops = depositStroops(cents, price, max)
    if (stroops === null) throw new Error(`no deposit: ${cents} at ${price}`)
    return stroops
  }

  it('covers 15,184 pairs of a price and an amount', () => {
    expect(pairs).toHaveLength(15_184)
  })

  it('reads back as the stated cents at every pair', () => {
    const wrong = pairs.filter(({ price, cents }) => {
      const stroops = depositStroops(cents, price)
      return stroops === null || readBack(stroops, price) !== cents
    })
    expect(wrong).toEqual([])
  })

  it('is above the plain conversion by two stroops at most, never by a cent', () => {
    const wrong = pairs.filter(({ price, cents }) => {
      const plain = centsToBaseUnits(cents, price)
      const over = BigInt(sized(cents, price)) - plain
      // Two stroops, and far under the stroops of one cent at this price.
      return (
        over < BigInt(0) ||
        over > BigInt(2) ||
        over * BigInt(1000) >= centsToBaseUnits(1, price)
      )
    })
    expect(wrong).toEqual([])
  })

  it('the plain conversion alone read back a cent short at 15,180 of the pairs', () => {
    // Why the deposit is sized by its read back: flooring to the stroop,
    // then flooring the cents, lost a cent wherever the two did not divide.
    const short = pairs.filter(
      ({ price, cents }) =>
        readBack(centsToBaseUnits(cents, price), price) < cents
    )
    expect(short).toHaveLength(15_180)
    expect(readBack(centsToBaseUnits(1000, 0.123), 0.123)).toBe(999)
    expect(readBack(sized(1000, 0.123), 0.123)).toBe(1000)
  })

  it('at the largest amount offered, it stays within the room the amount was read from', () => {
    // Rooms that are not a whole number of cents at any of the prices.
    const ROOMS = ['1234567891', '10000000000', '987654321', '4070000003']
    const wrong: string[] = []
    for (const price of PRICES)
      for (const room of ROOMS) {
        const largest = baseUnitsToCents(BigInt(room), price)
        // The smallest amount that reads back is never above the room, so
        // the room, given, refuses nothing and changes nothing.
        const alone = depositStroops(largest, price)
        const within = depositStroops(largest, price, room)
        if (
          alone === null ||
          within !== alone ||
          BigInt(alone) > BigInt(room) ||
          readBack(alone, price) !== largest
        )
          wrong.push(`${price} ${room}: ${alone} ${within}`)
      }
    expect(wrong).toEqual([])
  })

  it('is no deposit when the amount would pass the room (the two read at different prices)', () => {
    const whole = sized(1000, 0.123)
    const room = (BigInt(whole) - BigInt(1)).toString()
    // Never the room in the amount's place: that would read back a cent
    // short of the dollars stated.
    expect(depositStroops(1000, 0.123, room)).toBeNull()
    expect(depositStroops(1000, 0.123, whole)).toBe(whole)
    expect(depositStroops(1000, 0.123, null)).toBe(whole)
  })

  it('is no deposit when no amount in reach reads back as the stated cents', () => {
    // $20.00 at a billionth of a dollar a Lumen: the conversion is past
    // the whole numbers a double holds, a stroop more changes nothing, and
    // it reads back as $19.99. Refused, never sent a cent short.
    const plain = centsToBaseUnits(2000, 1e-9)
    expect(plain.toString()).toBe('199999999999999968')
    expect(readBack(plain, 1e-9)).toBe(1999)
    expect(readBack(plain + BigInt(8), 1e-9)).toBe(1999)
    expect(depositStroops(2000, 1e-9)).toBeNull()
    expect(addOperation({ priceUsd: 1e-9, available: '0' }, 2000, false)).toBe(
      null
    )
  })

  it('is no deposit without a price', () => {
    expect(depositStroops(1000, 0)).toBeNull()
    expect(depositStroops(1000, Number.NaN)).toBeNull()
  })

  it('from the offer to the request: the largest amount is prepared within the offer’s room', () => {
    for (const priceUsd of [0.08, 0.1235, 0.1273, 0.33, 0.6]) {
      const offer = amountOffer({ ...base, priceUsd, balance: '1234567891' })
      if (offer.kind !== 'amounts') throw new Error()
      const op = addOperation(
        { priceUsd, available: '0' },
        offer.maxCents,
        false,
        offer.maxStroops
      )!
      expect(BigInt(op.amount) <= BigInt(offer.maxStroops), `${priceUsd}`).toBe(
        true
      )
      expect(readBack(op.amount, priceUsd), `${priceUsd}`).toBe(offer.maxCents)
      // The balance after, as the review shows it, is the amount stated:
      // this balance is empty.
      expect(readBack(op.balanceAfter, priceUsd), `${priceUsd}`).toBe(
        offer.maxCents
      )
    }
  })

  it('over a balance that holds part of a cent, the balance after can read one cent above the two figures added, never less', () => {
    // A balance from an earlier $10.00 sent as the plain conversion reads
    // "≈ $9.99" at $0.1273. $10.00 more reads "≈ $20.00": the part of a
    // cent already held and the new deposit make a whole cent.
    const held = centsToBaseUnits(1000, 0.1273).toString()
    expect(readBack(held, 0.1273)).toBe(999)
    const op = addOperation({ priceUsd: 0.1273, available: held }, 1000, false)!
    expect(readBack(op.amount, 0.1273)).toBe(1000)
    expect(readBack(op.balanceAfter, 0.1273)).toBe(2000)
    // At every pair, over each such balance: the two figures added, or one
    // cent more.
    const over = new Set<number>()
    for (const { price, cents } of pairs)
      for (const before of AMOUNTS) {
        const held = centsToBaseUnits(before, price).toString()
        const op = addOperation(
          { priceUsd: price, available: held },
          cents,
          false
        )!
        over.add(
          readBack(op.balanceAfter, price) - readBack(held, price) - cents
        )
      }
    expect([...over].sort()).toEqual([0, 1])
  })
})
