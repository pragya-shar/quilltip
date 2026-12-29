/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import type { Doc } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'
import { applyPairSettlement } from '../../convex/lib/chain/tabLedger'
import {
  as,
  ev,
  HIGHLIGHT,
  ingest,
  LEDGER,
  modules,
  seed,
  tip,
  voucherRow,
  withTabEnv,
} from './tab-kit'

withTabEnv()

const paginationOpts = { numItems: 20, cursor: null }
const firstHash = '11'.repeat(32)
const secondHash = '22'.repeat(32)

// Both approvals have already landed by RPC. Index the second interval first.
async function confirmed() {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  const first = await tip(t, s, { requestId: 'article-first' })
  vi.advanceTimersByTime(1000)
  const second = await tip(t, s, {
    requestId: 'line-second',
    highlight: HIGHLIGHT,
  })
  const pair = await voucherRow(t)
  const amount = BigInt(first.receipt.amount)
  const total = BigInt(second.receipt.cumulativeAfter)
  await t.run((ctx) =>
    applyPairSettlement(ctx, {
      voucherId: pair._id,
      paidAfter: total,
      cumulative: total,
      now: Date.now(),
    })
  )
  const settledAt = await t.run(
    async (ctx) => (await ctx.db.query('tips').first())!.earningsAppliedAt!
  )
  const payment = (after: bigint, ledger: number, txHash: string) =>
    ev.tabSettled(
      {
        cumulative: after,
        paidAfter: after,
        gross: amount,
        fee: amount / BigInt(40),
      },
      { ledger, txHash }
    )
  const a = payment(amount, LEDGER + 1, firstHash)
  const b = payment(total, LEDGER + 2, secondHash)
  const reader = as(t, s.readerId)
  const writer = as(t, s.authorId)
  const activity = async (role: 'reader' | 'writer') =>
    (
      await (role === 'reader' ? reader : writer).query(api.activity.mine, {
        role,
        paginationOpts,
      })
    ).page
  const article = async () =>
    (await reader.query(api.activity.mineOnArticle, { articleId: s.articleId }))
      .tips
  const tab = async () =>
    (await reader.query(api.tabActivity.getMyTabTips, {}))!.tips
  const loseCoverage = () =>
    t.run((ctx) => ctx.db.patch(pair._id, { indexedPaid: [] }))
  return {
    t,
    settledAt,
    first,
    second,
    a,
    b,
    reader,
    writer,
    activity,
    article,
    tab,
    loseCoverage,
    pair,
  }
}

