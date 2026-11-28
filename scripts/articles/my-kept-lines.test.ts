/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'

const modules = import.meta.glob('../../convex/**/*.ts')

async function setUp(published = true) {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const user = (email: string, username: string) =>
      ctx.db.insert('users', { email, username, createdAt: 1, updatedAt: 1 })
    const writer = await user('writer@example.test', 'writer')
    const reader = await user('reader@example.test', 'reader')
    const other = await user('other@example.test', 'other')
    const articleId = await ctx.db.insert('articles', {
      title: 'Words to keep',
      slug: 'words-to-keep',
      content: {},
      authorId: writer,
      authorUsername: 'writer',
      published,
      createdAt: 1,
      updatedAt: 1,
    })
    const line = (
      userId: Id<'users'>,
      text: string,
      startOffset: number,
      isPublic: boolean,
      removedAt?: number
    ) =>
      ctx.db.insert('highlights', {
        articleId,
        userId,
        articleTitle: 'Words to keep',
        articleSlug: 'words-to-keep',
        articleAuthor: 'writer',
        text,
        startOffset,
        endOffset: startOffset + text.length,
        startContainerPath: 'p',
        endContainerPath: 'p',
        highlightId: `h-${userId}-${startOffset}`,
        isPublic,
        note: 'a private note',
        removedAt,
        createdAt: 1,
        updatedAt: 1,
      })
    await line(reader, 'Kept privately.', 40, false)
    await line(reader, 'Kept in public.', 10, true)
    await line(reader, 'Let go.', 70, false, 5)
    await line(other, 'Someone else.', 90, true)
    return { reader, other, articleId }
  })
  return { t, ...ids }
}

test("the reader's own lines only, with their offsets and text, in order", async () => {
  const { t, reader, articleId } = await setUp()
  const lines = await t
    .withIdentity({ subject: `${reader}|session` })
    .query(api.highlights.getMyKeptLines, { articleId })
  expect(lines.map((l) => l.text)).toEqual([
    'Kept in public.',
    'Kept privately.',
  ])
  for (const line of lines)
    expect(Object.keys(line).sort()).toEqual([
      '_id',
      'endOffset',
      'startOffset',
      'text',
    ])
})

test('none signed out, and none on a draft of another writer', async () => {
  const open = await setUp()
  expect(
    await open.t.query(api.highlights.getMyKeptLines, {
      articleId: open.articleId,
    })
  ).toEqual([])
  const draft = await setUp(false)
  expect(
    await draft.t
      .withIdentity({ subject: `${draft.reader}|session` })
      .query(api.highlights.getMyKeptLines, { articleId: draft.articleId })
  ).toEqual([])
})
