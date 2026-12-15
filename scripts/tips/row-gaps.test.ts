/// <reference types="vite/client" />
/**
 * The operator's read of stored rows the reader loop would miss
 * (`convex/rowGaps.ts`): all zeros when every row is in step, exactly one in
 * the right total for one planted gap, the same receipts as the counts sync,
 * back to zero after the backfills, and a bounded page per call.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import { generateUniqueArticleSlugForAuthor } from '../../convex/lib/articleSlug'
import { syncDeskRow } from '../../convex/lib/write/deskRow'
import * as rowGaps from '../../convex/rowGaps'
import {
  CONTENT,
  STATES,
  addTip,
  setPaid,
  setState,
  world,
} from '../counts/fixtures'
import { as, loopWorld, setStatus, tip, type LoopWorld } from './loop-kit'

type T = LoopWorld['t']
type Answer = Awaited<ReturnType<typeof step>>

const step = (t: T, from?: object) =>
  t.query(internal.rowGaps.read, from ? { from: from as never } : {})

/** The whole pass, as an operator runs it; each call pages at most 4 rows. */
async function pass(t: T): Promise<Answer> {
  let last = await step(t)
  let before = 0
  for (;;) {
    const rows = last.rows.articles + last.rows.deskRows + last.rows.receipts
    expect(rows - before).toBeLessThanOrEqual(4)
    before = rows
    if (last.done) return last
    last = await step(t, last)
  }
}

const ZERO = {
  publishedWithoutDeskRow: 0,
  publishedDeskRowDiffers: 0,
  deskRowsOverBound: 0,
  countingReceiptsNotCounted: 0,
  receiptsNotReachable: 0,
}

const deskRowOf = (w: LoopWorld, articleId: Id<'articles'>) =>
  w.t.run((ctx) =>
    ctx.db
      .query('deskRows')
      .withIndex('by_article', (q) => q.eq('articleId', articleId))
      .unique()
  ) as Promise<Doc<'deskRows'>>

const entryOf = (w: LoopWorld, rowId: string) =>
  w.t.run((ctx) =>
    ctx.db
      .query('tipCountEntries')
      .filter((q) => q.eq(q.field('rowId'), rowId))
      .unique()
  ) as Promise<Doc<'tipCountEntries'>>

/** An article by the writer, with its desk row as the publish path has it. */
const article = (w: LoopWorld, fields: Partial<Doc<'articles'>>) =>
  w.t.run(async (ctx) => {
    const id = await ctx.db.insert('articles', {
      title: 'One more',
      slug: 'one-more',
      content: CONTENT,
      authorId: w.writer,
      authorUsername: 'tomas',
      published: true,
      publishedAt: 5,
      createdAt: 5,
      updatedAt: 5,
      ...fields,
    })
    await syncDeskRow(ctx as unknown as MutationCtx, id)
    return id
  })

/**
 * Rows in step: articles, a draft, and tips of each kind, with a tip from
 * before receipts carried the request id, and tips that do not count.
 */
async function inStep(limits?: { bytesRead: number }) {
  const w = await loopWorld(3, limits)
  await article(w, {
    title: 'a'.repeat(400),
    slug: 's'.repeat(123),
  })
  await article(w, {
    title: 'A draft',
    slug: 'a-draft',
    published: false,
    publishedAt: undefined,
  })
  const a = await tip(w, { reader: 0 })
  const line = await tip(w, { reader: 1, sentence: 1 })
  const older = await tip(w, { reader: 2, epoch: 'an-earlier-epoch' })
  await w.t.run((ctx) =>
    ctx.db.patch(older.receiptId, { requestId: undefined })
  )
  const settled = await tip(w, { reader: 0 })
  await setStatus(w, settled.receiptId, 'SETTLED')
  const failed = await tip(w, { reader: 1 })
  await setStatus(w, failed.receiptId, 'REJECTED')
  return { w, a, line, older, failed }
}
type InStep = Awaited<ReturnType<typeof inStep>>

