/// <reference types="vite/client" />
/**
 * How many tips can wait for their settlement at one time, so that Convex
 * can always store what pays them. Convex's limits are on in every case.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_WAITING_TIPS } from '../../convex/lib/chain/tabLedger'
import { limited, manyTips } from './many-tips-kit'
import {
  LEDGER,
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
