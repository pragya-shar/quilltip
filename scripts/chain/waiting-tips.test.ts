/// <reference types="vite/client" />
/**
 * How many tips can wait for their settlement at one time, so that Convex
 * can always store what pays them. Convex's limits are on in every case.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { internal } from '../../convex/_generated/api'
import { countWaitingTips } from '../../convex/lib/chain/settlementStore'
import {
  MAX_SETTLE_BATCH,
  MAX_SETTLE_HISTORY,
  MAX_SETTLE_TIPS,
} from '../../convex/lib/chain/settler'
import { MAX_WAITING_TIPS } from '../../convex/lib/chain/tabLedger'
import { limited, manyTips } from './many-tips-kit'
import {
  LEDGER,
  SETTLER,
  WRITER,
  account,
  errorCode,
  ev,
  ingest,
  prepare,
  receiptStatuses,
  submit,
  tip,
  voucherRow,
  withTabEnv,
  type Seeded,
  type T,
} from './tab-kit'

withTabEnv()
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

/** The first `count` of the pair's tips of one cent are paid. */
async function pay(t: T, total: bigint, all: number, count: number) {
  const paid = (total / BigInt(all)) * BigInt(count)
  const before = BigInt((await voucherRow(t)).paidOnChain)
  await ingest(
    t,
    ev.tabSettled(
      { cumulative: paid, paidAfter: paid, gross: paid - before },
      { ledger: LEDGER + 5 }
    )
  )
}

const waiting = async (t: T) =>
  (await receiptStatuses(t)).filter((x) => x === 'ACCEPTED').length
const tipRows = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query('tips').collect()).length)

describe('tips of one pair that wait', { timeout: 60_000 }, () => {
  const refused = async (t: T, s: Seeded) => {
    const before = { rows: await tipRows(t), account: await account(t) }
    expect(await errorCode(prepare(t, s, { cents: 1 }))).toBe('TAB_NOT_READY')
    // Nothing is written and nothing is reserved.
    expect({ rows: await tipRows(t), account: await account(t) }).toEqual(
      before
    )
  }

  it('the 99th and the 100th are accepted, the 101st is not', async () => {
    const t = limited()
    const { s, total } = await manyTips(t, 1, 98)
    await tip(t, s, { cents: 1 })
    expect(await waiting(t)).toBe(99)
    await tip(t, s, { cents: 1 })
    expect(await waiting(t)).toBe(MAX_WAITING_TIPS)
    await refused(t, s)

    // A tip to another writer is a pair of its own.
    await tip(t, s, { cents: 1, articleId: s.otherArticleId })

    // One paid tip makes room for one more, and only one.
    await pay(t, total, 98, 1)
    await tip(t, s, { cents: 1 })
    await refused(t, s)
  })

  it('paid tips do not count, and all of a full pair are paid at once', async () => {
    const t = limited()
    const { s, total } = await manyTips(t, 1, MAX_WAITING_TIPS)
    await refused(t, s)
    await pay(t, total, MAX_WAITING_TIPS, MAX_WAITING_TIPS)
    expect(await waiting(t)).toBe(0)
    for (let i = 0; i < MAX_WAITING_TIPS; i++) await tip(t, s, { cents: 1 })
    expect(await waiting(t)).toBe(MAX_WAITING_TIPS)
    await refused(t, s)
  })

  it('a tip that is prepared before another fills the pair is not accepted', async () => {
    const t = limited()
    const { s } = await manyTips(t, 1, 99)
    const late = await prepare(t, s, { cents: 1 })
    await tip(t, s, { cents: 2 })
    const before = await account(t)
    expect(await errorCode(submit(t, s, late))).toBe('TAB_NOT_READY')
    expect(await waiting(t)).toBe(MAX_WAITING_TIPS)
    expect(await account(t)).toEqual(before)
  })

  it('an accepted tip is still told as accepted while the pair is full', async () => {
    const t = limited()
    const { s } = await manyTips(t, 1, 99)
    const p = await prepare(t, s, { cents: 1, requestId: 'the-last-one' })
    const first = await submit(t, s, p)
    await refused(t, s)
    expect(await submit(t, s, p)).toMatchObject({
      alreadyAccepted: true,
      receiptId: first.receiptId,
    })
    const again = await prepare(t, s, { cents: 1, requestId: 'the-last-one' })
    expect(again.prepareId).toBe(p.prepareId)
  })
})

