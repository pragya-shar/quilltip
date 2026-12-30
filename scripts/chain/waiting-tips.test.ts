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
import {
  MAX_CLOSE_TIPS,
  MAX_WAITING_TIPS,
  SETTLE_GRACE_LEDGERS,
} from '../../convex/lib/chain/tabLedger'
import schema from '../../convex/schema'
import {
  LARGEST_TIP,
  largestEarnings,
  limited,
  manyTips,
} from './many-tips-kit'
import {
  EPOCH,
  LEDGER,
  SETTLER,
  VALID_UNTIL,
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

/** The largest rows must fit with room to spare. */
const roomy = () => limited(0.85)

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

  it('the 59th and the 60th are accepted, the 61st is not', async () => {
    const t = limited()
    const { s, total } = await manyTips(t, 1, 58)
    await tip(t, s, { cents: 1 })
    expect(await waiting(t)).toBe(59)
    await tip(t, s, { cents: 1 })
    expect(await waiting(t)).toBe(MAX_WAITING_TIPS)
    await refused(t, s)

    // A tip to another writer is a pair of its own.
    await tip(t, s, { cents: 1, articleId: s.otherArticleId })

    // One paid tip makes room for one more, and only one.
    await pay(t, total, 58, 1)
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
    const { s } = await manyTips(t, 1, 59)
    const late = await prepare(t, s, { cents: 1 })
    await tip(t, s, { cents: 2 })
    const before = await account(t)
    expect(await errorCode(submit(t, s, late))).toBe('TAB_NOT_READY')
    expect(await waiting(t)).toBe(MAX_WAITING_TIPS)
    expect(await account(t)).toEqual(before)
  })

  it('an accepted tip is still told as accepted while the pair is full', async () => {
    const t = limited()
    const { s } = await manyTips(t, 1, 59)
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

/** Texts and lists of `LARGEST_TIP`'s tables that never hold more than an id. */
const SHORT = {
  highlightTips: `
    amountUsdSuspicionReason chainArticleKey chainContentHash chainEpoch
    chainEventId chainHighlightKey clientRef contractTipId
    earningsSkipReason endContainerPath expectedAmountStroops
    expectedArticleSymbol expectedAuthorAddress expectedContractId
    expectedDestinationAccount expectedFunction expectedHighlightId
    expectedMaxTime expectedMinTime expectedSourceAccount
    expectedTipperAddress failureReason feeBaseUnits grossBaseUnits
    highlightId message mismatchReason netBaseUnits onChainArticleKey
    onChainAuthorAddress onChainClientRef onChainGrossBaseUnits
    onChainHighlightKey onChainTipperAddress onChainTokenContractId
    quoteSource replacedByRequestId requestId reviewNote startContainerPath
    status stellarAmountXlm stellarDestinationAccount stellarFeeCharged
    stellarMemo stellarNetwork stellarSourceAccount stellarTxId tabPrepare
    tabReceiptId tokenContractId`,
  // By token contract, and a rebuild that runs once.
  authorEarnings: `
    collectedBaseUnits earnedBaseUnits lifetimeRebuild pendingBaseUnits
    tabAheadBaseUnits tabCollectedAppliedBaseUnits tabCollectedCentsByToken
    tabEarnedCentsByToken tabMatchedBaseUnits tabSettledBaseUnits
    v1ShareStroops walletEarnedBaseUnits`,
}
type Kind = { kind: string; members?: Kind[] }
const canGrow = ({ kind, members }: Kind): boolean =>
  ['string', 'array', 'record', 'object', 'any'].includes(kind) ||
  (members?.some(canGrow) ?? false)

describe('a full settlement fits in one mutation', { timeout: 60_000 }, () => {
  const HASH = 'ab'.repeat(32)

  /**
   * One settlement of every pair, as the settler records it and as the index
   * stores it: each in one mutation. Then the index alone, for a payment that
   * no settler recorded first. `paidOf` says how many tips of a pair an
   * earlier settlement paid. `make` sets the limits they must fit in.
   */
  async function settles(
    pairs: number,
    tips: number,
    paidOf: (pair: number) => number = () => 0,
    { largest = false, make = limited } = {}
  ) {
    for (const recorded of [true, false]) {
      const t = make()
      const { readers, total } = await manyTips(t, pairs, tips, { largest })
      const one = total / BigInt(tips)
      const paid = (i: number) => one * BigInt(paidOf(i))
      for (const [i, reader] of readers.entries()) {
        // In steps, as settlements within the limits paid them.
        for (let from = 0; from < paidOf(i); from += MAX_SETTLE_TIPS) {
          const count = Math.min(MAX_SETTLE_TIPS, paidOf(i) - from)
          const after = one * BigInt(from + count)
          const gross = one * BigInt(count)
          await ingest(
            t,
            ev.tabSettled({
              reader,
              cumulative: after,
              paidAfter: after,
              gross,
            })
          )
        }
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

  // Both limits at once, with the largest rows, and with room to spare.
  it('the largest one: 31 pairs with 496 tips, of which 60 wait', async () => {
    const paidOf = (pair: number) => (pair < 29 ? 14 : 15)
    const waits = Array.from({ length: 31 }, (_, i) => 16 - paidOf(i))
    expect(waits.length).toBe(MAX_SETTLE_BATCH - 1)
    expect(waits.reduce((a, b) => a + b)).toBe(MAX_SETTLE_TIPS)
    expect(MAX_SETTLE_HISTORY - 31 * 16).toBeLessThan(16)
    await settles(31, 16, paidOf, { largest: true, make: roomy })
  })

  it('two long pairs with 500 tips, of which 60 wait', () =>
    settles(2, MAX_SETTLE_HISTORY / 2, () => 220, {
      largest: true,
      make: roomy,
    }))

  it('one full pair, of which 60 tips wait', () =>
    settles(1, 256, () => 256 - MAX_WAITING_TIPS, {
      largest: true,
      make: roomy,
    }))

  // Pairs from before there was a limit go alone, up to what fits at all.
  it('one full pair with 80 waiting tips and the largest rows', () =>
    settles(1, 256, () => 176, { largest: true }))

  it('one pair with 239 waiting tips and small rows', () => settles(1, 239))

  it('the largest rows hold every long text and list there is', () => {
    const long: Record<string, object> = {
      highlightTips: LARGEST_TIP,
      authorEarnings: largestEarnings('' as Seeded['articleId']),
    }
    for (const [table, short] of Object.entries(SHORT)) {
      const { fields } = schema.tables[table as 'highlightTips'].validator
      const sized = Object.entries(fields)
        .filter(([, value]) => canGrow(value))
        .map(([name]) => name)
      const named = [...short.trim().split(/\s+/), ...Object.keys(long[table]!)]
      // A new field: how long can it be? Add it to the largest rows or here.
      expect(sized.sort()).toEqual(named.sort())
    }
  })
})

describe('pairs that end unpaid', { timeout: 60_000 }, () => {
  const END = VALID_UNTIL + SETTLE_GRACE_LEDGERS + 1
  const sweep = async (t: T) => {
    await t.run(async ({ db }) => {
      const cursor = await db.query('chainCursor').first()
      await db.patch(cursor!._id, { lastLedger: END, latestLedger: END })
    })
    return t.mutation(internal.tabSettlement.sweepExpired, { ledger: END })
  }

  it('one call closes at most 100 tips, also with the largest rows', async () => {
    const t = roomy()
    await manyTips(t, 21, 5, { largest: true })
    expect(await sweep(t)).toEqual({ closed: 20, more: true })
    expect(await waiting(t)).toBe(5)
    expect(await sweep(t)).toEqual({ closed: 1, more: false })
    const ends = await receiptStatuses(t)
    expect(ends).toEqual(Array(21 * 5).fill('UNPAID'))
    expect(20 * 5).toBe(MAX_CLOSE_TIPS)
  })

  it('a full pair goes, and goes alone', async () => {
    const t = roomy()
    const { readers, total } = await manyTips(t, 2, 256, { largest: true })
    const one = total / BigInt(256)
    for (const reader of readers) {
      for (const upTo of [60, 120, 180, 196]) {
        const paid = one * BigInt(upTo)
        const gross = one * BigInt(upTo === 196 ? 16 : 60)
        await ingest(
          t,
          ev.tabSettled({ reader, cumulative: paid, paidAfter: paid, gross })
        )
      }
    }
    expect(await waiting(t)).toBe(2 * MAX_WAITING_TIPS)
    expect(await sweep(t)).toEqual({ closed: 1, more: true })
    expect(await waiting(t)).toBe(MAX_WAITING_TIPS)
    expect(await sweep(t)).toEqual({ closed: 1, more: false })
    expect(await waiting(t)).toBe(0)
  })

  it('the pairs of a closed epoch end in the same steps', async () => {
    const t = limited()
    await manyTips(t, 3, 40)
    vi.stubEnv('CHAIN_EPOCH', 'testnet-next')
    const step = () =>
      t.mutation(internal.tabs.voidResetEpoch, { chainEpoch: EPOCH })
    expect(await step()).toEqual({ voided: 2, more: true })
    expect(await step()).toEqual({ voided: 1, more: false })
    expect(await receiptStatuses(t)).toEqual(Array(120).fill('VOID_RESET'))
  })

  it('an event that ends the pairs of one reader closes 100 tips and leaves the rest to the next calls', async () => {
    const t = limited()
    await manyTips(t, 1, 40)
    // More pairs of the reader, by address, with these numbers of tips.
    const counts = [60, 1, 101, 99, 1, 100]
    const writers = counts.map((_, i) => `Z${i}`)
    await t.run(async ({ db }) => {
      const { _id, _creationTime, ...row } = (await db
        .query('tabVouchers')
        .first())!
      for (const [i, seq] of counts.entries())
        await db.insert('tabVouchers', {
          ...row,
          writerAddress: writers[i]!,
          seq,
          leafHashes: [],
        })
    })
    const open = () =>
      t.run(async ({ db }) =>
        (await db.query('tabVouchers').collect())
          .filter((v) => v.state === 'ACTIVE')
          .map((v) => v.seq)
      )
    await ingest(t, ev.voucherSkipped(BigInt(1), 2, { ledger: END }))
    const seen = [await open()]
    while (seen.at(-1)!.length && seen.length < 10) {
      vi.runAllTimers()
      await t.finishInProgressScheduledFunctions()
      seen.push(await open())
    }
    expect(seen).toEqual([
      [1, 101, 99, 1, 100],
      [101, 99, 1, 100],
      [99, 1, 100],
      [100],
      [],
    ])
    expect((await account(t)).outstanding).toBe('0')
  })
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
