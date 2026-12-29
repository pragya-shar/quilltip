/// <reference types="vite/client" />
/**
 * The desk's pages (`write.deskDrafts`, `write.deskPublished`) and the rows
 * they read (`convex/lib/write/deskRow.ts`): every draft and article pages
 * in, in order, whatever the count; each row stays equal to its article
 * through saves, publishing, unpublishing and deletion; another writer's
 * rows never appear; each published row carries its tips state; a page
 * reads only small rows; and the backfill run twice changes nothing.
 */
import { getFunctionName } from 'convex/server'
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { getDocumentSize } from 'convex/values'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import {
  DESK_PAGE_MAX,
  DESK_PUBLISHED_PAGE_MAX,
  rowsRemain,
} from '../../convex/write'
import { firstLineOf } from '../../convex/lib/write/document'
import { deskFieldsOf, syncDeskRow } from '../../convex/lib/write/deskRow'
import type { MutationCtx } from '../../convex/_generated/server'
import { CORE, seedAddress } from '../chain/fixtures'
import { publishDraft } from './publishDraft'

vi.mock('../../lib/arweave/client', () => ({
  parseWalletKey: () => ({}),
  uploadArticle: async () => {
    throw new Error('the uploader must not run in these tests')
  },
  getTransactionStatus: async () => ({ confirmed: false, confirmations: 0 }),
}))

const modules = import.meta.glob('../../convex/**/*.ts')
const TESTNET = 'Test SDF Network ; September 2015'
const EPOCH = 'testnet-test'
const WALLET = seedAddress(41)

const doc = (...paragraphs: string[]) => ({
  type: 'doc',
  content: paragraphs.map((text) => ({
    type: 'paragraph',
    content: text ? [{ type: 'text', text }] : [],
  })),
})

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 10, 28) })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

function chainOn() {
  for (const [k, val] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    CHAIN_V2_ENABLED: 'true',
    CHAIN_EPOCH: EPOCH,
    CORE_CONTRACT_ID: CORE,
  }))
    vi.stubEnv(k, val)
}

async function setup() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const user = (username: string) =>
      ctx.db.insert('users', {
        email: `${username}@example.test`,
        username,
        name: username,
        stellarAddress: WALLET,
        stellarAddressVerifiedAt: 1,
        stellarAddressVerifiedNetwork: TESTNET,
        createdAt: 1,
        updatedAt: 1,
      })
    return { writer: await user('ines'), other: await user('omar') }
  })
  const wrap = (userId: Id<'users'>) => {
    const client = testReader(t, userId)
    const mutate = client.mutation as (
      fn: unknown,
      args: unknown
    ) => Promise<unknown>
    return {
      ...client,
      mutation: ((fn: unknown, args: Record<string, unknown>) => {
        const name = getFunctionName(fn as never)
        return mutate(
          fn,
          name === 'write:saveDraft' || name === 'write:publish'
            ? { forAccount: userId, ...args }
            : args
        )
      }) as typeof client.mutation,
    }
  }
  return {
    t,
    ids,
    writer: wrap(ids.writer),
    other: wrap(ids.other),
  }
}
type World = Awaited<ReturnType<typeof setup>>
type Client = World['writer']

/** Drafts made through the Write save, each in its own millisecond. */
async function makeDrafts(client: Client, n: number, prefix = 'Draft') {
  const ids: Id<'articles'>[] = []
  for (let i = 0; i < n; i++) {
    vi.advanceTimersByTime(1)
    const { id } = await client.mutation(api.write.saveDraft, {
      title: `${prefix} ${i}`,
      content: doc(`Words of ${prefix.toLowerCase()} ${i}.`),
    })
    ids.push(id)
  }
  return ids
}

async function publish(client: Client, id: Id<'articles'>) {
  vi.advanceTimersByTime(1)
  const base = await getUpdatedAt(client, id)
  return client.mutation(api.write.publish, {
    shown: { cover: null, tags: [] },
    id,
    baseUpdatedAt: base,
  })
}

let tRef: World['t']
async function getUpdatedAt(_client: Client, id: Id<'articles'>) {
  return (await tRef.run((ctx) => ctx.db.get(id)))!.updatedAt
}

async function allPages<T>(
  read: (cursor: string | null) => Promise<{
    page: T[]
    isDone: boolean
    continueCursor: string
  }>
): Promise<{ items: T[]; pages: number }> {
  const items: T[] = []
  let cursor: string | null = null
  let pages = 0
  for (;;) {
    const result = await read(cursor)
    items.push(...result.page)
    pages++
    if (result.isDone) return { items, pages }
    cursor = result.continueCursor
  }
}

const draftPages = (client: Client, numItems = 20) =>
  allPages((cursor) =>
    client.query(api.write.deskDrafts, {
      paginationOpts: { numItems, cursor },
    })
  )
const publishedPages = (client: Client, numItems = 20) =>
  allPages((cursor) =>
    client.query(api.write.deskPublished, {
      paginationOpts: { numItems, cursor },
    })
  )

