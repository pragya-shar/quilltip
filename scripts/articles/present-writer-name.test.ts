/// <reference types="vite/client" />
// An article's row keeps the writer's handle and name as they were at the
// last save. The reads by address and by ID give the account's own instead.
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import { api } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { testReader } from '../chain/fixtures/liveCaller'

const modules = import.meta.glob('../../convex/**/*.ts')

const copies = { authorUsername: 'earlier-handle', authorName: 'Earlier Name' }

const world = async () => {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const writer = await ctx.db.insert('users', {
      username: 'present-handle',
      name: 'Present Name',
      createdAt: 1,
      updatedAt: 1,
    })
    const article = (slug: string, published: boolean) =>
      ctx.db.insert('articles', {
        slug,
        title: slug,
        content: { type: 'doc', content: [] },
        published,
        ...(published ? { publishedAt: 1 } : {}),
        authorId: writer,
        ...copies,
        createdAt: 1,
        updatedAt: 1,
      })
    return {
      writer,
      shown: await article('shown', true),
      draft: await article('draft', false),
    }
  })
  return { t, ids, asWriter: testReader(t, ids.writer) }
}

test('an article names its writer as the account does now', async () => {
  const { t, ids, asWriter } = await world()
  const present = {
    authorUsername: 'present-handle',
    authorName: 'Present Name',
    author: { username: 'present-handle', name: 'Present Name' },
  }
  const answers = [
    await t.query(api.articles.getArticleBySlug, {
      username: 'present-handle',
      slug: 'shown',
    }),
    await t.query(api.articles.getArticleById, { id: ids.shown }),
    await asWriter.query(api.articles.getArticleById, { id: ids.draft }),
  ]
  for (const answer of answers) {
    expect(answer).toMatchObject(present)
    for (const copy of Object.values(copies))
      expect(JSON.stringify(answer)).not.toContain(copy)
  }

  // A name taken off the account is not filled in from the article.
  await t.run((ctx) => ctx.db.patch(ids.writer, { name: undefined }))
  const unnamed = await t.query(api.articles.getArticleById, { id: ids.shown })
  expect(unnamed).toMatchObject({ authorUsername: 'present-handle' })
  expect(unnamed?.authorName).toBeUndefined()
})

test('an article whose account is gone gives an empty handle and no name', async () => {
  const { t, ids } = await world()
  await t.run((ctx) => ctx.db.delete(ids.writer))
  const answer = await t.query(api.articles.getArticleById, { id: ids.shown })
  expect(answer).toMatchObject({ _id: ids.shown, authorUsername: '' })
  expect(answer?.author).toBeNull()
  expect(answer?.authorName).toBeUndefined()
  for (const copy of Object.values(copies))
    expect(JSON.stringify(answer)).not.toContain(copy)
  // The control: the row still holds both copies.
  expect(await t.run((ctx) => ctx.db.get(ids.shown))).toMatchObject(copies)
})
