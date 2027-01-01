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
import {
  followHold,
  heldShown,
  NO_HOLD,
} from '../../components/read/heldChoice'
import { pendingForChoice } from '../../components/read/pendingElsewhere'
import { api, internal } from '../../convex/_generated/api'
import { writerPairPage } from '../../convex/tabs'
import { seedAddress } from './fixtures'
import {
  TAB_PREPARE_TTL_MS,
  applyPairSettlement,
  closeUnpaidPair,
  rejectPair,
  voidEpochPairs,
} from '../../convex/lib/chain/tabLedger'
import {
  TIP_CLOSED_MARGIN_MS,
  TIP_REQUEST_CHECK_MAX,
  hasUncertainChoice,
  tipRequestStates,
} from '../../convex/lib/chain/tipRequestState'
import {
  HIGHLIGHT,
  ev,
  ingest,
  toSign,
  voucherRow,
  account,
  TOKEN,
  TAB,
  EPOCH,
  WRITER,
  READER,
  OTHER_WRITER,
  sign,
  errorCode,
  LEDGER,
  XLM,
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

function observeReads<DB extends object>(db: DB) {
  const counts = {
    documents: 0,
    indexes: [] as string[],
    takes: [] as number[],
  }
  // Count documents returned by real fixture reads, not billing units.
  // Empty accepted-hold ranges still need an upper bound on take.
  function observe<T extends object>(target: T): T {
    return new Proxy(target, {
      get(object, key) {
        const method: unknown = Reflect.get(object, key)
        if (typeof method !== 'function') return method
        if (key === 'withIndex')
          return (index: string, ...args: unknown[]) => {
            counts.indexes.push(index)
            return observe(Reflect.apply(method, object, [index, ...args]))
          }
        if (['query', 'order', 'filter'].includes(String(key)))
          return (...args: unknown[]) =>
            observe(Reflect.apply(method, object, args))
        if (
          !['take', 'get', 'first', 'unique', 'collect'].includes(String(key))
        )
          return method.bind(object)
        return async (...args: unknown[]) => {
          if (key === 'take') counts.takes.push(Number(args[0]))
          const rows: unknown = await Reflect.apply(method, object, args)
          counts.documents += Array.isArray(rows) ? rows.length : Number(!!rows)
          return rows
        }
      },
    })
  }
  return { db: observe(db), counts }
}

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

  it('names Quilltip as paid for a text it put up itself, never its author or account', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await submit(t, s, await prepare(t, s, { requestId: 'lost-1' }))
    const paid = async () => {
      const [answer] = await as(t, s.readerId).mutation(
        api.tabs.checkTipRequests,
        { requestIds: ['lost-1'] }
      )
      return answer?.state === 'accepted' ? answer.receipt.writerName : answer
    }
    expect(await paid()).toBe('writer')
    const credit = await t.run((ctx) =>
      ctx.db.insert('articleCredits', {
        kind: 'library',
        articleId: s.articleId,
        author: 'Joseph Conrad',
        work: 'Landfalls and Departures',
        book: 'The Mirror of the Sea',
        year: 1905,
        shortened: true,
        sourceName: 'Wikisource',
        sourceUrl: 'https://example.test/source',
      })
    )
    expect(await paid()).toBe('Quilltip')
    await t.run((ctx) => ctx.db.delete(credit))
    expect(await paid()).toBe('writer')
  })

  it('names the account as it is now, as the recent tips do, and nobody without an account', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, { requestId: 'lost-1' })
    await submit(t, s, p)
    const reader = as(t, s.readerId)
    const told = async () => {
      const [answer] = await reader.mutation(api.tabs.checkTipRequests, {
        requestIds: ['lost-1'],
      })
      const recent = await reader.query(api.tabs.recentTipOutcomes, {})
      return {
        asked:
          answer?.state === 'accepted' ? answer.receipt.writerName : answer,
        recent: recent?.outcomes.map((o) => [
          o.state,
          o.writerName,
          o.payeeName,
          o.writerHandle,
        ]),
      }
    }
    const change = (fields: { name?: string; username?: string }) =>
      t.run(({ db }) => db.patch(s.authorId, fields))

    expect(await told()).toEqual({
      asked: 'writer',
      recent: [['accepted', 'writer', 'writer', 'writer']],
    })
    await change({ name: 'Name Now', username: 'handle-now' })
    expect(await told()).toEqual({
      asked: 'Name Now',
      recent: [['accepted', 'Name Now', 'Name Now', 'handle-now']],
    })
    for (const name of [undefined, '', '  ']) {
      await change({ name })
      expect(await told()).toEqual({
        asked: 'handle-now',
        recent: [['accepted', 'handle-now', 'handle-now', 'handle-now']],
      })
    }
    // Null, which the page reads as "the writer". An empty text it would show.
    await t.run(({ db }) => db.delete(s.authorId))
    expect(await told()).toEqual({
      asked: null,
      recent: [['accepted', null, null, null]],
    })
    // The tip itself keeps what it was made with.
    expect(await t.run(({ db }) => db.get(p.prepareId))).toMatchObject({
      authorName: 'writer',
      tabReceiptId: expect.any(String),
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
    expect(answers).toEqual([
      {
        requestId: 'never-prepared',
        state: 'none',
        checkedAt: expect.any(Number),
      },
    ])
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

describe('reader recovery and writer evidence on another device', () => {
  it.each(['article', 'line'])(
    'a stale %s press cannot block the next reader’s identical selection',
    async (kind) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const reader = as(t, s.readerId)
      const expectedReader = { userId: s.readerId, readerAddress: READER }
      const choice = {
        articleId: s.articleId,
        amountCents: 10,
        keyId: 0,
        highlight: kind === 'line' ? HIGHLIGHT : null,
      }
      // The mutation arrives under the new session. Key 0 alone cannot
      // identify the balance on which the reader pressed.
      for (const stale of [
        { ...expectedReader, userId: s.otherAuthorId },
        { ...expectedReader, readerAddress: OTHER_WRITER },
      ]) {
        expect(
          await errorCode(
            reader.mutation(api.tabs.prepareTip, {
              ...choice,
              requestId: 'stale',
              expectedReader: stale,
            })
          )
        ).toBe('TAB_READER_CHANGED')
      }
      expect(
        await reader.mutation(api.tabs.checkTipRequests, {
          requestIds: ['stale'],
        })
      ).toMatchObject([{ requestId: 'stale', state: 'none' }])

      const press = { ...choice, requestId: 'current', expectedReader }
      const ask = async () =>
        toSign(await reader.mutation(api.tabs.prepareTip, press))
      const prepared = await ask()
      expect(prepared.readerAddress).toBe(READER)
      expect((await ask()).prepareId).toBe(prepared.prepareId)
      // A page opened before the change still sees this real pending tip.
      expect(
        await errorCode(
          reader.mutation(api.tabs.prepareTip, {
            ...choice,
            requestId: 'again',
          })
        )
      ).toBe('TAB_TIP_PENDING')
      const signature = sign(prepared)
      const accepted = await submit(t, s, prepared, { signature })
      const replay = await submit(t, s, prepared, { signature })
      expect(replay.receiptId).toBe(accepted.receiptId)
      expect((await voucherRow(t)).seq).toBe(1)
    }
  )

  it('checks both the linked and the stored wallet on replay after relinking', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    const requestId = 'original'
    await prepare(t, s, { requestId })
    const linked = seedAddress(87)
    await t.run(({ db }) => db.patch(s.readerId, { stellarAddress: linked }))
    // The old address matches the row only. The new one matches the user only.
    for (const readerAddress of [READER, linked]) {
      expect(
        await errorCode(
          reader.mutation(api.tabs.prepareTip, {
            requestId,
            articleId: s.articleId,
            amountCents: 10,
            keyId: 0,
            expectedReader: { userId: s.readerId, readerAddress },
          })
        )
      ).toBe('TAB_READER_CHANGED')
    }
  })

  it.each(['article', 'line'])(
    'the %s bar sees the accepted refresh even when the subscription skips its prepare',
    async (kind) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const reader = as(t, s.readerId)
      const highlight = kind === 'line' ? HIGHLIGHT : undefined
      const choice = {
        articleId: s.articleId,
        amountCents: 10,
        line: highlight ?? null,
      }
      const read = async () => ({
        session: 'second device',
        idle: true,
        choice,
        own: () => false,
        recent: (await reader.query(api.tabs.recentTipOutcomes, {
          articleId: s.articleId,
        }))!.outcomes,
      })
      await prepare(t, s, { requestId: 'original', highlight })
      const held = followHold(NO_HOLD, await read())
      expect(heldShown(held, null).face).toBe('checking')
      await submit(
        t,
        s,
        await prepare(t, s, { requestId: 'different', cents: 20, highlight })
      )
      const afterRace = await read()
      const stale = followHold(held, afterRace)
      // The other amount has a receipt. The original press may still refresh.
      expect(heldShown(stale, null)).toEqual({
        face: 'checking',
        said: 'Checking your earlier tip for this.',
        end: null,
      })
      expect(followHold(NO_HOLD, afterRace)).toEqual(stale)
      expect(
        afterRace.recent.find((r) => r.requestId === 'original')
      ).toMatchObject({
        state: 'failed',
        receipt: null,
        mayRefresh: true,
        blocksForMs: TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + 1,
      })
      const beforeLink = await reader.query(api.tabs.recentTipOutcomes, {})
      const original = beforeLink!.outcomes.find(
        (r) => r.requestId === 'original'
      )
      expect(original).toMatchObject({ state: 'failed', receipt: null })
      expect(original).not.toHaveProperty('mayRefresh')
      expect(original).not.toHaveProperty('blocksForMs')
      expect(
        (await as(t, s.authorId).query(api.tabs.recentTipOutcomes, {
          articleId: s.articleId,
        }))!.outcomes
      ).toEqual([])
      const next = toSign(
        await reader.mutation(api.tabs.prepareTip, {
          requestId: 'fresh',
          replacesRequestId: 'original',
          articleId: s.articleId,
          keyId: 0,
          amountCents: 10,
          highlight,
        })
      )
      const waiting = followHold(stale, await read())
      expect(waiting.holder?.requestId).toBe('fresh')
      expect(heldShown(waiting, null)).toMatchObject({
        face: 'checking',
        said: 'Checking your earlier tip for this.',
        end: null,
      })
      const accepted = await submit(t, s, next)
      const final = await read()
      expect(final.recent.find((r) => r.requestId === 'fresh')).toMatchObject({
        state: 'accepted',
        receipt: { receiptId: accepted.receiptId },
      })
      for (const previous of [waiting, stale, held]) {
        expect(heldShown(followHold(previous, final), null)).toEqual({
          face: 'sent',
          said: null,
          end: 'Your earlier tip was sent.',
        })
      }
      expect(
        final.recent.find((r) => r.requestId === 'original')
      ).toMatchObject({
        state: 'failed',
        receipt: null,
        replacedByRequestId: 'fresh',
      })
      expect(
        final.recent.find((r) => r.requestId === 'original')
      ).not.toHaveProperty('mayRefresh')
      const history = await reader.query(api.tabs.recentTipOutcomes, {})
      expect(
        history!.outcomes.find((r) => r.requestId === 'original')
      ).not.toHaveProperty('replacedByRequestId')
      expect(
        await reader.mutation(api.tabs.checkTipRequests, {
          requestIds: ['original'],
        })
      ).toEqual([
        {
          requestId: 'original',
          state: 'closed',
          replacedByRequestId: 'fresh',
        },
      ])
      // A link alone cannot make a contradictory receipt a success.
      await t.run(({ db }) =>
        db.patch(accepted.receiptId, { amountCents: 123 })
      )
      expect(heldShown(followHold(held, await read()), null)).toMatchObject({
        face: 'checking',
        end: null,
      })
    }
  )

  it.each(['article', 'line'])(
    'an observer waits for a stale %s while the unsigned press can refresh',
    async (kind) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const reader = as(t, s.readerId)
      const check = async () =>
        (
          await reader.mutation(api.tabs.checkTipRequests, {
            requestIds: ['original'],
          })
        )[0]
      const highlight = kind === 'line' ? HIGHLIGHT : undefined
      const competing = await prepare(t, s, {
        requestId: 'different',
        highlight: kind === 'article' ? HIGHLIGHT : undefined,
      })
      await prepare(t, s, { requestId: 'original', highlight })
      await expect(
        prepare(t, s, { requestId: 'observer', highlight })
      ).rejects.toMatchObject({
        data: expect.objectContaining({
          code: 'TAB_TIP_PENDING',
          earlierRequestId: 'original',
        }),
      })
      expect(await check()).toEqual({ requestId: 'original', state: 'open' })
      await submit(t, s, competing)
      expect(await check()).toEqual({
        requestId: 'original',
        state: 'closed',
        mayRefresh: true,
      })
      expect(
        await as(t, s.authorId).mutation(api.tabs.checkTipRequests, {
          requestIds: ['original'],
        })
      ).toEqual([{ requestId: 'original', state: 'unknown' }])
      const measure = () =>
        t.run(async (ctx) => {
          const { db, counts } = observeReads(ctx.db)
          await tipRequestStates(
            { ...ctx, db },
            {
              userId: s.readerId,
              requestIds: ['original'],
              now: Date.now(),
            }
          )
          return counts
        })
      // The request and receipt, plus the highlight table for a line.
      const lookups = Array(kind === 'article' ? 2 : 3).fill('by_request')
      // The last look: under which text of the numbers it was prepared.
      expect(await measure()).toEqual({
        indexes: [...lookups, 'by_pair', 'by_prepare'],
        documents: 3,
        takes: [],
      })
      const next = toSign(
        await reader.mutation(api.tabs.prepareTip, {
          requestId: 'fresh',
          replacesRequestId: 'original',
          articleId: s.articleId,
          keyId: 0,
          amountCents: 10,
          highlight,
        })
      )
      expect(next.receipt.seq).toBe(2)
      await submit(t, s, next)
      expect(await check()).toEqual({
        requestId: 'original',
        state: 'closed',
        replacedByRequestId: 'fresh',
      })
      expect(await measure()).toEqual({
        indexes: [...lookups, 'by_request', 'by_prepare'],
        documents: 3,
        takes: [],
      })
      expect(
        await reader.mutation(api.tabs.checkTipRequests, {
          requestIds: ['fresh'],
        })
      ).toEqual([
        { requestId: 'fresh', state: 'accepted', receipt: expect.any(Object) },
      ])
    }
  )

  it.each(['deadline', 'release'])(
    'ends the wait for an abandoned stale prepare at %s',
    async (reason) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const stale = await prepare(t, s, { requestId: 'stale' })
      const other = await prepare(t, s, { requestId: 'different', cents: 20 })
      await submit(t, s, other)
      const row = await t.run((ctx) => ctx.db.get(stale.prepareId))
      const deadline =
        row!.createdAt + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS
      const read = () =>
        as(t, s.readerId).mutation(api.tabs.checkTipRequests, {
          requestIds: ['stale'],
        })
      const article = async () => ({
        session: 'second device',
        idle: true,
        choice: { articleId: s.articleId, amountCents: 10, line: null },
        own: () => false,
        recent: (await as(t, s.readerId).query(api.tabs.recentTipOutcomes, {
          articleId: s.articleId,
        }))!.outcomes,
      })
      if (reason === 'deadline') vi.setSystemTime(deadline)
      expect(await read()).toEqual([
        { requestId: 'stale', state: 'closed', mayRefresh: true },
      ])
      const before = await article()
      const held = followHold(NO_HOLD, before)
      expect(heldShown(held, null).face).toBe('checking')
      if (reason === 'deadline') {
        expect(
          before.recent.find((r) => r.requestId === 'stale')
        ).toMatchObject({ blocksForMs: 1 })
        vi.setSystemTime(deadline + 1)
      } else {
        expect(
          await as(t, s.readerId).mutation(api.tabs.releasePrepare, {
            requestId: 'stale',
            prepareId: stale.prepareId,
          })
        ).toBe(true)
      }
      expect(await read()).toEqual([{ requestId: 'stale', state: 'closed' }])
      const after = await article()
      const ended = after.recent.find((r) => r.requestId === 'stale')
      expect(ended).toMatchObject({ state: 'failed', receipt: null })
      expect(ended).not.toHaveProperty('mayRefresh')
      expect(ended).not.toHaveProperty('blocksForMs')
      expect(heldShown(followHold(held, after), null)).toEqual({
        face: null,
        said: null,
        end: 'Your earlier tip did not complete.',
      })
      vi.setSystemTime(T0)
    }
  )

  it('a stale line closes on both devices as soon as another choice takes its sequence', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const article = await prepare(t, s, { requestId: 'article' })
    const line = await prepare(t, s, {
      requestId: 'line',
      highlight: HIGHLIGHT,
    })
    await submit(t, s, article)
    expect(await errorCode(submit(t, s, line))).toBe('TAB_STALE_PREPARE')
    const reader = as(t, s.readerId)
    expect(
      await reader.mutation(api.tabs.checkTipRequests, {
        requestIds: ['line'],
        prepareIds: [line.prepareId],
      })
    ).toMatchObject([{ state: 'closed' }, { state: 'closed' }])
    expect(
      (
        await reader.query(api.tabs.recentTipOutcomes, {
          articleId: s.articleId,
        })
      )?.outcomes
    ).toContainEqual(
      expect.objectContaining({
        requestId: 'line',
        state: 'failed',
        receipt: null,
      })
    )
    const again = await prepare(t, s, {
      requestId: 'line-again',
      highlight: HIGHLIGHT,
    })
    expect(again.receipt.seq).toBe(2)
    expect(
      await reader.mutation(api.tabs.checkTipRequests, {
        requestIds: ['line'],
      })
    ).toEqual([{ requestId: 'line', state: 'closed' }])
    await submit(t, s, again)
    expect((await voucherRow(t)).seq).toBe(2)
  })

  it.each(['released', 'aged', 'line'])(
    'resumes a saved replacement after reload when the unsigned predecessor is %s',
    async (reason) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const reader = as(t, s.readerId)
      const highlight = reason === 'line' ? HIGHLIGHT : undefined
      const old = await prepare(t, s, { requestId: 'before-reload', highlight })
      if (reason === 'aged') {
        await t.run(async (ctx) =>
          ctx.db.patch(old.prepareId, {
            createdAt:
              Date.now() - TAB_PREPARE_TTL_MS - TIP_CLOSED_MARGIN_MS - 1,
          })
        )
      } else {
        expect(
          await reader.mutation(api.tabs.releasePrepare, {
            requestId: 'before-reload',
            prepareId: old.prepareId,
          })
        ).toBe(true)
      }
      expect(
        await reader.mutation(api.tabs.checkTipRequests, {
          requestIds: ['before-reload'],
        })
      ).toEqual([{ requestId: 'before-reload', state: 'closed' }])
      const resume = async (requestId: string, amountCents = 10) =>
        toSign(
          await reader.mutation(api.tabs.prepareTip, {
            requestId,
            replacesRequestId: 'before-reload',
            articleId: s.articleId,
            keyId: 0,
            amountCents,
            highlight,
          })
        )
      expect(await errorCode(resume('different-choice', 20))).toBe(
        'TAB_TIP_PENDING'
      )
      const fresh = await resume('after-reload')
      expect((await resume('after-reload')).prepareId).toBe(fresh.prepareId)
      expect(
        await reader.mutation(api.tabs.checkTipRequests, {
          requestIds: ['before-reload'],
        })
      ).toEqual([
        {
          requestId: 'before-reload',
          state: 'closed',
          replacedByRequestId: 'after-reload',
        },
      ])
      expect(await errorCode(submit(t, s, old))).toBe('TAB_PREPARE_NOT_FOUND')
      await submit(t, s, fresh)
      expect(await errorCode(resume('second-replacement'))).toBe(
        'TAB_TIP_PENDING'
      )
      expect((await voucherRow(t)).seq).toBe(1)
    }
  )

  it.each(['article', 'line'])(
    'links only the reader’s retired %s prepare to its actual successor',
    async (kind) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const reader = as(t, s.readerId)
      const highlight = kind === 'line' ? HIGHLIGHT : undefined
      const original = await prepare(t, s, { requestId: 'original', highlight })
      await expect(
        prepare(t, s, { requestId: 'observer', highlight })
      ).rejects.toMatchObject({
        data: expect.objectContaining({
          code: 'TAB_TIP_PENDING',
          earlierRequestId: 'original',
        }),
      })
      const next = toSign(
        await reader.mutation(api.tabs.prepareTip, {
          requestId: 'fresh',
          replacesRequestId: 'original',
          articleId: s.articleId,
          amountCents: 10,
          keyId: 0,
          highlight,
        })
      )
      const check = (requestIds: string[]) =>
        reader.mutation(api.tabs.checkTipRequests, { requestIds })
      const retired = {
        requestId: 'original',
        state: 'closed',
        replacedByRequestId: 'fresh',
      }
      expect(await check(['original', 'fresh'])).toEqual([
        retired,
        { requestId: 'fresh', state: 'open' },
      ])
      expect(
        await as(t, s.authorId).mutation(api.tabs.checkTipRequests, {
          requestIds: ['original'],
          prepareIds: [original.prepareId],
        })
      ).toEqual([
        { requestId: 'original', state: 'unknown' },
        { requestId: 'prepare:' + original.prepareId, state: 'unknown' },
      ])
      const result = await submit(t, s, next)
      expect(await check(['original', 'fresh'])).toMatchObject([
        retired,
        {
          requestId: 'fresh',
          state: 'accepted',
          receipt: { receiptId: result.receiptId },
        },
      ])
      expect((await voucherRow(t)).seq).toBe(1)
    }
  )

  it.each(['other reader', 'missing', 'different choice'])(
    'withholds a refresh link when its successor is %s',
    async (condition) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const reader = as(t, s.readerId)
      await prepare(t, s, { requestId: 'before' })
      const next = toSign(
        await reader.mutation(api.tabs.prepareTip, {
          requestId: 'after',
          replacesRequestId: 'before',
          articleId: s.articleId,
          amountCents: 10,
          keyId: 0,
        })
      )
      await t.run(async ({ db }) => {
        if (condition === 'missing') return db.delete(next.prepareId)
        await db.patch(
          next.prepareId,
          condition === 'other reader'
            ? { tipperId: s.authorId }
            : { amountCents: 99 }
        )
      })
      expect(
        await reader.mutation(api.tabs.checkTipRequests, {
          requestIds: ['before'],
        })
      ).toEqual([{ requestId: 'before', state: 'unknown' }])
      const recent = (await reader.query(api.tabs.recentTipOutcomes, {
        articleId: s.articleId,
      }))!.outcomes
      const before = recent.find((r) => r.requestId === 'before')
      expect(before).toMatchObject({ state: 'uncertain', receipt: null })
      expect(before).not.toHaveProperty('replacedByRequestId')
      if (condition === 'other reader')
        expect(recent.some((r) => r.requestId === 'after')).toBe(false)
    }
  )

  it('only replaces the same unsigned choice and refuses a late submit or a second replacement', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, { requestId: 'original' })
    const reader = as(t, s.readerId)
    const replace = async (
      requestId: string,
      amountCents = 10,
      replacesRequestId = 'original'
    ) =>
      toSign(
        await reader.mutation(api.tabs.prepareTip, {
          articleId: s.articleId,
          requestId,
          replacesRequestId,
          amountCents,
          keyId: 0,
        })
      )
    expect(await errorCode(replace('changed', 20))).toBe('TAB_TIP_PENDING')
    const fresh = await replace('fresh')
    const article = async () =>
      (await reader.query(api.tabs.recentTipOutcomes, {
        articleId: s.articleId,
      }))!.outcomes
    const choice = { articleId: s.articleId, amountCents: 10, line: null }
    expect(pendingForChoice(await article(), choice)).toEqual({
      requestId: 'fresh',
      own: false,
    })
    expect(
      pendingForChoice(await article(), choice, (id) => id === 'fresh')
    ).toEqual({ requestId: 'fresh', own: true })
    expect(await replace('fresh')).toMatchObject({
      prepareId: fresh.prepareId,
      existing: true,
    })
    expect(await errorCode(replace('other'))).toBe('TAB_TIP_PENDING')
    expect(await errorCode(submit(t, s, p))).toBe('TAB_PREPARE_NOT_FOUND')
    expect(await errorCode(prepare(t, s, { requestId: 'original' }))).toBe(
      'TAB_TIP_PENDING'
    )
    await submit(t, s, fresh)
    expect(pendingForChoice(await article(), choice)).toBeNull()
    expect(await errorCode(replace('late', 10, 'fresh'))).toBe(
      'TAB_TIP_PENDING'
    )
    expect(
      await reader.mutation(api.tabs.checkTipRequests, {
        requestIds: ['original', 'fresh'],
      })
    ).toMatchObject([{ state: 'closed' }, { state: 'accepted' }])
    expect((await voucherRow(t)).seq).toBe(1)
  })

  it('releases a stopped prepare on the article and refuses to release a committed one', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    const p = await prepare(t, s, { requestId: 'before-sign' })
    const blocker = async () =>
      pendingForChoice(
        (await reader.query(api.tabs.recentTipOutcomes, {
          articleId: s.articleId,
        }))!.outcomes,
        { articleId: s.articleId, amountCents: 10, line: null }
      )
    const stopped = { requestId: 'before-sign', prepareId: p.prepareId }
    expect(await blocker()).toEqual({ requestId: 'before-sign', own: false })
    expect(
      await as(t, s.authorId).mutation(api.tabs.releasePrepare, stopped)
    ).toBe(false)
    expect(await reader.mutation(api.tabs.releasePrepare, stopped)).toBe(true)
    expect(await blocker()).toBeNull()
    expect(await errorCode(submit(t, s, p))).toBe('TAB_PREPARE_NOT_FOUND')
    const next = await prepare(t, s, { requestId: 'next' })
    const accepted = await submit(t, s, next)
    expect(
      await reader.mutation(api.tabs.releasePrepare, {
        requestId: 'next',
        prepareId: next.prepareId,
      })
    ).toBe(false)
    await t.run((ctx) => ctx.db.delete(accepted.receiptId))
    expect(await blocker()).toEqual({ requestId: 'next', own: false })
    expect(await errorCode(prepare(t, s, { requestId: 'before-read' }))).toBe(
      'TAB_TIP_PENDING'
    )
    expect((await voucherRow(t)).seq).toBe(1)
  })

  it.each(['UNPAID', 'REJECTED', 'VOID_RESET'])(
    'a closed %s receipt resolves on both devices',
    async (status) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const p = await prepare(t, s, { requestId: 'closed' })
      await submit(t, s, p)
      const pair = await voucherRow(t)
      await t.run(async (ctx) => {
        if (status === 'UNPAID')
          await closeUnpaidPair(ctx, pair._id, Date.now())
        else if (status === 'REJECTED')
          await rejectPair(ctx, pair._id, 'rejected', Date.now())
        else
          await voidEpochPairs(ctx, {
            chainEpoch: EPOCH,
            limit: 1,
            now: Date.now(),
          })
      })
      const reader = as(t, s.readerId)
      expect(
        await reader.mutation(api.tabs.checkTipRequests, {
          requestIds: ['closed'],
          prepareIds: [p.prepareId],
        })
      ).toMatchObject([
        { state: 'closed', code: 'TAB_NOT_ACCEPTED' },
        { state: 'closed', code: 'TAB_NOT_ACCEPTED' },
      ])
      for (const query of [{}, { articleId: s.articleId }])
        expect(
          (await reader.query(api.tabs.recentTipOutcomes, query))?.outcomes
        ).toMatchObject([{ state: 'failed', receipt: null }])
      expect(await errorCode(submit(t, s, p))).toBe('TAB_NOT_ACCEPTED')
      expect(await voucherRow(t)).toMatchObject({
        state: status,
        pendingNet: '0',
        earnedNet: '0',
      })
      await t.run((ctx) => ctx.db.patch(pair._id, { state: 'ACTIVE' }))
      expect(
        (await reader.query(api.tabs.recentTipOutcomes, {}))?.outcomes
      ).toMatchObject([{ state: 'uncertain', receipt: null }])
    }
  )

  it('keeps the exact partial payment when a shortfall closes and the submit is retried', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    const original = await account(t)
    const p = await prepare(t, s, { requestId: 'partial', cents: 100 })
    await submit(t, s, p)
    const pair = await voucherRow(t)
    const gross = BigInt(5_000_000)
    const event = ev.tabSettled({
      cumulative: BigInt(p.receipt.amount),
      paidAfter: gross,
      gross,
      fee: gross / BigInt(40),
    })
    await ingest(t, event)
    await t.run((ctx) => closeUnpaidPair(ctx, pair._id, Date.now()))
    await ingest(t, event)
    expect(await errorCode(submit(t, s, p))).toBe('TAB_NOT_ACCEPTED')
    expect(
      await reader.mutation(api.tabs.checkTipRequests, {
        requestIds: ['partial'],
        prepareIds: [p.prepareId],
      })
    ).toMatchObject([
      { state: 'closed', code: 'TAB_NOT_ACCEPTED' },
      { state: 'closed', code: 'TAB_NOT_ACCEPTED' },
    ])
    for (const role of ['reader', 'writer'] as const) {
      const owner = role === 'reader' ? s.readerId : s.authorId
      const activity = await as(t, owner).query(api.activity.mine, {
        role,
        paginationOpts: { cursor: null, numItems: 10 },
      })
      expect(activity.page).toMatchObject([
        {
          state: 'not-paid',
          notPaidReason: 'expired',
          paidCents: 50,
          paidNetCents: 48.75,
          unpaidCents: 50,
        },
      ])
    }
    expect(await voucherRow(t)).toMatchObject({
      state: 'UNPAID',
      pendingNet: '0',
      earnedNet: '4875000',
      paidOnChain: gross.toString(),
    })
    expect(await account(t)).toMatchObject({
      outstanding: '0',
      confirmedBalance: (BigInt(original.confirmedBalance) - gross).toString(),
    })
  })

  it('resumes two tips without local ids, debits each once, and waits for indexed coverage', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const read = () => as(t, s.readerId).query(api.tabs.recentTipOutcomes, {})
    const original = await account(t)
    const p = await prepare(t, s, { requestId: 'article', cents: 100 })
    expect((await read())?.outcomes).toMatchObject([
      { requestId: 'article', state: 'pending', receipt: null },
    ])
    expect(await t.query(api.tabs.recentTipOutcomes, {})).toBeNull()
    expect(
      (await as(t, s.authorId).query(api.tabs.recentTipOutcomes, {}))?.outcomes
    ).toEqual([])
    const first = await submit(t, s, p)
    const again = await submit(t, s, p)
    expect(again.receiptId).toBe(first.receiptId)
    expect(again.alreadyAccepted).toBe(true)
    vi.setSystemTime(Date.now() + 1000)
    const q = await prepare(t, s, {
      requestId: 'line',
      highlight: HIGHLIGHT,
      cents: 25,
    })
    const second = await submit(t, s, q)
    expect(second.receiptId).not.toBe(first.receiptId)
    const gross = BigInt(p.receipt.amount) + BigInt(q.receipt.amount)
    expect((await account(t)).outstanding).toBe(gross.toString())
    const pending = await read()
    expect(pending).toMatchObject({
      userId: s.readerId,
      more: false,
      outcomes: [
        {
          requestId: 'line',
          state: 'accepted',
          writerName: 'writer',
          writerHandle: 'writer',
          payeeName: 'writer',
          payeeIsAuthor: true,
          amountCents: 25,
          contentVersion: 1,
          passage: {
            text: HIGHLIGHT.text,
            startOffset: HIGHLIGHT.startOffset,
            endOffset: HIGHLIGHT.endOffset,
          },
          receipt: {
            receiptId: second.receiptId,
            network: 'TESTNET',
            chainEpoch: EPOCH,
            tabContractId: TAB,
            tokenContractId: TOKEN,
            seq: 2,
            grossBaseUnits: q.receipt.amount,
            netBaseUnits: '2437500',
            feeBaseUnits: '62500',
            settledEventId: null,
          },
        },
        {
          requestId: 'article',
          state: 'accepted',
          passage: null,
          receipt: {
            receiptId: first.receiptId,
            seq: 1,
            grossBaseUnits: p.receipt.amount,
          },
        },
      ],
    })
    expect(JSON.stringify(pending)).not.toContain(READER)
    expect(JSON.stringify(pending)).not.toContain(WRITER)
    const article = await as(t, s.readerId).query(api.tabs.recentTipOutcomes, {
      articleId: s.articleId,
    })
    expect(article?.outcomes).toEqual(pending?.outcomes)
    expect(
      (
        await as(t, s.readerId).query(api.tabs.recentTipOutcomes, {
          articleId: s.otherArticleId,
        })
      )?.outcomes
    ).toEqual([])
    const pair = await voucherRow(t)
    const writer = as(t, s.authorId)
    const opts = { paginationOpts: { cursor: null, numItems: 2 } }
    expect(writerPairPage.isInternal).toBe(true)
    const pairs = (
      await t.query(internal.tabs.writerPairPage, {
        ...opts,
        authorId: s.authorId,
      })
    ).page
    expect(pairs).toHaveLength(1)
    expect(JSON.stringify(pairs)).not.toContain(READER)
    expect(await writer.query(api.tabs.getWriterPending, {})).toEqual({
      writerAddress: WRITER,
      totals: { [TOKEN]: { pending: '12187500', earned: '0' } },
    })
    // Accepted just now, the pair is in no export. After a day it is.
    expect((await writer.query(api.tabs.writerVoucherPage, opts)).page).toEqual(
      []
    )
    const accepted = Date.now()
    vi.setSystemTime(accepted + 24 * 60 * 60 * 1000 + 1)
    const vouchers = await writer.query(api.tabs.writerVoucherPage, opts)
    vi.setSystemTime(accepted)
    expect(vouchers.page[0]).not.toHaveProperty('publicKey')
    expect(vouchers.page[0]).not.toHaveProperty('seq')
    expect(vouchers.page[0]).not.toHaveProperty('paidOnChain')
    expect(vouchers.page).toMatchObject([
      {
        version: 1,
        writer: WRITER,
        reader: READER,
        tokenContractId: TOKEN,
        chainEpoch: EPOCH,
        cumulative: gross.toString(),
        signature: pair.signature,
      },
    ])
    expect(
      (await as(t, s.readerId).query(api.tabs.writerVoucherPage, opts)).page
    ).toEqual([])
    expect(pair.pendingNet).toBe('12187500')
    expect(pair.earnedNet).toBe('0')
    const event = ev.tabSettled({
      cumulative: gross,
      paidAfter: gross,
      gross,
      fee: gross / BigInt(40),
    })
    await ingest(t, event)
    expect(
      (await read())?.outcomes.map((x) => [x.state, x.receipt?.settledEventId])
    ).toEqual([
      ['settled', event.id],
      ['settled', event.id],
    ])
    expect((await writer.query(api.tabs.writerVoucherPage, opts)).page).toEqual(
      []
    )
    // Older indexed receipts can lack an individual event reference.
    await t.run((ctx) =>
      ctx.db.patch(first.receiptId, { settledEventId: undefined })
    )
    expect((await read())?.outcomes[1]).toMatchObject({
      state: 'settled',
      receipt: { settledEventId: null },
    })
    expect(await voucherRow(t)).toMatchObject({
      pendingNet: '0',
      earnedNet: '12187500',
    })
    expect(await account(t)).toMatchObject({
      outstanding: '0',
      confirmedBalance: (BigInt(original.confirmedBalance) - gross).toString(),
    })
    // A later range or a confirmation alone cannot cover this receipt.
    await t.run((ctx) =>
      ctx.db.patch(pair._id, {
        indexedPaid: [{ from: p.receipt.amount, to: gross.toString() }],
      })
    )
    expect((await read())?.outcomes.map((x) => x.state)).toEqual([
      'settled',
      'accepted',
    ])
  })

  it('attaches the payment event after an earlier RPC result, without borrowing another receipt’s event', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const first = await prepare(t, s, { requestId: 'first' })
    await submit(t, s, first)
    const second = await prepare(t, s, { requestId: 'second' })
    await submit(t, s, second)
    const amount = BigInt(first.receipt.amount)
    const total = amount * BigInt(2)
    const pair = await voucherRow(t)
    const read = async () =>
      Object.fromEntries(
        (await as(t, s.readerId).query(
          api.tabs.recentTipOutcomes,
          {}
        ))!.outcomes.map((x) => [x.requestId, x.receipt?.settledEventId])
      )
    await t.run((ctx) =>
      applyPairSettlement(ctx, {
        voucherId: pair._id,
        paidAfter: total,
        cumulative: total,
        now: Date.now(),
      })
    )
    expect(await read()).toEqual({ first: null, second: null })
    const a = ev.tabSettled({
      cumulative: amount,
      paidAfter: amount,
      gross: amount,
      fee: amount / BigInt(40),
    })
    const b = ev.tabSettled({
      cumulative: total,
      paidAfter: total,
      gross: amount,
      fee: amount / BigInt(40),
    })
    await ingest(t, b)
    expect(await read()).toEqual({ first: null, second: b.id })
    await ingest(t, a)
    expect(await read()).toEqual({ first: a.id, second: b.id })
    expect((await voucherRow(t)).earnedNet).toBe('1950000')
  })

  it.each(['article', 'line'])(
    'bounds the indexed %s choice read, including a long history',
    async (kind) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const highlight = kind === 'line' ? HIGHLIGHT : undefined
      const measure = () =>
        t.run(async (ctx) => {
          const { db, counts } = observeReads(ctx.db)
          const blocked = await hasUncertainChoice({ ...ctx, db }, s.readerId, {
            articleId: s.articleId,
            amountCents: 10,
            highlight,
          })
          return { blocked, documents: counts.documents, takes: counts.takes }
        })
      expect(await measure()).toEqual({
        blocked: false,
        documents: 0,
        takes: [8, 2],
      })
      for (let i = 1; i <= 12; i++) {
        const prepared = await prepare(t, s, {
          requestId: 'receipt-' + i,
          highlight,
        })
        await submit(t, s, prepared)
        if (i === 1 || i === 2 || i === 8 || i === 12) {
          const read = await measure()
          expect(read.takes).toEqual([8, 2])
          expect(read.blocked).toBe(false)
          expect(read.documents).toBe(4 * Math.min(8, i))
        }
      }
    }
  )

  it('identifies the exact open request when a second tab presses before the read arrives', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const original = await prepare(t, s, { requestId: 'exact-press' })
    await expect(
      prepare(t, s, { requestId: 'other-press' })
    ).rejects.toMatchObject({
      data: expect.objectContaining({
        code: 'TAB_TIP_PENDING',
        earlierRequestId: 'exact-press',
      }),
    })
    const check = () =>
      as(t, s.readerId).mutation(api.tabs.checkTipRequests, {
        requestIds: ['exact-press'],
      })
    expect(await check()).toMatchObject([{ state: 'open' }])
    const receipt = await submit(t, s, original)
    expect(await check()).toMatchObject([
      { state: 'accepted', receipt: { receiptId: receipt.receiptId } },
    ])
  })

  it('a pending choice blocks only another copy, and a request cannot be rebound', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const old = await prepare(t, s, { requestId: 'cancelled-five', cents: 500 })
    expect(
      await errorCode(
        prepare(t, s, { requestId: 'cancelled-five', cents: 100 })
      )
    ).toBe('INVALID_PREPARE')
    expect(
      await errorCode(
        prepare(t, s, { requestId: 'same-from-second-device', cents: 500 })
      )
    ).toBe('TAB_TIP_PENDING')
    const article = () =>
      as(t, s.readerId).query(api.tabs.recentTipOutcomes, {
        articleId: s.articleId,
      })
    expect((await article())?.outcomes).toMatchObject([
      { requestId: 'cancelled-five', state: 'pending', amountCents: 500 },
    ])
    const one = await prepare(t, s, { requestId: 'one-dollar', cents: 100 })
    await submit(t, s, one)
    expect(await errorCode(submit(t, s, old))).toBe('TAB_STALE_PREPARE')
    expect((await account(t)).outstanding).toBe(one.receipt.amount)
    vi.setSystemTime(
      Date.now() + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + 1000
    )
    const list = await as(t, s.readerId).query(api.tabs.recentTipOutcomes, {})
    expect(
      (await article())?.outcomes.find((o) => o.requestId === 'cancelled-five')
        ?.state
    ).toBe('failed')
    expect(
      list?.outcomes.filter((o) => o.receipt).map((o) => o.amountCents)
    ).toEqual([100])
  })

  it.each(['missing asset', 'missing receipt', 'wrong amount', 'line'])(
    'keeps %s uncertain without blocking a fresh choice forever',
    async (problem) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const reader = as(t, s.readerId)
      const highlight = problem === 'line' ? HIGHLIGHT : undefined
      const p = await prepare(t, s, { requestId: 'old-evidence', highlight })
      const r = await submit(t, s, p)
      const boundary = await t.run(
        async () => Date.now() - TAB_PREPARE_TTL_MS - TIP_CLOSED_MARGIN_MS
      )
      await t.run(async (ctx) => {
        await ctx.db.patch(p.prepareId, { createdAt: boundary })
        if (problem === 'missing receipt') await ctx.db.delete(r.receiptId)
        else if (problem === 'wrong amount')
          await ctx.db.patch(r.receiptId, { amountCents: 123 })
        else await ctx.db.patch(p.prepareId, { tokenContractId: undefined })
      })
      const read = async () =>
        (await reader.query(api.tabs.recentTipOutcomes, {
          articleId: s.articleId,
        }))!.outcomes
      const choice = {
        articleId: s.articleId,
        amountCents: 10,
        line: highlight ?? null,
      }
      expect(await read()).toMatchObject([
        { state: 'uncertain', blocksForMs: 1, createdAt: boundary },
      ])
      expect(pendingForChoice(await read(), choice)?.requestId).toBe(
        'old-evidence'
      )
      expect(await errorCode(prepare(t, s, { highlight }))).toBe(
        'TAB_TIP_PENDING'
      )
      await t.run((ctx) =>
        ctx.db.patch(p.prepareId, { createdAt: boundary - 1 })
      )
      const after = await read()
      expect(after).toMatchObject([{ state: 'uncertain', receipt: null }])
      expect(pendingForChoice(after, choice)).toBeNull()
      const next = await prepare(t, s, {
        requestId: 'deliberate-second',
        highlight,
      })
      expect(next.receipt.seq).toBe(2)
      expect((await voucherRow(t)).seq).toBe(1)
      expect(
        await reader.mutation(api.tabs.checkTipRequests, {
          requestIds: ['old-evidence'],
        })
      ).toMatchObject([{ state: 'unknown' }])
    }
  )

  it('conflicting facts and a missing receipt never become success or a retry', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, { requestId: 'lost' })
    const r = await submit(t, s, p)
    const reader = as(t, s.readerId)
    for (const change of ['wrong', 'missing']) {
      await t.run(async (ctx) => {
        if (change === 'wrong')
          await ctx.db.patch(r.receiptId, { amountCents: 2 })
        else await ctx.db.delete(r.receiptId)
      })
      expect(
        (
          await reader.query(api.tabs.recentTipOutcomes, {
            articleId: s.articleId,
          })
        )?.outcomes
      ).toMatchObject([{ state: 'uncertain', receipt: null }])
      expect(
        await reader.mutation(api.tabs.checkTipRequests, {
          requestIds: ['lost'],
        })
      ).toMatchObject([{ state: 'unknown' }])
    }
  })

  it('never restarts an open withdrawal', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await ingest(t, ev.withdrawStarted(BigInt(10) * XLM, LEDGER + 100))
    expect(
      await errorCode(
        as(t, s.readerId).mutation(api.tabs.prepareWithdrawStart, {})
      )
    ).toBe('TAB_CLOSING')
  })
})
