/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'

const modules = import.meta.glob('../../convex/**/*.ts')

async function withArticle(published: boolean) {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const author = await ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'writer',
      createdAt: 1,
      updatedAt: 1,
    })
    await ctx.db.insert('articles', {
      title: 'Words to keep',
      slug: 'words-to-keep',
      content: {},
      authorId: author,
      authorUsername: 'writer',
      published,
      contentVersion: 3,
      tipCount: 2,
      totalTipsUsd: 7.5,
      createdAt: 1,
      updatedAt: 1,
    })
  })
  return t
}

const args = { username: 'writer', slug: 'words-to-keep' }

test('the live check reads the id and the text version, and nothing else', async () => {
  const t = await withArticle(true)
  const version = await t.query(api.articles.getArticleVersion, args)
  expect(Object.keys(version ?? {}).sort()).toEqual(['_id', 'contentVersion'])
  expect(version?.contentVersion).toBe(3)
})

test('a draft, an unknown writer and an unknown slug read as gone', async () => {
  const t = await withArticle(false)
  expect(await t.query(api.articles.getArticleVersion, args)).toBeNull()
  const published = await withArticle(true)
  expect(
    await published.query(api.articles.getArticleVersion, {
      ...args,
      username: 'someone',
    })
  ).toBeNull()
  expect(
    await published.query(api.articles.getArticleVersion, {
      ...args,
      slug: 'other',
    })
  ).toBeNull()
})