describe('rowGaps.read', () => {
  test('is internal', () => {
    expect((rowGaps.read as { isInternal?: boolean }).isInternal).toBe(true)
    expect((rowGaps.read as { isPublic?: boolean }).isPublic).toBeUndefined()
  })

  test('rows in step: all zeros, and the rows it read', async () => {
    const { w } = await inStep()
    const last = await pass(w.t)
    expect(last).toEqual({
      done: true,
      section: 'receipts',
      cursor: null,
      rows: { articles: 4, deskRows: 5, receipts: 5 },
      totals: ZERO,
    })
    // The last answer, given back, stays as it is.
    expect(await step(w.t, last)).toEqual(last)
  })

  const plants: [string, keyof typeof ZERO, (s: InStep) => Promise<unknown>][] =
    [
      [
        'a published article without a desk row',
        'publishedWithoutDeskRow',
        async ({ w }) => {
          const row = await deskRowOf(w, w.articles[0]!)
          await w.t.run((ctx) => ctx.db.delete(row._id))
        },
      ],
      [
        'a published article retitled without its desk row',
        'publishedDeskRowDiffers',
        ({ w }) =>
          w.t.run((ctx) => ctx.db.patch(w.articles[0]!, { title: 'New' })),
      ],
      [
        'a published article whose desk row still says draft',
        'publishedDeskRowDiffers',
        async ({ w }) => {
          const row = await deskRowOf(w, w.articles[0]!)
          await w.t.run((ctx) => ctx.db.patch(row._id, { published: false }))
        },
      ],
      [
        'a desk row with a title of 201 units',
        'deskRowsOverBound',
        async ({ w }) => {
          const id = await article(w, { slug: 'd', published: false })
          const row = await deskRowOf(w, id)
          await w.t.run((ctx) =>
            ctx.db.patch(row._id, { title: 'a'.repeat(201) })
          )
        },
      ],
      [
        'a desk row with a slug of 124 units',
        'deskRowsOverBound',
        ({ w }) => article(w, { slug: 's'.repeat(124) }),
      ],
      [
        'a counting receipt without a count entry',
        'countingReceiptsNotCounted',
        async ({ w, a }) => {
          const entry = await entryOf(w, a.rowId)
          await w.t.run((ctx) => ctx.db.delete(entry._id))
        },
      ],
      [
        'a counting line tip whose count entry is not live',
        'countingReceiptsNotCounted',
        async ({ w, line }) => {
          const entry = await entryOf(w, line.rowId)
          await w.t.run((ctx) => ctx.db.patch(entry._id, { live: false }))
        },
      ],
      [
        'a receipt and a tip that both lack the request id',
        'receiptsNotReachable',
        ({ w, older }) =>
          w.t.run((ctx) =>
            ctx.db.patch(older.rowId, { requestId: undefined } as never)
          ),
      ],
      [
        'a receipt without the request id whose tip does not name it',
        'receiptsNotReachable',
        ({ w, older }) =>
          w.t.run((ctx) =>
            ctx.db.patch(older.rowId, { tabReceiptId: undefined } as never)
          ),
      ],
      [
        'a receipt hidden by another with the same request id',
        'receiptsNotReachable',
        ({ w, a, line }) =>
          w.t.run(async (ctx) => {
            const { requestId } = a
            await ctx.db.patch(line.rowId, { requestId } as never)
            await ctx.db.patch(line.receiptId, { requestId })
          }),
      ],
      [
        'a receipt on another person’s account than its tip names',
        'receiptsNotReachable',
        ({ w, a }) =>
          w.t.run((ctx) =>
            ctx.db.patch(a.rowId, { tipperId: w.readers[2]! } as never)
          ),
      ],
      [
        'a receipt whose tip row is gone',
        'receiptsNotReachable',
        ({ w, a }) => w.t.run((ctx) => ctx.db.delete(a.rowId)),
      ],
    ]
  test.each(plants)('%s: one in %s', async (_name, total, plant) => {
    const s = await inStep()
    await plant(s)
    expect((await pass(s.w.t)).totals).toEqual({ ...ZERO, [total]: 1 })
  })

  test('a draft without a desk row and a tip that does not count are no gap', async () => {
    const { w, failed } = await inStep()
    await w.t.run(async (ctx) => {
      await ctx.db.insert('articles', {
        title: 'Bare draft',
        slug: 'bare',
        content: CONTENT,
        authorId: w.writer,
        authorUsername: 'tomas',
        published: false,
        createdAt: 1,
        updatedAt: 1,
      })
      await ctx.db.patch(failed.receiptId, { requestId: undefined })
      await ctx.db.patch(failed.rowId, { requestId: undefined } as never)
    })
    expect((await pass(w.t)).totals).toEqual(ZERO)
  })

  test('the slug bound is the longest slug the helper makes', async () => {
    const w = await loopWorld(0)
    vi.spyOn(Date, 'now').mockReturnValue(1_765_600_000_000)
    vi.spyOn(Math, 'random').mockReturnValue(0.123456789012345)
    try {
      const longest = await w.t.run(async (ctx) => {
        let slug = ''
        // The plain slug, 16 with the time, then the random suffix.
        for (let i = 0; i < 18; i++) {
          slug = await generateUniqueArticleSlugForAuthor(
            ctx as unknown as MutationCtx,
            { title: 'a'.repeat(300), authorId: w.writer }
          )
          await ctx.db.insert('articles', {
            title: 'a',
            slug,
            content: CONTENT,
            authorId: w.writer,
            authorUsername: 'tomas',
            published: false,
            createdAt: 1,
            updatedAt: 1,
          })
        }
        return slug
      })
      expect(longest).toHaveLength(123)
    } finally {
      vi.restoreAllMocks()
    }
  })
})