/** Every desk row equals the fields of its article, and no row is orphaned. */
async function expectRowsMatch(w: World) {
  const { articles, rows } = await w.t.run(async (ctx) => ({
    articles: await ctx.db.query('articles').collect(),
    rows: await ctx.db.query('deskRows').collect(),
  }))
  expect(rows).toHaveLength(articles.length)
  for (const article of articles) {
    const row = rows.find((r) => r.articleId === article._id)
    expect(row, article.title).toBeDefined()
    // Exactly the article's fields: none missing, none extra (an undefined
    // field, a published row's `updatedAt`, must be absent).
    const { _id, _creationTime, articleId, ...fields } = row!
    void _id
    void _creationTime
    expect(articleId).toBe(article._id)
    expect(fields).toEqual(JSON.parse(JSON.stringify(deskFieldsOf(article))))
  }
}

describe('drafts page fully and in order', () => {
  test.each([8, 21, 200])('%i drafts', async (n) => {
    const w = await setup()
    tRef = w.t
    const ids = await makeDrafts(w.writer, n)
    const { items, pages } = await draftPages(w.writer)
    expect(items.map((d) => d._id)).toEqual([...ids].reverse())
    // Pages of 20; Convex may end with one empty, finished page.
    expect(pages).toBeGreaterThanOrEqual(Math.ceil(n / 20))
    expect(pages).toBeLessThanOrEqual(Math.ceil(n / 20) + 1)
    expect(items[0]).toEqual({
      _id: ids[n - 1],
      title: `Draft ${n - 1}`,
      firstLine: `Words of draft ${n - 1}.`,
      words: 4,
      updatedAt: expect.any(Number),
    })
    await expectRowsMatch(w)
  })

  test.each([20, 40])(
    'a list of exactly %i ends on its last full page: no empty page after it',
    async (n) => {
      const w = await setup()
      tRef = w.t
      await makeDrafts(w.writer, n)
      const { items, pages } = await draftPages(w.writer)
      expect(items).toHaveLength(n)
      expect(pages).toBe(n / 20)
    }
  )

  test('published: exactly 20 ends on its one page', async () => {
    const w = await setup()
    tRef = w.t
    const ids = await makeDrafts(w.writer, 20, 'Exact')
    for (const id of ids) await publish(w.writer, id)
    const first = await w.writer.query(api.write.deskPublished, {
      paginationOpts: { numItems: 20, cursor: null },
    })
    expect(first.page).toHaveLength(20)
    expect(first.isDone).toBe(true)
  })

  test('equal update times across a page end: nothing lost, done at the end', async () => {
    const w = await setup()
    tRef = w.t
    // 25 drafts in one millisecond, written as an old deployment would.
    await w.t.run(async (ctx) => {
      for (let i = 0; i < 25; i++)
        await ctx.db.insert('articles', {
          title: `Same ${i}`,
          slug: `same-${i}`,
          content: doc(`Same time ${i}.`),
          authorId: w.ids.writer,
          authorUsername: 'ines',
          published: false,
          createdAt: 1,
          updatedAt: 500,
        })
    })
    await w.t.mutation(internal.write.backfillDeskRows, {})
    await w.t.finishAllScheduledFunctions(vi.runAllTimers)
    const { items } = await draftPages(w.writer)
    expect(new Set(items.map((d) => d._id)).size).toBe(25)
    const { items: tens, pages } = await draftPages(w.writer, 5)
    expect(tens).toHaveLength(25)
    expect(pages).toBe(5)
  })

  test('a page is clamped to its maximum and never empty while rows remain', async () => {
    const w = await setup()
    tRef = w.t
    await makeDrafts(w.writer, DESK_PAGE_MAX + 5)
    const first = await w.writer.query(api.write.deskDrafts, {
      paginationOpts: { numItems: 10_000, cursor: null },
    })
    expect(first.page).toHaveLength(DESK_PAGE_MAX)
    const zero = await w.writer.query(api.write.deskDrafts, {
      paginationOpts: { numItems: 0, cursor: null },
    })
    expect(zero.page).toHaveLength(1)
  })
})

describe('published articles page fully and in order, with tips', () => {
  test.each([8, 21])('%i published', async (n) => {
    const w = await setup()
    tRef = w.t
    const ids = await makeDrafts(w.writer, n, 'Article')
    for (const id of ids) await publish(w.writer, id)
    const { items } = await publishedPages(w.writer)
    expect(items.map((a) => a._id)).toEqual([...ids].reverse())
    expect(items[0]).toEqual({
      _id: ids[n - 1],
      title: `Article ${n - 1}`,
      slug: expect.any(String),
      authorUsername: 'ines',
      publishedAt: expect.any(Number),
      tips: { state: 'unavailable' },
    })
    expect((await draftPages(w.writer)).items).toEqual([])
    await expectRowsMatch(w)
  })

  test(`a page holds at most ${DESK_PUBLISHED_PAGE_MAX} rows`, async () => {
    const w = await setup()
    tRef = w.t
    const ids = await makeDrafts(w.writer, DESK_PUBLISHED_PAGE_MAX + 3)
    for (const id of ids) await publish(w.writer, id)
    const first = await w.writer.query(api.write.deskPublished, {
      paginationOpts: { numItems: 100, cursor: null },
    })
    expect(first.page).toHaveLength(DESK_PUBLISHED_PAGE_MAX)
    expect(first.isDone).toBe(false)
  })
})

