/**
 * The token-aware rules of a balance tip (`convex/lib/chain/tipPlan.ts`).
 * For XLM they must give what the ledger gave before tokens; for a dollar
 * token they are exact and need no price; the day's limit is in dollars
 * across tokens; and a tip is paid from one pot of one token.
 */
import { describe, expect, it } from 'vitest'
import {
  checkTipLimits,
  checkTipPot,
  checkWriterAccepts,
  dayTotalCents,
  planTip,
  potOfKey,
  priceTip,
  type DayAccepted,
  type UnitGuards,
} from '../../convex/lib/chain/tipPlan'
import {
  DEFAULT_TAB_DAILY_LIMIT_CENTS,
  DEFAULT_TAB_TIP_MAX_CENTS,
  centsFromBaseUnits,
  centsToStroops,
  tabLimits,
} from '../../convex/lib/chain/tabLedger'
import { registryFor, tokenById } from '../../lib/tokens/registry'

const tokens = registryFor('TESTNET')
const xlm = tokenById(tokens, 'xlm')!
const usdc = tokenById(tokens, 'usdc')!
const LIMITS = {
  tipMaxCents: DEFAULT_TAB_TIP_MAX_CENTS,
  dailyCents: DEFAULT_TAB_DAILY_LIMIT_CENTS,
}
/** The ledger's own XLM bounds against a broken price. */
const XLM_GUARDS: UnitGuards = tabLimits({}, null)
const units = (n: number) => BigInt(Math.round(n * 10_000_000))
const PRICES = [0.1273, 0.05, 0.0499, 0.3333, 1, 12.5]
const none: DayAccepted[] = []

describe('XLM: the figures and refusals of the ledger before tokens', () => {
  it('prices a tip as the ledger does', () => {
    for (const price of PRICES) {
      for (const cents of [1, 10, 50, 100, 137, 500, 501, 2000]) {
        expect(priceTip({ cents, token: xlm, priceUsd: price })).toEqual({
          ok: true,
          baseUnits: centsToStroops(cents, price),
        })
      }
    }
    expect(priceTip({ cents: 100, token: xlm, priceUsd: null })).toEqual({
      ok: false,
      code: 'TAB_PRICE_UNAVAILABLE',
    })
    expect(priceTip({ cents: 0, token: xlm, priceUsd: 0.1 })).toEqual({
      ok: false,
      code: 'TAB_INVALID_AMOUNT',
    })
  })

  it('holds one tip to the same maximum', () => {
    for (const price of PRICES) {
      const old = tabLimits({}, price)
      for (const cents of [1, 100, 499, 500, 501, 800, 2000]) {
        const baseUnits = centsToStroops(cents, price)
        const got = checkTipLimits({
          cents,
          baseUnits,
          token: xlm,
          minTip: BigInt(1),
          limits: { ...LIMITS, dailyCents: 1_000_000 },
          guards: { ...XLM_GUARDS, dailyLimit: BigInt(10) ** BigInt(30) },
          day: none,
          tokens,
          prices: { xlm: price },
        })
        expect(got.ok, `${cents} cents at ${price}`).toBe(
          !(baseUnits > old.tipMax)
        )
        if (!got.ok) expect(got.code).toBe('TAB_ABOVE_TIP_MAX')
      }
    }
  })

  it('holds a day to the same limit, in cents and in the XLM bound', () => {
    for (const price of PRICES) {
      for (const acceptedCents of [0, 500, 1500, 1999, 2000]) {
        for (const cents of [1, 100, 500]) {
          const baseUnits = centsToStroops(cents, price)
          const acceptedBase =
            acceptedCents === 0
              ? BigInt(0)
              : centsToStroops(acceptedCents, price)
          // The ledger's rules, as written before tokens: the tip maximum
          // first, then the day.
          const aboveMax = baseUnits > tabLimits({}, price).tipMax
          const overDay =
            acceptedCents + cents > LIMITS.dailyCents ||
            acceptedBase + baseUnits > XLM_GUARDS.dailyLimit
          const got = checkTipLimits({
            cents,
            baseUnits,
            token: xlm,
            minTip: BigInt(1),
            limits: LIMITS,
            guards: XLM_GUARDS,
            day: [
              { tokenId: 'xlm', cents: acceptedCents, baseUnits: acceptedBase },
            ],
            tokens,
            prices: { xlm: price },
          })
          expect(got.ok, `${acceptedCents}+${cents} at ${price}`).toBe(
            !(aboveMax || overDay)
          )
          if (!got.ok) {
            expect(got.code).toBe(
              aboveMax ? 'TAB_ABOVE_TIP_MAX' : 'TAB_DAILY_LIMIT'
            )
          }
        }
      }
    }
  })

  it('reads an account from before cents were kept at the tip’s price, as the ledger does', () => {
    const price = 0.1273
    const acceptedBase = units(100)
    expect(
      dayTotalCents(
        [{ tokenId: 'xlm', cents: null, baseUnits: acceptedBase }],
        tokens,
        { xlm: price }
      )
    ).toBe(centsFromBaseUnits(acceptedBase, price))
    // No price for it: the day is unknown, and no tip is priced against it.
    expect(
      dayTotalCents(
        [{ tokenId: 'xlm', cents: null, baseUnits: acceptedBase }],
        tokens,
        {}
      )
    ).toBe(null)
  })

  it('keeps the bound in XLM against a price read far too low', () => {
    const price = 0.0001
    const baseUnits = centsToStroops(500, price)
    expect(baseUnits > XLM_GUARDS.tipMax).toBe(true)
    expect(
      checkTipLimits({
        cents: 500,
        baseUnits,
        token: xlm,
        minTip: BigInt(1),
        limits: LIMITS,
        guards: XLM_GUARDS,
        day: none,
        tokens,
        prices: { xlm: price },
      })
    ).toEqual({ ok: false, code: 'TAB_ABOVE_TIP_MAX' })
  })

  it('refuses a tip below the token’s minimum', () => {
    // One cent at this price is 0.0785 XLM, under the 0.1 XLM minimum.
    expect(
      checkTipLimits({
        cents: 1,
        baseUnits: centsToStroops(1, 0.1273),
        token: xlm,
        minTip: xlm.minTip,
        limits: LIMITS,
        guards: XLM_GUARDS,
        day: none,
        tokens,
        prices: { xlm: 0.1273 },
      })
    ).toEqual({ ok: false, code: 'TAB_BELOW_MINIMUM' })
  })
})