describe('against the counts sync and the backfills', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const backfill = async (t: T) => {
    await t.mutation(internal.write.backfillDeskRows, { restart: true })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    await t.mutation(internal.counts.backfill, { restart: true })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
  }

  test('finds the same uncounted receipts as the sync, in every state', async () => {
    const w = await world()
    let at = 100
    for (const state of STATES.tab)
      for (const paid of [0, 0.4, 1])
        for (const sentence of [null, 1]) {
          const made = await addTip(w, {
            kind: 'tab',
            tipper: w.readers[0]!,
            articleId: w.articles[0]!,
            sentence,
            cents: 25,
            at: at++,
          })
          await setPaid(w, made, paid, false)
          await setState(w, made, state, false)
        }
    const found = (await pass(w.t)).totals.countingReceiptsNotCounted
    await backfill(w.t)
    const live = await w.t.run((ctx) =>
      ctx.db
        .query('tipCountEntries')
        .filter((q) => q.eq(q.field('live'), true))
        .collect()
    )
    // Two states in full, the other four once some of the tip was paid.
    expect(live).toHaveLength(2 * 6 + 4 * 4)
    expect(found).toBe(live.length)
    expect((await pass(w.t)).totals.countingReceiptsNotCounted).toBe(0)
  })

  test('counts a receipt only when the sync would reach it from its tip', async () => {
    const w = await loopWorld(1)
    const made = []
    for (let i = 0; i < 5; i++) made.push(await tip(w, { reader: 0 }))
    const [, byRef, unlinked, notBalance, rowGone] = made
    await w.t.run(async (ctx) => {
      const { clientRef } = (await ctx.db.get(byRef!.receiptId))!
      const patch = (rowId: string, fields: object) =>
        ctx.db.patch(rowId as Id<'tips'>, fields)
      // The first names its receipt; this one only shares its reference.
      await patch(byRef!.rowId, { tabReceiptId: undefined, clientRef })
      await patch(unlinked!.rowId, { tabReceiptId: undefined })
      await patch(notBalance!.rowId, { channel: 'direct' })
      await ctx.db.delete(rowGone!.rowId)
      for (const table of [
        'tipCountEntries',
        'tipperMemberships',
        'articleTipStats',
      ] as const)
        for (const row of await ctx.db.query(table).collect())
          await ctx.db.delete(row._id)
    })
    expect((await pass(w.t)).totals.countingReceiptsNotCounted).toBe(2)
    await backfill(w.t)
    const live = await w.t.run((ctx) =>
      ctx.db.query('tipCountEntries').collect()
    )
    expect(live.map((entry) => entry.rowId).sort()).toEqual(
      [made[0]!.rowId, byRef!.rowId].map(String).sort()
    )
    expect((await pass(w.t)).totals.countingReceiptsNotCounted).toBe(0)
  })

  test('the desk backfill and the counts backfill bring the gaps back to 0', async () => {
    const { w, a } = await inStep()
    await backfill(w.t)
    const missing = await deskRowOf(w, w.articles[1]!)
    const stale = await deskRowOf(w, w.otherArticle)
    const entry = await entryOf(w, a.rowId)
    await w.t.run(async (ctx) => {
      await ctx.db.delete(missing._id)
      await ctx.db.patch(stale._id, { title: 'a'.repeat(201) })
      // As if the tip had never been counted.
      await ctx.db.delete(entry._id)
      for (const table of ['tipperMemberships', 'articleTipStats'] as const)
        for (const row of await ctx.db.query(table).collect())
          await ctx.db.delete(row._id)
    })
    expect((await pass(w.t)).totals).toEqual({
      ...ZERO,
      publishedWithoutDeskRow: 1,
      publishedDeskRowDiffers: 1,
      deskRowsOverBound: 1,
      countingReceiptsNotCounted: 1,
    })
    const mine = () =>
      as(w.t, w.readers[0]!).query(api.supporters.mine, {
        requestId: a.requestId,
      })
    expect(await mine()).toBeNull()
    await backfill(w.t)
    expect((await pass(w.t)).totals).toEqual(ZERO)
    expect(await mine()).toEqual({ number: 1 })
  })
})

describe('the page is bounded', () => {
  test('the largest rows read under 9 MiB a call, in every section', async () => {
    const w = await loopWorld(4, { bytesRead: 9 * 1024 * 1024 })
    const large = 'T'.repeat(1_000_000)
    for (let i = 0; i < 8; i++) {
      const id = await article(w, { title: large, slug: `large-${i}` })
      // A row from before its title was cut: as large as its article.
      const row = await deskRowOf(w, id)
      await w.t.run((ctx) => ctx.db.patch(row._id, { title: large }))
    }
    for (let i = 0; i < 8; i++) {
      const made = await tip(w, { reader: i % 4 })
      await w.t.run(async (ctx) => {
        await ctx.db.patch(made.rowId, { articleTitle: large } as never)
        await ctx.db.patch(made.receiptId, { requestId: undefined })
      })
    }
    expect(await pass(w.t)).toMatchObject({
      rows: { articles: 11, deskRows: 11, receipts: 8 },
      totals: {
        ...ZERO,
        publishedDeskRowDiffers: 8,
        deskRowsOverBound: 8,
      },
    })
  })
})