describe('the tips state per row', () => {
  type RowStatus = Doc<'chainArticles'>['status']
  async function withRow(
    w: World,
    articleId: Id<'articles'>,
    status: RowStatus,
    opts: { author?: string; review?: boolean } = {}
  ) {
    await w.t.run(async (ctx) => {
      const lastSubmissionId =
        opts.review === undefined
          ? undefined
          : await ctx.db.insert('chainSubmissions', {
              network: 'TESTNET',
              chainEpoch: EPOCH,
              kind: 'register',
              userId: w.ids.writer,
              contractId: CORE,
              requestId: `r-${articleId}`,
              clientRefs: [],
              txHash: 'ab'.repeat(32),
              maxTime: 1,
              status: 'SUBMITTED',
              attempts: 1,
              needsReview: opts.review,
              related: [],
              createdAt: 1,
              updatedAt: 1,
            } as never)
      await ctx.db.insert('chainArticles', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        articleId,
        articleKey: 'ab'.repeat(32),
        authorAddress: opts.author ?? WALLET,
        contentHash: 'cd'.repeat(32),
        contentVersion: 1,
        splits: [],
        totals: {},
        status,
        txHash: 'ef'.repeat(32),
        ...(lastSubmissionId ? { lastSubmissionId } : {}),
        updatedAt: 1,
      })
    })
  }

  test('each state, with no address or hash in the answer', async () => {
    chainOn()
    const w = await setup()
    tRef = w.t
    const ids = await makeDrafts(w.writer, 6, 'Tips')
    for (const id of ids) await publish(w.writer, id)
    // ids[0]: nothing registered.
    await withRow(w, ids[1]!, 'PREPARED')
    await withRow(w, ids[2]!, 'SUBMITTED', { review: true })
    await withRow(w, ids[3]!, 'REGISTERED')
    await withRow(w, ids[4]!, 'REGISTERED', { author: seedAddress(42) })
    await withRow(w, ids[5]!, 'FAILED')
    const { items } = await publishedPages(w.writer)
    const tips = new Map(items.map((a) => [a._id, a.tips]))
    expect(tips.get(ids[0]!)).toEqual({ state: 'not_registered' })
    expect(tips.get(ids[1]!)).toEqual({ state: 'pending' })
    expect(tips.get(ids[2]!)).toEqual({ state: 'held_for_review' })
    expect(tips.get(ids[3]!)).toEqual({
      state: 'registered',
      payoutOutdated: false,
    })
    expect(tips.get(ids[4]!)).toEqual({
      state: 'registered',
      payoutOutdated: true,
    })
    expect(tips.get(ids[5]!)).toEqual({ state: 'not_registered' })
    const text = JSON.stringify(items)
    for (const secret of [WALLET, seedAddress(42), 'ab'.repeat(32), 'ef'])
      expect(text).not.toContain(secret)
  })

  test('the same answer as publishing.registrationState', async () => {
    chainOn()
    const w = await setup()
    tRef = w.t
    const [id] = await makeDrafts(w.writer, 1, 'Same')
    await publish(w.writer, id!)
    await withRow(w, id!, 'REGISTERED')
    const single = await w.writer.query(api.publishing.registrationState, {
      articleId: id!,
    })
    const { items } = await publishedPages(w.writer)
    expect(single).toMatchObject(items[0]!.tips)
  })

  test('a deployment without tips: unavailable on every row', async () => {
    const w = await setup()
    tRef = w.t
    const ids = await makeDrafts(w.writer, 2, 'Off')
    for (const id of ids) await publish(w.writer, id)
    const { items } = await publishedPages(w.writer)
    expect(items.map((a) => a.tips)).toEqual([
      { state: 'unavailable' },
      { state: 'unavailable' },
    ])
  })
})

