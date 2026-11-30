/// <reference types="vite/client" />
// The browse ranking through the listing query (#818): Featured, "most
// tipped" and the trending tip term count tips by the paid rule, passage
// tips included and test accounts left out, over a window of the newest 20
// articles, each read to a bound of 50 rows. Nothing reads the stored count.
import { convexTest } from 'convex-test'
import { getConvexSize, type GenericValidator } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import {
  paginateReadingRoomMatches,
  readingRoomRankKey,
} from '../../convex/lib/articleBrowseSort'
import { rankingWindow } from '../../convex/lib/browseRanking'
import type { ReadingRoomRank } from '../../convex/lib/readingRoomIndex'
import type { Id } from '../../convex/_generated/dataModel'
import {
  RANKING_ROWS_PER_ARTICLE,
  RANKING_WINDOW,
} from '../../convex/lib/browseRanking'
import {
  CONVEX_BYTES_READ_LIMIT,
  CONVEX_DOCUMENTS_READ_LIMIT,
  CONVEX_MAX_DOCUMENT_BYTES,
  RANKING_BYTE_BUDGET,
  RANKING_BYTE_RESERVE,
  RANKING_DOCUMENT_RESERVE,
  RANKING_DOCUMENTS_PER_ARTICLE,
  RANKING_TIP_ROWS_PER_ARTICLE,
  RANKING_USERS_PER_ARTICLE,
  readRankingTallies,
} from '../../convex/lib/rankingReads'
import path from 'path'
import { COUNTED, KINDS, type Kind } from '../ranking/tipKinds'
import {
  earningsReadsOnPath,
  GUARD_HINT,
  rankingPath,
  readConvexSources,
  REVIEWED_EXCEPTIONS,
} from './ranking-path'

const modules = import.meta.glob('../../convex/**/*.ts')
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0)
const MiB = 1024 * 1024

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

const newTest = (transactionLimits?: { bytesRead: number }) =>
  convexTest({ schema, modules, transactionLimits: transactionLimits ?? false })
type T = ReturnType<typeof newTest>

const PAID = KINDS.find((k) => k.name === 'v2 confirmed')!
const V1_PAID = KINDS.find((k) => k.name === 'v1 confirmed')!
const V1_UNVERIFIED = KINDS.find(
  (k) => k.name === 'v1 confirmed, never verified'
)!
const LEGACY = KINDS.find((k) => k.name === 'v1 unverified legacy')!

async function user(t: T, username: string, isTestAccount = false) {
  return t.run((ctx) =>
    ctx.db.insert('users', {
      username,
      email: `${username}@example.test`,
      ...(isTestAccount ? { isTestAccount: true } : {}),
      createdAt: T0,
      updatedAt: T0,
    })
  )
}

async function article(
  t: T,
  authorId: Id<'users'>,
  slug: string,
  publishedAt: number,
  more: {
    tipCount?: number
    totalTipsUsd?: number
    highlightCount?: number
  } = {}
) {
  const author = await t.run((ctx) => ctx.db.get(authorId))
  return t.run((ctx) =>
    ctx.db.insert('articles', {
      slug,
      title: `Title ${slug}`,
      excerpt: 'A short preview of the words.',
      content: { type: 'doc', content: [] },
      published: true,
      publishedAt,
      authorId,
      authorUsername: author!.username,
      createdAt: publishedAt,
      updatedAt: publishedAt,
      ...more,
    })
  )
}

async function tips(
  t: T,
  articleId: Id<'articles'>,
  tipperId: Id<'users'>,
  kind: Kind,
  count = 1,
  table: 'tips' | 'highlightTips' = 'tips'
) {
  await t.run(async (ctx) => {
    const a = (await ctx.db.get(articleId))!
    for (let i = 0; i < count; i++) {
      const row = {
        articleId,
        tipperId,
        authorId: a.authorId,
        articleTitle: a.title,
        articleSlug: a.slug,
        amountUsd: kind.cents / 100,
        amountCents: kind.cents,
        status: kind.status,
        ...(kind.contractVersion
          ? { contractVersion: kind.contractVersion }
          : {}),
        ...(kind.channel ? { channel: kind.channel } : {}),
        ...(kind.verified ? { verifiedAt: T0 } : {}),
        ...(kind.needsReview ? { needsReview: true } : {}),
        ...(kind.reviewResolution
          ? { reviewResolution: kind.reviewResolution }
          : {}),
        ...(kind.earningsApplied ? { earningsAppliedAt: T0 } : {}),
        createdAt: T0,
        updatedAt: T0,
      }
      if (table === 'tips') await ctx.db.insert('tips', row)
      else
        await ctx.db.insert('highlightTips', {
          ...row,
          highlightId: 'p'.repeat(64),
          highlightText: 'words',
          startOffset: 0,
          endOffset: 5,
        })
    }
  })
}

type Listing = Awaited<ReturnType<typeof list>>
async function list(
  t: T,
  args: {
    view?: 'latest' | 'trending' | 'featured'
    sort?: 'newest' | 'most_tipped'
    author?: string
    limit?: number
  }
) {
  return t.query(api.articles.listArticles, { limit: 50, ...args })
}
const slugs = (r: Listing) => r.articles.map((a) => a.slug)