describe('settlement display waits for the receipt interval', () => {
  for (const role of ['reader', 'writer'] as const)
    it(`activity.mine for the ${role} keeps each accepted receipt until indexed`, async () => {
      const { t, activity, a, b, loseCoverage } = await confirmed()
      const read = async () =>
        (await activity(role)).map((e) => [e.state, e.txHash])
      const waiting = ['accepted', null]
      const onChain = (hash: string) => [
        'on-chain',
        role === 'reader' ? hash : null,
      ]
      expect(await read()).toEqual([waiting, waiting])
      const amounts = async () =>
        (await activity(role)).map((e) => [
          e.paidCents,
          e.paidNetCents,
          e.amountCents,
          e.netCents,
        ])
      const paid = await amounts()
      await ingest(t, b)
      expect(await read()).toEqual([onChain(secondHash), waiting])
      await ingest(t, a)
      expect(await read()).toEqual([onChain(secondHash), onChain(firstHash)])
      if (role === 'writer')
        expect((await activity(role)).map((e) => e.requestId)).toEqual([
          null,
          null,
        ])
      await loseCoverage()
      expect(await read()).toEqual([waiting, waiting])
      expect(await amounts()).toEqual(paid)
    })

  it('mineOnArticle keeps the mark on each original request while coverage changes', async () => {
    const { t, article, a, b, loseCoverage } = await confirmed()
    const read = async () =>
      (await article()).map((e) => [e.requestId, e.state])
    const waiting = [
      ['line-second', 'accepted'],
      ['article-first', 'accepted'],
    ]
    expect(await read()).toEqual(waiting)
    await ingest(t, b)
    expect(await read()).toEqual([['line-second', 'on-chain'], waiting[1]])
    await ingest(t, a)
    expect(await read()).toEqual([
      ['line-second', 'on-chain'],
      ['article-first', 'on-chain'],
    ])
    await loseCoverage()
    expect(await read()).toEqual(waiting)
  })

  it('getMyTabTips cannot settle from the RPC result or a later interval alone', async () => {
    const { t, tab, a, b, loseCoverage } = await confirmed()
    const read = async () =>
      (await tab()).map((e) => [e.status, e.settledTxHash])
    const waiting = ['ACCEPTED', null]
    expect(await read()).toEqual([waiting, waiting])
    await ingest(t, b)
    expect(await read()).toEqual([['SETTLED', secondHash], waiting])
    await ingest(t, a)
    expect(await read()).toEqual([
      ['SETTLED', secondHash],
      ['SETTLED', firstHash],
    ])
    await loseCoverage()
    expect(await read()).toEqual([waiting, waiting])
  })

  for (const path of ['activity', 'tab'] as const)
    it(`${path} never borrows another receipt’s transaction even if both are settled`, async () => {
      const { t, first, a, b, activity, tab } = await confirmed()
      await ingest(t, a, b)
      const read = async () =>
        path === 'tab'
          ? (await tab()).map((e) => [e.status === 'SETTLED', e.settledTxHash])
          : (await activity('reader')).map((e) => [
              e.state === 'on-chain',
              e.txHash,
            ])
      expect(await read()).toEqual([
        [true, secondHash],
        [true, firstHash],
      ])
      await t.run((ctx) =>
        ctx.db.patch(first.receiptId, { settledEventId: undefined })
      )
      expect(await read()).toEqual([
        [true, secondHash],
        [true, null],
      ])
      await t.run((ctx) =>
        ctx.db.patch(first.receiptId, { settledEventId: b.id })
      )
      expect(await read()).toEqual([
        [true, secondHash],
        [true, null],
      ])
    })

  it('a gap at the start keeps the receipt accepted even with its last unit indexed', async () => {
    const { t, a, b, activity, tab, pair } = await confirmed()
    await ingest(t, a, b)
    await t.run((ctx) =>
      ctx.db.patch(pair._id, {
        indexedPaid: [{ from: '1', to: pair.cumulative }],
      })
    )
    expect((await tab()).map((r) => [r.status, r.settledTxHash])).toEqual([
      ['SETTLED', secondHash],
      ['ACCEPTED', null],
    ])
    expect((await activity('reader')).map((r) => r.state)).toEqual([
      'on-chain',
      'accepted',
    ])
  })

  it('a cached direct payment hash cannot become a tab link in either wallet', async () => {
    const { t, a, b, reader, writer } = await confirmed()
    await ingest(t, a, b)
    const id = await t.run(async (ctx) => {
      const row = (await ctx.db.query('tips').first())!
      await ctx.db.patch(row._id, { stellarTxId: secondHash })
      return row._id
    })
    expect(
      (await reader.query(api.tips.listMySentTips, { paginationOpts })).page[0]
    ).toMatchObject({ status: 'SETTLED', stellarTxId: null })
    const received = [
      ...(await writer.query(api.tips.listMyReceivedTips, { paginationOpts }))
        .page,
      ...(await writer.query(api.tips.getUserReceivedTips, {})),
    ]
    expect(received).toHaveLength(2)
    for (const row of received) {
      expect(row.status).toBe('SETTLED')
      expect(row).not.toHaveProperty('stellarTxId')
    }
    expect((await t.run((ctx) => ctx.db.get(id)))?.stellarTxId).toBe(secondHash)
  })

  for (const kind of ['article', 'passage'] as const)
    for (const page of [true, false])
      for (const side of ['sent', 'received'] as const)
        it(`wallet ${kind} ${side} ${page ? 'page' : 'list'} waits for its own interval`, async () => {
          const { t, reader, writer, a, b, loseCoverage, settledAt } =
            await confirmed()
          const reads = {
            article: {
              sent: async () =>
                page
                  ? (
                      await reader.query(api.tips.listMySentTips, {
                        paginationOpts,
                      })
                    ).page
                  : reader.query(api.tips.getUserSentTips, {}),
              received: async () =>
                page
                  ? (
                      await writer.query(api.tips.listMyReceivedTips, {
                        paginationOpts,
                      })
                    ).page
                  : writer.query(api.tips.getUserReceivedTips, {}),
            },
            passage: {
              sent: async () =>
                page
                  ? (
                      await reader.query(api.highlightTips.listMySent, {
                        paginationOpts,
                      })
                    ).page
                  : reader.query(api.highlightTips.getByTipper, {}),
              received: async () =>
                page
                  ? (
                      await writer.query(api.highlightTips.listMyReceived, {
                        paginationOpts,
                      })
                    ).page
                  : writer.query(api.highlightTips.getByAuthor, {}),
            },
          }
          const read = async () =>
            (await reads[kind][side]()).map((row) => row.status)
          const waiting = side === 'sent' ? ['ACCEPTED'] : []
          expect(await read()).toEqual(waiting)
          await ingest(t, b)
          expect(await read()).toEqual(
            kind === 'article' ? waiting : ['SETTLED']
          )
          await ingest(t, a)
          expect(await read()).toEqual(['SETTLED'])
          await loseCoverage()
          expect(await read()).toEqual(waiting)
          vi.setSystemTime(settledAt + HOUR + 1)
          expect(await read()).toEqual(['SETTLED'])
          expect((await voucherRow(t)).earnedNet).toBe('1950000')
        })
})