describe('the figures are the server’s', () => {
  const price = 0.125
  const check = (
    cents: number,
    baseUnits: bigint,
    prices: Record<string, number> = { xlm: price }
  ) =>
    checkTipLimits({
      cents,
      baseUnits,
      token: xlm,
      minTip: BigInt(1),
      limits: LIMITS,
      guards: XLM_GUARDS,
      day: none,
      tokens,
      prices,
    })

  it('refuses units that are not the tip’s cents at the server’s price', () => {
    const right = centsToStroops(100, price)
    expect(check(100, right)).toEqual({ ok: true })
    // More tokens than $1 buys, and fewer: both refused, whatever the cents say.
    for (const wrong of [
      right + BigInt(1),
      right - BigInt(1),
      right * BigInt(10),
    ]) {
      expect(check(100, wrong)).toEqual({
        ok: false,
        code: 'TAB_INVALID_AMOUNT',
      })
    }
    // $50 of tokens sent as a $1 tip does not pass the $5 maximum that way.
    expect(check(100, centsToStroops(5000, price))).toEqual({
      ok: false,
      code: 'TAB_INVALID_AMOUNT',
    })
  })

  it('reads the tip, its maximum and the day at one price: the map’s', () => {
    // The same units at another server price are another amount of cents.
    expect(check(100, centsToStroops(100, price), { xlm: 0.25 })).toEqual({
      ok: false,
      code: 'TAB_INVALID_AMOUNT',
    })
    expect(check(100, centsToStroops(100, price), {})).toEqual({
      ok: false,
      code: 'TAB_PRICE_UNAVAILABLE',
    })
  })

  it('counts the day from what the server kept, and a day without cents at the server’s price', () => {
    const kept: DayAccepted[] = [
      { tokenId: 'xlm', cents: 1900, baseUnits: BigInt(1) },
    ]
    // The kept cents decide, not the units beside them.
    expect(dayTotalCents(kept, tokens, { xlm: 1000 })).toBe(1900)
    const legacy: DayAccepted[] = [
      { tokenId: 'xlm', cents: null, baseUnits: units(100) },
    ]
    expect(dayTotalCents(legacy, tokens, { xlm: 0.125 })).toBe(1250)
    expect(dayTotalCents(legacy, tokens, { xlm: 0.19 })).toBe(1900)
    expect(
      checkTipLimits({
        cents: 200,
        baseUnits: centsToStroops(200, 0.19),
        token: xlm,
        minTip: BigInt(1),
        limits: LIMITS,
        guards: XLM_GUARDS,
        day: legacy,
        tokens,
        prices: { xlm: 0.19 },
      })
    ).toEqual({ ok: false, code: 'TAB_DAILY_LIMIT' })
  })

  it('takes a plan from cents alone: there is no unit or price to send', () => {
    const plan = planTip({
      cents: 100,
      token: xlm,
      key: {},
      accepted: ['xlm'],
      pots: { gift: BigInt(0), own: units(100) },
      minTip: BigInt(1),
      limits: LIMITS,
      guards: XLM_GUARDS,
      day: none,
      tokens,
      prices: { xlm: price },
    })
    expect(plan).toEqual({
      ok: true,
      tokenId: 'xlm',
      baseUnits: centsToStroops(100, price),
      pot: 'own',
    })
  })
})