describe('the rows stay equal to their articles', () => {
  test('a save, a title change, a publish, an unpublish and a delete', async () => {
    const w = await setup()
    tRef = w.t
    const [a, b] = await makeDrafts(w.writer, 2)
    vi.advanceTimersByTime(1)
    await w.writer.mutation(api.write.saveDraft, {
      id: a!,
      baseUpdatedAt: await getUpdatedAt(w.writer, a!),
      title: 'A new title',
      content: doc('', 'A new first line, after an empty one.'),
    })
    await expectRowsMatch(w)
    const drafts = (await draftPages(w.writer)).items
    expect(drafts[0]).toMatchObject({
      _id: a,
      title: 'A new title',
      firstLine: 'A new first line, after an empty one.',
      words: 8,
    })
    await publish(w.writer, a!)
    await expectRowsMatch(w)
    // The legacy editor's update and the operator's unpublish path.
    await w.writer.mutation(api.articles.updateArticle, {
      id: b!,
      title: 'Changed in the old editor',
    })
    await expectRowsMatch(w)
    await w.t.mutation(internal.articles.setAllArticlesToDraft, {})
    await expectRowsMatch(w)
    expect((await publishedPages(w.writer)).items).toEqual([])
    await w.writer.mutation(api.articles.deleteArticle, { id: b! })
    await expectRowsMatch(w)
    expect((await draftPages(w.writer)).items.map((d) => d._id)).toEqual([a])
  })

  test('a title over the limit is cut in the row only, never inside a character', async () => {
    const w = await setup()
    const row = (title: string) =>
      w.t.run(async (ctx) => {
        const id = await ctx.db.insert('articles', {
          title,
          slug: 'long',
          content: doc('Words.'),
          authorId: w.ids.writer,
          authorUsername: 'ines',
          published: true,
          publishedAt: 1,
          createdAt: 1,
          updatedAt: 1,
        })
        await syncDeskRow(ctx as unknown as MutationCtx, id)
        const desk = await ctx.db
          .query('deskRows')
          .withIndex('by_article', (q) => q.eq('articleId', id))
          .unique()
        return { desk: desk!.title, article: (await ctx.db.get(id))!.title }
      })
    const long = 'T'.repeat(352 * 1024)
    expect(await row(long)).toEqual({ desk: 'T'.repeat(200), article: long })
    // At the limit a title is kept whole.
    expect((await row('t'.repeat(200))).desk).toBe('t'.repeat(200))
    // An emoji across the cut is left out whole; one before it stays.
    expect((await row('a'.repeat(199) + '🚲🚲')).desk).toBe('a'.repeat(199))
    expect((await row('a'.repeat(198) + '🚲🚲')).desk).toBe(
      'a'.repeat(198) + '🚲'
    )
    // The desk lists the cut title.
    const page = await w.writer.query(api.write.deskPublished, {
      paginationOpts: { numItems: 5, cursor: null },
    })
    expect(page.page.map((p) => p.title.length)).toEqual([200, 199, 200, 200])
  })

  test('a published row carries no updatedAt; a draft row always does', async () => {
    const w = await setup()
    tRef = w.t
    const [a, b] = await makeDrafts(w.writer, 2)
    await publish(w.writer, a!)
    // A writer that moves updatedAt without syncing the row.
    await w.t.run((ctx) =>
      ctx.db.patch(a!, { totalTipsUsd: 1, updatedAt: Date.now() + 5 })
    )
    const rows = await w.t.run((ctx) => ctx.db.query('deskRows').collect())
    const published = rows.find((r) => r.articleId === a)!
    const draft = rows.find((r) => r.articleId === b)!
    expect('updatedAt' in published).toBe(false)
    expect(draft.updatedAt).toEqual(expect.any(Number))
    await expectRowsMatch(w)
  })

  test("another writer's rows never appear, and signed out is an empty page", async () => {
    const w = await setup()
    tRef = w.t
    await makeDrafts(w.writer, 3)
    const theirs = await makeDrafts(w.other, 2, 'Theirs')
    await publish(w.other, theirs[0]!)
    expect((await draftPages(w.writer)).items).toHaveLength(3)
    expect((await publishedPages(w.writer)).items).toEqual([])
    expect((await draftPages(w.other)).items.map((d) => d._id)).toEqual([
      theirs[1],
    ])
    const signedOut = await w.t.query(api.write.deskDrafts, {
      paginationOpts: { numItems: 20, cursor: null },
    })
    expect(signedOut).toEqual({ page: [], isDone: true, continueCursor: '' })
    expect(
      await w.t.query(api.write.deskPublished, {
        paginationOpts: { numItems: 20, cursor: null },
      })
    ).toEqual({ page: [], isDone: true, continueCursor: '' })
  })
})

describe('the read bound', () => {
  test('a full page of the largest drafts reads only small rows', async () => {
    const w = await setup()
    tRef = w.t
    const big = doc('x'.repeat(1_040_000))
    await w.t.run(async (ctx) => {
      for (let i = 0; i < 12; i++)
        await ctx.db.insert('articles', {
          title: `Big ${i}`,
          slug: `big-${i}`,
          content: big,
          authorId: w.ids.writer,
          authorUsername: 'ines',
          published: false,
          createdAt: 1,
          updatedAt: 10 + i,
        })
    })
    await w.t.mutation(internal.write.backfillDeskRows, {})
    await w.t.finishAllScheduledFunctions(vi.runAllTimers)
    const page = await w.writer.query(api.write.deskDrafts, {
      paginationOpts: { numItems: DESK_PAGE_MAX, cursor: null },
    })
    expect(page.page).toHaveLength(12)
    const rows = await w.t.run((ctx) => ctx.db.query('deskRows').collect())
    const bytes = rows.reduce(
      (sum, r) => sum + new TextEncoder().encode(JSON.stringify(r)).length,
      0
    )
    // What one page reads: under 1 KB a row, so a full page stays far
    // inside the 16 MiB a query may read.
    expect(bytes / rows.length).toBeLessThan(1024)
    expect(DESK_PAGE_MAX * 1024).toBeLessThan(16 * 1024 * 1024)
  })
})

