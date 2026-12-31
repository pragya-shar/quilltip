/// <reference types="vite/client" />
// The writer's balance list (`activity.mine`) with the wallet tip switch
// off: the trunk's query and cursor shape, untouched by direct tips, and no
// row lost when a tip arrives with two pages loaded.
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  EPOCH,
  as,
  modules,
  prepare,
  seed,
  submit,
  withTabEnv,
  TOKEN,
  type Seeded,
  type T,
} from './tab-kit'

withTabEnv()

type Opts = { cursor: string | null; endCursor?: string }

function writer(
  t: T,
  s: Seeded,
  opts: Opts,
  role: 'writer' | 'reader' = 'writer'
) {
  return as(t, role === 'writer' ? s.authorId : s.readerId).query(
    api.activity.mine,
    {
      role,
      paginationOpts: {
        cursor: opts.cursor,
        numItems: 20,
        ...(opts.endCursor ? { endCursor: opts.endCursor } : {}),
      },
    }
  )
}

const newWorld = () => convexTest(schema, modules)

/** The trunk's writer query, run directly on the receipts. */
function trunkWriterPage(
  t: ReturnType<typeof newWorld>,
  s: Seeded,
  cursor: string | null
) {
  return t.run(async (ctx) =>
    ctx.db
      .query('tabReceipts')
      .withIndex('by_author_accepted', (q) => q.eq('authorId', s.authorId))
      .order('desc')
      .filter((q) => q.eq(q.field('chainEpoch'), EPOCH))
      .paginate({ cursor, numItems: 20 })
  )
}

/** The cursor fields of a page result. */
const cursorShape = (r: {
  isDone: boolean
  continueCursor: string
  splitCursor?: string | null
  pageStatus?: string | null
}) => ({
  isDone: r.isDone,
  continueCursor: r.continueCursor,
  splitCursor: r.splitCursor ?? null,
  pageStatus: r.pageStatus ?? null,
})

async function balanceTips(t: T, s: Seeded, n: number, from = 0) {
  const ids: string[] = []
  for (let i = from; i < from + n; i++) {
    vi.advanceTimersByTime(1_000)
    const p = await prepare(t, s, { cents: 5, requestId: `bal-${i}` })
    const r = await submit(t, s, p)
    ids.push(String(r.receiptId))
  }
  return ids
}

/** A credited direct tip to the writer, as the earnings code writes it. */
async function creditedDirectTip(t: T, s: Seeded, at: number) {
  await t.run(async (ctx) => {
    const tipId: Id<'tips'> = await ctx.db.insert('tips', {
      articleId: s.articleId,
      authorId: s.authorId,
      articleTitle: 'An article',
      articleSlug: 'an-article',
      amountUsd: 1,
      amountCents: 100,
      status: 'CONFIRMED',
      chainEpoch: EPOCH,
      createdAt: at,
      updatedAt: at,
    })
    await ctx.db.insert('directTipCredits', {
      userId: s.authorId,
      chainEpoch: EPOCH,
      at,
      table: 'tips',
      tipId,
      shareBaseUnits: '39000000',
      token: TOKEN,
      shareCents: 97.5,
    })
  })
}

describe('the writer’s balance list with the switch off', () => {
  it('only the reader receives the request id from an older tip row', async () => {
    const t = newWorld()
    const s = await seed(t)
    const p = await prepare(t, s, { cents: 5, requestId: 'older-request' })
    const { receiptId } = await submit(t, s, p)
    await t.run((ctx) => ctx.db.patch(receiptId, { requestId: undefined }))
    const reader = await writer(t, s, { cursor: null }, 'reader')
    const received = await writer(t, s, { cursor: null })
    expect(reader.page[0]).toMatchObject({
      id: receiptId,
      requestId: 'older-request',
    })
    expect(received.page[0]).toMatchObject({
      id: receiptId,
      requestId: null,
      txHash: null,
    })
  })

  it('a new tip while two pages are loaded drops no row', async () => {
    expect(process.env.WALLET_TIPS_ENABLED ?? '').not.toBe('true')
    const t = newWorld()
    const s = await seed(t)
    const ids = await balanceTips(t, s, 25)
    const page1 = await writer(t, s, { cursor: null })
    const page2 = await writer(t, s, { cursor: page1.continueCursor })
    expect([page1.page.length, page2.page.length]).toEqual([20, 5])
    ids.push(...(await balanceTips(t, s, 1, 99)))
    // usePaginatedQuery runs both pages again; the server keeps each page's
    // end (Convex's query journal), passed here as it was.
    const page1b = await writer(t, s, {
      cursor: null,
      endCursor: page1.continueCursor,
    })
    const page2b = await writer(t, s, {
      cursor: page1.continueCursor,
      endCursor: page2.continueCursor,
    })
    const shown = [...page1b.page, ...page2b.page].map((e) => e.id)
    expect(ids.filter((id) => !shown.includes(id))).toEqual([])
    expect(shown).toHaveLength(26)
  })

  it('returns the trunk’s rows and cursor shape, whatever direct tips exist', async () => {
    const t = newWorld()
    const s = await seed(t)
    await balanceTips(t, s, 25)
    const before1 = await writer(t, s, { cursor: null })
    const before2 = await writer(t, s, { cursor: before1.continueCursor })
    const reader1 = await writer(t, s, { cursor: null }, 'reader')
    // Pages of the trunk's query on the same rows.
    const trunk1 = await trunkWriterPage(t, s, null)
    const trunk2 = await trunkWriterPage(t, s, trunk1.continueCursor)
    expect(before1.page.map((e) => e.id)).toEqual(trunk1.page.map((r) => r._id))
    expect(before2.page.map((e) => e.id)).toEqual(trunk2.page.map((r) => r._id))
    expect(cursorShape(before1)).toEqual(cursorShape(trunk1))
    expect(cursorShape(before2)).toEqual(cursorShape(trunk2))
    expect(Object.keys(before1).sort()).toEqual(Object.keys(trunk1).sort())
    // Direct tips credited between and after the balance tips.
    for (let i = 0; i < 30; i++)
      await creditedDirectTip(t, s, Date.now() - 20_000 + i * 1_000)
    expect(await writer(t, s, { cursor: null })).toEqual(before1)
    expect(await writer(t, s, { cursor: before1.continueCursor })).toEqual(
      before2
    )
    expect(await writer(t, s, { cursor: null }, 'reader')).toEqual(reader1)
    // They stand in their own list, whatever the switch says.
    const direct = await as(t, s.authorId).query(api.activity.mineDirect, {
      paginationOpts: { cursor: null, numItems: 20 },
    })
    expect([direct.page.length, direct.isDone]).toEqual([20, false])
  })
})
