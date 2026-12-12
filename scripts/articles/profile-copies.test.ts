/// <reference types="vite/client" />
import { Keypair, Networks } from '@stellar/stellar-sdk'
import { convexTest } from 'convex-test'
import { describe, expect, test } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'

const modules = import.meta.glob('../../convex/**/*.ts')
const title = 'A lighthouse notebook'
const content = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'Writing by the lighthouse.' }],
    },
  ],
}
const words = { title, content }
const imageOrigin = 'https://images.example.test/'
const atLimit = {
  handle: 'Writer' + 'X'.repeat(24),
  name: 'n'.repeat(48) + '🪶',
  avatar: imageOrigin.padEnd(512, 'x'),
}
const overLimit = {
  handle: 'Writer' + 'X'.repeat(246) + '🪶',
  name: 'n'.repeat(49) + '🪶' + 'x',
  avatar: imageOrigin.padEnd(513, 'x'),
}
const overCeiling = { ...overLimit, handle: overLimit.handle + 'x' }
const cases = [
  {
    label: 'at the source limits',
    source: atLimit,
    name: atLimit.name,
    avatar: atLimit.avatar,
  },
  {
    label: 'at the legacy key ceiling with oversized presentation',
    source: overLimit,
    name: 'n'.repeat(49),
    avatar: undefined,
  },
]

const tooLong = {
  data: {
    code: 'legacy-handle-too-long',
    message: 'The writer needs to choose a new handle.',
  },
}

