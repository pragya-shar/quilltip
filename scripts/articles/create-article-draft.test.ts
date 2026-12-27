/// <reference types="vite/client" />
/**
 * `articles.createArticle` makes drafts only. A draft is stored as it was
 * before `published: true` was refused: every field of the article row and
 * its desk row is listed here.
 */
import { signedInFixture } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'

const modules = import.meta.glob('../../convex/**/*.ts')

const NOW = Date.UTC(2026, 11, 21, 6, 0, 0)
const OWN = 'https://own-deployment-123.convex.cloud'

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  vi.stubEnv('CONVEX_CLOUD_URL', OWN)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

const content = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'Words of an earlier editor.' }],
    },
  ],
}

async function setup() {
  vi.setSystemTime(NOW - 10)
  const t = convexTest(schema, modules)
  const authorId = await t.run((ctx) =>
    ctx.db.insert('users', {
      email: 'draft@example.test',
      username: 'draft-writer',
      name: 'Draft Writer',
      avatar: 'https://images.unsplash.com/photo-2?w=80',
      createdAt: 1,
      updatedAt: 1,
    })
  )
  const writer = await signedInFixture(t, authorId)
  vi.setSystemTime(NOW)
  return {
    t,
    authorId,
    writer,
  }
}

test.each([
  ['without published', {}],
  ['with published false', { published: false }],
])('a draft made %s is stored field by field as before', async (_, extra) => {
  const { t, authorId, writer } = await setup()
  const id = await writer.mutation(api.articles.createArticle, {
    title: 'An earlier draft',
    content,
    excerpt: 'A short piece.',
    coverImage: `${OWN}/api/storage/cover-1`,
    tags: ['Stories', 'Essays'],
    ...extra,
  })
  const { article, desk } = await t.run(async (ctx) => ({
    article: await ctx.db.get(id),
    desk: await ctx.db
      .query('deskRows')
      .withIndex('by_article', (q) => q.eq('articleId', id))
      .unique(),
  }))
  const { _id, _creationTime, ...stored } = article!
  expect(_id).toBe(id)
  expect(stored).toEqual({
    slug: 'an-earlier-draft',
    title: 'An earlier draft',
    content,
    excerpt: 'A short piece.',
    coverImage: `${OWN}/api/storage/cover-1`,
    published: false,
    authorId,
    authorUsername: 'draft-writer',
    authorName: 'Draft Writer',
    authorAvatar: 'https://images.unsplash.com/photo-2?w=80',
    tags: ['Stories', 'Essays'],
    searchContent:
      'An earlier draft A short piece. Words of an earlier editor. Stories Essays',
    viewCount: 0,
    highlightCount: 0,
    tipCount: 0,
    totalTipsUsd: 0,
    readTime: 1,
    createdAt: NOW,
    updatedAt: NOW,
  })
  const { _id: _deskId, _creationTime: _deskTime, ...deskRow } = desk!
  expect(deskRow).toEqual({
    articleId: id,
    authorId,
    firstLine: 'Words of an earlier editor.',
    published: false,
    publishedAt: null,
    slug: 'an-earlier-draft',
    title: 'An earlier draft',
    updatedAt: NOW,
    words: 5,
  })
})
