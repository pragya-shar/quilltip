/// <reference types="vite/client" />
/**
 * A writer's share of a tab tip, as every writer-facing figure states it:
 * 97.5% of the tip's cents, so a $1 tip reads $0.975 on its way, partly
 * paid, on hold and arrived, at any price and at any place in its pair. And
 * no share, summed over what a pair has paid, ever stands for more base
 * units than the pair paid the writer. The fee is floored on the pair's
 * cumulative amount, so one receipt's own net can sit a base unit under
 * 97.5%; the share does not follow it down. Figures the earlier rule
 * wrote stay in place after a deploy: the last part bounds how far they can
 * differ, and shows they still empty exactly. Fixtures: `tab-kit.ts`.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import {
  roundCents,
  tabShareCents,
  writerShareCents,
} from '../../convex/lib/authorEarnings'
import {
  centsToStroops,
  netOf,
  paidPartOf,
  receiptNet,
  receiptPaidNet,
} from '../../convex/lib/chain/tabLedger'
import { tabPaidDelta, tabPaidTotals } from '../../convex/lib/lifetimeEarnings'
import { receiptShareCents } from '../../convex/lib/moneyViews'
import { formatMoney } from '../../lib/payments/money'
import {
  as,
  ev,
  ingest,
  modules,
  READER,
  seed,
  tip,
  withTabEnv,
  type Seeded,
  type T,
  XLM,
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

/** Exact sums of fractions, for base units at each tip's own price. */
type Frac = { n: bigint; d: bigint }
const addFrac = (a: Frac, n: bigint, d: bigint): Frac => ({
  n: a.n * d + n * a.d,
  d: a.d * d,
})

/** Random pairs of uneven whole-cent tips, with a paid amount. */
function randomPairs(seed: number, runs: number, maxLength = 30) {
  const next = random(seed)
  return Array.from({ length: runs }, () => {
    const price = 0.05 + next() * 9.95
    const tips = Array.from(
      { length: 1 + Math.floor(next() * maxLength) },
      () =>
        next() < 0.3
          ? 100
          : 1 + Math.floor(next() * (next() < 0.05 ? 1_000_000 : 5_000))
    )
    const pair = pairOf(tips, price)
    const total = BigInt(pair[pair.length - 1]!.cumulativeAfter)
    return { pair, total, next }
  })
}

describe('the two money claims, over every prefix of a pair', () => {
  it('shown shares never stand for more than the chain paid for the same prefix', () => {
    for (const { pair, total, next } of randomPairs(911, 300)) {
      // Every receipt boundary, and points inside receipts.
      const points = [
        ...pair.map((r) => BigInt(r.cumulativeAfter)),
        ...Array.from(
          { length: 5 },
          () => (total * BigInt(Math.floor(next() * 10_001))) / BigInt(10_000)
        ),
      ]
      for (const paid of points) {
        let shown: Frac = { n: BigInt(0), d: BigInt(1) }
        for (const r of pair) {
          const gross = BigInt(r.amount)
          const part = paidPartOf(r, paid)
          if (part.gross <= BigInt(0)) continue
          // The share, in base units at this tip's own price.
          shown = addFrac(
            shown,
            units(tabShareCents(r.cents, part.gross, gross)) * gross,
            units(r.cents)
          )
        }
        expect(shown.n <= netOf(paid) * shown.d).toBe(true)
      }
    }
  })

  it('shown shares plus the platform’s part never exceed the gross', () => {
    for (const { pair, total, next } of randomPairs(912, 300)) {
      for (const paid of [
        total,
        (total * BigInt(Math.floor(next() * 10_001))) / BigInt(10_000),
      ]) {
        let shown: Frac = { n: BigInt(0), d: BigInt(1) }
        let grossUnits = BigInt(0)
        let shownUnits = BigInt(0)
        let feeUnits = BigInt(0)
        for (const r of pair) {
          const gross = BigInt(r.amount)
          const part = paidPartOf(r, paid)
          if (part.gross <= BigInt(0)) continue
          const share = tabShareCents(r.cents, part.gross, gross)
          shown = addFrac(shown, units(share) * gross, units(r.cents))
          // In the tip's cents: what the activity row states.
          const whole = receiptShareCents(r, r.cents)
          shownUnits += units(whole)
          feeUnits += (units(r.cents) * BigInt(250)) / BigInt(10_000)
          grossUnits += units(r.cents)
        }
        // On chain: the platform takes floor(2.5%) of what was paid.
        const fee = (paid * BigInt(250)) / BigInt(10_000)
        expect(shown.n + fee * shown.d <= paid * shown.d).toBe(true)
        expect(shownUnits + feeUnits <= grossUnits).toBe(true)
      }
    }
  })
})