describe('browse ranking through the listing (#818)', () => {
  it('ranks the live shape: two earlier articles stay Featured, the test article leaves', async () => {
    const t = newTest()
    const qaWriter = await user(t, 'qawriter', true)
    const qaTipper = await user(t, 'qatipper', true)
    const writer = await user(t, 'writer')
    const reader = await user(t, 'reader')
    // The scripted test article: five paid tips, all from test accounts.
    const test = await article(t, qaWriter, 'scripted', 14)
    await tips(t, test, qaTipper, PAID, 5)
    // Earlier articles with stored counts; only two have a counted tip.
    const stored = [17, 13, 11, 5, 5, 5, 4, 2, 1]
    const earlier: Id<'articles'>[] = []
    for (const [i, count] of stored.entries()) {
      const id = await article(t, writer, `earlier-${i}`, 1 + i, {
        tipCount: count,
        totalTipsUsd: count,
      })
      earlier.push(id)
      await tips(t, id, reader, i % 2 ? LEGACY : V1_UNVERIFIED, count)
    }
    await tips(t, earlier[0]!, reader, V1_PAID) // one verified article tip
    await tips(t, earlier[4]!, reader, PAID, 1, 'highlightTips') // one passage tip
    for (let i = 0; i < 4; i++) await article(t, writer, `plain-${i}`, 10 + i)

    const featured = await list(t, { view: 'featured' })
    expect(slugs(featured)).toEqual(['earlier-4', 'earlier-0'])
    expect(featured.browseMeta).toEqual({})
    expect(featured.total).toBe(2)
    const tipped = await list(t, { view: 'latest', sort: 'most_tipped' })
    expect(slugs(tipped).slice(0, 2)).toEqual(['earlier-4', 'earlier-0'])
    expect(slugs(tipped)).toHaveLength(14)
  })

  it('never reads the stored count, and cards carry none', async () => {
    const t = newTest()
    const writer = await user(t, 'writer')
    await article(t, writer, 'stored-only', 2, {
      tipCount: 99,
      totalTipsUsd: 99,
    })
    const counted = await article(t, writer, 'counted', 1)
    await tips(t, counted, await user(t, 'reader'), PAID)
    const featured = await list(t, { view: 'featured' })
    expect(slugs(featured)).toEqual(['counted'])
    const latest = await list(t, {})
    for (const card of latest.articles) {
      expect(card).not.toHaveProperty('tipCount')
      expect(card).not.toHaveProperty('totalTipsUsd')
    }
    // The stored fields stay in place.
    const row = await t.run((ctx) =>
      ctx.db
        .query('articles')
        .withIndex('by_slug', (q) => q.eq('slug', 'stored-only'))
        .first()
    )
    expect(row).toMatchObject({ tipCount: 99, totalTipsUsd: 99 })
  })

  it('counts every kind as the article page does, in both tables', async () => {
    const t = newTest()
    const reader = await user(t, 'reader')
    // Two writers, so each filtered listing stays inside the window.
    const writers = [await user(t, 'writer0'), await user(t, 'writer1')]
    const half = Math.ceil(KINDS.length / 2)
    expect(half).toBeLessThanOrEqual(RANKING_WINDOW)
    for (const [i, kind] of KINDS.entries()) {
      const id = await article(
        t,
        writers[i < half ? 0 : 1]!,
        `kind-${i}`,
        i + 1
      )
      await tips(t, id, reader, kind, 1, i % 2 ? 'highlightTips' : 'tips')
    }
    const counted = KINDS.flatMap((k, i) =>
      COUNTED.includes(k.name) ? [i] : []
    )
    for (const w of [0, 1]) {
      const featured = await list(t, { view: 'featured', author: `writer${w}` })
      const expected = counted
        .filter((i) => (i < half ? 0 : 1) === w)
        .map((i) => `kind-${i}`)
        .reverse() // equal counts: newest first
      expect(slugs(featured)).toEqual(expected)
    }
  })

  it('a tip from a user who no longer exists counts', async () => {
    const t = newTest()
    const writer = await user(t, 'writer')
    const gone = await user(t, 'gone')
    const id = await article(t, writer, 'a', 1)
    await tips(t, id, gone, PAID)
    await t.run((ctx) => ctx.db.delete(gone))
    // Counted, not the fallback list (which would list 'a' too).
    const featured = await list(t, { view: 'featured' })
    expect(slugs(featured)).toEqual(['a'])
    expect(featured.browseMeta).toEqual({})
    expect(
      await t.query(api.articles.getRankingOrder, {
        articleIds: [id],
        view: 'featured',
        sort: 'newest',
      })
    ).toEqual({ order: [id], featured: [id] })
  })

  it('a flagged account with passage tips only does not count (#923)', async () => {
    const t = newTest()
    const writer = await user(t, 'writer')
    const reader = await user(t, 'reader')
    const qa = await user(t, 'qa', true)
    // The newer article has three passage tips from a test account; the
    // older one has one from a reader.
    const flagged = await article(t, writer, 'flagged', 2)
    await tips(t, flagged, qa, PAID, 3, 'highlightTips')
    const plain = await article(t, writer, 'plain', 1)
    await tips(t, plain, reader, PAID, 1, 'highlightTips')
    const featured = await list(t, { view: 'featured' })
    expect(slugs(featured)).toEqual(['plain'])
    expect(featured.browseMeta).toEqual({})
    expect(
      await t.query(api.articles.getRankingOrder, {
        articleIds: [flagged, plain],
        view: 'latest',
        sort: 'most_tipped',
      })
    ).toEqual({ order: [plain, flagged], featured: [plain] })
  })

  it('an article outside the newest 20 is never Featured and sorts after the window', async () => {
    const t = newTest()
    const writer = await user(t, 'writer')
    const reader = await user(t, 'reader')
    // Outside the window, neither its paid tips nor its stored count rank it.
    const oldest = await article(t, writer, 'oldest', 1, {
      tipCount: 99,
      totalTipsUsd: 99,
    })
    await tips(t, oldest, reader, PAID, 5)
    for (let i = 0; i < RANKING_WINDOW; i++) {
      const id = await article(t, writer, `n${i}`, 10 + i)
      if (i === 0) await tips(t, id, reader, PAID) // the 40th newest
    }
    const featured = await list(t, { view: 'featured' })
    expect(slugs(featured)).toEqual(['n0'])
    const tipped = await list(t, { sort: 'most_tipped' })
    expect(slugs(tipped)[0]).toBe('n0')
    expect(slugs(tipped).at(-1)).toBe('oldest')
    const trending = await list(t, { view: 'trending' })
    expect(slugs(trending)[0]).toBe('n0')
  })

  it('the window is the newest 20 of the filtered set', async () => {
    const t = newTest()
    const writer = await user(t, 'writer')
    const other = await user(t, 'other')
    const reader = await user(t, 'reader')
    const old = await article(t, writer, 'writer-old', 1)
    await tips(t, old, reader, PAID)
    // 20 newer articles by another writer push it out of the unfiltered window.
    for (let i = 0; i < RANKING_WINDOW; i++)
      await article(t, other, `o${i}`, 10 + i)
    // Unfiltered, nothing in the window is counted: the newest-first fallback.
    const all = await list(t, { view: 'featured' })
    expect(all.browseMeta).toEqual({ featuredFallback: true })
    expect(slugs(all)[0]).toBe(`o${RANKING_WINDOW - 1}`)
    // Filtered by writer, the old article is in its window and Featured.
    expect(
      slugs(await list(t, { view: 'featured', author: 'writer' }))
    ).toEqual(['writer-old'])
  })

  it('above 50 rows the count is a lower bound, and the listing says so', async () => {
    const t = newTest()
    const writer = await user(t, 'writer')
    const reader = await user(t, 'reader')
    // 51 rows across both tables: counted to 50, a lower bound.
    const big = await article(t, writer, 'big', 1)
    await tips(t, big, reader, PAID, 30)
    await tips(t, big, reader, PAID, 21, 'highlightTips')
    // Exactly 50 rows across both tables: exact.
    const exact = await article(t, writer, 'exact', 2)
    await tips(t, exact, reader, PAID, 30)
    await tips(t, exact, reader, PAID, 20, 'highlightTips')
    // 51 passage rows only: also at the bound.
    const passages = await article(t, writer, 'passages', 3)
    await tips(
      t,
      passages,
      reader,
      PAID,
      RANKING_ROWS_PER_ARTICLE + 1,
      'highlightTips'
    )
    const featured = await list(t, { view: 'featured' })
    // All three count 50; equal counts sort newest first.
    expect(slugs(featured)).toEqual(['passages', 'exact', 'big'])
    expect(featured.browseMeta).toEqual({ rankingIncomplete: true })
    // The scan path gets the same order and flag, and no count.
    expect(
      await t.query(api.articles.getRankingOrder, {
        articleIds: [big, exact, passages],
        view: 'featured',
        sort: 'newest',
      })
    ).toEqual({
      order: [passages, exact, big],
      featured: [passages, exact, big],
      rankingIncomplete: true,
    })
  })

  it('reads at most 51 rows per article across both tables', async () => {
    const t = newTest()
    const writer = await user(t, 'writer')
    const reader = await user(t, 'reader')
    const id = await article(t, writer, 'many', 1)
    await tips(t, id, reader, PAID, 30)
    await tips(t, id, reader, PAID, 40, 'highlightTips')
    const read = await t.run(async (ctx) => {
      const { tallies } = await readRankingTallies(ctx, [
        { id, authorId: writer },
      ])
      return tallies.get(id)
    })
    expect(read).toEqual({
      count: RANKING_ROWS_PER_ARTICLE,
      complete: false,
      rowsRead: RANKING_ROWS_PER_ARTICLE + 1,
    })
  })

  it('above the bound, the newest rows are the ones read (#923)', async () => {
    const t = newTest()
    const writer = await user(t, 'writer')
    const reader = await user(t, 'reader')
    const id = await article(t, writer, 'busy', 1)
    // 51 older rows that do not count, then newer paid tips in each table.
    await tips(t, id, reader, V1_UNVERIFIED, RANKING_ROWS_PER_ARTICLE + 1)
    await tips(t, id, reader, PAID, 4)
    const read = await t.run(async (ctx) => {
      const { tallies } = await readRankingTallies(ctx, [
        { id, authorId: writer },
      ])
      return tallies.get(id)
    })
    expect(read).toEqual({
      count: 4,
      complete: false,
      rowsRead: RANKING_ROWS_PER_ARTICLE + 1,
    })
    // Passage rows too: article rows first, then the newest passage rows.
    const p = await article(t, writer, 'passages', 2)
    await tips(t, p, reader, PAID, 10)
    await tips(t, p, reader, LEGACY, RANKING_ROWS_PER_ARTICLE, 'highlightTips')
    await tips(t, p, reader, PAID, 3, 'highlightTips')
    const passages = await t.run(async (ctx) => {
      const { tallies } = await readRankingTallies(ctx, [
        { id: p, authorId: writer },
      ])
      return tallies.get(p)
    })
    expect(passages).toEqual({
      count: 13,
      complete: false,
      rowsRead: RANKING_ROWS_PER_ARTICLE + 1,
    })
  })

  it('keeps rule T at any number of flagged accounts (#923)', async () => {
    const t = newTest()
    const writer = await user(t, 'writer')
    const qa = await user(t, 'qa', true)
    // Far more flagged accounts than the old limit of 200.
    for (let i = 0; i < 250; i++) await user(t, `qa${i}`, true)
    const own = await article(t, qa, 'qa-article', 1)
    await tips(t, own, writer, PAID)
    const tipped = await article(t, writer, 'qa-tipped', 2)
    await tips(t, tipped, qa, PAID, 3)
    const featured = await list(t, { view: 'featured' })
    // Neither counts: the fallback list, and no flag that drops the rule.
    expect(featured.browseMeta).toEqual({ featuredFallback: true })
    expect(
      await t.query(api.articles.getRankingOrder, {
        articleIds: [own, tipped],
        view: 'featured',
        sort: 'newest',
      })
    ).toEqual({ order: [], featured: [] })
  })

  it('reads no user before the budget check (#923)', async () => {
    // Flagged accounts whose rows alone pass the whole read limit: read up
    // front, they would fail the listing.
    const t = newTest({
      bytesRead: RANKING_BYTE_RESERVE + CONVEX_MAX_DOCUMENT_BYTES + 64 * 1024,
    })
    const big = 'x'.repeat(60 * 1024)
    await t.run(async (ctx) => {
      for (let i = 0; i < 150; i++)
        await ctx.db.insert('users', {
          username: `qa${i}`,
          email: `qa${i}@example.test`,
          bio: big,
          isTestAccount: true,
          createdAt: T0,
          updatedAt: T0,
        })
    })
    const writer = await user(t, 'writer')
    const id = await article(t, writer, 'only', 1)
    await tips(t, id, await user(t, 'reader'), PAID)
    const featured = await list(t, { view: 'featured' })
    expect(slugs(featured)).toEqual(['only'])
    expect(featured.browseMeta).toEqual({})
  })

  it('the listing loads when the read budget runs low; the rest is outside the window', async () => {
    // Little room: counting stops once less than the reserve is left.
    // Room for the first article's users (one of them about 1 MB), then
    // a little more: later articles reuse the cached users.
    const t = newTest({
      // Each article's 40 rows are about 15 KB here.
      bytesRead: RANKING_BYTE_RESERVE + CONVEX_MAX_DOCUMENT_BYTES + 20 * 1024,
    })
    const writer = await user(t, 'writer')
    const reader = await bigUser(t, 'reader')
    for (let i = 0; i < 6; i++) {
      const id = await article(t, writer, `a${i}`, i + 1)
      await tips(t, id, reader, PAID, 40)
    }
    const featured = await list(t, { view: 'featured' })
    expect(featured.browseMeta).toMatchObject({ rankingWindowShort: true })
    expect(featured.articles.length).toBeGreaterThan(0)
    expect(featured.articles.length).toBeLessThan(6)
    expect(slugs(featured)[0]).toBe('a5') // the newest was counted first
    // No room at all: no counts, the fallback list, no error.
    const none = newTest({ bytesRead: RANKING_BYTE_RESERVE - 1 })
    const w2 = await user(none, 'writer')
    const id = await article(none, w2, 'only', 1)
    await tips(none, id, await user(none, 'reader'), PAID)
    const fallback = await list(none, { view: 'featured' })
    expect(fallback.browseMeta).toEqual({
      rankingWindowShort: true,
      featuredFallback: true,
    })
    expect(slugs(fallback)).toEqual(['only'])
  })

  it('counts a reading-room scan window on the server, writer from the article', async () => {
    const t = newTest()
    const qa = await user(t, 'qa', true)
    const writer = await user(t, 'writer')
    const reader = await user(t, 'reader')
    const a = await article(t, writer, 'a', 1)
    await tips(t, a, reader, PAID, 2)
    await tips(t, a, reader, PAID, 1, 'highlightTips')
    const q = await article(t, qa, 'q', 2)
    await tips(t, q, reader, PAID, 3)
    const ask = (
      view: 'featured' | 'latest' | 'trending',
      sort = 'newest' as const
    ) =>
      t.query(api.articles.getRankingOrder, { articleIds: [a, q], view, sort })
    // Only IDs and flags: no count, no score.
    expect(await ask('featured')).toEqual({ order: [a], featured: [a] })
    expect(
      await t.query(api.articles.getRankingOrder, {
        articleIds: [q, a],
        view: 'latest',
        sort: 'most_tipped',
      })
    ).toEqual({ order: [a, q], featured: [a] })
    expect(await ask('trending')).toEqual({ order: [a, q], featured: [a] })
    // A view that is not ranked gets no order.
    expect(
      await t.query(api.articles.getRankingOrder, {
        articleIds: [a, q],
        view: 'latest',
        sort: 'title',
      })
    ).toEqual({ order: [], featured: [] })
    await expect(
      t.query(api.articles.getRankingOrder, {
        articleIds: Array(RANKING_WINDOW + 1).fill(a),
        view: 'featured',
        sort: 'newest',
      })
    ).rejects.toThrow('Too many article IDs')
  })
})