describe('a dollar token', () => {
  const plan = (cents: number, day: DayAccepted[] = none) =>
    planTip({
      cents,
      token: usdc,
      key: {},
      accepted: ['usdc', 'xlm'],
      pots: { gift: BigInt(0), own: units(1_000) },
      minTip: usdc.minTip,
      limits: LIMITS,
      day,
      tokens,
      prices: {},
    })

  it('is exact and needs no price', () => {
    expect(plan(100)).toEqual({
      ok: true,
      tokenId: 'usdc',
      baseUnits: units(1),
      pot: 'own',
    })
    expect(plan(1)).toMatchObject({ ok: true, baseUnits: BigInt(100_000) })
  })

  it('holds one tip to $5 and a day to $20, to the cent', () => {
    expect(plan(500).ok).toBe(true)
    expect(plan(501)).toEqual({ ok: false, code: 'TAB_ABOVE_TIP_MAX' })
    const spent = (cents: number): DayAccepted[] => [
      { tokenId: 'usdc', cents, baseUnits: BigInt(cents) * BigInt(100_000) },
    ]
    expect(plan(500, spent(1500)).ok).toBe(true)
    expect(plan(500, spent(1501))).toEqual({
      ok: false,
      code: 'TAB_DAILY_LIMIT',
    })
  })
})

describe('the day’s limit is in dollars across tokens', () => {
  const xlmPrice = 0.125
  const dayOf = (xlmCents: number, usdcCents: number): DayAccepted[] => [
    {
      tokenId: 'xlm',
      cents: xlmCents,
      baseUnits: xlmCents ? centsToStroops(xlmCents, xlmPrice) : BigInt(0),
    },
    {
      tokenId: 'usdc',
      cents: usdcCents,
      baseUnits: BigInt(usdcCents) * BigInt(100_000),
    },
  ]
  const tip = (token: typeof xlm, cents: number, day: DayAccepted[]) =>
    planTip({
      cents,
      token,
      key: {},
      accepted: ['usdc', 'xlm'],
      pots: { gift: BigInt(0), own: units(100_000) },
      minTip: BigInt(1),
      limits: LIMITS,
      guards: token.id === 'xlm' ? XLM_GUARDS : undefined,
      day,
      tokens,
      prices: { xlm: xlmPrice },
    })

  it('counts a tip in one token against tips in the other', () => {
    // $15 in XLM today: $5 more in USDC reaches the limit, one cent more passes it.
    expect(tip(usdc, 500, dayOf(1500, 0)).ok).toBe(true)
    expect(tip(usdc, 500, dayOf(1500, 1))).toEqual({
      ok: false,
      code: 'TAB_DAILY_LIMIT',
    })
    // And the other way round.
    expect(tip(xlm, 500, dayOf(0, 1500)).ok).toBe(true)
    expect(tip(xlm, 500, dayOf(1, 1500))).toEqual({
      ok: false,
      code: 'TAB_DAILY_LIMIT',
    })
    expect(tip(xlm, 100, dayOf(1000, 1000))).toEqual({
      ok: false,
      code: 'TAB_DAILY_LIMIT',
    })
  })

  it('never counts the day in base units across tokens', () => {
    // 399 USDC-cents and 400 XLM-cents are 799 cents, whatever their units.
    expect(dayTotalCents(dayOf(400, 399), tokens, { xlm: xlmPrice })).toBe(799)
  })

  it('does not price a tip when another token’s day cannot be read', () => {
    const day: DayAccepted[] = [
      { tokenId: 'xlm', cents: null, baseUnits: units(10) },
    ]
    expect(
      planTip({
        cents: 100,
        token: usdc,
        key: {},
        accepted: ['usdc'],
        pots: { gift: BigInt(0), own: units(10) },
        minTip: BigInt(1),
        limits: LIMITS,
        day,
        tokens,
        prices: {},
      })
    ).toEqual({ ok: false, code: 'TAB_PRICE_UNAVAILABLE' })
  })
})