describe('the backfill', () => {
  test('rows for articles written before the rows existed; twice changes nothing', async () => {
    const w = await setup()
    tRef = w.t
    await w.t.run(async (ctx) => {
      for (let i = 0; i < 19; i++)
        await ctx.db.insert('articles', {
          title: `Old ${i}`,
          slug: `old-${i}`,
          content: doc(`An older piece, number ${i}.`),
          authorId: i % 3 === 0 ? w.ids.other : w.ids.writer,
          authorUsername: i % 3 === 0 ? 'omar' : 'ines',
          published: i % 2 === 0,
          publishedAt: i % 2 === 0 ? 100 + i : undefined,
          createdAt: 1,
          updatedAt: 200 + i,
        })
      // A row whose article is gone: the second phase removes it.
      const gone = await ctx.db.insert('articles', {
        title: 'Gone',
        slug: 'gone',
        content: doc('Gone.'),
        authorId: w.ids.writer,
        authorUsername: 'ines',
        published: false,
        createdAt: 1,
        updatedAt: 1,
      })
      await ctx.db.insert('deskRows', {
        articleId: gone,
        authorId: w.ids.writer,
        published: false,
        title: 'Gone',
        firstLine: 'Gone.',
        words: 1,
        updatedAt: 1,
        publishedAt: null,
        slug: 'gone',
      })
      await ctx.db.delete(gone)
    })
    const first = await w.t.mutation(internal.write.backfillDeskRows, {})
    expect(first.done).toBe(false)
    await w.t.finishAllScheduledFunctions(vi.runAllTimers)
    await expectRowsMatch(w)
    const state = await w.t.run((ctx) =>
      ctx.db.query('deskRowBackfills').unique()
    )
    expect(state).toMatchObject({ changed: 20, finishedAt: expect.any(Number) })
    const before = await w.t.run((ctx) => ctx.db.query('deskRows').collect())
    await w.t.mutation(internal.write.backfillDeskRows, { restart: true })
    await w.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await w.t.run((ctx) => ctx.db.query('deskRows').collect())).toEqual(
      before
    )
    expect(
      await w.t.run((ctx) => ctx.db.query('deskRowBackfills').unique())
    ).toMatchObject({ changed: 0 })
    const drafts = (await draftPages(w.writer)).items
    expect(drafts.map((d) => d.title)).toEqual(
      [17, 13, 11, 7, 5, 1].map((i) => `Old ${i}`)
    )
  })

  test('every call answers when its run started: new, going on, finished, restarted', async () => {
    const w = await setup()
    tRef = w.t
    await makeDrafts(w.writer, 3)
    const call = (restart?: boolean) =>
      w.t.mutation(internal.write.backfillDeskRows, restart ? { restart } : {})
    const stored = async () =>
      (await w.t.run((ctx) => ctx.db.query('deskRowBackfills').unique()))!
        .startedAt
    const first = await call()
    expect(first.done).toBe(false)
    expect(first.startedAt).toBe(await stored())
    // A later step of the same run, called as the scheduler calls it.
    vi.setSystemTime(Date.now() + 1_000)
    expect(await call()).toMatchObject({
      rows: 2,
      done: false,
      startedAt: first.startedAt,
    })
    expect(await stored()).toBe(first.startedAt)
    await w.t.finishAllScheduledFunctions(vi.runAllTimers)
    // Finished: the stored run's start, not the time of the call.
    vi.setSystemTime(Date.now() + 1_000)
    expect(await call()).toMatchObject({
      done: true,
      startedAt: first.startedAt,
    })
    expect(await stored()).toBe(first.startedAt)
    // Restarted: a later start, held through the new run's steps.
    const again = await call(true)
    expect(again.done).toBe(false)
    expect(again.startedAt).toBeGreaterThan(first.startedAt)
    expect(again.startedAt).toBe(await stored())
    vi.setSystemTime(Date.now() + 1_000)
    expect((await call()).startedAt).toBe(again.startedAt)
    // Restarted before it finished: a later start again.
    const third = await call(true)
    expect(third.startedAt).toBeGreaterThan(again.startedAt)
    expect(third.startedAt).toBe(await stored())
  })
})

const wellFormed = (s: string) =>
  !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(
    s
  )

describe('the first line is a safe string', () => {
  test('no space before the cut: cut on a character, never half an emoji', () => {
    const line = firstLineOf(doc('a' + '😀'.repeat(150)))
    expect(line.length).toBeLessThanOrEqual(200)
    expect(wellFormed(line)).toBe(true)
    expect(line.startsWith('a😀')).toBe(true)
  })

  test('control and direction characters are dropped', () => {
    const line = firstLineOf(
      doc('a\u0000b\u0007c\u001b[31mred ‮hidden‬ ⁦x⁩ ‏end')
    )
    expect(line).toBe('abc[31mred hidden x end')
    expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/)
  })

  test('a draft of that shape saves, and its row holds the safe line', async () => {
    const w = await setup()
    tRef = w.t
    const { id } = await w.writer.mutation(api.write.saveDraft, {
      title: 'Emoji',
      content: doc('a' + '😀'.repeat(150)),
    })
    const row = await w.t.run((ctx) =>
      ctx.db
        .query('deskRows')
        .withIndex('by_article', (q) => q.eq('articleId', id))
        .unique()
    )
    expect(wellFormed(row!.firstLine)).toBe(true)
  })
})

