/// <reference types="vite/client" />
/**
 * `tabs.checkTipRequests`: what the server knows about a reader's tip by its
 * request id, for a device that lost the answer to a submit. Accepted (with
 * the receipt's own facts), open, closed only past the window and its
 * margin, none, and nothing about another reader's tip.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { TAB_PREPARE_TTL_MS } from '../../convex/lib/chain/tabLedger'
import {
  TIP_CLOSED_MARGIN_MS,
  TIP_REQUEST_CHECK_MAX,
} from '../../convex/lib/chain/tipRequestState'
import {
  HIGHLIGHT,
  T0,
  as,
  modules,
  prepare,
  seed,
  submit,
  withTabEnv,
  type T,
} from './tab-kit'

withTabEnv()

describe('checkTipRequests', () => {
  it('answers accepted with the receipt’s facts after a submit whose reply was lost', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, {
      requestId: 'lost-1',
      cents: 25,
      highlight: HIGHLIGHT,
    })
    // Accepted on the server; the device never saw the answer.
    await submit(t, s, p)
    const [answer] = await as(t, s.readerId).mutation(
      api.tabs.checkTipRequests,
      { requestIds: ['lost-1'] }
    )
    expect(answer).toMatchObject({
      requestId: 'lost-1',
      state: 'accepted',
      receipt: {
        articleId: s.articleId,
        amountCents: 25,
        passage: {
          startOffset: HIGHLIGHT.startOffset,
          endOffset: HIGHLIGHT.endOffset,
        },
        writerName: expect.any(String),
        articleTitle: expect.any(String),
      },
    })
  })

  it('answers open inside the window, closed only after the window and its margin', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const at = Date.now()
    await prepare(t, s, { requestId: 'kept-1' })
    const check = async () =>
      (
        await as(t, s.readerId).mutation(api.tabs.checkTipRequests, {
          requestIds: ['kept-1'],
        })
      )[0]!.state
    expect(await check()).toBe('open')
    vi.setSystemTime(at + TAB_PREPARE_TTL_MS + 1)
    // The window ended, but a submit already running may still finish.
    expect(await check()).toBe('open')
    vi.setSystemTime(at + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS - 1_000)
    expect(await check()).toBe('open')
    vi.setSystemTime(at + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + 1_000)
    expect(await check()).toBe('closed')
    vi.setSystemTime(T0)
  })

  it('answers none for an id nothing was prepared under', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const answers = await as(t, s.readerId).mutation(
      api.tabs.checkTipRequests,
      { requestIds: ['never-prepared'] }
    )
    expect(answers).toEqual([{ requestId: 'never-prepared', state: 'none' }])
  })

  it('tells another account nothing about a reader’s tip that is only prepared', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await prepare(t, s, { requestId: 'theirs-prepared-1' })
    const answers = await as(t, s.authorId).mutation(
      api.tabs.checkTipRequests,
      { requestIds: ['theirs-prepared-1'] }
    )
    expect(answers).toEqual([
      { requestId: 'theirs-prepared-1', state: 'unknown' },
    ])
  })

  it('answers by the prepared row a voucher names, under prepare:<id>', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, { requestId: 'by-row-1' })
    const before = await as(t, s.readerId).mutation(api.tabs.checkTipRequests, {
      requestIds: [],
      prepareIds: [p.prepareId],
    })
    expect(before).toEqual([
      { requestId: `prepare:${p.prepareId}`, state: 'open' },
    ])
    await submit(t, s, p)
    const [after] = await as(t, s.readerId).mutation(
      api.tabs.checkTipRequests,
      {
        requestIds: [],
        prepareIds: [p.prepareId],
      }
    )
    expect(after).toMatchObject({
      requestId: `prepare:${p.prepareId}`,
      state: 'accepted',
    })
    // Another account learns nothing from the row either.
    const [theirs] = await as(t, s.authorId).mutation(
      api.tabs.checkTipRequests,
      {
        requestIds: [],
        prepareIds: [p.prepareId],
      }
    )
    expect(theirs).toEqual({
      requestId: `prepare:${p.prepareId}`,
      state: 'unknown',
    })
  })

  it('tells another account nothing about a reader’s tip', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, { requestId: 'theirs-1' })
    await submit(t, s, p)
    const answers = await as(t, s.authorId).mutation(
      api.tabs.checkTipRequests,
      { requestIds: ['theirs-1'] }
    )
    expect(answers).toEqual([{ requestId: 'theirs-1', state: 'unknown' }])
  })

  it('refuses a caller who is not signed in', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await expect(
      t.mutation(api.tabs.checkTipRequests, { requestIds: ['x'] })
    ).rejects.toThrow()
  })
})

describe('checkTipRequests, its edges', () => {
  const stateOf = async (
    t: T,
    s: Awaited<ReturnType<typeof seed>>,
    requestId: string
  ) =>
    (
      await as(t, s.readerId).mutation(api.tabs.checkTipRequests, {
        requestIds: [requestId],
      })
    )[0]

  it('answers closed at once for a row that is no longer PREPARED, inside the window', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await prepare(t, s, { requestId: 'voided-1' })
    const row = await t.run(async (ctx) =>
      ctx.db
        .query('tips')
        .withIndex('by_request', (q) => q.eq('requestId', 'voided-1'))
        .first()
    )
    await t.run((ctx) => ctx.db.patch(row!._id, { status: 'EXPIRED' }))
    expect((await stateOf(t, s, 'voided-1'))?.state).toBe('closed')
  })

  it('answers accepted from the row when the receipt carries no request id', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, { requestId: 'older-1' })
    await submit(t, s, p)
    await t.run(async (ctx) => {
      const receipt = await ctx.db
        .query('tabReceipts')
        .withIndex('by_request', (q) => q.eq('requestId', 'older-1'))
        .first()
      await ctx.db.patch(receipt!._id, { requestId: undefined })
    })
    expect((await stateOf(t, s, 'older-1'))?.state).toBe('accepted')
  })

  it('concludes nothing for an accepted row whose receipt cannot be read', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, { requestId: 'lost-receipt-1' })
    await submit(t, s, p)
    await t.run(async (ctx) => {
      const receipt = await ctx.db
        .query('tabReceipts')
        .withIndex('by_request', (q) => q.eq('requestId', 'lost-receipt-1'))
        .first()
      await ctx.db.delete(receipt!._id)
    })
    expect((await stateOf(t, s, 'lost-receipt-1'))?.state).toBe('unknown')
  })

  it('answers at most fifty request ids, each once', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const ids = Array.from({ length: 60 }, (_, i) => `many-${i}`)
    const answers = await as(t, s.readerId).mutation(
      api.tabs.checkTipRequests,
      { requestIds: [...ids, ids[0]!] }
    )
    expect(TIP_REQUEST_CHECK_MAX).toBe(50)
    expect(answers).toHaveLength(50)
    expect(answers.map((a) => a.requestId)).toEqual(ids.slice(0, 50))
  })
})

describe('checkTipRequests, its bound', () => {
  it('answers at most fifty keys, request ids and prepared rows together', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const answers = await as(t, s.readerId).mutation(
      api.tabs.checkTipRequests,
      {
        requestIds: Array.from({ length: 40 }, (_, i) => `r-${i}`),
        prepareIds: Array.from({ length: 20 }, (_, i) => `p-${i}`),
      }
    )
    expect(answers).toHaveLength(50)
    expect(
      answers.filter((a) => a.requestId.startsWith('prepare:'))
    ).toHaveLength(10)
  })
})