async function fixture(source: typeof atLimit) {
  const t = convexTest(schema, modules)
  const userId = await t.run((ctx) =>
    ctx.db.insert('users', {
      username: source.handle,
      usernameLower: source.handle.toLowerCase(),
      name: source.name,
      avatar: source.avatar,
      stellarAddress: Keypair.fromRawEd25519Seed(
        new Uint8Array(32).fill(7)
      ).publicKey(),
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: Networks.TESTNET,
      createdAt: 1,
      updatedAt: 1,
    })
  )
  return { t, userId, writer: t.withIdentity({ subject: userId + '|fixture' }) }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

function seedArticle(
  { t, userId }: Fixture,
  source: typeof atLimit,
  published = false
) {
  return t.run((ctx) =>
    ctx.db.insert('articles', {
      ...words,
      slug: 'lighthouse',
      published,
      ...(published ? { publishedAt: 1 } : {}),
      authorId: userId,
      authorUsername: source.handle,
      authorName: source.name,
      authorAvatar: source.avatar,
      createdAt: 1,
      updatedAt: 1,
    })
  )
}

async function assertArticleCopies(
  f: Fixture,
  id: Id<'articles'>,
  expected: (typeof cases)[number]
) {
  const { article, user } = await f.t.run(async (ctx) => ({
    article: await ctx.db.get(id),
    user: await ctx.db.get(f.userId),
  }))
  expect(article?.authorUsername).toBe(expected.source.handle)
  expect(article?.authorName).toBe(expected.name)
  expect(article?.authorAvatar).toBe(expected.avatar)
  expect(user).toMatchObject({
    username: expected.source.handle,
    name: expected.source.name,
    avatar: expected.source.avatar,
  })
}

const creators = [
  {
    label: 'articles.createArticle',
    save: ({ writer }: Fixture, extra = {}) =>
      writer.mutation(api.articles.createArticle, { ...words, ...extra }),
  },
  {
    label: 'articles.saveDraft',
    save: ({ writer }: Fixture, extra = {}) =>
      writer.mutation(api.articles.saveDraft, { ...words, ...extra }),
  },
  {
    label: 'write.saveDraft',
    save: async ({ writer }: Fixture, extra = {}) =>
      (await writer.mutation(api.write.saveDraft, { ...words, ...extra })).id,
  },
]

describe.each(creators)('$label profile snapshots', ({ save }) => {
  test.each(cases)('copies from storage $label', async (expected) => {
    const f = await fixture(expected.source)
    await assertArticleCopies(f, await save(f), expected)
  })

  test('rejects a stored link over the ceiling or a link supplied by the caller', async () => {
    const legacy = await fixture(overCeiling)
    await expect(save(legacy)).rejects.toMatchObject(tooLong)
    expect(
      await legacy.t.run((ctx) => ctx.db.query('articles').collect())
    ).toEqual([])

    const safe = await fixture(atLimit)
    await expect(
      save(safe, { authorUsername: overCeiling.handle })
    ).rejects.toThrow()
    expect(
      await safe.t.run((ctx) => ctx.db.query('articles').collect())
    ).toEqual([])
  })
})

const rewrites = [
  {
    label: 'articles.updateArticle',
    save: ({ writer }: Fixture, id: Id<'articles'>, extra = {}) =>
      writer.mutation(api.articles.updateArticle, { id, title, ...extra }),
  },
  {
    label: 'articles.saveDraft on an existing draft',
    save: ({ writer }: Fixture, id: Id<'articles'>, extra = {}) =>
      writer.mutation(api.articles.saveDraft, { id, ...words, ...extra }),
  },
  {
    label: 'write.saveDraft on an existing draft',
    save: ({ writer }: Fixture, id: Id<'articles'>, extra = {}) =>
      writer.mutation(api.write.saveDraft, {
        id,
        baseUpdatedAt: 1,
        ...words,
        ...extra,
      }),
  },
  {
    label: 'articles.publishArticle',
    save: ({ writer }: Fixture, id: Id<'articles'>, extra = {}) =>
      writer.mutation(api.articles.publishArticle, { id, ...extra }),
  },
  {
    label: 'write.publish',
    save: ({ writer }: Fixture, id: Id<'articles'>, extra = {}) =>
      writer.mutation(api.write.publish, {
        id,
        baseUpdatedAt: 1,
        shown: { cover: null, tags: [] },
        ...extra,
      }),
  },
]

describe.each(rewrites)('$label rewrites copied fields', ({ save }) => {
  test.each(cases)(
    'preserves the stored link and bounds presentation $label',
    async (expected) => {
      const f = await fixture(expected.source)
      const id = await seedArticle(f, expected.source)
      await save(f, id)
      await assertArticleCopies(f, id, expected)
    }
  )

  test('rejects a stored link over the ceiling or a request carrying a link', async () => {
    const legacy = await fixture(overCeiling)
    const legacyId = await seedArticle(legacy, overCeiling)
    await expect(save(legacy, legacyId)).rejects.toMatchObject(tooLong)
    expect((await legacy.t.run((ctx) => ctx.db.get(legacyId)))?.updatedAt).toBe(
      1
    )

    const safe = await fixture(atLimit)
    const safeId = await seedArticle(safe, atLimit)
    await expect(
      save(safe, safeId, { authorUsername: overCeiling.handle })
    ).rejects.toThrow()
    expect((await safe.t.run((ctx) => ctx.db.get(safeId)))?.updatedAt).toBe(1)
  })
})

describe('the article handle sync', () => {
  test.each(cases)(
    'copies the current stored handle $label',
    async (expected) => {
      const f = await fixture(expected.source)
      const id = await seedArticle(
        f,
        { ...expected.source, handle: 'FormerWriter' },
        true
      )
      await f.t.mutation(internal.handles.syncAuthorHandle, {
        userId: f.userId,
        cursor: null,
      })
      await assertArticleCopies(f, id, expected)
    }
  )

  test('rejects a stored handle over the ceiling and takes no request handle', async () => {
    const f = await fixture(overCeiling)
    const id = await seedArticle(f, { ...overCeiling, handle: 'FormerWriter' })
    const args = { userId: f.userId, cursor: null }
    await expect(
      f.t.mutation(internal.handles.syncAuthorHandle, args)
    ).rejects.toMatchObject(tooLong)
    const extra = { ...args, username: atLimit.handle }
    await expect(
      f.t.mutation(internal.handles.syncAuthorHandle, extra)
    ).rejects.toThrow()
    expect((await f.t.run((ctx) => ctx.db.get(id)))?.authorUsername).toBe(
      'FormerWriter'
    )
  })
})

describe('the reading room projection', () => {
  test.each(cases)(
    'bounds the display copy on insert and update $label',
    async (expected) => {
      const f = await fixture(expected.source)
      const id = await seedArticle(f, expected.source, true)
      const refresh = () =>
        f.t.mutation(internal.articles.refreshArticleDiscovery, { ids: [id] })
      const lookup = () =>
        f.t.run((ctx) =>
          ctx.db
            .query('readingRoomArticles')
            .withIndex('by_article', (q) => q.eq('articleId', id))
            .unique()
        )
      await refresh()
      const inserted = await lookup()
      expect(inserted).toMatchObject({
        authorUsername: expected.source.handle,
        authorName: expected.name,
      })
      await f.t.run((ctx) =>
        ctx.db.patch(inserted!._id, { authorName: overLimit.name })
      )
      await refresh()
      expect(await lookup()).toMatchObject({
        _id: inserted!._id,
        authorUsername: expected.source.handle,
        authorName: expected.name,
      })
      const { tables } = await f.t.action(
        internal.userFieldLimits.countUserCopiesOverLimit,
        {}
      )
      expect(tables.readingRoomArticles?.over).toEqual({
        authorName: 0,
        authorUsername: Number(expected.source.handle.length > 30),
      })
    }
  )

  test('rejects a stored link over the ceiling and does not accept request links', async () => {
    const f = await fixture(overCeiling)
    const id = await seedArticle(f, overCeiling, true)
    await expect(
      f.t.mutation(internal.articles.refreshArticleDiscovery, { ids: [id] })
    ).rejects.toMatchObject(tooLong)
    const extra = { ids: [id], authorUsername: atLimit.handle }
    await expect(
      f.t.mutation(internal.articles.refreshArticleDiscovery, extra)
    ).rejects.toThrow()
    expect(
      await f.t.run((ctx) => ctx.db.query('readingRoomArticles').collect())
    ).toEqual([])
  })
})

describe('highlight snapshots', () => {
  const selection = {
    text: 'Writing by the lighthouse.',
    startOffset: 0,
    endOffset: 25,
    startContainerPath: '0',
    endContainerPath: '0',
  }
  test.each(cases)(
    'keeps the article link and bounds reader presentation $label',
    async (expected) => {
      const f = await fixture(expected.source)
      const articleId = await seedArticle(f, expected.source, true)
      const id = await f.writer.mutation(api.highlights.createHighlight, {
        articleId,
        ...selection,
      })
      const row = await f.t.run((ctx) => ctx.db.get(id))
      expect(row?.articleAuthor).toBe(expected.source.handle)
      expect(row?.userName).toBe(expected.name)
      expect(row?.userAvatar).toBe(expected.avatar)
    }
  )

  test('rejects an over-ceiling article link and refuses a request carrying a link', async () => {
    const f = await fixture(overCeiling)
    const articleId = await seedArticle(f, overCeiling, true)
    const args = { articleId, ...selection }
    await expect(
      f.writer.mutation(api.highlights.createHighlight, args)
    ).rejects.toMatchObject(tooLong)
    const extra = { ...args, articleAuthor: atLimit.handle }
    await expect(
      f.writer.mutation(api.highlights.createHighlight, extra)
    ).rejects.toThrow()
    expect(
      await f.t.run((ctx) => ctx.db.query('highlights').collect())
    ).toEqual([])
  })
})
