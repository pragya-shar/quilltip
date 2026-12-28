/// <reference types="vite/client" />
// Test accounts and their articles are in no public list, and a list that
// loses rows to that rule still fills up. Their pages open from a link.
import { convexTest } from 'convex-test'
import { expect, test, vi } from 'vitest'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import { syncReadingRoomArticle } from '../../convex/lib/readingRoomIndex'
import { syncDeskRow } from '../../convex/lib/write/deskRow'
import schema from '../../convex/schema'
import { testReader } from '../chain/fixtures/liveCaller'
import { api, internal } from '../../convex/_generated/api'
import { SEARCH_LIMIT, WRITER_SCAN } from '../../convex/search'
import {
  CANDIDATE_PAGE,
  CANDIDATE_PAGES,
  MORE_LIMIT,
} from '../../convex/lib/todayOpening'

const modules = import.meta.glob('../../convex/**/*.ts')
const newTest = () => convexTest(schema, modules)
type Backend = ReturnType<typeof newTest>

const DAY = 24 * 60 * 60 * 1000
const NOW = 1000 * DAY + 7 * 60 * 60 * 1000

const body = (slug: string) => ({
  type: 'doc',
  content: Array.from({ length: 12 }, (_, i) => ({
    type: 'paragraph',
    content: [
      {
        type: 'text',
        text: `The lamp in ${slug} part ${i + 1} burned all night. The ledger sat in the drawer under the bread. Nobody came to read it by morning.`,
      },
    ],
  })),
})

const writer = (
  ctx: MutationCtx,
  username: string,
  over: Partial<Doc<'users'>> = {}
) =>
  ctx.db.insert('users', {
    email: `${username}@example.test`,
    username,
    usernameLower: username.toLowerCase(),
    name: `Name ${username}`,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  })

const article = (
  ctx: MutationCtx,
  authorId: Id<'users'>,
  authorUsername: string,
  slug: string,
  publishedAt: number,
  over: Partial<Doc<'articles'>> = {}
) =>
  ctx.db.insert('articles', {
    slug,
    title: `Title ${slug}`,
    content: body(slug),
    excerpt: 'About the lamp.',
    searchContent: `Title ${slug} lamp`,
    published: true,
    publishedAt,
    authorId,
    authorUsername,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  })

/**
 * `tests` articles of one test account, all newer than everybody's, over
 * `real` writers with one article each.
 */
async function shelves(t: Backend, { tests = 1, real = 3 } = {}) {
  return t.run(async (ctx) => {
    const tester = await writer(ctx, 'kettle', { isTestAccount: true })
    const testIds: Id<'articles'>[] = []
    for (let i = 0; i < tests; i++)
      testIds.push(
        await article(ctx, tester, 'kettle', `test-${i}`, NOW - DAY - i)
      )
    const realIds: Id<'articles'>[] = []
    for (let i = 0; i < real; i++) {
      const id = await writer(ctx, `writer${i}`)
      realIds.push(
        await article(ctx, id, `writer${i}`, `real-${i}`, NOW - 2 * DAY - i)
      )
    }
    return { tester, testIds, realIds }
  })
}