describe('the writer’s acceptance', () => {
  it('refuses a token the writer does not accept, before any limit', () => {
    expect(checkWriterAccepts({ token: xlm, accepted: ['usdc'] })).toEqual({
      ok: false,
      code: 'TAB_TOKEN_NOT_ACCEPTED',
    })
    expect(checkWriterAccepts({ token: usdc, accepted: ['usdc'] })).toEqual({
      ok: true,
    })
    expect(
      planTip({
        cents: 100_000,
        token: xlm,
        key: {},
        accepted: ['usdc'],
        pots: { gift: BigInt(0), own: BigInt(0) },
        minTip: BigInt(1),
        limits: LIMITS,
        guards: XLM_GUARDS,
        day: none,
        tokens,
        prices: { xlm: 0.125 },
      })
    ).toEqual({ ok: false, code: 'TAB_TOKEN_NOT_ACCEPTED' })
  })
})

describe('one pot of one token', () => {
  it('a granted key spends the gift, any other key the reader’s own money', () => {
    expect(potOfKey({ granted: true })).toBe('gift')
    expect(potOfKey({ granted: false })).toBe('own')
    expect(potOfKey({})).toBe('own')
  })

  it('covers a tip exactly at the pot, and not one unit below', () => {
    const pots = { gift: units(1), own: units(2) }
    expect(checkTipPot({ baseUnits: units(1), pot: 'gift', pots })).toEqual({
      ok: true,
    })
    expect(
      checkTipPot({ baseUnits: units(1) + BigInt(1), pot: 'gift', pots })
    ).toEqual({ ok: false, code: 'TAB_OVER_GIFT' })
    expect(checkTipPot({ baseUnits: units(2), pot: 'own', pots })).toEqual({
      ok: true,
    })
    expect(
      checkTipPot({ baseUnits: units(2) + BigInt(1), pot: 'own', pots })
    ).toEqual({ ok: false, code: 'TAB_OVER_BALANCE' })
  })

  it('never lets one pot help the other', () => {
    // 60 cents in each pot: $1 fits neither, though the two would cover it.
    const pots = { gift: units(0.6), own: units(0.6) }
    for (const key of [{ granted: true }, { granted: false }]) {
      expect(
        planTip({
          cents: 100,
          token: usdc,
          key,
          accepted: ['usdc'],
          pots,
          minTip: BigInt(1),
          limits: LIMITS,
          day: none,
          tokens,
          prices: {},
        })
      ).toEqual({
        ok: false,
        code: key.granted ? 'TAB_OVER_GIFT' : 'TAB_OVER_BALANCE',
      })
    }
  })

  it('accepts nothing from a pot that is below zero', () => {
    const pots = { gift: BigInt(-1), own: BigInt(-1) }
    expect(checkTipPot({ baseUnits: BigInt(1), pot: 'gift', pots }).ok).toBe(
      false
    )
    expect(checkTipPot({ baseUnits: BigInt(1), pot: 'own', pots }).ok).toBe(
      false
    )
  })
})

describe('the order of refusals', () => {
  const all = {
    cents: 100,
    token: xlm,
    key: {},
    accepted: ['xlm'] as string[],
    pots: { gift: BigInt(0), own: BigInt(0) },
    minTip: BigInt(10) ** BigInt(12),
    limits: { tipMaxCents: 50, dailyCents: 10 },
    guards: XLM_GUARDS,
    day: none,
    tokens,
    prices: {} as Record<string, number>,
  }
  it('is price, acceptance, minimum, maximum, day, pot', () => {
    const codes: string[] = []
    const step = (input: typeof all) => {
      const r = planTip(input)
      codes.push(r.ok ? 'ok' : r.code)
    }
    step({ ...all, accepted: ['usdc'] })
    const priced = { ...all, prices: { xlm: 0.125 } }
    step({ ...priced, accepted: ['usdc'] })
    step(priced)
    const overMin = { ...priced, minTip: BigInt(1) }
    step(overMin)
    const underMax = {
      ...overMin,
      limits: { tipMaxCents: 500, dailyCents: 10 },
    }
    step(underMax)
    const inDay = { ...underMax, limits: LIMITS }
    step(inDay)
    step({ ...inDay, pots: { gift: BigInt(0), own: units(8) } })
    expect(codes).toEqual([
      'TAB_PRICE_UNAVAILABLE',
      'TAB_TOKEN_NOT_ACCEPTED',
      'TAB_BELOW_MINIMUM',
      'TAB_ABOVE_TIP_MAX',
      'TAB_DAILY_LIMIT',
      'TAB_OVER_BALANCE',
      'ok',
    ])
  })
})