describe('every article writer keeps the rows equal', () => {
  test('articles.createArticle, write.publish and articles.saveDraft (create and update)', async () => {
    const w = await setup()
    tRef = w.t
    const created = await w.writer.mutation(api.articles.createArticle, {
      title: 'Made in the old editor',
      content: doc('Old editor words.'),
    })
    await expectRowsMatch(w)
    vi.advanceTimersByTime(1)
    await publishDraft(w.writer, created)
    await expectRowsMatch(w)
    const draft = await w.writer.mutation(api.articles.saveDraft, {
      title: 'Old draft',
      content: doc('First words.'),
    })
    await expectRowsMatch(w)
    vi.advanceTimersByTime(1)
    await w.writer.mutation(api.articles.saveDraft, {
      id: draft,
      title: 'Old draft, again',
      content: doc('Second words.'),
    })
    await expectRowsMatch(w)
    const drafts = (await draftPages(w.writer)).items
    expect(drafts).toEqual([
      expect.objectContaining({
        title: 'Old draft, again',
        firstLine: 'Second words.',
      }),
    ])
  })

  test('the operator unpublish paths', async () => {
    const w = await setup()
    tRef = w.t
    const [a, b] = await makeDrafts(w.writer, 2)
    await publish(w.writer, a!)
    await publish(w.writer, b!)
    // A placeholder title, set as an old path could have left it.
    await w.t.run((ctx) => ctx.db.patch(a!, { title: 'Untitled' }))
    await w.t.mutation(
      internal.articles.unpublishArticlesWithPlaceholderTitles,
      {}
    )
    const rowOf = async (id: Id<'articles'>) =>
      w.t.run((ctx) =>
        ctx.db
          .query('deskRows')
          .withIndex('by_article', (q) => q.eq('articleId', id))
          .unique()
      )
    expect(await rowOf(a!)).toMatchObject({
      published: false,
      title: 'Untitled',
    })
    const article = (await w.t.run((ctx) => ctx.db.get(b!)))!
    await w.t.mutation(internal.articles.hideReviewedArticles, {
      articles: [
        {
          id: b!,
          expectedTitle: article.title,
          expectedUpdatedAt: article.updatedAt,
        },
      ],
      dryRun: false,
    })
    expect(await rowOf(b!)).toMatchObject({ published: false })
    await expectRowsMatch(w)
  })

  test('the cover upload', async () => {
    const w = await setup()
    tRef = w.t
    const [a] = await makeDrafts(w.writer, 1)
    const storageId = await w.t.run(async (ctx) => {
      const id = await ctx.storage.store(
        new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' })
      )
      await ctx.db.insert('uploadOwners', {
        storageId: id,
        userId: w.ids.writer,
        fileType: 'image/jpeg',
      })
      return id
    })
    vi.advanceTimersByTime(5)
    await w.writer.mutation(api.uploads.updateArticleCoverImage, {
      articleId: a!,
      storageId,
      fileName: 'cover.jpg',
    })
    await expectRowsMatch(w)
    const after = (await w.t.run((ctx) => ctx.db.get(a!)))!
    expect((await draftPages(w.writer)).items[0]!.updatedAt).toBe(
      after.updatedAt
    )
  })
})

describe('the published list', () => {
  test('orders by publish time, not by creation, and shows the slug', async () => {
    const w = await setup()
    tRef = w.t
    const ids = await makeDrafts(w.writer, 3, 'Order')
    for (const id of [...ids].reverse()) await publish(w.writer, id)
    const { items } = await publishedPages(w.writer)
    expect(items.map((a) => a._id)).toEqual(ids)
    const slugs = await w.t.run(async (ctx) =>
      Promise.all(ids.map(async (id) => (await ctx.db.get(id))!.slug))
    )
    expect(items.map((a) => a.slug)).toEqual(slugs)
    for (const slug of slugs) expect(slug.length).toBeGreaterThan(0)
  })
})

