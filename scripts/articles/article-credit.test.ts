/// <reference types="vite/client" />
// Who wrote an article that Quilltip put up itself: the one reader of the
// credit table.
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import schema from '../../convex/schema'
import { creditOf, type ArticleCredit } from '../../convex/lib/articleCredit'

const modules = import.meta.glob('../../convex/**/*.ts')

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

const withArticles = async (credits: (ArticleCredit | null)[]) => {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const authorId = await ctx.db.insert('users', {
      username: 'sample_account',
      createdAt: 1,
      updatedAt: 1,
    })
    const made = []
    for (const [index, credit] of credits.entries()) {
      const articleId = await ctx.db.insert('articles', {
        slug: `text-${index}`,
        title: `Text ${index}`,
        content: { type: 'doc', content: [] },
        published: true,
        publishedAt: 1,
        authorId,
        authorUsername: 'sample_account',
        createdAt: 1,
        updatedAt: 1,
      })
      if (credit)
        await ctx.db.insert('articleCredits', { ...credit, articleId })
      made.push(articleId)
    }
    return made
  })
  return { t, ids }
}

test('a library text, a sample and an article of its own account are told apart', async () => {
  const { t, ids } = await withArticles([library, { kind: 'sample' }, null])
  const read = await t.run(async (ctx) => [
    await creditOf(ctx, ids[0]!),
    await creditOf(ctx, ids[1]!),
    await creditOf(ctx, ids[2]!),
  ])
  // The credit and nothing of the row it is kept in.
  expect(read).toEqual([library, { kind: 'sample' }, null])
})

test('an article whose credit is taken off again is its account’s', async () => {
  const { t, ids } = await withArticles([library])
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('articleCredits').collect())
      await ctx.db.delete(row._id)
  })
  expect(await t.run((ctx) => creditOf(ctx, ids[0]!))).toBeNull()
})

test('a library credit with no author, book or source is refused', async () => {
  const { t, ids } = await withArticles([null])
  for (const missing of [
    'author',
    'work',
    'book',
    'year',
    'sourceUrl',
  ] as const) {
    const { [missing]: _left, ...rest } = library
    await expect(
      t.run((ctx) =>
        ctx.db.insert('articleCredits', {
          ...(rest as typeof library),
          articleId: ids[0]!,
        })
      ),
      missing
    ).rejects.toThrow()
  }
})
