/// <reference types="vite/client" />
// Runs under vitest (`bun run test:reader`): convex-test loads the
// functions through `import.meta.glob`.
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { syncReadingRoomWriter } from '../../convex/lib/readingRoomIndex'
import { SEARCH_LIMIT, WRITER_LIMIT } from '../../convex/search'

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
  expect(await t.query(api.search.find, { q: 'lighthouse' })).toEqual({
    writers: [],
    articles: [
      {
        articleId: id,
        title: 'About the lighthouse',
        href: '/noor/light',
        first: 'The lighthouse came on every evening.',
        writer: { name: 'Noor Haddad', username: 'noor' },
        readMinutes: expect.any(Number),
      },
    ],
  })
  const none = { writers: [], articles: [] }
  expect(await t.query(api.search.find, { q: 'zebra' })).toEqual(none)
  expect(await t.query(api.search.find, { q: '   ' })).toEqual(none)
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
  expect((await t.query(api.search.find, { q: 'lamp' })).articles).toHaveLength(
    SEARCH_LIMIT
  )
  const long = `lamp ${'x'.repeat(500)}`
  await expect(t.query(api.search.find, { q: long })).resolves.toMatchObject({
    writers: expect.any(Array),
    articles: expect.any(Array),
  })
})

async function writer(
  ctx: MutationCtx,
  username: string,
  name?: string,
  publishes = true
) {
  const id = await ctx.db.insert('users', {
    email: `${username}@example.test`,
    username,
    usernameLower: username.toLowerCase(),
    name,
    createdAt: 1,
    updatedAt: 1,
  })
  if (publishes) {
    await ctx.db.insert('articles', {
      slug: `${username}-first`,
      title: 'First light',
      content: body('kettle'),
      published: true,
      publishedAt: 1,
      authorId: id,
      authorUsername: username,
      searchContent: 'First light kettle',
      createdAt: 1,
      updatedAt: 1,
    })
    await syncReadingRoomWriter(ctx, (await ctx.db.get(id))!, true)
  }
  return id
}

test('writers by the start of their handle; never one with nothing published', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await writer(ctx, 'noor', 'Noor Haddad')
    await writer(ctx, 'noorbook', 'Draft Only', false)
    await writer(ctx, 'sam', 'Sam Noor')
  })
  // With the reading index incomplete, only handles are read.
  expect(await t.query(api.search.find, { q: 'NOO' })).toMatchObject({
    writers: [{ name: 'Noor Haddad', username: 'noor', href: '/noor' }],
  })
})

test('once the reading index is complete, a word inside a name finds its writer', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await writer(ctx, 'noor', 'Noor Haddad')
    await writer(ctx, 'sam', 'Sam Noor')
    await ctx.db.insert('readingRoomIndexState', {
      version: 1,
      cursor: null,
      complete: true,
    })
  })
  const found = await t.query(api.search.find, { q: 'noor' })
  // The handle that is the whole query ranks first.
  expect(found.writers.map((w) => w.username)).toEqual(['noor', 'sam'])
  expect(
    (await t.query(api.search.find, { q: 'haddad' })).writers
  ).toMatchObject([{ username: 'noor' }])
  // Every word must be there.
  expect((await t.query(api.search.find, { q: 'noor x' })).writers).toEqual([])
})

test(`at most ${WRITER_LIMIT} writers`, async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    for (const name of ['ana', 'anabel', 'anaya', 'anatole', 'anais'])
      await writer(ctx, name)
  })
  const { writers } = await t.query(api.search.find, { q: 'ana' })
  expect(writers).toHaveLength(WRITER_LIMIT)
  expect(writers[0]!.username).toBe('ana')
})
