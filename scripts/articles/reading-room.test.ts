/// <reference types="vite/client" />
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { syncReadingRoomWriter } from '../../convex/lib/readingRoomIndex'

import { api, internal } from '../../convex/_generated/api'
import { tablesRead } from '../chain/fixtures/tablesRead'
import { getArticleOpening } from '../../lib/articles/getArticleOpening'
import { buildArticlesBrowseHref } from '../../lib/articles/buildArticlesBrowseHref'
import { publishDraft } from './publishDraft'
import {
  articleCategory,
  articleCategoryLabel,
} from '../../lib/articles/browseDiscovery'

const modules = import.meta.glob('../../convex/**/*.ts')
const content = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'First sentence. Second sentence.' }],
    },
  ],
}

test.each([
  ['most_tipped', { sort: 'most_tipped' }],
  ['featured', { view: 'featured' }],
  ['trending', { view: 'trending' }],
])('the article listing refuses the retired %s mode', async (_mode, args) => {
  const t = convexTest(schema, modules)
  await expect(
    t.query(api.articles.listArticles, args as never)
  ).rejects.toThrow(/validator/i)
})

test('the four reads of the old Reading Room take the arguments of an open tab, answer an empty list and read nothing', async () => {
  const t = convexTest(schema, modules)
  const id = await t.run(async (ctx) => {
    const authorId = await ctx.db.insert('users', {
      username: 'date-writer',
      createdAt: 1,
      updatedAt: 1,
    })
    return ctx.db.insert('articles', {
      authorId,
      authorUsername: 'date-writer',
      slug: 'current',
      title: 'Date story',
      content,
      published: true,
      publishedAt: 1,
      createdAt: 1,
      updatedAt: 1,
    })
  })
  await t.mutation(internal.readingRoomIndex.backfill, {})
  const filters = {
    tag: 'tea',
    author: 'date-writer',
    category: 'stories' as const,
    bookmarkIds: ['an-id'],
    search: 'date',
  }
  const empty = { articles: [], total: 0, totalPages: 0, browseMeta: {} }
  const page = { page: [], isDone: true, continueCursor: '' }
  const tables = await tablesRead(async () => {
    expect(await t.query(api.articles.listArticles, {})).toEqual({
      ...empty,
      page: 1,
      limit: 10,
    })
    expect(
      await t.query(api.articles.listArticles, {
        ...filters,
        page: 3,
        limit: 6,
        view: 'latest',
        sort: 'title',
        searchByWriterOrTitle: true,
        allowSearchScan: true,
      })
    ).toEqual({ ...empty, page: 3, limit: 6 })
    for (const args of [{}, filters])
      for (const paginationOpts of [
        { cursor: null, numItems: 200 },
        { cursor: 'from-before', endCursor: 'later', numItems: 200 },
      ])
        expect(
          await t.query(api.articles.scanReadingRoomSearch, {
            ...args,
            paginationOpts,
          })
        ).toEqual(page)
    for (const args of [{}, { limit: 20 }])
      expect(await t.query(api.articles.listBrowseAuthors, args)).toEqual([])
    for (const ids of [[], [id], Array(200).fill(id)])
      expect(
        await t.query(api.articles.loadReadingRoomSearchPage, { ids })
      ).toEqual([])
  })
  expect(tables).toEqual([])
  // The controls: a read of the same article by ID, and one by page.
  const read = await tablesRead(() =>
    t.query(api.articles.getArticleById, { id })
  )
  expect(read).toEqual(expect.arrayContaining(['articles', 'users']))
  const paged = await tablesRead(() =>
    t.query(api.articles.listSitemapEntries, {
      paginationOpts: { cursor: null, numItems: 100 },
    })
  )
  expect(paged).toContain('articles')
})

test("the article and the writer page hold no writer's note, and a draft has no page and no row", async () => {
  const t = convexTest(schema, modules)
  const username = 'river-writer'
  const shown = await t.run(async (ctx) => {
    const authorId = await ctx.db.insert('users', {
      username,
      createdAt: 1,
      updatedAt: 1,
    })
    const insert = (slug: string, published: boolean) =>
      ctx.db.insert('articles', {
        slug,
        title: slug,
        content,
        published,
        ...(published ? { publishedAt: 1 } : {}),
        authorId,
        authorUsername: username,
        createdAt: 1,
        updatedAt: 1,
        writerNotes: 'Private',
      })
    await insert('draft', false)
    return insert('zebra', true)
  })
  const bySlug = (slug: string) =>
    t.query(api.articles.getArticleBySlug, { username, slug })
  const article = await bySlug('zebra')
  const writer = await t.query(api.writerPage.page, { username })
  expect(article?._id).toBe(shown)
  expect(await bySlug('draft')).toBeNull()
  expect(writer?.articles.map((row) => row.articleId)).toEqual([shown])
  expect(JSON.stringify([article, writer])).not.toContain('Private')
})

