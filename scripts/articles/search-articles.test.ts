/// <reference types="vite/client" />
// Runs under vitest (`bun run test:reader`): convex-test loads the
// functions through `import.meta.glob`.
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { SEARCH_LIMIT } from '../../convex/search'

const modules = import.meta.glob('../../convex/**/*.ts')

const body = (word: string) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: `The ${word} came on every evening.` }],
    },
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'A second paragraph.' }],
    },
  ],
})

async function article(
  ctx: MutationCtx,
  authorId: Id<'users'>,
  slug: string,
  word: string,
  over: { published?: boolean; title?: string } = {}
) {
  const title = over.title ?? `About the ${word}`
  return ctx.db.insert('articles', {
    slug,
    title,
    content: body(word),
    excerpt: `An article about the ${word}.`,
    published: over.published ?? true,
    publishedAt: 1,
    authorId,
    authorUsername: 'noor',
    searchContent: `${title} ${word} evening`,
    createdAt: 1,
    updatedAt: 1,
  })
}

test('published articles that match, with their writer and first sentence; never drafts or placeholders', async () => {
  const t = convexTest(schema, modules)
  const id = await t.run(async (ctx) => {
    const noor = await ctx.db.insert('users', {
      email: 'noor@example.test',
      username: 'noor',
      name: 'Noor Haddad',
      createdAt: 1,
      updatedAt: 1,
    })
    await article(ctx, noor, 'draft', 'lighthouse', { published: false })
    await article(ctx, noor, 'untitled', 'lighthouse', { title: 'Untitled' })
    await article(ctx, noor, 'bread', 'bread')
    return article(ctx, noor, 'light', 'lighthouse')
  })
  expect(await t.query(api.search.articles, { q: 'lighthouse' })).toEqual([
    {
      articleId: id,
      title: 'About the lighthouse',
      href: '/noor/light',
      first: 'The lighthouse came on every evening.',
      writer: { name: 'Noor Haddad', username: 'noor' },
      readMinutes: expect.any(Number),
    },
  ])
  expect(await t.query(api.search.articles, { q: 'zebra' })).toEqual([])
  expect(await t.query(api.search.articles, { q: '   ' })).toEqual([])
})

test(`at most ${SEARCH_LIMIT} results, and a long query is cut, not refused`, async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const noor = await ctx.db.insert('users', {
      email: 'noor@example.test',
      username: 'noor',
      createdAt: 1,
      updatedAt: 1,
    })
    for (let i = 0; i < SEARCH_LIMIT + 5; i++)
      await article(ctx, noor, `lamp-${i}`, 'lamp')
  })
  expect(await t.query(api.search.articles, { q: 'lamp' })).toHaveLength(
    SEARCH_LIMIT
  )
  const long = `lamp ${'x'.repeat(500)}`
  await expect(
    t.query(api.search.articles, { q: long })
  ).resolves.toBeInstanceOf(Array)
})
