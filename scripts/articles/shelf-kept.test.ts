/// <reference types="vite/client" />
// Runs under vitest (`bun run test:reader`): convex-test loads the
// functions through `import.meta.glob`.
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { KEPT_PAGE_LIMIT } from '../../convex/shelf'

const modules = import.meta.glob('../../convex/**/*.ts')

async function user(ctx: MutationCtx, username: string, name?: string) {
  return ctx.db.insert('users', {
    email: `${username}@example.test`,
    username,
    name,
    createdAt: 1,
    updatedAt: 1,
  })
}

async function article(
  ctx: MutationCtx,
  authorId: Id<'users'>,
  slug: string,
  over: { published?: boolean; authorName?: string } = {}
) {
  return ctx.db.insert('articles', {
    slug,
    title: `Title ${slug}`,
    content: { type: 'doc', content: [] },
    published: over.published ?? true,
    publishedAt: 1,
    authorId,
    authorUsername: 'noor',
    authorName: over.authorName,
    createdAt: 1,
    updatedAt: 1,
  })
}

async function keep(
  ctx: MutationCtx,
  userId: Id<'users'>,
  articleId: Id<'articles'>,
  text: string,
  createdAt: number,
  removedAt?: number
) {
  return ctx.db.insert('highlights', {
    articleId,
    userId,
    articleTitle: 'stale title',
    articleSlug: 'stale',
    articleAuthor: 'stale',
    text,
    startOffset: 0,
    endOffset: text.length,
    startContainerPath: 'text.0',
    endContainerPath: 'text.0',
    highlightId: `h-${text}`,
    isPublic: false,
    removedAt,
    createdAt,
    updatedAt: createdAt,
  })
}

const first = { paginationOpts: { numItems: 10, cursor: null } }

test('only the caller’s own lines, newest first, never removed ones or lines of an unpublished article', async () => {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const noor = await user(ctx, 'noor', 'Noor Haddad')
    const me = await user(ctx, 'me')
    const other = await user(ctx, 'other')
    const live = await article(ctx, noor, 'light', {
      authorName: 'Noor Haddad',
    })
    const hidden = await article(ctx, noor, 'hidden', { published: false })
    const older = await keep(ctx, me, live, 'Older line.', 10)
    const newer = await keep(ctx, me, live, 'Newer line.', 20)
    await keep(ctx, me, live, 'Removed line.', 30, 31)
    await keep(ctx, me, hidden, 'Line of an unpublished article.', 40)
    await keep(ctx, other, live, 'Another reader’s line.', 50)
    return { me, older, newer }
  })
  // Signed out: nothing, and finished.
  expect(await t.query(api.shelf.keptLines, first)).toEqual({
    page: [],
    isDone: true,
    continueCursor: '',
  })
  const mine = await t
    .withIdentity({ subject: `${ids.me}|session` })
    .query(api.shelf.keptLines, first)
  expect(mine.page).toEqual([
    {
      id: ids.newer,
      text: 'Newer line.',
      href: `/noor/light?highlight=${ids.newer}`,
      articleTitle: 'Title light',
      writer: 'Noor Haddad',
      at: 20,
    },
    {
      id: ids.older,
      text: 'Older line.',
      href: `/noor/light?highlight=${ids.older}`,
      articleTitle: 'Title light',
      writer: 'Noor Haddad',
      at: 10,
    },
  ])
  expect(mine.isDone).toBe(true)
})

test(`a page reads at most ${KEPT_PAGE_LIMIT} lines, and the next page goes on from it`, async () => {
  const t = convexTest(schema, modules)
  const me = await t.run(async (ctx) => {
    const noor = await user(ctx, 'noor')
    const me = await user(ctx, 'me')
    const live = await article(ctx, noor, 'light')
    for (let i = 0; i < KEPT_PAGE_LIMIT + 10; i++)
      await keep(ctx, me, live, `Line ${i}.`, i)
    return me
  })
  const asMe = t.withIdentity({ subject: `${me}|session` })
  const big = await asMe.query(api.shelf.keptLines, {
    paginationOpts: { numItems: 1000, cursor: null },
  })
  expect(big.page).toHaveLength(KEPT_PAGE_LIMIT)
  expect(big.isDone).toBe(false)
  // The writer falls back to the handle when there is no name.
  expect(big.page[0]!.writer).toBe('noor')
  const next = await asMe.query(api.shelf.keptLines, {
    paginationOpts: { numItems: 1000, cursor: big.continueCursor },
  })
  expect(next.page).toHaveLength(10)
  expect(next.isDone).toBe(true)
  const all = [...big.page, ...next.page].map((line) => line.text)
  expect(new Set(all).size).toBe(KEPT_PAGE_LIMIT + 10)
})

test('the way to You reads the caller’s own name and avatar, and nothing else', async () => {
  const t = convexTest(schema, modules)
  const [named, unnamed] = await t.run(async (ctx) => [
    await ctx.db.insert('users', {
      email: 'priya@example.test',
      username: 'priya',
      name: '  Priya Lambert ',
      avatar: '/avatars/priya.png',
      bio: 'private to the profile',
      createdAt: 1,
      updatedAt: 1,
    }),
    await ctx.db.insert('users', {
      email: 'anon@example.test',
      username: 'anon',
      createdAt: 1,
      updatedAt: 1,
    }),
  ])
  expect(await t.query(api.shelf.you, {})).toBeNull()
  expect(
    await t
      .withIdentity({ subject: `${named}|session` })
      .query(api.shelf.you, {})
  ).toEqual({ name: 'Priya Lambert', avatar: '/avatars/priya.png' })
  expect(
    await t
      .withIdentity({ subject: `${unnamed}|session` })
      .query(api.shelf.you, {})
  ).toEqual({ name: null, avatar: null })
})
