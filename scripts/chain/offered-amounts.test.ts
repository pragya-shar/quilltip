/**
 * What the tip bar offers, the server takes. The bar's amounts come from the
 * session's own limits (`balanceViewOf`, lib/payments/views.ts); prepare
 * checks each tip again (`checkTabTip`, convex/lib/chain/tabLedger.ts). Here
 * both read the same account: the largest amount offered is accepted, and
 * one cent past the bound that stopped it is refused for that bound.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { balanceViewOf } from '../../lib/payments/views'
import {
  READER,
  VALID_UNTIL,
  XLM,
  as,
  errorCode,
  ev,
  ingest,
  modules,
  prepare,
  seed,
  tip,
  withTabEnv,
} from './tab-kit'

withTabEnv()

/** A reader with `held` in base units, whose key may spend all of it. */
async function reader(priceUsd: number, held = BigInt(1000) * XLM) {
  const t = convexTest(schema, modules)
  const s = await seed(t, { open: false })
  const setPrice = (usd: number) =>
    t.run(async (ctx) => {
      const p = await ctx.db.query('xlmPriceCache').first()
      await ctx.db.patch(p!._id, { priceUsd: usd })
    })
  const setMinimum = (units: bigint) =>
    t.run(async (ctx) => {
      const c = await ctx.db.query('chainConfig').first()
      await ctx.db.patch(c!._id, { minTip: units.toString() })
    })
  await setPrice(priceUsd)
  await ingest(
    t,
    ev.deposited(READER, held, held),
    ev.keyRegistered(READER, 0, VALID_UNTIL, held)
  )
  /** What the page would show now, from the server's own answer. */
  const offer = async () => {
    const view = balanceViewOf({
      authLoading: false,
      signedIn: true,
      session: await as(t, s.readerId).query(api.balance.session, {}),
      outbox: [],
      device: 'ready',
      online: true,
      now: Date.now(),
    })
    return {
      cents: view.amounts.map((a) => a.cents),
      none: view.noAmountReason,
      perTip: view.limits?.perTip.cents,
      minTip: view.limits?.minTip.cents,
      left: view.limits?.dailyLeft.cents,
    }
  }
  return {
    offer,
    setPrice,
    setMinimum,
    pay: (cents: number) => tip(t, s, { cents }),
    refusal: (cents: number) => errorCode(prepare(t, s, { cents })),
  }
}

describe('the amounts a reader is offered, against the check of each tip', () => {
  // 0.1337: no amount of the ladder is a whole number of base units.
  for (const price of [0.05, 0.1337, 0.5])
    it(`at ${price} dollars a Lumen every amount offered is accepted, and one cent above the most is not`, async () => {
      const r = await reader(price)
      const { cents, perTip } = await r.offer()
      expect(cents).toEqual([100, 200, 300, 500])
      expect(perTip).toBe(500)
      expect(await r.refusal(501)).toBe('TAB_ABOVE_TIP_MAX')
      for (const c of cents) await r.pay(c)
    })

  it('a lower bound in Lumens lowers the most, to the cent the server takes', async () => {
    process.env.TAB_TIP_MAX = '25000000'
    try {
      const r = await reader(0.1337)
      // 33 cents is 2.4682 XLM; 34 cents would be 2.5430 XLM.
      expect(await r.offer()).toMatchObject({ cents: [10, 25], perTip: 33 })
      expect(await r.refusal(34)).toBe('TAB_ABOVE_TIP_MAX')
      await r.pay(33)
      await r.pay(25)
    } finally {
      delete process.env.TAB_TIP_MAX
    }
  })

  it('a higher minimum takes the amounts below it away', async () => {
    // 4 XLM at 0.1337 dollars is 53.48 cents: 10 cents would fit too.
    const r = await reader(0.1337, BigInt(4) * XLM)
    expect((await r.offer()).cents).toEqual([10, 25, 50])
    await r.setMinimum(BigInt(1) * XLM)
    // 1 XLM is 13.37 cents: 13 cents is less, 14 cents is enough.
    expect(await r.offer()).toMatchObject({ cents: [25, 50], minTip: 14 })
    expect(await r.refusal(10)).toBe('TAB_BELOW_MINIMUM')
    expect(await r.refusal(13)).toBe('TAB_BELOW_MINIMUM')
    await r.pay(14)
  })

  it('a small balance offers what it covers', async () => {
    // 3 XLM at 0.3475 dollars is 104.25 cents.
    const r = await reader(0.3475, BigInt(3) * XLM)
    expect((await r.offer()).cents).toEqual([10, 25, 50, 100])
    expect(await r.refusal(105)).toBe('TAB_OVER_BALANCE')
    await r.pay(100)
    expect(await r.offer()).toMatchObject({ cents: [], none: 'balance' })
    expect(await r.refusal(10)).toBe('TAB_OVER_BALANCE')
  })
})

describe('what is left of the day, against the check of each tip', () => {
  it('the last amounts of the day', async () => {
    const r = await reader(0.5)
    for (const c of [500, 500, 500, 300]) await r.pay(c)
    expect(await r.offer()).toMatchObject({
      cents: [25, 50, 100, 200],
      left: 200,
    })
    expect(await r.refusal(201)).toBe('TAB_DAILY_LIMIT')
    await r.pay(200)
    expect(await r.offer()).toMatchObject({ cents: [], none: 'daily', left: 0 })
    expect(await r.refusal(10)).toBe('TAB_DAILY_LIMIT')
  })

  it('a price that rises takes nothing from the day', async () => {
    const r = await reader(0.12)
    await r.pay(500)
    await r.pay(500)
    await r.setPrice(0.5)
    expect(await r.offer()).toMatchObject({
      cents: [100, 200, 300, 500],
      left: 1000,
    })
    await r.pay(500)
    await r.pay(500)
    expect(await r.refusal(10)).toBe('TAB_DAILY_LIMIT')
  })

  it('a price that falls gives nothing back', async () => {
    const r = await reader(0.5)
    for (let i = 0; i < 4; i++) await r.pay(500)
    await r.setPrice(0.05)
    expect(await r.offer()).toMatchObject({ cents: [], none: 'daily', left: 0 })
    expect(await r.refusal(10)).toBe('TAB_DAILY_LIMIT')
  })
})