const HOUR = 60 * 60 * 1000
type Example = Awaited<ReturnType<typeof confirmed>>

async function expectWithoutLink(
  example: Example,
  status: 'SETTLED' | 'ACCEPTED'
) {
  const { reader, writer, activity, article, tab } = example
  const state = status === 'SETTLED' ? 'on-chain' : 'accepted'
  for (const role of ['reader', 'writer'] as const) {
    expect((await activity(role)).map((r) => [r.state, r.txHash])).toEqual([
      [state, null],
      [state, null],
    ])
  }
  expect((await article()).map((r) => r.state)).toEqual([state, state])
  expect((await tab()).map((r) => [r.status, r.settledTxHash])).toEqual([
    [status, null],
    [status, null],
  ])
  const sent = await reader.query(api.tips.getUserSentTips, {})
  expect(sent[0]?.status).toBe(status)
  if (status === 'ACCEPTED')
    expect(sent[0]).not.toHaveProperty('earningsAppliedAt')
  expect(
    (await writer.query(api.tips.getUserReceivedTips, {})).map(
      (tip) => tip.status
    )
  ).toEqual(status === 'SETTLED' ? ['SETTLED'] : [])
}

describe('already paid tips on return', () => {
  it('keeps a legacy pair paid without indexedPaid or an event ID', async () => {
    const e = await confirmed()
    await e.t.run((ctx) => ctx.db.patch(e.pair._id, { indexedPaid: undefined }))
    vi.advanceTimersByTime(24 * HOUR)
    await expectWithoutLink(e, 'SETTLED')
  })
  it('holds a one minute gap and shows the original paid row at one hour', async () => {
    const e = await confirmed()
    const before = await voucherRow(e.t)
    vi.setSystemTime(e.settledAt + 60_000)
    await expectWithoutLink(e, 'ACCEPTED')
    vi.setSystemTime(e.settledAt + HOUR - 1)
    await expectWithoutLink(e, 'ACCEPTED')
    vi.advanceTimersByTime(1)
    await expectWithoutLink(e, 'SETTLED')
    expect(await voucherRow(e.t)).toEqual(before)
  })
  it('shows a gap older than one hour without a link until the real event arrives', async () => {
    const e = await confirmed()
    vi.setSystemTime(e.settledAt + HOUR + 1)
    await expectWithoutLink(e, 'SETTLED')
    await ingest(e.t, e.a, e.b)
    expect((await e.tab()).map((r) => r.settledTxHash)).toEqual([
      secondHash,
      firstHash,
    ])
  })
  it('keeps the previous paid display when the settlement time is absent', async () => {
    const e = await confirmed()
    await e.t.run(async (ctx) => {
      const row = (await ctx.db.query('tips').first())!
      await ctx.db.patch(row._id, { earningsAppliedAt: undefined })
    })
    expect((await e.tab()).map((r) => [r.status, r.settledTxHash])).toEqual([
      ['ACCEPTED', null],
      ['SETTLED', null],
    ])
    expect((await e.activity('reader'))[1]).toMatchObject({
      state: 'on-chain',
      txHash: null,
    })
    expect((await e.article())[1]?.state).toBe('on-chain')
    expect(
      (await e.reader.query(api.tips.getUserSentTips, {}))[0]?.status
    ).toBe('SETTLED')
    // Paid-only eligibility still requires the original earnings marker.
    expect(await e.writer.query(api.tips.getUserReceivedTips, {})).toEqual([])
  })

  for (const mismatch of ['moved author', 'account', 'token', 'leaf'] as const)
    it(`never links a mismatched ${mismatch} even after the display wait ends`, async () => {
      const e = await confirmed()
      await ingest(e.t, e.a, e.b)
      await e.t.run(async (ctx) => {
        const row = (await ctx.db.query('tips').first())!
        const pair = (await ctx.db.query('tabVouchers').unique())!
        if (mismatch === 'moved author')
          await ctx.db.patch(pair._id, { authorId: row.tipperId! })
        if (mismatch === 'account')
          await ctx.db.patch(pair.tabAccountId, { userId: row.authorId })
        if (mismatch === 'token')
          await ctx.db.patch(pair._id, { tokenContractId: 'different' })
        if (mismatch === 'leaf')
          await ctx.db.patch(pair._id, {
            leafHashes: pair.leafHashes.map(() => '00'.repeat(32)),
          })
      })
      // A moved account no longer grants reader access to the old tab.
      if (mismatch === 'account') {
        expect((await e.activity('writer'))[0]?.state).toBe('accepted')
        expect(
          (await e.reader.query(api.tips.getUserSentTips, {}))[0]?.status
        ).toBe('ACCEPTED')
        vi.setSystemTime(e.settledAt + HOUR)
        expect((await e.activity('writer'))[0]?.state).toBe('on-chain')
        expect(await e.activity('reader')).toEqual([])
        return
      }
      await expectWithoutLink(e, 'ACCEPTED')
      vi.setSystemTime(e.settledAt + HOUR)
      await expectWithoutLink(e, 'SETTLED')
    })
})