/** Builds the search index of the reading room over what is published. */
async function indexed(t: Backend) {
  vi.useFakeTimers()
  try {
    await t.mutation(internal.readingRoomIndex.backfill, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
  } finally {
    vi.useRealTimers()
  }
  const state = await t.run((ctx) =>
    ctx.db.query('readingRoomIndexState').first()
  )
  expect(state?.complete).toBe(true)
}

const slugOf = (href: string) => href.split('/').at(-1)

test.each([
  ['one article', 1],
  ['a full page of articles', CANDIDATE_PAGE],
  ['every page Today reads', CANDIDATE_PAGE * CANDIDATE_PAGES + 5],
])(
  'Today never shows a test account, and stays full over %s of one',
  async (_, tests) => {
    const t = newTest()
    const { tester } = await shelves(t, { tests, real: MORE_LIMIT + 3 })
    const reader = await t.run((ctx) => writer(ctx, 'reader'))
    for (const as of [t, testReader(t, reader), testReader(t, tester)]) {
      const today = await as.query(api.today.opening, { at: NOW })
      const shown = [today.opening!, ...today.more]
      expect(shown.map((row) => row.author.username)).not.toContain('kettle')
      expect(shown).toHaveLength(1 + MORE_LIMIT)
    }
  }
)

test('a catalogue of test accounts alone leaves Today empty', async () => {
  const t = newTest()
  await shelves(t, { real: 0 })
  const today = await t.query(api.today.opening, { at: NOW })
  expect(today.opening).toBeNull()
  expect(today.more).toEqual([])
})

const LIBRARY = {
  kind: 'library' as const,
  author: 'Kate Chopin',
  work: 'The Story of an Hour',
  book: 'Bayou Folk',
  year: 1894,
  shortened: false,
  sourceName: 'Wikisource',
  sourceUrl: 'https://en.wikisource.org/wiki/The_Story_of_an_Hour',
}

/**
 * What a reader may have opened: a test account's article, its draft, a sample
 * and a text of the Library under accounts of the same kind, and an article by
 * a real writer. Each has its small rows, as every article has.
 */
async function opened(t: Backend) {
  return t.run(async (ctx) => {
    const kettle = await writer(ctx, 'kettle', { isTestAccount: true })
    const quinn = await writer(ctx, 'quinn', { isTestAccount: true })
    const noor = await writer(ctx, 'noor')
    const ids = {
      test: await article(ctx, kettle, 'kettle', 'on-the-landing', NOW - DAY),
      draft: await article(ctx, kettle, 'kettle', 'draft', NOW - DAY, {
        published: false,
      }),
      sample: await article(ctx, quinn, 'quinn', 'twenty-grams', NOW - DAY),
      library: await article(ctx, quinn, 'quinn', 'an-hour', NOW - DAY),
      real: await article(ctx, noor, 'noor', 'the-river', NOW - DAY),
    }
    await ctx.db.insert('articleCredits', {
      ...LIBRARY,
      articleId: ids.library,
    })
    await ctx.db.insert('articleCredits', {
      kind: 'sample',
      articleId: ids.sample,
    })
    for (const id of Object.values(ids)) {
      await syncDeskRow(ctx as unknown as MutationCtx, id)
      await syncReadingRoomArticle(ctx, id, await ctx.db.get(id))
    }
    return { ...ids, accounts: { kettle, quinn, noor } }
  })
}

test('Today names the opened articles it leads nobody back to, and only those', async () => {
  const t = newTest()
  const { accounts, ...ids } = await opened(t)
  const ask = async (exclude: string[]) =>
    new Set((await t.query(api.today.opening, { at: NOW, exclude })).notOffered)
  expect(
    await ask([...Object.values(ids), 'not-an-id', 'k57other000000001'])
  ).toEqual(new Set([ids.test, ids.sample]))
  // Not one to leave out, or nothing opened: the answer is as it always was.
  for (const exclude of [[ids.real, ids.library], [], undefined])
    expect(
      await t.query(api.today.opening, { at: NOW, exclude })
    ).not.toHaveProperty('notOffered')
  // The mark decides, not the name: without it, the article is like any other.
  await t.run((ctx) =>
    ctx.db.patch(accounts.kettle, { isTestAccount: undefined })
  )
  expect(await ask(Object.values(ids))).toEqual(new Set([ids.sample]))
})

test('its link still opens a test account’s article', async () => {
  const t = newTest()
  await opened(t)
  expect(
    await t.query(api.articles.getArticleBySlug, {
      username: 'kettle',
      slug: 'on-the-landing',
    })
  ).toMatchObject({ slug: 'on-the-landing', unlisted: true })
})

test('“Latest from” passes over a test account the reader follows, not over a Library text', async () => {
  const t = newTest()
  const { accounts, ...ids } = await opened(t)
  const reader = await t.run((ctx) => writer(ctx, 'reader'))
  const latest = async (exclude?: string[]) =>
    (await testReader(t, reader).query(api.today.followedNew, { exclude }))
      ?.articleId ?? null
  const follow = (writerId: Id<'users'>, createdAt: number) =>
    t.run((ctx) =>
      ctx.db.insert('follows', { readerId: reader, writerId, createdAt })
    )
  await follow(accounts.kettle, 3)
  expect(await latest()).toBeNull()
  // Opened, and by the writer followed last: still not offered again.
  expect(await latest([ids.test])).toBeNull()
  await follow(accounts.noor, 1)
  expect(await latest()).toBe(ids.real)
  await follow(accounts.quinn, 2)
  expect(await latest([ids.real])).toBe(ids.library)
  await t.run((ctx) =>
    ctx.db.patch(accounts.kettle, { isTestAccount: undefined })
  )
  expect(await latest([ids.real, ids.library])).toBe(ids.test)
})

test.each([false, true])(
  'search finds no test account and no article of one, and stays full (index built: %s)',
  async (built) => {
    const t = newTest()
    await shelves(t, { tests: SEARCH_LIMIT + 5, real: SEARCH_LIMIT })
    if (built) await indexed(t)
    const found = await t.query(api.search.find, { q: 'lamp' })
    expect(found.articles).toHaveLength(SEARCH_LIMIT)
    expect(
      found.articles.filter((row) => row.writer.username === 'kettle')
    ).toEqual([])
    // By exact handle, by name, and with the @.
    for (const q of ['kettle', 'Name kettle', '@kettle'])
      expect((await t.query(api.search.find, { q })).writers).toEqual([])
    expect(
      (await t.query(api.search.find, { q: 'writer1' })).writers[0]
    ).toMatchObject({ username: 'writer1' })
  }
)

test.each([false, true])(
  'many test accounts with one name do not hide the writer who shares it (index built: %s)',
  async (built) => {
    const t = newTest()
    await t.run(async (ctx) => {
      for (let i = 0; i < WRITER_SCAN + 2; i++) {
        const name = `marlow${String(i).padStart(2, '0')}`
        const id = await writer(ctx, name, { isTestAccount: true })
        await article(ctx, id, name, `m-${i}`, NOW - DAY - i)
      }
      const id = await writer(ctx, 'marlowe')
      await article(ctx, id, 'marlowe', 'the-river', NOW - 2 * DAY)
    })
    if (built) await indexed(t)
    const found = await t.query(api.search.find, { q: 'marlow' })
    expect(found.writers.map((row) => row.username)).toEqual(['marlowe'])
  }
)

test('Read next passes over a full page of test articles, and is the same on a test article', async () => {
  const t = newTest()
  const { testIds, realIds } = await shelves(t, { tests: 60 })
  for (const articleId of [realIds[2]!, testIds[0]!]) {
    const next = await t.query(api.articles.getReadNextArticles, { articleId })
    expect(next.map((row) => row.slug)).toEqual(['real-0', 'real-1'])
  }
})

test('the lists of articles, topics and writers count no test article', async () => {
  const t = newTest()
  await t.run(async (ctx) => {
    const tester = await writer(ctx, 'kettle', { isTestAccount: true })
    const noor = await writer(ctx, 'noor')
    const publish = async (
      authorId: Id<'users'>,
      username: string,
      slug: string,
      tag: string
    ) => {
      const articleId = await article(ctx, authorId, username, slug, NOW, {
        tags: [tag],
      })
      await ctx.db.insert('articleTagLinks', {
        articleId,
        tag,
        authorId,
        publishedAt: NOW,
      })
    }
    for (let i = 0; i < 12; i++) {
      await publish(tester, 'kettle', `test-${i}`, 'tea')
      await publish(noor, 'noor', `real-${i}`, i < 3 ? 'tea' : 'rivers')
    }
  })
  expect(await t.query(api.articles.listBrowseTags, {})).toEqual([
    { tag: 'rivers', articleCount: 9 },
    { tag: 'tea', articleCount: 3 },
  ])
  expect(await t.query(api.articles.listBrowseAuthors, {})).toEqual([
    { username: 'noor', name: 'Name noor', articleCount: 12 },
  ])
  const all = await t.query(api.articles.listArticles, { page: 1, limit: 9 })
  expect(all.total).toBe(12)
  expect(all.articles).toHaveLength(9)
  for (const filter of [{}, { tag: 'tea' }, { search: 'lamp' }]) {
    const list = await t.query(api.articles.listArticles, {
      ...filter,
      limit: 50,
    })
    expect(new Set(list.articles.map((row) => row.author?.username))).toEqual(
      new Set(['noor'])
    )
  }
  expect((await t.query(api.articles.listArticles, { tag: 'tea' })).total).toBe(
    3
  )
})

test.each(['its text', 'its topic'])(
  "a word that only a test article's index has, in %s, does not end the search early",
  async (where) => {
    const t = newTest()
    await t.run(async (ctx) => {
      const tester = await writer(ctx, 'kettle', { isTestAccount: true })
      const articleId = await article(ctx, tester, 'kettle', 'test-0', NOW, {
        searchContent: where === 'its text' ? 'lamp' : 'other words',
      })
      if (where === 'its topic')
        await ctx.db.insert('articleTagLinks', {
          articleId,
          tag: 'lamp',
          authorId: tester,
          publishedAt: NOW,
        })
      // An older row, from before articles stored their search text.
      const noor = await writer(ctx, 'noor')
      await article(ctx, noor, 'noor', 'real-0', NOW, {
        searchContent: undefined,
      })
    })
    const list = await t.query(api.articles.listArticles, { search: 'lamp' })
    expect(list.articles.map((row) => row.slug)).toEqual(['real-0'])
  }
)

test.each([false, true])(
  'the search over writers and titles leaves test accounts out (index built: %s)',
  async (built) => {
    const t = newTest()
    const { testIds, realIds } = await shelves(t, { tests: 4 })
    if (built) {
      await indexed(t)
      const list = await t.query(api.articles.listArticles, {
        search: 'Title',
        searchByWriterOrTitle: true,
        allowSearchScan: true,
      })
      expect(list.total).toBe(realIds.length)
    }
    // With words, and without: the picker counts every article it is given.
    for (const search of ['Title', undefined]) {
      const ids: Id<'articles'>[] = []
      let cursor: string | null = null
      for (;;) {
        const batch: {
          page: { articleId: Id<'articles'> }[]
          isDone: boolean
          continueCursor: string
        } = await t.query(api.articles.scanReadingRoomSearch, {
          search,
          paginationOpts: { cursor, numItems: 2 },
        })
        ids.push(...batch.page.map((row) => row.articleId))
        if (batch.isDone) break
        cursor = batch.continueCursor
      }
      expect(new Set(ids)).toEqual(new Set(realIds))
    }
    // Hydration takes a few ids at a time.
    for (const id of [...testIds, ...realIds]) {
      const listed = realIds.includes(id) ? 1 : 0
      const ids = [id]
      expect(
        await t.query(api.articles.loadReadingRoomSearchPage, { ids })
      ).toHaveLength(listed)
      expect(
        await t.query(api.articles.loadReadingRoomWriterOptions, { ids })
      ).toHaveLength(listed)
    }
  }
)

test('the sitemap holds no test article on any page, and its pages reach the end', async () => {
  const t = newTest()
  await shelves(t, { tests: 7 })
  const slugs: string[] = []
  let cursor: string | null = null
  let pages = 0
  for (;;) {
    const result: {
      page: { slug: string }[]
      isDone: boolean
      continueCursor: string
    } = await t.query(api.articles.listSitemapEntries, {
      paginationOpts: { numItems: 3, cursor },
    })
    slugs.push(...result.page.map((row) => row.slug))
    pages++
    if (result.isDone) break
    cursor = result.continueCursor
  }
  expect(pages).toBeGreaterThan(2)
  expect(slugs).toEqual(['real-0', 'real-1', 'real-2'])
})

test('a direct link still opens the article and the writer page, marked as unlisted', async () => {
  const t = newTest()
  await shelves(t)
  const [mine, page, theirs, theirPage] = await Promise.all([
    t.query(api.articles.getArticleBySlug, {
      username: 'kettle',
      slug: 'test-0',
    }),
    t.query(api.writerPage.page, { username: 'kettle' }),
    t.query(api.articles.getArticleBySlug, {
      username: 'writer0',
      slug: 'real-0',
    }),
    t.query(api.writerPage.page, { username: 'writer0' }),
  ])
  expect(mine).toMatchObject({ title: 'Title test-0', unlisted: true })
  expect(page!.writer.unlisted).toBe(true)
  expect(page!.articles.map((row) => slugOf(row.href))).toEqual(['test-0'])
  expect(theirs).not.toHaveProperty('unlisted')
  expect(theirPage!.writer).not.toHaveProperty('unlisted')
  expect(
    await t.query(api.publicRoutes.resolvePublicRoute, {
      username: 'kettle',
      slug: 'test-0',
    })
  ).toMatchObject({ kind: 'found' })
})

test("a writer's own list by handle, and a reader's bookmarks, keep a test account's articles", async () => {
  const t = newTest()
  const { testIds, realIds } = await shelves(t)
  expect(
    (await t.query(api.articles.listArticles, { author: 'kettle' })).articles
  ).toHaveLength(1)
  expect(
    (
      await t.query(api.articles.listArticles, {
        bookmarkIds: [testIds[0]!, realIds[0]!],
      })
    ).total
  ).toBe(2)
})