/** A user row near the largest Convex stores: an avatar of 1,000,000 characters. */
async function bigUser(t: T, username: string) {
  return t.run((ctx) =>
    ctx.db.insert('users', {
      username,
      email: `${username}@example.test`,
      avatar: `https://example.test/a?p=${'x'.repeat(1_000_000)}`,
      createdAt: T0,
      updatedAt: T0,
    })
  )
}

/** The documents a function read so far in this transaction. */
async function documentsRead(
  t: T,
  read: (ctx: Parameters<Parameters<T['run']>[0]>[0]) => Promise<unknown>
) {
  return t.run(async (ctx) => {
    const before = (await ctx.meta.getTransactionMetrics()).documentsRead.used
    await read(ctx)
    return (await ctx.meta.getTransactionMetrics()).documentsRead.used - before
  })
}

describe('user reads of the ranking stay inside the budget (#923)', () => {
  const PREPARED = KINDS.find((k) => k.name === 'v2 prepared')!
  const VIEWS = [
    { view: 'featured' },
    { view: 'latest', sort: 'most_tipped' },
    { view: 'trending' },
    { view: 'latest', sort: 'newest' },
  ] as const

  /** 20 articles with two paid tips each, and a newest target article. */
  async function shape(t: T) {
    const writer = await user(t, 'writer')
    const reader = await user(t, 'reader')
    for (let i = 0; i < 20; i++) {
      const id = await article(t, writer, `a${i}`, i + 1)
      await tips(t, id, reader, PAID, 2)
    }
    return { target: await article(t, writer, 'target', 100) }
  }
  async function rankings(t: T) {
    const out = []
    for (const args of VIEWS) {
      const r = await list(t, args)
      out.push({ slugs: slugs(r), meta: r.browseMeta })
    }
    const ids = await t.run(async (ctx) =>
      (await ctx.db.query('articles').order('desc').take(20)).map((a) => a._id)
    )
    out.push(
      await t.query(api.articles.getRankingOrder, {
        articleIds: ids,
        view: 'featured',
        sort: 'newest',
      })
    )
    return out
  }

  it.each([9, 17])(
    'n=%i tippers with 1 MB rows and unpaid tips read no user: the ranking is as without them',
    async (n) => {
      const control = newTest({ bytesRead: CONVEX_BYTES_READ_LIMIT })
      await shape(control)
      const t = newTest({ bytesRead: CONVEX_BYTES_READ_LIMIT })
      const { target } = await shape(t)
      for (let i = 0; i < n; i++)
        await tips(t, target, await bigUser(t, `big${i}`), PREPARED)
      expect(await rankings(t)).toEqual(await rankings(control))
    },
    120_000
  )

  it('n=17 tippers with 1 MB rows and paid tips: no error, counting stops, flagged', async () => {
    const t = newTest({ bytesRead: CONVEX_BYTES_READ_LIMIT })
    const { target } = await shape(t)
    for (let i = 0; i < 17; i++)
      await tips(t, target, await bigUser(t, `big${i}`), PAID)
    for (const args of VIEWS) {
      const r = await list(t, args)
      expect(r.articles.length, JSON.stringify(args)).toBe(21)
      if (!('sort' in args) || args.sort !== 'newest')
        expect(r.browseMeta, JSON.stringify(args)).toMatchObject({
          rankingWindowShort: true,
          testAccountsIncomplete: true,
        })
    }
    // The target is newest and could not be checked: nothing is counted,
    // so Featured falls back to the newest articles.
    expect((await list(t, { view: 'featured' })).browseMeta).toEqual({
      rankingWindowShort: true,
      testAccountsIncomplete: true,
      featuredFallback: true,
    })
    const ids = await t.run(async (ctx) =>
      (await ctx.db.query('articles').order('desc').take(20)).map((a) => a._id)
    )
    expect(
      await t.query(api.articles.getRankingOrder, {
        articleIds: ids,
        view: 'featured',
        sort: 'newest',
      })
    ).toMatchObject({ rankingWindowShort: true, testAccountsIncomplete: true })
  }, 120_000)

  it('stops before a user read that might not fit, and reads no tip row once the reserve is reached', async () => {
    // Room for the article but not for a full-size user read.
    const t = newTest({
      bytesRead: RANKING_BYTE_RESERVE + CONVEX_MAX_DOCUMENT_BYTES - 1,
    })
    const writer = await user(t, 'writer')
    const id = await article(t, writer, 'one', 1)
    await tips(t, id, await user(t, 'reader'), PAID, 3)
    const r = await t.run(async (ctx) => {
      const { tallies, meta } = await readRankingTallies(ctx, [
        { id, authorId: writer },
      ])
      return { counted: tallies.size, meta }
    })
    expect(r.counted).toBe(0)
    expect(r.meta).toEqual({
      rankingWindowShort: true,
      testAccountsIncomplete: true,
    })
    // Three tip rows read, no user.
    expect(
      await documentsRead(t, (ctx) =>
        readRankingTallies(ctx, [{ id, authorId: writer }])
      )
    ).toBe(3)
    // Below the reserve: the article's rows are not read at all.
    const none = newTest({ bytesRead: RANKING_BYTE_RESERVE - 1 })
    const w = await user(none, 'writer')
    const a = await article(none, w, 'one', 1)
    await tips(none, a, await user(none, 'reader'), PAID, 3)
    expect(
      await documentsRead(none, (ctx) =>
        readRankingTallies(ctx, [{ id: a, authorId: w }])
      )
    ).toBe(0)
  })

  it('counts nothing when the read metrics fail, before or during an article', async () => {
    const t = newTest()
    const writer = await user(t, 'writer')
    const reader = await user(t, 'reader')
    const paid = await article(t, writer, 'paid', 2)
    await tips(t, paid, reader, PAID, 2)
    // Tips that do not count: no user read, so only the article check runs.
    const unpaid = await article(t, writer, 'unpaid', 1)
    await tips(
      t,
      unpaid,
      reader,
      KINDS.find((k) => k.name === 'v2 prepared')!,
      2
    )
    for (const [id, failAfter] of [
      [paid, 0],
      [paid, 1],
      [unpaid, 0],
    ] as const) {
      const r = await t.run(async (ctx) => {
        let calls = 0
        const meta = {
          getTransactionMetrics: async () => {
            if (calls++ >= failAfter) throw new Error('no metrics')
            return ctx.meta.getTransactionMetrics()
          },
        }
        const { tallies, meta: m } = await readRankingTallies(
          { ...ctx, meta } as typeof ctx,
          [{ id, authorId: writer }]
        )
        return { counted: tallies.size, meta: m }
      })
      const label = `${id === paid ? 'paid' : 'unpaid'}, fail after ${failAfter}`
      expect(r.counted, label).toBe(0)
      expect(r.meta.rankingWindowShort, label).toBe(true)
    }
  })

  it('reads each user once per request, and none for rows that do not count', async () => {
    const t = newTest()
    const writer = await user(t, 'writer')
    const reader = await user(t, 'reader')
    const other = await user(t, 'other')
    const window: { id: Id<'articles'>; authorId: Id<'users'> }[] = []
    for (let i = 0; i < 3; i++) {
      const id = await article(t, writer, `a${i}`, i + 1)
      await tips(t, id, reader, PAID, 2)
      await tips(t, id, other, PREPARED, 2)
      window.push({ id, authorId: writer })
    }
    // An article with unpaid tips only: neither its writer nor its tipper.
    const quiet = await user(t, 'quiet-writer')
    const q = await article(t, quiet, 'q', 4)
    await tips(t, q, other, PREPARED, 3)
    window.push({ id: q, authorId: quiet })
    // 15 tip rows, then the writer and the paying reader once each; the
    // unpaid tipper and the quiet writer are never read.
    expect(
      await documentsRead(t, (ctx) => readRankingTallies(ctx, window))
    ).toBe(15 + 2)
  })

  it('stops for good when a user read has no room: no later article counts', async () => {
    // Room for one full-size user read, not two.
    const t = newTest({
      bytesRead: RANKING_BYTE_RESERVE + CONVEX_MAX_DOCUMENT_BYTES + 20 * 1024,
    })
    const writer = await user(t, 'writer')
    const big = await bigUser(t, 'big')
    const reader = await user(t, 'reader')
    // The newest article: rows are read newest first, so the big tipper
    // (tipped last) is read first, and then the reader has no room.
    const newest = await article(t, writer, 'newest', 2)
    await tips(t, newest, reader, PAID)
    await tips(t, newest, big, PAID)
    // An older article whose users are all read by then.
    const older = await article(t, writer, 'older', 1)
    await tips(t, older, big, PAID)
    const r = await t.run(async (ctx) => {
      const { tallies, meta } = await readRankingTallies(ctx, [
        { id: newest, authorId: writer },
        { id: older, authorId: writer },
      ])
      return { counted: [...tallies.keys()], meta }
    })
    expect(r.counted).toEqual([])
    expect(r.meta).toEqual({
      rankingWindowShort: true,
      testAccountsIncomplete: true,
    })
  })
})