describe('a settled receipt needs its own verified event for a link', () => {
  type Event = Doc<'chainEvents'>
  const checks: [string, (event: Event) => Partial<Event>][] = [
    ['unhandled', () => ({ handled: 'orphan' })],
    ['event type', () => ({ type: 'deposited' })],
    ['network', () => ({ network: 'MAINNET' })],
    ['epoch', () => ({ chainEpoch: 'previous' })],
    ['contract', () => ({ contractId: 'different' })],
    ['reader', (e) => ({ topics: [e.topics[0], e.topics[2], e.topics[2]] })],
    ['writer', (e) => ({ topics: [e.topics[0], e.topics[1], e.topics[1]] })],
    ['key', (e) => ({ data: { ...e.data, key_id: e.data.key_id + 1 } })],
    ['hash', () => ({ txHash: 'z'.repeat(64) })],
    ['oversized gross', (e) => ({ data: { ...e.data, gross: '1000001' } })],
    [
      'end before last unit',
      (e) => ({ data: { ...e.data, gross: '999999', paid_after: '999999' } }),
    ],
    ['invalid end', (e) => ({ data: { ...e.data, paid_after: '1e6' } })],
    ['invalid gross', (e) => ({ data: { ...e.data, gross: '-1' } })],
  ]
  for (const [name, change] of checks)
    it(`omits the link on a failed event check for ${name}`, async () => {
      const e = await confirmed()
      await ingest(e.t, e.a, e.b)
      expect((await e.tab())[1]?.settledTxHash).toBe(firstHash)
      await e.t.run(async (ctx) => {
        const event = (await ctx.db
          .query('chainEvents')
          .withIndex('by_event_id', (q) => q.eq('eventId', e.a.id))
          .unique())!
        await ctx.db.patch(event._id, change(event))
      })
      vi.setSystemTime(e.settledAt + HOUR + 1)
      expect((await e.tab())[1]).toMatchObject({
        status: 'SETTLED',
        settledTxHash: null,
      })
      expect((await e.activity('reader'))[1]).toMatchObject({
        state: 'on-chain',
        txHash: null,
      })
    })
})
