/// <reference types="vite/client" />
// Every public read that names a writer, for a text of the Quilltip Library,
// a sample piece and an article its own account wrote.
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { ArticleCredit } from '../../convex/lib/articleCredit'
import schema from '../../convex/schema'
import { SHARE_CODE_SECRET_ENV } from '../../convex/shares'
import { LIBRARY_TEXTS, sourceNameOf } from '../../lib/library/texts'
import { testReader } from '../chain/fixtures/liveCaller'

const modules = import.meta.glob('../../convex/**/*.ts')

const LINE = 'The line a reader keeps and sends to a friend is this one.'
const content = {
  type: 'doc',
  content: [
    LINE,
    'A second paragraph follows it, so that the article opens as others do.',
    'And a third one closes the text with a few more words for the reader.',
  ].map((text) => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  })),
}
const library: ArticleCredit = {
  kind: 'library',
  author: 'Joseph Conrad',
  work: 'Landfalls and Departures',
  book: 'The Mirror of the Sea',
  year: 1905,
  shortened: true,
  sourceName: 'Wikisource',
  sourceUrl: 'https://en.wikisource.org/wiki/The_Mirror_of_the_Sea/Chapter_I',
}
const ROWS = [
  { slug: 'landfalls', credit: library, by: 'Joseph Conrad' },
  { slug: 'card-seven', credit: { kind: 'sample' }, by: 'Quilltip sample' },
  { slug: 'own-words', credit: null, by: 'Camila Nakamura' },
] as const

let world: Awaited<ReturnType<typeof site>>
async function site() {
  const t = convexTest(schema, modules)
  const made = await t.run(async (ctx) => {
    const person = (username: string, name: string) =>
      ctx.db.insert('users', { username, name, createdAt: 1, updatedAt: 1 })
    const reader = await person('reader', 'A Reader')
    const accounts = {
      quilltip: await person('nakamura_camila', 'Camila Nakamura'),
      person: await person('camila', 'Camila Nakamura'),
    }
    const ids: Record<string, Id<'articles'>> = {}
    for (const { slug, credit } of ROWS) {
      const own = credit === null
      const articleId = await ctx.db.insert('articles', {
        slug,
        title: `The title of ${slug}`,
        content,
        published: true,
        publishedAt: 1,
        authorId: own ? accounts.person : accounts.quilltip,
        authorUsername: own ? 'camila' : 'nakamura_camila',
        authorName: 'Camila Nakamura',
        createdAt: 1,
        updatedAt: 1,
      })
      if (credit)
        await ctx.db.insert('articleCredits', { ...credit, articleId })
      await ctx.db.insert('highlights', {
        articleId,
        userId: reader,
        articleTitle: slug,
        articleSlug: slug,
        articleAuthor: 'Camila Nakamura',
        text: LINE,
        startOffset: 0,
        endOffset: LINE.length,
        startContainerPath: 'p',
        endContainerPath: 'p',
        highlightId: `kept-${slug}`,
        isPublic: false,
        createdAt: 1,
        updatedAt: 1,
      })
      await ctx.db.insert('passageTipSnapshots', {
        articleId,
        passageId: `tipped-${slug}`,
        authorId: own ? accounts.person : accounts.quilltip,
        label: 'tips',
        count: 3,
        day: '2026-12-27',
        quote: LINE,
      })
      ids[slug] = articleId
    }
    return { reader, accounts, ids }
  })
  const signedIn = testReader(t, made.reader)
  return { t, signedIn, ...made }
}
beforeEach(async () => {
  vi.stubEnv(SHARE_CODE_SECRET_ENV, 'test-share-secret-0123456789abcdef')
  world = await site()
})
afterEach(() => vi.unstubAllEnvs())

/** Puts up and credits the whole Library, each text at its address. */
const wholeLibrary = () =>
  world.t.run(async (ctx) => {
    for (const text of LIBRARY_TEXTS) {
      const articleId = await ctx.db.insert('articles', {
        slug: text.slug,
        title: text.title,
        content,
        published: true,
        publishedAt: 1,
        authorId: world.accounts.quilltip,
        authorUsername: 'nakamura_camila',
        createdAt: 1,
        updatedAt: 1,
      })
      const { author, work, book, year, shortened, sourceUrl } = text
      await ctx.db.insert('articleCredits', {
        kind: 'library',
        author,
        work,
        book,
        year,
        shortened,
        sourceName: sourceNameOf(sourceUrl),
        sourceUrl,
        articleId,
      })
    }
  })