test('articles without a category tag are labelled as Stories', () => {
  expect(articleCategory(['ancient', 'architecture'])).toBe('stories')
  expect(articleCategory([])).toBe('stories')
  expect(articleCategory(undefined)).toBe('stories')
  expect(articleCategory(['history', ' Thoughts '])).toBe('thoughts')
  expect(articleCategoryLabel(['ancient'])).toBe('Stories')
  expect(articleCategoryLabel(['Anecdotes', 'travel'])).toBe('Anecdotes')
})

test('the article shows the subtitle stored at publication and keeps it when edits are rejected', async () => {
  const t = convexTest(schema, modules)
  const authorId = await t.run((ctx) =>
    ctx.db.insert('users', {
      username: 'river-writer',
      email: 'subtitle@example.test',
      name: 'Marin River',
      stellarAddress: 'G' + 'A'.repeat(55),
      // The writer proved control of this address on testnet.
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
      createdAt: 1,
      updatedAt: 1,
    })
  )
  const author = testReader(t, authorId)
  const article = { title: 'River Notes', content, tags: ['stories'] }
  const id = await author.mutation(api.articles.saveDraft, {
    ...article,
    excerpt: '  A field guide to quiet rivers. With notes from the bank.  ',
  })
  const { slug } = (await t.run((ctx) => ctx.db.get(id)))!
  const shown = () =>
    t.query(api.articles.getArticleBySlug, { username: 'river-writer', slug })
  expect(await shown()).toBeNull()

  expect((await publishDraft(author, id)).slug).toBe(slug)
  // Publishing stores the body's first line as the subtitle.
  const excerpt = 'First sentence. Second sentence.'
  expect(await shown()).toMatchObject({
    _id: id,
    excerpt,
    author: { username: 'river-writer', name: 'Marin River' },
  })

  await expect(
    author.mutation(api.articles.saveDraft, {
      ...article,
      id,
      excerpt: 'An updated guide for the next trip downriver.',
    })
  ).rejects.toThrow()
  expect(await shown()).toMatchObject({ _id: id, excerpt })
})

test('body openings stay compact and browse links preserve active filters across pages', () => {
  expect(getArticleOpening({ content, excerpt: 'Subtitle' })).toBe(
    'First sentence.'
  )
  expect(getArticleOpening({ excerpt: 'Subtitle. More.' })).toBe('Subtitle.')
  expect(getArticleOpening({ excerpt: 'long '.repeat(40) })).toMatch(/long…$/)
  const href = buildArticlesBrowseHref({
    sourceParams: new URLSearchParams(
      'bookmarked=1&sort=title&search=marin&count=6'
    ),
    page: 2,
  })
  expect(href).toBe('/articles?bookmarked=1&search=marin&sort=title&page=2')
  expect(
    buildArticlesBrowseHref({
      sourceParams: new URLSearchParams(
        'view=featured&sort=most_tipped&search=marin'
      ),
    })
  ).toBe('/articles?search=marin')
})

test('compact previews load when Intl.Segmenter is unavailable', async () => {
  vi.resetModules()
  const intl = Object.create(Intl, { Segmenter: { value: undefined } })
  vi.stubGlobal('Intl', intl)
  try {
    const { getArticleOpening } =
      await import('../../lib/articles/getArticleOpening')
    expect(getArticleOpening({ content })).toBe('First sentence.')
    expect(getArticleOpening({ excerpt: '最初の文。次の文。' })).toBe(
      '最初の文。'
    )
  } finally {
    vi.unstubAllGlobals()
    vi.resetModules()
  }
})

