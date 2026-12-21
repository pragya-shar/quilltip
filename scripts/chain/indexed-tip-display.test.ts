/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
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
      const { t, first, a, b, activity, tab, pair } = await confirmed()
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
      const id = await t.run(async (ctx) => {
        const settlementId = await ctx.db.insert('tabSettlements', {
          network: pair.network,
          chainEpoch: pair.chainEpoch,
          tabContractId: pair.tabContractId,
          voucherIds: [pair._id],
          txHash: secondHash,
          gross: first.receipt.amount,
          fee: '0',
          status: 'CONFIRMED',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
        await ctx.db.patch(first.receiptId, {
          settledEventId: undefined,
          settlementId,
        })
        return settlementId
      })
      expect(await read()).toEqual([
        [true, secondHash],
        [true, null],
      ])
      await t.run((ctx) => ctx.db.patch(id, { txHash: firstHash }))
      expect(await read()).toEqual([
        [true, secondHash],
        [true, firstHash],
      ])
      await t.run((ctx) => ctx.db.patch(id, { chainEpoch: 'different' }))
      expect(await read()).toEqual([
        [true, secondHash],
        [true, null],
      ])
      await t.run((ctx) =>
        ctx.db.patch(first.receiptId, { settlementId: undefined })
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
    expect(
      (await writer.query(api.tips.listMyReceivedTips, { paginationOpts }))
        .page[0]
    ).toMatchObject({ status: 'SETTLED', stellarTxId: null })
    expect((await t.run((ctx) => ctx.db.get(id)))?.stellarTxId).toBe(secondHash)
  })

  for (const kind of ['article', 'passage'] as const)
    for (const page of [true, false])
      for (const side of ['sent', 'received'] as const)
        it(`wallet ${kind} ${side} ${page ? 'page' : 'list'} waits for its own interval`, async () => {
          const { t, reader, writer, a, b, loseCoverage } = await confirmed()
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
          expect((await voucherRow(t)).earnedNet).toBe('1950000')
        })
})