const paginationOpts = { numItems: 10, cursor: null }
const share = (slug: string) =>
  world.signedIn.mutation(api.shares.create, {
    articleId: world.ids[slug]!,
    passage: { startOffset: 0, endOffset: LINE.length },
  })

test.each(ROWS)('$slug: the article read gives who wrote it', async (row) => {
  const username = row.credit ? 'nakamura_camila' : 'camila'
  const read = await world.t.query(api.articles.getArticleBySlug, {
    username,
    slug: row.slug,
  })
  expect(read?.credit).toEqual(row.credit ?? undefined)
  // The account stays what it was: it is who is paid.
  expect(read?.author.name).toBe('Camila Nakamura')
  expect(read?.author.username).toBe(username)
})

test.each(ROWS)('$slug: a kept line names $by', async (row) => {
  const { page } = await world.signedIn.query(api.shelf.keptLines, {
    paginationOpts,
  })
  const kept = page.find((line) => line.href.includes(`/${row.slug}?`))
  expect(kept?.writer).toBe(row.by)
})

test.each(ROWS)('$slug: a shared line names $by', async (row) => {
  const { code } = await share(row.slug)
  const shared = await world.t.query(api.shares.resolve, { code })
  expect(shared?.passage?.text).toBe(LINE)
  expect(shared?.article.writerName).toBe(row.by)
  expect(shared?.article.library).toBe(
    row.credit?.kind === 'library' ? true : undefined
  )
})

test.each(ROWS)('$slug: my shared line names $by', async (row) => {
  await share(row.slug)
  await world.t.run(async (ctx) => {
    const { _id, articleId, passageId } = (await ctx.db
      .query('shares')
      .first())!
    // As a signed-in share was stored before every line had one link.
    await ctx.db.patch(_id, { kind: 'personal', createdBy: world.reader })
    await ctx.db.insert('shareLineSnapshots', {
      sharerId: world.reader,
      articleId,
      passageId: passageId!,
      readers: 2,
      day: '2026-12-27',
    })
  })
  const lines = await world.signedIn.query(api.counts.mySharedLines, {})
  expect(lines.map(({ writerName }) => writerName)).toEqual([row.by])
})

test('the tipped lines name who wrote each', async () => {
  const wanted = ROWS.map(({ slug, by }) => [slug, by]).sort()
  const { page } = await world.t.query(api.passages.paidLines, {
    paginationOpts,
  })
  expect(
    page.map(({ article, writer }) => [article.slug, writer.name]).sort()
  ).toEqual(wanted)
  const ofOne = await world.t.query(api.passages.byWriter, {
    userId: world.accounts.quilltip,
  })
  expect(ofOne.map(({ writer }) => writer.name).sort()).toEqual([
    'Joseph Conrad',
    'Quilltip sample',
  ])
})

test.each([
  ['conrad', ['Landfalls and Departures']],
  ['LANDFALLS conr', ['Landfalls and Departures']],
  ['aes triplex', ['Æs Triplex']],
  ['æs', ['Æs Triplex']],
  // From the start of a word only, and every word of the query.
  ['andfalls', []],
  ['conrad chalk', []],
  ['…', []],
])('a search for %j offers the Library texts %j', async (q, titles) => {
  await wholeLibrary()
  const { library: found } = await world.t.query(api.search.find, { q })
  expect(found!.map(({ title }) => title)).toEqual(titles)
  for (const { href } of found!) expect(href).toMatch(/^\/[a-z_]+\/[a-z-]+$/)
})

test('a search offers three Library texts at most, and none for no query', async () => {
  await wholeLibrary()
  const found = async (q: string) =>
    (await world.t.query(api.search.find, { q })).library
  expect(await found('the')).toHaveLength(3)
  expect(await found('  ')).toBeNull()
})

test('the page of an account Quilltip made says so, and who wrote each text', async () => {
  const quilltip = await world.t.query(api.writerPage.page, {
    username: 'nakamura_camila',
  })
  expect(quilltip?.writer.sample).toBe(true)
  expect(quilltip?.articles.map(({ by }) => by).sort()).toEqual([
    'Joseph Conrad',
    'Quilltip sample',
  ])
  const person = await world.t.query(api.writerPage.page, {
    username: 'camila',
  })
  expect(person?.writer.sample).toBeUndefined()
  expect(person?.articles.map(({ by }) => by)).toEqual([undefined])
})
