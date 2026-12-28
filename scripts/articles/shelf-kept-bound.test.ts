/// <reference types="vite/client" />
// Runs under vitest (`bun run test:reader`, scripts/articles/convex.config.mts).
// The rows shelf.keptLines reads stay bounded, whatever the caller asks.
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { KEPT_PAGE_LIMIT } from '../../convex/shelf'

const modules = import.meta.glob('../../convex/**/*.ts')

async function user(ctx: MutationCtx, username: string) {
  return ctx.db.insert('users', {
    email: `${username}@example.test`,
    username,
    createdAt: 1,
    updatedAt: 1,
  })
}

async function seed(t: ReturnType<typeof convexTest>, lines: number) {
  return t.run(async (ctx) => {
    const noor = await user(ctx, 'noor')
    const me = await user(ctx, 'me')
    const articleId = await ctx.db.insert('articles', {
      slug: 'light',
      title: 'Light',
      content: { type: 'doc', content: [] },
      published: true,
      publishedAt: 1,
      authorId: noor,
      authorUsername: 'noor',
      createdAt: 1,
      updatedAt: 1,
    })
    for (let i = 0; i < lines; i++)
      await ctx.db.insert('highlights', {
        articleId: articleId as Id<'articles'>,
        userId: me,
        articleTitle: 'x',
        articleSlug: 'x',
        articleAuthor: 'x',
        text: `Line ${i}.`,
        startOffset: 0,
        endOffset: 1,
        startContainerPath: 'text.0',
        endContainerPath: 'text.0',
        highlightId: `h-${i}`,
        isPublic: false,
        createdAt: i,
        updatedAt: i,
      })
    return me
  })
}

test('an end cursor cannot lift the page limit of keptLines', async () => {
  const t = convexTest(schema, modules)
  const me = await seed(t, KEPT_PAGE_LIMIT * 2 + 20)
  const asMe = testReader(t, me)
  const first = await asMe.query(api.shelf.keptLines, {
    paginationOpts: { numItems: KEPT_PAGE_LIMIT, cursor: null },
  })
  const second = await asMe.query(api.shelf.keptLines, {
    paginationOpts: { numItems: KEPT_PAGE_LIMIT, cursor: first.continueCursor },
  })
  expect(first.page).toHaveLength(KEPT_PAGE_LIMIT)
  expect(second.page).toHaveLength(KEPT_PAGE_LIMIT)
  // One call over the range of both pages, asking for one item.
  const wide = await asMe.query(api.shelf.keptLines, {
    paginationOpts: {
      numItems: 1,
      cursor: null,
      endCursor: second.continueCursor,
    },
  })
  expect(wide.page.length).toBeLessThanOrEqual(KEPT_PAGE_LIMIT)
})

test('a page size that is not a number reads a bounded page', async () => {
  const t = convexTest(schema, modules)
  const me = await seed(t, KEPT_PAGE_LIMIT + 5)
  const asMe = testReader(t, me)
  const sizes: number[] = []
  for (const numItems of [NaN, Infinity, -Infinity, -3, 0, 0.5, 7.9])
    sizes.push(
      (
        await asMe.query(api.shelf.keptLines, {
          paginationOpts: { numItems, cursor: null },
        })
      ).page.length
    )
  expect(sizes).toEqual([1, KEPT_PAGE_LIMIT, 1, 1, 1, 1, 7])
})