test('the index behind search is built in steps and follows public writes', async () => {
  const t = convexTest(schema, modules)
  const authorId = await t.run((ctx) =>
    ctx.db.insert('users', {
      username: 'lumen-writer',
      usernameLower: 'lumen-writer',
      email: 'lumen@example.test',
      name: 'Lumen Arch',
      stellarAddress: 'G' + 'A'.repeat(55),
      // The writer proved control of this address on testnet.
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
      createdAt: 1,
      updatedAt: 1,
    })
  )
  const author = testReader(t, authorId)
  const LARGE = 540
  await t.run(async (ctx) => {
    for (let i = 0; i < LARGE; i++)
      await ctx.db.insert('articles', {
        slug: `field-${i}`,
        title: `Field ${i}`,
        content,
        authorId,
        authorName: 'Previous Pen Name',
        authorUsername: 'lumen-writer',
        published: true,
        publishedAt: i + 1,
        createdAt: 1,
        updatedAt: 1,
      })
  })
  const index = () =>
    t.run(async (ctx) => ({
      articles: (await ctx.db.query('readingRoomArticles').collect()).length,
      writers: (await ctx.db.query('readingRoomWriters').collect()).length,
    }))
  const find = (q: string) => t.query(api.search.find, { q })
  const writers = async (q: string) =>
    (await find(q)).writers.map((row) => row.username)

  // By name only once the index is complete.
  expect(await writers('arch')).toEqual([])
  expect((await find('arch')).incomplete).toBe(true)
  // Invoke each checkpoint directly, as the deployment scheduler would.
  let steps = 1
  while (!(await t.mutation(internal.readingRoomIndex.backfill, {})).complete) {
    steps++
    expect(steps).toBeLessThan(80)
  }
  expect(steps).toBeGreaterThan(1)
  expect(await index()).toEqual({ articles: LARGE, writers: 1 })
  expect((await find('arch')).incomplete).toBe(false)
  expect(await writers('arch')).toEqual(['lumen-writer'])

  await author.mutation(api.users.updateProfile, { name: 'Nereid Arc' })
  expect(await writers('nereid')).toEqual(['lumen-writer'])
  expect(await writers('arch')).toEqual([])
  // Profile saves now cap names at 50 characters; older accounts can still
  // hold longer ones, so write it directly and resync the writer index.
  await t.run(async (ctx) => {
    await ctx.db.patch(authorId, { name: `${'a'.repeat(1100)} Umbrella` })
    await syncReadingRoomWriter(ctx, (await ctx.db.get(authorId))!)
  })
  expect(
    await t.run((ctx) => ctx.db.query('readingRoomWriters').unique())
  ).toMatchObject({ grams: '', oversized: true })
  // Such a writer is still found by handle.
  expect(await writers('lumen')).toEqual(['lumen-writer'])

  const id = await author.mutation(api.articles.createArticle, {
    title: 'Narrow Mangrove',
    content,
  })
  expect(await index()).toEqual({ articles: LARGE, writers: 1 })
  await publishDraft(author, id)
  expect(await index()).toEqual({ articles: LARGE + 1, writers: 1 })
  expect((await find('mangrove')).articles[0]?.articleId).toBe(id)
  // Published titles are fixed.
  await expect(
    author.mutation(api.articles.updateArticle, { id, title: 'Blue Lantern' })
  ).rejects.toThrow()
  expect((await find('mangrove')).articles[0]?.articleId).toBe(id)

  await t.mutation(internal.articles.setAllArticlesToDraft, {})
  expect(await index()).toEqual({ articles: 0, writers: 0 })
  expect((await find('mangrove')).articles).toEqual([])
  expect(await writers('lumen')).toEqual([])
  expect(
    await t.query(api.articles.getContinueReadingArticle, { ids: [id] })
  ).toBeNull()
})

test('continue reading resolves the first available ID to its current public title and route', async () => {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const authorId = await ctx.db.insert('users', {
      username: 'current-writer',
      email: 'resume@example.test',
      createdAt: 1,
      updatedAt: 1,
    })
    const insert = (published: boolean) =>
      ctx.db.insert('articles', {
        authorId,
        authorUsername: 'old-writer',
        title: 'Current Title',
        slug: 'current-slug',
        published,
        content,
        createdAt: 1,
        updatedAt: 1,
      })
    return [await insert(false), await insert(true)]
  })
  expect(
    await t.query(api.articles.getContinueReadingArticle, {
      ids: ['removed', ...ids],
    })
  ).toEqual({
    id: ids[1],
    username: 'current-writer',
    slug: 'current-slug',
    title: 'Current Title',
  })
})