describe('getRankingOrder: only listed articles are ranked (#818)', () => {
  // A refused ID is left out of the answer: a draft, a not-ready article
  // and a missing ID all look the same, so the answer tells nothing about
  // which of them an ID is.
  async function setup() {
    const t = newTest()
    const writer = await user(t, 'writer')
    const reader = await user(t, 'reader')
    const listed = await article(t, writer, 'listed', 1)
    await tips(t, listed, reader, PAID, 2)
    const draft = await article(t, writer, 'draft', 2)
    await t.run((ctx) => ctx.db.patch(draft, { published: false }))
    await tips(t, draft, reader, PAID, 3)
    const notReady = await article(t, writer, 'not-ready', 3)
    await t.run((ctx) => ctx.db.patch(notReady, { title: 'Untitled' }))
    await tips(t, notReady, reader, PAID, 4)
    const gone = await article(t, writer, 'gone', 4)
    await tips(t, gone, reader, PAID, 5)
    await t.run((ctx) => ctx.db.delete(gone))
    return { t, writer, listed, draft, notReady, gone }
  }
  const ask = (t: T, articleIds: Id<'articles'>[]) =>
    t.query(api.articles.getRankingOrder, {
      articleIds,
      view: 'latest',
      sort: 'most_tipped',
    })

  it('ranks no draft, not-ready article or missing ID', async () => {
    const { t, draft, notReady, gone } = await setup()
    for (const id of [draft, notReady, gone]) {
      expect(await ask(t, [id])).toEqual({ order: [], featured: [] })
    }
    expect(await ask(t, [draft, notReady, gone])).toEqual({
      order: [],
      featured: [],
    })
  })

  it('answers the listed IDs only when mixed with refused ones', async () => {
    const { t, listed, draft, notReady, gone } = await setup()
    const expected = { order: [listed], featured: [listed] }
    expect(await ask(t, [draft, listed, notReady, gone])).toEqual(expected)
    expect(await ask(t, [listed, gone])).toEqual(expected)
    // The same answer as the listed ID alone.
    expect(await ask(t, [listed])).toEqual(expected)
  })

  it('refuses an ID of another table, alone or mixed', async () => {
    const { t, writer, listed } = await setup()
    const other = writer as unknown as Id<'articles'>
    await expect(ask(t, [other])).rejects.toThrow()
    await expect(ask(t, [listed, other])).rejects.toThrow()
  })

  it('refuses more than 20 IDs, and takes exactly 20', async () => {
    const { t, listed } = await setup()
    await expect(
      ask(t, Array(RANKING_WINDOW + 1).fill(listed))
    ).rejects.toThrow('Too many article IDs')
    expect(await ask(t, Array(RANKING_WINDOW).fill(listed))).toEqual({
      order: [listed],
      featured: [listed],
    })
  })
})

