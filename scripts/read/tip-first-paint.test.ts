import { describe, expect, it } from 'vitest'
import { tipFirstPaint } from '@/components/read/tipFirstPaint'
import { spokenValue } from '@/system/money/figure'
import {
  defaultChoice,
  publicChoices,
  tipChoices,
  type PublicTerms,
} from '@/lib/payments/views'

const ID = 'k17a8bcd9efgh0jkmnpqrstvwxyz12345'
const terms = (perTipCents: number, minTipCents: number | null = 10) =>
  ({
    perTipCents,
    minTipCents,
    quickTipMaxCents: 500,
    defaultTipCents: 100,
    priceUsd: 0.1,
  }) as NonNullable<PublicTerms>

describe("the tip bar's first paint states the money layer's default", () => {
  it('is the default among the public amounts: $1 when it fits', () => {
    expect(tipFirstPaint(ID, terms(1000)).offer).toMatchObject({
      amount: { cents: 100, display: '$1.00' },
      short: { cents: 100, display: '$1' },
    })
    expect(tipFirstPaint(ID, terms(300)).offer?.amount.cents).toBe(100)
  })

  it('is the smallest public amount when $1 does not fit', () => {
    // A per-tip cap of about 64¢: 10¢, 25¢, 50¢.
    expect(tipFirstPaint(ID, terms(64)).offer).toMatchObject({
      amount: { cents: 10, display: '$0.10' },
      short: { cents: 10, display: '$0.10' },
    })
    expect(tipFirstPaint(ID, terms(64, 30)).offer?.amount.cents).toBe(50)
  })

  it('is the rule the engine applies, for every cap', () => {
    for (const cap of [5, 9, 10, 24, 64, 99, 100, 150, 499, 500, 5000]) {
      const t = terms(cap)
      expect(
        tipFirstPaint(ID, t).offer?.amount.cents ?? null,
        `cap ${cap}`
      ).toBe(defaultChoice(publicChoices(t)))
    }
  })

  it('gives each amount in view its words, the ones the figure works out', () => {
    for (const cap of [10, 64, 100, 300, 1000]) {
      const { picks = [] } = tipFirstPaint(ID, terms(cap))
      expect(picks.length, `cap ${cap}`).toBeGreaterThan(0)
      for (const { spoken, ...pick } of picks)
        expect(spoken, `cap ${cap}, ${pick.display}`).toBe(spokenValue(pick))
    }
  })

  it('is what a signed-in reader with enough balance is offered', () => {
    // Same cap and minimum; today's limit and the balance do not bind.
    for (const cap of [64, 100, 300, 1000]) {
      const signedIn = tipChoices({
        minCents: 10,
        perTipCents: cap,
        dailyLeftCents: 100_000,
        spendableCents: 100_000,
      }).amounts
      expect(tipFirstPaint(ID, terms(cap)).offer?.amount.cents ?? null).toBe(
        defaultChoice(signedIn)
      )
    }
  })

  it('states no amount when none fits, or when the terms were not read', () => {
    // No price: the layer reports no terms.
    expect(tipFirstPaint(ID, null)).toMatchObject({ known: true, offer: null })
    // Not read in time.
    expect(tipFirstPaint(ID, undefined)).toMatchObject({
      known: false,
      offer: null,
    })
    // A cap under the smallest amount.
    expect(tipFirstPaint(ID, terms(5)).offer).toBeNull()
  })

  it('offers no control for an id that is not a document id', () => {
    expect(tipFirstPaint('not-an-id', terms(1000)).control).toBe(false)
    expect(tipFirstPaint(ID, terms(1000)).control).toBe(true)
  })
})
