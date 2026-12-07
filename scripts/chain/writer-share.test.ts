/// <reference types="vite/client" />
/**
 * A writer's share of a tab tip, as every writer-facing figure states it:
 * 97.5% of the tip's cents, so a $1 tip reads $0.975 on its way, partly
 * paid, on hold and arrived, at any price and at any place in its pair. And
 * no share, summed over what a pair has paid, ever stands for more base
 * units than the pair paid the writer. The fee is floored on the pair's
 * cumulative amount, so one receipt's own net can sit a base unit under
 * 97.5%; the share does not follow it down. Fixtures: `tab-kit.ts`.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { tabShareCents } from '../../convex/lib/authorEarnings'
import {
  centsToStroops,
  netOf,
  paidPartOf,
  receiptNet,
} from '../../convex/lib/chain/tabLedger'
import { receiptShareCents } from '../../convex/lib/moneyViews'
import { formatMoney } from '../../lib/payments/money'
import {
  as,
  ev,
  ingest,
  modules,
  seed,
  tip,
  withTabEnv,
  type Seeded,
  type T,
} from './tab-kit'

withTabEnv()

const page = { numItems: 50, cursor: null }

/** A pair's receipts for tips of `cents`, in order, at `priceUsd`. */
function pairOf(cents: number[], priceUsd: number) {
  let cumulative = BigInt(0)
  return cents.map((c) => {
    const amount = centsToStroops(c, priceUsd)
    cumulative += amount
    return {
      cents: c,
      amount: amount.toString(),
      cumulativeAfter: cumulative.toString(),
    }
  })
}

/** Units of 1/10,000 cent, the grid every figure is on. */
const units = (cents: number) => BigInt(Math.round(cents * 10_000))

/** A small deterministic generator, so a failure repeats. */
function random(seed: number) {
  let x = seed
  return () => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648
    return x / 2_147_483_648
  }
}

describe('the share of a $1 tip', () => {
  it('is $0.975 at any price and any place in its pair, including where the receipt’s own net is under 97.5%', () => {
    let underNet = 0
    for (let p = 5; p <= 300; p += 1) {
      const price = p / 100
      for (const r of pairOf(Array(40).fill(100), price)) {
        const gross = BigInt(r.amount)
        // The cumulative fee rule leaves this receipt a base unit short.
        if (receiptNet(r) * BigInt(40) < gross * BigInt(39)) underNet += 1
        const share = receiptShareCents(r, 100)
        expect(share).toBe(97.5)
        expect(formatMoney(share)).toBe('$0.975')
        expect(formatMoney(share, { sign: 'plus' })).toBe('+$0.975')
        expect(tabShareCents(100, gross, gross)).toBe(97.5)
      }
    }
    // The case the lab met is exercised, many times over.
    expect(underNet).toBeGreaterThan(1_000)
  })

  it('is half of $0.975 for a tip half paid, and the fee is the rest of the dollar', () => {
    const [r] = pairOf([100], 0.2011)
    const gross = BigInt(r!.amount)
    expect(tabShareCents(100, gross / BigInt(2), gross)).toBe(48.75)
    expect(100 - receiptShareCents(r!, 100)).toBe(2.5)
  })
})

describe('no share shows a writer more than the pair paid', () => {
  it('over random tips, prices and paid amounts, every share converted back at its own price stays within the net paid', () => {
    const next = random(552)
    for (let run = 0; run < 400; run++) {
      const price = 0.05 + next() * 2
      const tips = Array.from(
        { length: 1 + Math.floor(next() * 30) },
        () => 1 + Math.floor(next() * 500)
      )
      const pair = pairOf(tips, price)
      const total = BigInt(pair[pair.length - 1]!.cumulativeAfter)
      const paid = (total * BigInt(Math.floor(next() * 1_001))) / BigInt(1_000)
      let grossPaid = BigInt(0)
      for (const r of pair) {
        const gross = BigInt(r.amount)
        const part = paidPartOf(r, paid)
        grossPaid += part.gross
        const share = tabShareCents(r.cents, part.gross, gross)
        // share ≤ 97.5% of the cents of the gross paid for it: in base units
        // at the tip's own price, at most 39/40 of that gross.
        expect(
          units(share) * gross * BigInt(40) <=
            units(r.cents) * part.gross * BigInt(39)
        ).toBe(true)
        // The whole share never exceeds 97.5% of the tip.
        expect(
          units(receiptShareCents(r, r.cents)) * BigInt(40) <=
            units(r.cents) * BigInt(39)
        ).toBe(true)
      }
      // The parts are the paid amount, and the pair pays at least 39/40 of
      // it, so the shares together stand for no more than the net paid.
      expect(grossPaid).toBe(paid)
      expect(paid * BigInt(39) <= netOf(paid) * BigInt(40)).toBe(true)
    }
  })
})