describe('a whole-cent tip is exactly 97.5% in every state', () => {
  it('in the receipt and while sending, on its way and in activity, arrived, and in the lifetime totals', () => {
    const amounts = [
      ...Array.from({ length: 20_000 }, (_, i) => i + 1),
      123_457,
      999_999,
      1_000_000,
    ]
    for (const cents of amounts) {
      const exact = BigInt(9_750) * BigInt(cents)
      // The receipt, and the reader's Sending row (`Receipt.tsx`).
      expect(units(writerShareCents(cents))).toBe(exact)
      const [r] = pairOf([cents], 0.2011)
      const gross = BigInt(r!.amount)
      // On its way, and the activity row.
      expect(units(receiptShareCents(r!, cents))).toBe(exact)
      // Arrived, and the lifetime totals, paid at once or in two parts.
      const whole = { gross, net: receiptNet(r!) }
      expect(
        units(tabPaidTotals(whole, cents, gross, 'XLM')!.tabEarnedCents!)
      ).toBe(exact)
      const half = paidPartOf(r!, gross / BigInt(3))
      const first = tabPaidTotals(half, cents, gross, 'XLM')!.tabEarnedCents!
      const rest = tabPaidDelta(
        cents,
        gross,
        'XLM',
        half,
        whole
      ).tabEarnedCents!
      expect(units(roundCents(first + rest))).toBe(exact)
    }
  })
})

/**
 * The share rule before this change, as deployed: a receipt's own net over
 * its gross, the ratio cut to six digits. Running totals already written by
 * it stay in place after the deploy.
 */
function shareBefore(amountCents: number, net: bigint, gross: bigint) {
  return gross > BigInt(0)
    ? roundCents(
        amountCents * (Number((net * BigInt(1_000_000)) / gross) / 1_000_000)
      )
    : 0
}

/** The most one receipt's old figure can differ from its new one, in grid
 * units (1/10,000 of a cent): amountCents/1,000,000 of a cent, plus one. */
const deployBound = (cents: number) => Math.floor(cents / 100) + 1