describe('every listing path ranks and shows alike (#818)', () => {
  // One writer, so the writer search covers every article.
  async function setup() {
    const t = newTest()
    const writer = await user(t, 'stonewriter')
    const reader = await user(t, 'reader')
    const qa = await user(t, 'qareader', true)
    const a = await article(t, writer, 'a', 1, {
      tipCount: 7,
      totalTipsUsd: 7.5,
    })
    await tips(t, a, reader, PAID, 2)
    const b = await article(t, writer, 'b', 2, {
      tipCount: 3,
      totalTipsUsd: 1,
      highlightCount: 4,
    })
    await tips(t, b, reader, PAID, 1, 'highlightTips')
    const c = await article(t, writer, 'c', 3, { tipCount: 9, totalTipsUsd: 9 })
    await tips(t, c, qa, PAID, 3)
    await article(t, writer, 'd', 4, { highlightCount: 1 })
    await t.mutation(internal.readingRoomIndex.backfill, {})
    const slugOf = new Map(
      (await t.run((ctx) => ctx.db.query('articles').collect())).map((r) => [
        r._id as string,
        r.slug,
      ])
    )
    return { t, slugOf }
  }
  const search = { search: 'stonewriter', searchByWriterOrTitle: true }

  async function scan(t: T): Promise<ReadingRoomRank[]> {
    const rows: ReadingRoomRank[] = []
    let cursor: string | null = null
    for (;;) {
      const batch: {
        page: ReadingRoomRank[]
        isDone: boolean
        continueCursor: string
      } = await t.query(api.articles.scanReadingRoomSearch, {
        search: search.search,
        paginationOpts: { cursor, numItems: 50 },
      })
      rows.push(...batch.page)
      if (batch.isDone) return rows
      cursor = batch.continueCursor
    }
  }

  // The scan reads the reading-room index when it is complete, and the
  // articles themselves (its article branch) before.
  it.each([
    ['the index', true],
    ['the article branch', false],
  ] as const)(
    'one tie key on every path: equal publishedAt sorts by creation time (#923), scan from %s',
    async (_source, indexed) => {
      const t = newTest()
      const writer = await user(t, 'stonewriter')
      const reader = await user(t, 'reader')
      // Same publishedAt; the stored createdAt runs against the insert order.
      const first = await article(t, writer, 'first', 5)
      const second = await article(t, writer, 'second', 5)
      await t.run(async (ctx) => {
        await ctx.db.patch(first, { createdAt: 9 })
        await ctx.db.patch(second, { createdAt: 1 })
      })
      await tips(t, first, reader, PAID)
      await tips(t, second, reader, PAID)
      if (indexed) await t.mutation(internal.readingRoomIndex.backfill, {})
      const slugOf = new Map([
        [first as string, 'first'],
        [second as string, 'second'],
      ])
      const rows = await scan(t)
      const window = rankingWindow(rows, readingRoomRankKey).map(
        (r) => r.articleId
      )
      for (const [view, sort] of [
        ['featured', 'newest'],
        ['latest', 'most_tipped'],
        ['trending', 'newest'],
        ['latest', 'newest'],
      ] as const) {
        const server = slugs(await list(t, { view, sort }))
        const indexed = (
          await t.query(api.articles.listArticles, {
            ...search,
            view,
            sort,
            limit: 50,
          })
        ).articles.map((a) => a.slug)
        const { order, featured, ...meta } = await t.query(
          api.articles.getRankingOrder,
          { articleIds: window, view, sort }
        )
        const client = paginateReadingRoomMatches(rows, {
          view,
          sort,
          limit: 50,
          ...(order.length ? { browseOrder: { order, featured, meta } } : {}),
        }).slice.map((r) => slugOf.get(r.articleId))
        // The later-created article first, on all three paths.
        expect(server, `${view} ${sort} server`).toEqual(['second', 'first'])
        expect(indexed, `${view} ${sort} indexed`).toEqual(server)
        expect(client, `${view} ${sort} client`).toEqual(server)
      }
    }
  )

  it('no listing output carries the stored tip figures', async () => {
    const { t } = await setup()
    const plain = await list(t, {})
    const indexed = await t.query(api.articles.listArticles, {
      ...search,
      limit: 50,
    })
    expect('scanRequired' in indexed).toBe(false)
    const rows = await scan(t)
    const page = await t.query(api.articles.loadReadingRoomSearchPage, {
      ids: rows.map((r) => r.articleId),
    })
    for (const [path, cards] of [
      ['plain list', plain.articles],
      ['indexed reading room', indexed.articles],
      ['search page', page],
      ['scan rows', rows],
    ] as const) {
      expect(cards.length, path).toBe(4)
      for (const card of cards) {
        expect(card, path).not.toHaveProperty('tipCount')
        expect(card, path).not.toHaveProperty('totalTipsUsd')
      }
    }
  })

  it('the server listing, the indexed branch and the client scan sort alike', async () => {
    const { t, slugOf } = await setup()
    const rows = await scan(t)
    const window = rankingWindow(rows, readingRoomRankKey).map(
      (r) => r.articleId
    )
    for (const [view, sort] of [
      ['featured', 'newest'],
      ['latest', 'most_tipped'],
      ['trending', 'newest'],
    ] as const) {
      const server = slugs(await list(t, { view, sort }))
      const indexed = (
        await t.query(api.articles.listArticles, {
          ...search,
          view,
          sort,
          limit: 50,
        })
      ).articles.map((a) => a.slug)
      // The client scan path, as hooks/convex/useArticles.ts runs it.
      const { order, featured, ...meta } = await t.query(
        api.articles.getRankingOrder,
        { articleIds: window, view, sort }
      )
      const client = paginateReadingRoomMatches(rows, {
        view,
        sort,
        limit: 50,
        browseOrder: { order, featured, meta },
      }).slice.map((r) => slugOf.get(r.articleId))
      expect(indexed, `${view} ${sort} indexed`).toEqual(server)
      expect(client, `${view} ${sort} client`).toEqual(server)
    }
    // The expected orders: b (passage tip) and a (2 tips) count; c's tips
    // are from a test account.
    expect(slugs(await list(t, { view: 'featured' }))).toEqual(['a', 'b'])
    expect(slugs(await list(t, { view: 'trending' }))).toEqual([
      'b',
      'a',
      'd',
      'c',
    ])
  })
})

