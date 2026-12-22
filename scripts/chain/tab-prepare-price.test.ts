/**
 * The price a balance tip is pressed at and the price its prepare names
 * come from one cached row, with one formula. The session's price
 * (`balance.session`) is the row the prepare quotes, and at an unchanged
 * price the prepare names exactly the browser's estimate. The least and
 * the most the browser signs for a press (lib/payments/signBounds.ts) are
 * 1.1 times either side of that estimate, so a prepare made at the press's
 * own price always passes both.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { centsToStroops } from '../../convex/lib/chain/tabLedger'
import { centsToBaseUnits } from '../../lib/payments/money'
import {
  maxAmountFor,
  minAmountFor,
  priceForBuildToken,
} from '../../lib/payments/signBounds'
import {
  READER,
  VALID_UNTIL,
  XLM,
  as,
  ev,
  ingest,
  modules,
  prepare,
  seed,
  submit,
  withTabEnv,
} from './tab-kit'

withTabEnv()

/** USD per XLM across the fixed range, with awkward fractions. */
const PRICES = [0.01, 0.0731, 0.1, 0.121279, 0.127328, 1 / 3, 0.363837, 2.5, 10]

async function opened() {
  const t = convexTest(schema, modules)
  const s = await seed(t, { open: false })
  await ingest(
    t,
    ev.deposited(READER, BigInt(1000) * XLM, BigInt(1000) * XLM),
    ev.keyRegistered(READER, 0, VALID_UNTIL, BigInt(1000) * XLM)
  )
  return { t, s }
}

describe('the session’s price and the prepare’s price', () => {
  it('are the same cached row, read again at each prepare', async () => {
    const { t, s } = await opened()
    const reader = as(t, s.readerId)
    for (const usd of PRICES) {
      await t.run(async (ctx) => {
        const row = await ctx.db.query('xlmPriceCache').first()
        await ctx.db.patch(row!._id, { priceUsd: usd })
      })
      const session = await reader.query(api.balance.session, {})
      expect(session?.status).toBe('open')
      const token = session!.tokens[0]!.contractId
      const pressed = priceForBuildToken(
        { prices: session!.prices, tokens: session!.tokens },
        token
      )
      expect(pressed).toEqual({ usd, contractId: token })
      if ('refused' in pressed) continue
      // At least the Tab's least tip (0.01 XLM here) at every price.
      for (const cents of [10, 37, 100]) {
        const prepared = await prepare(t, s, { cents })
        const row = await t.run((ctx) => ctx.db.get(prepared.prepareId))
        expect(row?.quotePriceUsd).toBe(pressed.usd)
        const named = BigInt(prepared.receipt.amount)
        // Exactly the browser's estimate at the session's price.
        expect(named).toBe(centsToBaseUnits(cents, pressed.usd))
        expect(named >= minAmountFor(cents, pressed.usd)).toBe(true)
        expect(named <= maxAmountFor(cents, pressed.usd)).toBe(true)
        // Complete this choice before asking for it again at another price.
        await submit(t, s, prepared)
      }
    }
  })
})

describe('the prepare’s formula and the browser’s estimate', () => {
  it('name the same base units for every tip amount at every price', () => {
    const prices = [...PRICES]
    // A log-spaced grid over the fixed range, 0.01 to 10 USD per XLM.
    for (let i = 0; i <= 300; i++) prices.push(0.01 * Math.pow(1000, i / 300))
    let cases = 0
    const differ: string[] = []
    for (const usd of prices)
      for (let cents = 1; cents <= 500; cents++) {
        if (centsToStroops(cents, usd) !== centsToBaseUnits(cents, usd))
          differ.push(`${cents} cents at ${usd}`)
        cases++
      }
    expect(differ).toEqual([])
    expect(cases).toBe(prices.length * 500)
  })
})