describe('a deploy over the running totals the old rule wrote', () => {
  it('differs from the new figures by at most amountCents/1,000,000 + 1/10,000 of a cent per receipt credited before it, in pairs of 1, 2, 3, 100 and 257', () => {
    const next = random(257)
    let largestPerDollarTip = 0
    for (const length of [1, 2, 3, 100, 257]) {
      for (let run = 0; run < 12; run++) {
        const price = 0.05 + next() * 9.95
        const tips = Array.from({ length }, (_, i) =>
          i % 3 === 0 ? 100 : 1 + Math.floor(next() * 5_000)
        )
        const pair = pairOf(tips, price)
        const total = BigInt(pair[pair.length - 1]!.cumulativeAfter)
        // The deploy lands when this much of the pair is paid.
        const before =
          (total * BigInt(Math.floor(next() * 10_001))) / BigInt(10_000)
        let pendingOld = 0
        let pendingNew = 0
        let arrived = 0
        let arrivedNew = 0
        let allowed = 0
        for (const r of pair) {
          const gross = BigInt(r.amount)
          const net = receiptNet(r)
          const paidBefore = paidPartOf(r, before)
          const oldPaid = shareBefore(r.cents, receiptPaidNet(r, before), gross)
          const newPaid = tabShareCents(r.cents, paidBefore.gross, gross)
          const oldWhole = shareBefore(r.cents, net, gross)
          const newWhole = tabShareCents(r.cents, gross, gross)
          for (const [o, n] of [
            [oldPaid, newPaid],
            [oldWhole, newWhole],
          ] as const) {
            const gap = Math.abs(Math.round((o - n) * 10_000))
            expect(gap).toBeLessThanOrEqual(deployBound(r.cents))
            if (r.cents === 100)
              largestPerDollarTip = Math.max(largestPerDollarTip, gap)
          }
          // What the old code wrote before the deploy: settled parts into
          // the lifetime totals, the rest on its way or on hold, each with
          // the cents it moved stored on the receipt.
          if (paidBefore.gross <= BigInt(0)) {
            pendingOld = roundCents(pendingOld + oldWhole)
            pendingNew = roundCents(pendingNew + newWhole)
          } else {
            arrived = roundCents(arrived + oldPaid)
            allowed += deployBound(r.cents)
          }
          // After the deploy the rest is paid: the new rule credits each
          // paid range, and the buckets give back exactly what they hold.
          const after = { gross, net }
          arrived = roundCents(
            arrived +
              tabPaidDelta(r.cents, gross, 'XLM', paidBefore, after)
                .tabEarnedCents!
          )
          arrivedNew = roundCents(arrivedNew + newWhole)
        }
        // While the deploy's pending tips wait: the old figures, within bound.
        expect(
          Math.abs(Math.round((pendingOld - pendingNew) * 10_000))
        ).toBeLessThanOrEqual(
          pair
            .filter((r) => paidPartOf(r, before).gross <= BigInt(0))
            .reduce((sum, r) => sum + deployBound(r.cents), 0)
        )
        // Arrived keeps the old figures of what was paid before the deploy.
        expect(
          Math.abs(Math.round((arrived - arrivedNew) * 10_000))
        ).toBeLessThanOrEqual(allowed)
      }
    }
    // For a $1 tip the old figure is at most 1/10,000 of a cent off.
    expect(largestPerDollarTip).toBe(1)
  })

  it('settles what the old rule left on its way and on hold exactly to zero, and arrived keeps the old cents within 1/10,000 of a cent a tip', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await t.run(async (ctx) => {
      const price = (await ctx.db.query('xlmPriceCache').first())!
      await ctx.db.patch(price._id, { priceUsd: 0.2011 })
    })
    // Room for four $1 tips at $0.2011: 10 more XLM in the tab.
    await ingest(t, ev.deposited(READER, BigInt(10) * XLM, BigInt(20) * XLM))
    for (let i = 0; i < 4; i++) await tip(t, s, { cents: 100 })
    const receipts = await t.run(async (ctx) =>
      (await ctx.db.query('tabReceipts').collect()).sort(
        (a, b) => a.seq - b.seq
      )
    )
    const gross = BigInt(receipts[0]!.amount)
    // Before the deploy: three tips settled, two and a half of them paid.
    // The third is on hold for its unpaid half; the fourth is on its way.
    const paidBefore = gross * BigInt(2) + gross / BigInt(2)
    await ingest(
      t,
      ev.tabSettled({
        cumulative: gross * BigInt(3),
        paidAfter: paidBefore,
        gross: paidBefore,
      })
    )
    // What the old rule wrote for each receipt.
    const oldPaid = receipts.map((r) =>
      shareBefore(100, receiptPaidNet(r, paidBefore), gross)
    )
    const oldWhole = receipts.map((r) => shareBefore(100, receiptNet(r), gross))
    // The second and fourth receipts' own nets are a base unit under 97.5%.
    expect(oldWhole).toEqual([97.5, 97.4999, 97.5, 97.4999])
    const oldOnHold = roundCents(oldWhole[2]! - oldPaid[2]!)
    const oldArrived = roundCents(oldPaid[0]! + oldPaid[1]! + oldPaid[2]!)
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('tabReceipts').collect()
      const bySeq = (seq: number) => rows.find((r) => r.seq === seq)!
      expect(rows.map((r) => r.status).sort()).toEqual(
        ['ACCEPTED', 'SETTLED', 'SETTLED', 'SHORTFALL'].sort()
      )
      await ctx.db.patch(bySeq(receipts[2]!.seq)._id, {
        moneyAppliedCents: oldOnHold,
      })
      await ctx.db.patch(bySeq(receipts[3]!.seq)._id, {
        moneyAppliedCents: oldWhole[3],
      })
      const row = (await ctx.db.query('authorEarnings').collect()).find(
        (r) => r.userId === s.authorId
      )!
      await ctx.db.patch(row._id, {
        tabPendingCents: oldWhole[3],
        tabOnHoldCents: oldOnHold,
        tabEarnedCents: oldArrived,
      })
    })
    // Between the deploy and the next payment: the old figures stand, and
    // every row already reads the new share.
    const between = await writerViews(t, s)
    expect(between.earnings).toMatchObject({
      pendingCents: 97.4999,
      onHoldCents: oldOnHold,
      availableCents: oldArrived,
    })
    for (const row of between.rows) expect(row.netCents).toBe(97.5)

    // The deploy is in; the rest is paid under the new rule.
    const total = gross * BigInt(4)
    await ingest(
      t,
      ev.tabSettled({
        cumulative: total,
        paidAfter: total,
        gross: total - paidBefore,
      })
    )
    const after = await writerViews(t, s)
    expect(after.earnings).toMatchObject({
      pendingCents: 0,
      pendingCount: 0,
      onHoldCents: 0,
      settledCount: 4,
    })
    // Arrived: the old cents of what was paid before, the new cents after.
    expect(after.earnings.availableCents).toBe(
      roundCents(oldArrived + (97.5 - 48.75) + 97.5)
    )
    // Within the bound for the three tips credited before the deploy.
    const gap = Math.abs(
      Math.round((after.earnings.availableCents - 390) * 10_000)
    )
    expect(gap).toBeLessThanOrEqual(3 * deployBound(100))
    expect(gap).toBeGreaterThan(0)
  })
})