describe('trending ranks the window, then the rest (#818)', () => {
  it('places older articles after the window by highlights, on every path', async () => {
    const t = newTest()
    const writer = await user(t, 'stonewriter')
    const reader = await user(t, 'reader')
    // Three older articles, outside the newest 20, with many highlights.
    await article(t, writer, 'old-5-a', 1, { highlightCount: 5 })
    await article(t, writer, 'old-5-b', 2, { highlightCount: 5 })
    await article(t, writer, 'old-2', 3, { highlightCount: 2 })
    // The newest 20: one tipped, one with a highlight, the rest quiet.
    for (let i = 0; i < RANKING_WINDOW; i++) {
      const id = await article(t, writer, `w${i}`, 10 + i, {
        ...(i === 3 ? { highlightCount: 1 } : {}),
      })
      if (i === 7) await tips(t, id, reader, PAID)
    }
    await t.mutation(internal.readingRoomIndex.backfill, {})
    const server = slugs(await list(t, { view: 'trending' }))
    const quiet = Array.from({ length: RANKING_WINDOW }, (_, i) => i)
      .filter((i) => i !== 7 && i !== 3)
      .reverse()
      .map((i) => `w${i}`)
    // w7 scores 3, w3 scores 1, the quiet window articles 0; then the older
    // articles by highlights (5, 5, 2), newest first among equals.
    expect(server).toEqual([
      'w7',
      'w3',
      ...quiet,
      'old-5-b',
      'old-5-a',
      'old-2',
    ])
    // The indexed branch and the client scan give the same order.
    const indexed = (
      await t.query(api.articles.listArticles, {
        search: 'stonewriter',
        searchByWriterOrTitle: true,
        view: 'trending',
        limit: 50,
      })
    ).articles.map((a) => a.slug)
    expect(indexed).toEqual(server)
    const rows: ReadingRoomRank[] = []
    let cursor: string | null = null
    for (;;) {
      const batch: {
        page: ReadingRoomRank[]
        isDone: boolean
        continueCursor: string
      } = await t.query(api.articles.scanReadingRoomSearch, {
        search: 'stonewriter',
        paginationOpts: { cursor, numItems: 50 },
      })
      rows.push(...batch.page)
      if (batch.isDone) break
      cursor = batch.continueCursor
    }
    const window = rankingWindow(rows, readingRoomRankKey).map(
      (r) => r.articleId
    )
    const { order, featured, ...meta } = await t.query(
      api.articles.getRankingOrder,
      { articleIds: window, view: 'trending', sort: 'newest' }
    )
    const slugOf = new Map(
      (await t.run((ctx) => ctx.db.query('articles').collect())).map((r) => [
        r._id as string,
        r.slug,
      ])
    )
    const client = paginateReadingRoomMatches(rows, {
      view: 'trending',
      limit: 50,
      browseOrder: { order, featured, meta },
    }).slice.map((r) => slugOf.get(r.articleId))
    expect(client).toEqual(server)
  })
})