describe('a full settlement fits in one mutation', { timeout: 60_000 }, () => {
  const HASH = 'ab'.repeat(32)

  /**
   * One settlement of every pair, as the settler records it and as the index
   * stores it: each in one mutation. Then the index alone, for a payment that
   * no settler recorded first. `paidOf` says how many tips of a pair an
   * earlier settlement paid.
   */
  async function settles(
    pairs: number,
    tips: number,
    paidOf: (pair: number) => number = () => 0
  ) {
    for (const recorded of [true, false]) {
      const t = limited()
      const { readers, total } = await manyTips(t, pairs, tips)
      const paid = (i: number) => (total / BigInt(tips)) * BigInt(paidOf(i))
      for (const [i, reader] of readers.entries()) {
        const before = paid(i)
        if (before === BigInt(0)) continue
        const all = { cumulative: before, paidAfter: before, gross: before }
        await ingest(t, ev.tabSettled({ reader, ...all }))
      }
      const at = { ledger: LEDGER + 5, txHash: HASH }
      const gross = (reader: string) => total - paid(readers.indexOf(reader))
      if (recorded) {
        const voucherIds = await t.run(async (ctx) =>
          (await ctx.db.query('tabVouchers').collect()).map((v) => v._id)
        )
        const settlementId = await t.mutation(internal.tabSettlement.begin, {
          voucherIds,
          cumulatives: voucherIds.map(() => String(total)),
          submitter: SETTLER.publicKey(),
          maxTime: Math.floor(Date.now() / 1000) + 60,
        })
        await t.mutation(internal.tabSettlement.finish, {
          settlementId,
          result: {
            status: 'CONFIRMED',
            ...at,
            outcomes: readers.map((reader) => ({
              kind: 'settled' as const,
              reader,
              writer: WRITER,
              keyId: 0,
              cumulative: String(total),
              paidAfter: String(total),
              gross: String(gross(reader)),
              fee: '0',
            })),
          },
        })
        expect(await waiting(t)).toBe(0)
      }
      await ingest(
        t,
        ...readers.map((reader) =>
          ev.tabSettled(
            {
              reader,
              cumulative: total,
              paidAfter: total,
              gross: gross(reader),
            },
            at
          )
        )
      )
      expect(await waiting(t)).toBe(0)
      expect(await receiptStatuses(t)).toHaveLength(pairs * tips)
    }
  }

  it('the largest one: 32 pairs with 800 tips, of which 150 wait', async () => {
    const paidOf = (pair: number) => (pair < 10 ? 21 : 20)
    const waits = Array.from({ length: 32 }, (_, i) => 25 - paidOf(i))
    expect(waits.length).toBe(MAX_SETTLE_BATCH)
    expect(waits.reduce((a, b) => a + b)).toBe(MAX_SETTLE_TIPS)
    expect(32 * 25).toBe(MAX_SETTLE_HISTORY)
    await settles(32, 25, paidOf)
  })

  it('one pair with 230 waiting tips, from before there was a limit', () =>
    settles(1, 230))
})

describe('countWaitingTips', { timeout: 60_000 }, () => {
  it('counts the tips that are not paid, with few look-ups', async () => {
    const t = limited()
    const { total } = await manyTips(t, 1, 100)
    const one = total / BigInt(100)
    const count = (paid: bigint, left = 100) =>
      t.run(async (ctx) => {
        const voucher = (await ctx.db.query('tabVouchers').first())!
        const budget = { left }
        const tips = await countWaitingTips(
          ctx,
          { ...voucher, paidOnChain: String(paid) },
          budget
        )
        return { tips, lookUps: left - budget.left }
      })
    let most = 0
    for (let paid = 0; paid < 100; paid++) {
      const { tips, lookUps } = await count(one * BigInt(paid))
      expect(tips).toBe(100 - paid)
      most = Math.max(most, lookUps)
    }
    expect(most).toBeLessThanOrEqual(13)
    expect(await count(BigInt(0))).toEqual({ tips: 100, lookUps: 0 })
    expect(await count(one * BigInt(99))).toEqual({ tips: 1, lookUps: 1 })
    // A tip that is paid in part still waits.
    expect(await count(one * BigInt(99) - BigInt(1))).toMatchObject({ tips: 2 })
    expect(await count(one - BigInt(1))).toMatchObject({ tips: 100 })

    // With no look-ups left the answer is never too low.
    for (let left = 0; left < 13; left++) {
      for (const paid of [1, 37, 60, 99]) {
        const { tips } = await count(one * BigInt(paid), left)
        expect(tips).toBeGreaterThanOrEqual(100 - paid)
        expect(tips).toBeLessThanOrEqual(100)
      }
    }
  })
})