describe('what one call reads', () => {
  test('a drafts page reads summary rows only, never an article document', async () => {
    const t = convexTest({
      schema,
      modules,
      // A page of 12 rows must fit in 64 KiB: one article document would not.
      transactionLimits: { bytesRead: 64 * 1024 },
    })
    tRef = t
    const writer = await t.run((ctx) =>
      ctx.db.insert('users', {
        email: 'big@example.test',
        username: 'big',
        createdAt: 1,
        updatedAt: 1,
      })
    )
    const big = doc('x'.repeat(200_000))
    for (let i = 0; i < 12; i++)
      await t.run(async (ctx) => {
        const id = await ctx.db.insert('articles', {
          title: `Big ${i}`,
          slug: `big-${i}`,
          content: big,
          authorId: writer,
          authorUsername: 'big',
          published: false,
          createdAt: 1,
          updatedAt: 10 + i,
        })
        await ctx.db.insert('deskRows', {
          articleId: id,
          authorId: writer,
          published: false,
          title: `Big ${i}`,
          firstLine: 'x',
          words: 1,
          updatedAt: 10 + i,
          publishedAt: null,
          slug: `big-${i}`,
        })
      })
    const client = testReader(t, writer)
    const page = await client.query(api.write.deskDrafts, {
      paginationOpts: { numItems: DESK_PAGE_MAX, cursor: null },
    })
    expect(page.page).toHaveLength(12)
    expect(page.isDone).toBe(true)
  })

  test('a caller range (endCursor) is cut one row past the page size', async () => {
    const w = await setup()
    tRef = w.t
    await makeDrafts(w.writer, 60)
    const firstTwo = await w.writer.query(api.write.deskDrafts, {
      paginationOpts: { numItems: 50, cursor: null },
    })
    const deep = await w.writer.query(api.write.deskDrafts, {
      paginationOpts: {
        numItems: 1,
        cursor: null,
        endCursor: firstTwo.continueCursor,
      },
    })
    expect(deep.page.length).toBeLessThanOrEqual(2)
    expect((deep as { pageStatus?: string }).pageStatus).toBe('SplitRequired')
  })

  test('the backfill reads each article once and one a step, in both phases', async () => {
    // Under 1.5 MiB a step: one document near 1 MiB read once fits; read
    // twice, or two at a time, it does not.
    const t = convexTest({
      schema,
      modules,
      transactionLimits: { bytesRead: 1.5 * 1024 * 1024 },
    })
    const writer = await t.run((ctx) =>
      ctx.db.insert('users', {
        email: 'bf@example.test',
        username: 'bf',
        createdAt: 1,
        updatedAt: 1,
      })
    )
    const big = doc('y'.repeat(1_000_000))
    for (let i = 0; i < 20; i++)
      await t.run((ctx) =>
        ctx.db.insert('articles', {
          title: `Large ${i}`,
          slug: `large-${i}`,
          content: big,
          authorId: writer,
          authorUsername: 'bf',
          published: false,
          createdAt: 1,
          updatedAt: 100 + i,
        })
      )
    await t.mutation(internal.write.backfillDeskRows, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const state = await t.run((ctx) =>
      ctx.db.query('deskRowBackfills').unique()
    )
    expect(state).toMatchObject({ finishedAt: expect.any(Number), changed: 20 })
    expect(state!.rows).toBe(40)
    expect(
      (await t.run((ctx) => ctx.db.query('deskRows').collect())).length
    ).toBe(20)
  })
})

describe('a backfill step on the largest stored rows', () => {
  const MiB = 1024 * 1024

  /**
   * Eight articles of exactly 1 MiB, the most a document may hold, each with
   * a desk row from before titles were cut: it holds the whole title, so it
   * is as large. The second phase meets such rows when it goes on from a
   * walk that began before the cut, or when a row's article is gone.
   */
  async function largest(shape: 'articles' | 'rows' | 'orphan rows') {
    const t = convexTest({
      schema,
      modules,
      transactionLimits: {
        bytesRead: 16 * MiB,
        bytesWritten: 8 * MiB,
        databaseQueries: 4096,
      },
    })
    const authorId = await t.run((ctx) =>
      ctx.db.insert('users', {
        email: 'cap@example.test',
        username: 'cap',
        createdAt: 1,
        updatedAt: 1,
      })
    )
    for (let i = 0; i < 8; i++)
      await t.run(async (ctx) => {
        const id = await ctx.db.insert('articles', {
          title: '',
          slug: `cap-${i}`,
          content: doc(),
          authorId,
          authorUsername: 'cap',
          published: true,
          publishedAt: 1,
          createdAt: 1,
          updatedAt: 1,
        })
        const bare = getDocumentSize((await ctx.db.get(id))!)
        const title = 'T'.repeat(MiB - bare)
        await ctx.db.patch(id, { title })
        const article = (await ctx.db.get(id))!
        expect(getDocumentSize(article)).toBe(MiB)
        const { updatedAt: _draftsOnly, ...fields } = deskFieldsOf(article)
        const row = await ctx.db.insert('deskRows', {
          articleId: id,
          ...fields,
          title,
        })
        expect(getDocumentSize((await ctx.db.get(row))!)).toBeGreaterThan(
          MiB - 1024
        )
        if (shape === 'orphan rows') await ctx.db.delete(id)
      })
    if (shape !== 'articles')
      await t.run((ctx) =>
        ctx.db.insert('deskRowBackfills', {
          key: 'desk',
          phase: 'rows',
          cursor: null,
          rows: 0,
          changed: 0,
          startedAt: 1,
          updatedAt: 1,
        })
      )
    return t
  }

  test.each([
    ['articles', 3, 8],
    ['rows', 4, 8],
    ['orphan rows', 3, 0],
  ] as const)(
    '%s: reads %i MiB, at least two times under the limit, and the walk ends',
    async (shape, mib, left) => {
      const t = await largest(shape)
      const { step, used } = await t.mutation(async (ctx) => ({
        step: await ctx.runMutation(internal.write.backfillDeskRows, {}),
        used: await ctx.meta.getTransactionMetrics(),
      }))
      expect(step).toMatchObject({ rows: 1, changed: 1, done: false })
      // The documents, and under 1 KiB for the walk's own position.
      expect(used.bytesRead.used).toBeGreaterThan(mib * MiB - 1024)
      expect(used.bytesRead.used).toBeLessThan(mib * MiB + 1024)
      expect(used.bytesRead.used * 2).toBeLessThanOrEqual(16 * MiB)
      expect(used.bytesWritten.used * 2).toBeLessThanOrEqual(8 * MiB)
      expect(used.databaseQueries.used * 2).toBeLessThanOrEqual(4096)
      // Every later step keeps inside the limits too.
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      const end = await t.run(async (ctx) => ({
        state: await ctx.db.query('deskRowBackfills').unique(),
        titles: (await ctx.db.query('deskRows').collect()).map(
          (row) => row.title.length
        ),
      }))
      expect(end.state).toMatchObject({
        finishedAt: expect.any(Number),
        changed: 8,
      })
      expect(end.titles).toEqual(Array(left).fill(200))
    }
  )
})

describe('the look-ahead that ends a list on its last full page', () => {
  type Row = Doc<'deskRows'>
  const row = (updatedAt: number, created: number) =>
    ({ updatedAt, _creationTime: created }) as unknown as Row
  const page = [row(30, 3), row(20, 2), row(10, 1)]

  test('a full page the backend calls not done, with nothing after it: done', async () => {
    expect(
      await rowsRemain(page, 3, false, 'updatedAt', async () => [page[2]!])
    ).toBe(false)
  })

  test('a row after the last one: not done', async () => {
    expect(
      await rowsRemain(page, 3, false, 'updatedAt', async () => [
        page[2]!,
        row(5, 0),
      ])
    ).toBe(true)
    // Equal time, created before the last row: after it in this order.
    expect(
      await rowsRemain(page, 3, false, 'updatedAt', async () => [
        page[2]!,
        row(10, 0),
      ])
    ).toBe(true)
  })

  test('a long run of equal keys that fills the look-ahead: not done', async () => {
    const before = Array.from({ length: 64 }, (_, i) => row(10, 100 + i))
    expect(
      await rowsRemain(page, 3, false, 'updatedAt', async () => before)
    ).toBe(true)
    expect(
      await rowsRemain(page, 3, false, 'updatedAt', async () => before.slice(1))
    ).toBe(false)
  })

  test('a short page or a done page needs no look-ahead', async () => {
    const peek = vi.fn(async () => [])
    expect(await rowsRemain(page, 5, true, 'updatedAt', peek)).toBe(false)
    expect(await rowsRemain(page, 5, false, 'updatedAt', peek)).toBe(true)
    expect(peek).not.toHaveBeenCalled()
  })
})

describe('writes that are not edits leave a draft as the writer left it', () => {
  async function draftWithRow(w: World) {
    const [a] = await makeDrafts(w.writer, 1, 'Quiet')
    const before = (await w.t.run((ctx) => ctx.db.get(a!)))!
    vi.advanceTimersByTime(10)
    return { id: a!, updatedAt: before.updatedAt }
  }
  const updatedAtOf = async (w: World, id: Id<'articles'>) =>
    (await w.t.run((ctx) => ctx.db.get(id)))!.updatedAt

  test.each([
    [
      'recordArweaveUpload',
      (id: Id<'articles'>) => ({
        articleId: id,
        txId: 't'.repeat(43),
        url: 'https://arweave.net/x',
      }),
    ],
    [
      'recordArweaveFailure',
      (id: Id<'articles'>) => ({ articleId: id, error: 'upload failed' }),
    ],
    [
      'updateVerifyAttempts',
      (id: Id<'articles'>) => ({ articleId: id, attempts: 2 }),
    ],
    [
      'updateArweaveStatus',
      (id: Id<'articles'>) => ({ articleId: id, status: 'verified' }),
    ],
  ] as const)(
    'the permanent copy’s %s: a draft keeps its time, a published article moves',
    async (name, argsFor) => {
      const w = await setup()
      tRef = w.t
      const { id, updatedAt } = await draftWithRow(w)
      const mutate = w.t.mutation as unknown as (
        fn: unknown,
        args: unknown
      ) => Promise<unknown>
      const run = () => mutate(internal.arweaveHelpers[name], argsFor(id))
      await run()
      expect(await updatedAtOf(w, id)).toBe(updatedAt)
      await expectRowsMatch(w)
      await publish(w.writer, id)
      const published = await updatedAtOf(w, id)
      vi.advanceTimersByTime(10)
      await run()
      expect(await updatedAtOf(w, id)).toBeGreaterThan(published)
      await expectRowsMatch(w)
    }
  )
})