/** Ranking reads tip rows only: no earnings module, no earnings table. */
describe('the ranking reads no stored earnings (#818)', () => {
  const sources = import.meta.glob(
    [
      '../../convex/lib/browseRanking.ts',
      '../../convex/lib/browseRankingTally.ts',
      '../../convex/lib/rankingReads.ts',
      '../../convex/lib/articleBrowseSort.ts',
    ],
    { query: '?raw', import: 'default', eager: true }
  ) as Record<string, string>

  it('imports no earnings module and names no earnings table', () => {
    expect(Object.keys(sources)).toHaveLength(4)
    for (const [path, source] of Object.entries(sources)) {
      const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1])
      for (const name of imports) {
        expect(name, path).not.toMatch(/[Ee]arnings/)
      }
      expect(source, path).not.toMatch(
        /'authorEarnings'|totalEarned|earned(Cents|BaseUnits)/
      )
    }
  })

  const tipReads = import.meta.glob('../../convex/lib/tipReads.ts', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>

  it('tipReads takes only the pure roundCents helper from the earnings code', () => {
    const source = Object.values(tipReads)[0]!
    const earningsImports = [
      ...source.matchAll(/import\s+([^;]*?)\s+from\s+'([^']+)'/g),
    ].filter(([, , from]) => /[Ee]arnings/.test(from!))
    expect(earningsImports.map(([, names, from]) => [names, from])).toEqual([
      ['{ roundCents }', './authorEarnings'],
    ])
    // No re-export or other path into the earnings code.
    expect(source.match(/from '\.\/authorEarnings'/g)).toHaveLength(1)
    expect(source).not.toMatch(
      /'authorEarnings'|totalEarned|earned(Cents|BaseUnits)|[Ee]arningsRow/
    )
  })

  // Every function on the ranking path, found from the code (#923).
  const repo = path.resolve(import.meta.dirname, '../..')
  const real = readConvexSources(repo)
  const edit = (file: string, from: string, to: string) => {
    const copy = new Map(real)
    const source = copy.get(file)!
    expect(source.split(from), `${file}: ${from}`).toHaveLength(2)
    copy.set(file, source.replace(from, to))
    return copy
  }
  const edit2 = (
    sources: ReadonlyMap<string, string>,
    file: string,
    from: string,
    to: string
  ) => {
    const source = sources.get(file)!
    expect(source.split(from), `${file}: ${from}`).toHaveLength(2)
    return new Map(sources).set(file, source.replace(from, to))
  }

  it('finds the ranking path from the code: entries, helpers and imports', () => {
    const onPath = [...rankingPath(real).keys()]
    for (const name of [
      'convex/articles.ts#getRankingOrder',
      'convex/articles.ts#listArticles',
      'convex/articles.ts#rankArticles',
      'convex/articles.ts#articleRankingKey',
      'convex/lib/rankingReads.ts#readRankingTallies',
      'convex/lib/browseRankingTally.ts#tallyArticleTips',
      'convex/lib/tipReads.ts#countsAsPaid',
    ]) {
      expect(onPath, name).toContain(name)
    }
  })

  it('no function on the ranking path reads stored earnings', () => {
    expect(earningsReadsOnPath(real)).toEqual([])
  })

  /** The declarations a finding names, without the reason. */
  const at = (found: string[]) => [
    ...new Set(found.map((f) => f.split(': ')[0])),
  ]
  const PANEL = `import type { QueryCtx } from '../_generated/server'
export async function panel(ctx: QueryCtx) {
  return ctx.db.query('authorEarnings').first()
}
`
  const inTallies = (line: string, sources = real) =>
    edit2(
      sources,
      'convex/lib/rankingReads.ts',
      '  const isFlagged = flagLookup(ctx)\n',
      `  const isFlagged = flagLookup(ctx)\n  ${line}\n`
    )
  const withImport = (sources: ReadonlyMap<string, string>, line: string) =>
    new Map(sources).set(
      'convex/lib/rankingReads.ts',
      `${line}\n${sources.get('convex/lib/rankingReads.ts')}`
    )

  it('catches a read in the reading-room tally path of listArticles', () => {
    const anchor =
      'const { tallies, meta } = await readRankingTallies(ctx, window)'
    const sources = edit(
      'convex/articles.ts',
      anchor,
      `${anchor}\n        await ctx.db.query('authorEarnings').first()`
    )
    expect(at(earningsReadsOnPath(sources))).toEqual([
      'convex/articles.ts#listArticles',
    ])
  })

  it('catches a read behind a neutrally named helper', () => {
    const anchor = '    const ranked = rankWindowOrder(window, view, {'
    let sources = edit(
      'convex/articles.ts',
      anchor,
      `    await loadPanel(ctx)\n${anchor}`
    )
    sources = new Map(sources).set(
      'convex/articles.ts',
      `${sources.get('convex/articles.ts')}\nasync function loadPanel(ctx: QueryCtx) {\n  return ctx.db.query('authorEarnings').first()\n}\n`
    )
    expect(at(earningsReadsOnPath(sources))).toEqual([
      'convex/articles.ts#loadPanel',
    ])
  })

  it('catches earnings code reached through an import of a ranking module', () => {
    const anchor = 'export function countsAsPaid(tip: PaidFields): boolean {'
    let sources = edit(
      'convex/lib/tipReads.ts',
      anchor,
      `${anchor}\n  void writerShareCents`
    )
    sources = edit2(
      sources,
      'convex/lib/tipReads.ts',
      "import { roundCents } from './authorEarnings'",
      "import { roundCents, writerShareCents } from './authorEarnings'"
    )
    const found = at(earningsReadsOnPath(sources))
    expect(found).toContain('convex/lib/authorEarnings.ts#writerShareCents')
    for (const name of found)
      expect(name).toMatch(/^convex\/lib\/authorEarnings\.ts#/)
  })

  it('follows a namespace import', () => {
    const sources = withImport(
      inTallies('await zz.panel(ctx)'),
      "import * as zz from './zzPanel'"
    ).set('convex/lib/zzPanel.ts', PANEL)
    expect(at(earningsReadsOnPath(sources))).toEqual([
      'convex/lib/zzPanel.ts#panel',
    ])
  })

  it('follows a default import', () => {
    const sources = withImport(
      inTallies('await zz(ctx)'),
      "import zz from './zzPanel'"
    ).set(
      'convex/lib/zzPanel.ts',
      PANEL.replace('export async function', 'export default async function')
    )
    expect(at(earningsReadsOnPath(sources))).toEqual([
      'convex/lib/zzPanel.ts#default',
      'convex/lib/zzPanel.ts#panel',
    ])
  })

  it('fails on an import it cannot follow', () => {
    const sources = withImport(
      inTallies('await panel(ctx)'),
      "import { panel } from './noSuchModule'"
    )
    expect(earningsReadsOnPath(sources)).toEqual([
      `convex/lib/rankingReads.ts#readRankingTallies: import not followed: ./noSuchModule\n  ${GUARD_HINT}`,
    ])
  })

  it('says under each finding why it failed and what to do', () => {
    const found = earningsReadsOnPath(
      inTallies('await ctx.db.query(`authorEarnings`).first()')
    )
    expect(found.length).toBeGreaterThan(0)
    for (const f of found) {
      const [, hint] = f.split('\n  ')
      expect(hint).toMatch(
        /^Why: the browse ranking must not read stored earnings/
      )
      expect(hint).toContain('Fix: use a literal table name and a named import')
      expect(hint).toContain(
        'reviewed exceptions in scripts/tips/ranking-path.ts'
      )
    }
    // Every reviewed exception carries a reason.
    for (const [name, entry] of Object.entries(REVIEWED_EXCEPTIONS)) {
      expect(entry.reason.length, name).toBeGreaterThan(20)
      expect(entry.allows.length, name).toBeGreaterThan(0)
    }
  })

  it('allows a numeric index on an array, not a key held in a variable', () => {
    // Innocent: element reads by a loop index, a literal, an index sum.
    expect(
      earningsReadsOnPath(
        inTallies(
          'const ids = window.map((a) => a.id); for (let i = 0; i < ids.length; i++) void ids[i], ids[i - 1], ids[(i + 1)]; void ids[0]'
        )
      )
    ).toEqual([])
    // Evasions: a string key in a variable, inside a loop or not, and a
    // loop index the body reassigns.
    for (const line of [
      "const k = ['tip', 'Count'].join(''); void (window as unknown as Record<string, unknown>)[k]",
      "for (let i = 0; i < 1; i++) { const k = ['tip', 'Count'].join(''); void (window as unknown as Record<string, unknown>)[k] }",
      "for (let i = 0; i < 1; i++) { i = ['tip', 'Count'].join('') as unknown as number; void (window as unknown as Record<string, unknown>)[i] }",
      "for (let i = ['tip', 'Count'].join(''); i; i = '') void (window as unknown as Record<string, unknown>)[i]",
    ])
      expect(earningsReadsOnPath(inTallies(line)), line).toEqual([
        expect.stringMatching(
          /^convex\/lib\/rankingReads\.ts#readRankingTallies: computed read/
        ),
      ])
  })

  it('resolves a .js suffix as the same module, earnings modules included', () => {
    // Innocent: a ranking import spelled with .js is still followed.
    const innocent = edit(
      'convex/lib/rankingReads.ts',
      "} from './browseRanking'",
      "} from './browseRanking.js'"
    )
    expect(earningsReadsOnPath(innocent)).toEqual([])
    expect([...rankingPath(innocent).keys()]).toContain(
      'convex/lib/browseRanking.ts#SHIPPED_RANKING_RULES'
    )
    // Evasion: earnings code imported with .js is still reached.
    const anchor = 'export function countsAsPaid(tip: PaidFields): boolean {'
    let sources = edit(
      'convex/lib/tipReads.ts',
      anchor,
      `${anchor}\n  void writerShareCents`
    )
    sources = edit2(
      sources,
      'convex/lib/tipReads.ts',
      "import { roundCents } from './authorEarnings'",
      "import { roundCents, writerShareCents } from './authorEarnings.js'"
    )
    expect(at(earningsReadsOnPath(sources))).toContain(
      'convex/lib/authorEarnings.ts#writerShareCents'
    )
  })

  it('catches a table name in a template literal, or computed', () => {
    expect(
      at(
        earningsReadsOnPath(
          inTallies('await ctx.db.query(`authorEarnings`).first()')
        )
      )
    ).toEqual(['convex/lib/rankingReads.ts#readRankingTallies'])
    const computed = earningsReadsOnPath(
      inTallies(
        "const table = ['author', 'Earnings'].join(''); await ctx.db.query(table as 'tips').first()"
      )
    )
    expect(computed).toEqual([
      expect.stringMatching(
        /^convex\/lib\/rankingReads\.ts#readRankingTallies: table name not a plain literal/
      ),
    ])
  })

  it('follows a class and its static methods', () => {
    const sources = edit2(
      inTallies('await Panel.read(ctx)'),
      'convex/lib/rankingReads.ts',
      'export type WindowArticle',
      "class Panel {\n  static async read(ctx: QueryCtx) {\n    return ctx.db.query('authorEarnings').first()\n  }\n}\n\nexport type WindowArticle"
    )
    expect(at(earningsReadsOnPath(sources))).toEqual([
      'convex/lib/rankingReads.ts#Panel',
    ])
  })

  it('catches a stored figure read by brackets, literal or computed', () => {
    const anchor = '  const { rules } = input\n'
    const literal = edit(
      'convex/lib/browseRankingTally.ts',
      anchor,
      `${anchor}  void (input as Record<string, unknown>)['tipCount']\n`
    )
    expect(at(earningsReadsOnPath(literal))).toEqual([
      'convex/lib/browseRankingTally.ts#tallyArticleTips',
    ])
    const computed = edit(
      'convex/lib/browseRankingTally.ts',
      anchor,
      `${anchor}  const k = 'tip' + 'Count'\n  void (input as Record<string, unknown>)[k]\n`
    )
    expect(earningsReadsOnPath(computed)).toEqual([
      expect.stringMatching(
        /^convex\/lib\/browseRankingTally\.ts#tallyArticleTips: computed read/
      ),
    ])
  })

  it("follows articles.ts's default import of the schema when the path uses it", () => {
    // Not on the path today.
    expect([...rankingPath(real).keys()]).not.toContain(
      'convex/schema.ts#default'
    )
    // If a ranking function used it, the guard would read the schema's
    // default export, which names the earnings table, and fail.
    const anchor = '    const ranked = rankWindowOrder(window, view, {'
    const sources = edit(
      'convex/articles.ts',
      anchor,
      `    void schema.tables\n${anchor}`
    )
    expect(at(earningsReadsOnPath(sources))).toEqual([
      'convex/schema.ts#default',
    ])
  })
})