/** The writer's figures and rows, as the Balance sheet reads them. */
async function writerViews(t: T, s: Seeded) {
  const writer = as(t, s.authorId)
  const [earnings, activity] = await Promise.all([
    writer.query(api.earnings.mine, {}),
    writer.query(api.activity.mine, { role: 'writer', paginationOpts: page }),
  ])
  return { earnings: earnings!, rows: activity.page }
}

describe('the writer’s views of two $1 tips in one pair', () => {
  it('read $0.975 a tip on its way, partly paid, on hold and arrived, and arrived never stands for more than was paid', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // At $0.2011 a $1 tip is 49,726,504 base units: the second receipt's
    // own net is a base unit under 97.5%, and half of the tip is exact.
    await t.run(async (ctx) => {
      const price = (await ctx.db.query('xlmPriceCache').first())!
      await ctx.db.patch(price._id, { priceUsd: 0.2011 })
    })
    await tip(t, s, { cents: 100 })
    await tip(t, s, { cents: 100 })
    const receipts = await t.run(async (ctx) =>
      (await ctx.db.query('tabReceipts').collect()).sort(
        (a, b) => a.seq - b.seq
      )
    )
    const gross = BigInt(receipts[0]!.amount)
    expect(gross).toBe(BigInt(49_726_504))
    expect(receiptNet(receipts[1]!) * BigInt(40) < gross * BigInt(39)).toBe(
      true
    )
    const total = gross * BigInt(2)

    const everyRowReads = (
      rows: Awaited<ReturnType<typeof writerViews>>['rows']
    ) => {
      expect(rows).toHaveLength(2)
      for (const row of rows) {
        expect(row.netCents).toBe(97.5)
        expect(row.feeCents).toBe(2.5)
        expect(formatMoney(row.netCents, { sign: 'plus' })).toBe('+$0.975')
      }
    }
    /** Arrived in base units at the tip's price, against the net paid. */
    const withinPaid = (availableCents: number, paid: bigint) =>
      expect(units(availableCents) * gross <= netOf(paid) * units(100)).toBe(
        true
      )

    // On its way.
    const pending = await writerViews(t, s)
    expect(pending.earnings).toMatchObject({
      pendingCents: 195,
      pendingCount: 2,
      availableCents: 0,
    })
    expect(formatMoney(pending.earnings.pendingCents)).toBe('$1.95')
    everyRowReads(pending.rows)

    // Paid for the first tip and half the second: the rest of it is on hold.
    const half = gross + gross / BigInt(2)
    await ingest(
      t,
      ev.tabSettled({ cumulative: total, paidAfter: half, gross: half })
    )
    const partly = await writerViews(t, s)
    expect(partly.earnings).toMatchObject({
      pendingCents: 0,
      availableCents: 146.25,
      onHoldCents: 48.75,
    })
    everyRowReads(partly.rows)
    const second = partly.rows.find((row) => row.id === receipts[1]!._id)!
    expect(second).toMatchObject({ paidNetCents: 48.75, unpaidNetCents: 48.75 })
    withinPaid(partly.earnings.availableCents, half)

    // Paid in full: both arrived.
    await ingest(
      t,
      ev.tabSettled({
        cumulative: total,
        paidAfter: total,
        gross: total - half,
      })
    )
    const arrived = await writerViews(t, s)
    expect(arrived.earnings).toMatchObject({
      pendingCents: 0,
      onHoldCents: 0,
      availableCents: 195,
      settledCount: 2,
    })
    expect(formatMoney(arrived.earnings.availableCents)).toBe('$1.95')
    everyRowReads(arrived.rows)
    for (const row of arrived.rows) expect(row.paidNetCents).toBe(97.5)
    withinPaid(arrived.earnings.availableCents, total)
  })
})
