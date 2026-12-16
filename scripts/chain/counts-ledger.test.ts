/// <reference types="vite/client" />
/**
 * Tip counts through the real balance ledger (`convex/lib/chain/tabLedger.ts`):
 * a paid part counted through settlement, shortfall and close; a later
 * partial payment counted without a status change; a highlight tip from a
 * personal link; and a tip accepted without a code, then retried with one.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  DAY_LEDGERS,
  SETTLE_GRACE_LEDGERS,
} from '../../convex/lib/chain/tabLedger'
import {
  HIGHLIGHT,
  LEDGER,
  VALID_UNTIL,
  XLM,
  as,
  ev,
  ingest,
  modules,
  prepare,
  receiptStatuses,
  seed,
  sign,
  tip,
  withTabEnv,
} from './tab-kit'

withTabEnv()

const counts = (t: ReturnType<typeof convexTest>) =>
  t.run(async (ctx) => ({
    articles: (await ctx.db.query('articleTipStats').collect()).map((a) => ({
      tipCount: a.tipCount,
      tipCents: a.tipCents,
    })),
    entries: (await ctx.db.query('tipCountEntries').collect()).map((e) => ({
      live: e.live,
      cents: e.cents,
      state: e.syncedState,
    })),
    lines: await ctx.db.query('shareLineStats').collect(),
  }))

describe('a paid part, then the rest unpaid', () => {
  it('counts the paid part through settlement, shortfall and close', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10 })
    await tip(t, s, { cents: 25 })
    const accepted = await counts(t)
    // 1.5 of 3.5 XLM paid: receipt 1 settles, receipt 2 is 0.5 of 2.5 paid.
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(3_500_000),
        paidAfter: BigInt(1_500_000),
        gross: BigInt(1_500_000),
      })
    )
    const short = await counts(t)
    const shortStatuses = await receiptStatuses(t)
    await ingest(
      t,
      ev.withdrawStarted(BigInt(9) * XLM, LEDGER + 3 * DAY_LEDGERS)
    )
    await ingest(
      t,
      ev.withdrawn(BigInt(9) * XLM, { ledger: LEDGER + 3 * DAY_LEDGERS })
    )
    await ingest(
      t,
      ev.voucherSkipped(BigInt(3_500_000), 2, {
        ledger: VALID_UNTIL + SETTLE_GRACE_LEDGERS + 1,
      })
    )
    const closed = await counts(t)
    const closedStatuses = await receiptStatuses(t)
    expect(accepted.articles).toEqual([{ tipCount: 2, tipCents: 35 }])
    expect(shortStatuses).toEqual(['SETTLED', 'SHORTFALL'])
    expect(short.articles).toEqual([{ tipCount: 2, tipCents: 15 }])
    expect(closedStatuses).toEqual(['SETTLED', 'UNPAID'])
    expect(closed.articles).toEqual([{ tipCount: 2, tipCents: 15 }])
  })
})

describe('a later partial payment of a receipt already short', () => {
  it('counts the new paid part without a status change', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10 })
    await tip(t, s, { cents: 25 })
    // First: only receipt 1 paid; receipt 2 is SHORTFALL with nothing paid.
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(3_500_000),
        paidAfter: BigInt(1_000_000),
        gross: BigInt(1_000_000),
      })
    )
    const first = await counts(t)
    const firstStatuses = await receiptStatuses(t)
    // Then 0.5 of receipt 2's 2.5 XLM: it stays SHORTFALL.
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(3_500_000),
        paidAfter: BigInt(1_500_000),
        gross: BigInt(500_000),
      })
    )
    const second = await counts(t)
    const secondStatuses = await receiptStatuses(t)
    expect(firstStatuses).toEqual(['SETTLED', 'SHORTFALL'])
    expect(first.articles).toEqual([{ tipCount: 1, tipCents: 10 }])
    expect(secondStatuses).toEqual(['SETTLED', 'SHORTFALL'])
    expect(second.articles).toEqual([{ tipCount: 2, tipCents: 15 }])
  })
})

async function share(
  t: ReturnType<typeof convexTest>,
  articleId: Id<'articles'>,
  by: Id<'users'>,
  code: string
) {
  await t.run((ctx) =>
    ctx.db.insert('shares', {
      code,
      kind: 'personal',
      articleId,
      passageId: 'p-shared-line',
      sentenceStart: 0,
      sentenceEnd: 0,
      quote: 'A shared line.',
      contentVersion: 1,
      createdBy: by,
      createdAt: 1,
      checkedAt: 1,
    })
  )
}

describe('a highlight balance tip from a personal link', () => {
  it('is accepted, records the link and counts the sharer line once', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const sharer = await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'sharer',
        email: 'sharer@example.test',
        createdAt: 1,
        updatedAt: 1,
      })
    )
    await share(t, s.articleId, sharer, 'abcdefgh')
    const p = await prepare(t, s, { highlight: HIGHLIGHT })
    const accepted = await as(t, s.readerId).mutation(api.tabs.submitTip, {
      prepareId: p.prepareId,
      receipt: p.receipt,
      signature: sign(p),
      shareCode: 'abcdefgh',
    })
    const row = await t.run((ctx) => ctx.db.get(p.prepareId))
    const c = await counts(t)
    expect(accepted).toMatchObject({ status: 'ACCEPTED' })
    expect(row?.sourceShareId).toBeDefined()
    expect(c.lines.map((l) => l.readers)).toEqual([1])
  })
})

describe('a tip accepted without a code, then retried with one', () => {
  it('records nothing and counts no line', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const sharer = await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'sharer',
        email: 'sharer@example.test',
        createdAt: 1,
        updatedAt: 1,
      })
    )
    await share(t, s.articleId, sharer, 'abcdefgh')
    const p = await prepare(t, s)
    const args = {
      prepareId: p.prepareId,
      receipt: p.receipt,
      signature: sign(p),
    }
    await as(t, s.readerId).mutation(api.tabs.submitTip, args)
    const again = await as(t, s.readerId).mutation(api.tabs.submitTip, {
      ...args,
      shareCode: 'abcdefgh',
    })
    const row = await t.run((ctx) => ctx.db.get(p.prepareId))
    const c = await counts(t)
    expect(again).toMatchObject({ alreadyAccepted: true })
    expect(row?.sourceShareId).toBeUndefined()
    expect(c.lines).toEqual([])
  })
})