/** A full row: every field present, strings at 64 characters. */
function largestRow(validator: GenericValidator): unknown {
  const v = validator as unknown as {
    kind: string
    fields?: Record<string, GenericValidator>
    value?: unknown
    members?: GenericValidator[]
    element?: GenericValidator
  }
  switch (v.kind) {
    case 'object':
      return Object.fromEntries(
        Object.entries(v.fields!).map(([k, f]) => [
          k,
          // A tip message is capped at 500 characters; other strings at 64.
          k === 'message' ? 'x'.repeat(500) : largestRow(f),
        ])
      )
    case 'string':
      return 'x'.repeat(64)
    case 'id':
      return 'x'.repeat(32)
    case 'float64':
    case 'int64':
      return 1e15
    case 'boolean':
      return true
    case 'literal':
      return v.value
    case 'union': {
      const options = v.members!.map(largestRow)
      return options.reduce((a, b) =>
        getConvexSize(b as never) > getConvexSize(a as never) ? b : a
      )
    }
    case 'array':
      return [largestRow(v.element!)]
    default:
      return null
  }
}

describe('the read budget of the ranking (#818)', () => {
  it('pins the Convex read limits it was sized against', () => {
    expect(CONVEX_BYTES_READ_LIMIT).toBe(16 * MiB)
    expect(CONVEX_DOCUMENTS_READ_LIMIT).toBe(32_000)
    expect(RANKING_BYTE_BUDGET).toBe(8 * MiB)
    expect(RANKING_BYTE_RESERVE).toBe(8 * MiB)
  })

  it('keeps the listing share whole, with every user read charged at 1 MiB', () => {
    // Full tip rows as the schema defines them today (their strings come
    // from the server); a schema change moves these and fails here.
    const tipRow = getConvexSize(
      largestRow(schema.tables.tips.validator) as never
    )
    const passageRow = getConvexSize(
      largestRow(schema.tables.highlightTips.validator) as never
    )
    expect({ tipRow, passageRow }).toEqual({ tipRow: 5_487, passageRow: 6_089 })
    expect([RANKING_WINDOW, RANKING_ROWS_PER_ARTICLE]).toEqual([20, 50])
    // A user row has no byte bound of its own: each read is charged as the
    // largest document Convex stores, whatever the row holds (#923).
    expect(CONVEX_MAX_DOCUMENT_BYTES).toBe(1 * MiB)
    expect(RANKING_TIP_ROWS_PER_ARTICLE).toBe(RANKING_ROWS_PER_ARTICLE + 1)
    // One tipper per counted row, then the writer.
    expect(RANKING_USERS_PER_ARTICLE).toBe(RANKING_ROWS_PER_ARTICLE + 1)
    expect(RANKING_DOCUMENTS_PER_ARTICLE).toBe(
      RANKING_TIP_ROWS_PER_ARTICLE + RANKING_USERS_PER_ARTICLE
    )
    // A user read needs the reserve plus one full document left, so user
    // reads never cut into the reserve. Only an article's tip rows, read
    // after a passing check, can: the listing keeps at least this much.
    const tipRowsOfOneArticle =
      RANKING_TIP_ROWS_PER_ARTICLE * Math.max(tipRow, passageRow)
    expect(tipRowsOfOneArticle).toBe(310_539)
    expect(RANKING_BYTE_RESERVE - tipRowsOfOneArticle).toBe(8_078_069)
    // Full-size user reads one request allows at most, with nothing else
    // read first. With rows of about 1 KB the window bounds it instead.
    expect(
      Math.floor(
        (CONVEX_BYTES_READ_LIMIT - RANKING_BYTE_RESERVE) /
          CONVEX_MAX_DOCUMENT_BYTES
      )
    ).toBe(8)
    expect(RANKING_WINDOW * RANKING_USERS_PER_ARTICLE).toBe(1_020)
    // Documents: the guard lets one more article start while the reserve
    // is left, and the whole window fits under the limit.
    expect(RANKING_DOCUMENT_RESERVE).toBeGreaterThanOrEqual(
      RANKING_DOCUMENTS_PER_ARTICLE
    )
    expect(RANKING_WINDOW * RANKING_DOCUMENTS_PER_ARTICLE).toBeLessThanOrEqual(
      CONVEX_DOCUMENTS_READ_LIMIT - RANKING_DOCUMENT_RESERVE
    )
  })
})
