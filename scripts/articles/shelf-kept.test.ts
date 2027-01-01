/// <reference types="vite/client" />
// Runs under vitest (`bun run test:reader`): convex-test loads the
// functions through `import.meta.glob`.
import { testReader } from '../chain/fixtures/liveCaller'
import { readsByTable } from '../chain/fixtures/tablesRead'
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
  const mine = await testReader(t, ids.me).query(api.shelf.keptLines, first)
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
  const asMe = testReader(t, me)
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

test('a line has its link and its writer as the account has them now', async () => {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const noor = await user(ctx, 'noor-now', ' Noor Now ')
    const plain = await user(ctx, 'plain-now')
    const me = await user(ctx, 'me')
    // Both articles keep the handle `noor` and a name from before.
    const over = { authorName: 'Noor Earlier' }
    const light = await article(ctx, noor, 'light', over)
    const shade = await article(ctx, plain, 'shade', over)
    const older = await keep(ctx, me, light, 'Older line.', 10)
    const newer = await keep(ctx, me, shade, 'Newer line.', 20)
    return { me, older, newer }
  })
  const { page } = await testReader(t, ids.me).query(api.shelf.keptLines, first)
  expect(page.map(({ href, writer }) => [href, writer])).toEqual([
    // No name: its handle.
    [`/plain-now/shade?highlight=${ids.newer}`, 'plain-now'],
    [`/noor-now/light?highlight=${ids.older}`, 'Noor Now'],
  ])
  expect(JSON.stringify(page)).not.toMatch(/Earlier|stale|\/noor\//)
})

test('a line of a writer with no account or no handle is left out, and stays stored', async () => {
  const t = convexTest(schema, modules)
  const me = await t.run(async (ctx) => {
    const noor = await user(ctx, 'noor', 'Noor Haddad')
    const gone = await user(ctx, 'gone', 'Gone')
    const blank = await user(ctx, ' ', 'Blank')
    const me = await user(ctx, 'me')
    const over = { authorName: 'Noor Earlier' }
    const live = await article(ctx, noor, 'light')
    const left = await article(ctx, gone, 'left', over)
    const nowhere = await article(ctx, blank, 'nowhere', over)
    await ctx.db.delete(gone)
    await keep(ctx, me, live, 'First.', 10)
    await keep(ctx, me, live, 'Second.', 20)
    await keep(ctx, me, left, 'Of no account.', 30)
    await keep(ctx, me, nowhere, 'Of no handle.', 40)
    await keep(ctx, me, live, 'Last.', 50)
    await keep(ctx, me, left, 'Of no account, again.', 60)
    return me
  })
  const ask = (numItems: number, cursor: string | null) =>
    testReader(t, me).query(api.shelf.keptLines, {
      paginationOpts: { numItems, cursor },
    })
  const texts = ({ page }: Awaited<ReturnType<typeof ask>>) =>
    page.map((line) => line.text)
  const all = await ask(10, null)
  expect(texts(all)).toEqual(['Last.', 'Second.', 'First.'])
  expect(JSON.stringify(all)).not.toContain('Earlier')

  // A page that holds only such lines is empty, and the next one goes on.
  const empty = await ask(1, null)
  expect([texts(empty), empty.isDone]).toEqual([[], false])
  const next = await ask(1, empty.continueCursor)
  expect(texts(next)).toEqual(['Last.'])
  const gap = await ask(2, next.continueCursor)
  expect([texts(gap), gap.isDone]).toEqual([[], false])
  expect(texts(await ask(5, gap.continueCursor))).toEqual(['Second.', 'First.'])

  const kept = await t.run((ctx) => ctx.db.query('highlights').collect())
  expect(kept).toHaveLength(6)
})

test('a page reads the account of a writer once, however many of their lines it holds', async () => {
  const t = convexTest(schema, modules)
  const readers = await t.run(async (ctx) => {
    const noor = await user(ctx, 'noor')
    const sam = await user(ctx, 'sam')
    const light = await article(ctx, noor, 'light')
    const shade = await article(ctx, noor, 'shade')
    const other = await article(ctx, sam, 'other')
    const keeps = async (name: string, articles: Id<'articles'>[]) => {
      const me = await user(ctx, name)
      for (const [at, id] of articles.entries())
        await keep(ctx, me, id, `${name} ${at}.`, at)
      return me
    }
    return [
      await keeps('one', [light]),
      await keeps('many', [light, shade, light, shade]),
      await keeps('both', [light, other, shade, other]),
    ]
  })
  const reads = []
  for (const reader of readers) {
    const me = testReader(t, reader)
    // The first question makes this reader's session.
    const { page } = await me.query(api.shelf.keptLines, first)
    const { users = 0, articles } = await readsByTable(() =>
      me.query(api.shelf.keptLines, first)
    )
    reads.push({ lines: page.length, articles, users })
  }
  const users = reads[0]!.users
  expect(users).toBeGreaterThan(0)
  expect(reads).toEqual([
    { lines: 1, articles: 1, users },
    { lines: 4, articles: 4, users },
    { lines: 4, articles: 4, users: users + 1 },
  ])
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
  expect(await testReader(t, named).query(api.shelf.you, {})).toEqual({
    name: 'Priya Lambert',
    avatar: '/avatars/priya.png',
  })
  expect(await testReader(t, unnamed).query(api.shelf.you, {})).toEqual({
    name: null,
    avatar: null,
  })
})
