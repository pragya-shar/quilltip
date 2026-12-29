/// <reference types="vite/client" />
import { testReader } from '../chain/fixtures/liveCaller'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import { syncAuthorHandle } from '../../convex/handles'
import schema from '../../convex/schema'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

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
  return { t, userId, writer: testReader(t, userId) }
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
    save: async ({ userId, writer }: Fixture, extra = {}) =>
      (
        await writer.mutation(api.write.saveDraft, {
          ...words,
          forAccount: userId,
          ...extra,
        })
      ).id,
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
    label: 'write.publish',
    save: ({ userId, writer }: Fixture, id: Id<'articles'>, extra = {}) =>
      writer.mutation(api.write.publish, {
        id,
        baseUpdatedAt: 1,
        shown: { cover: null, tags: [] },
        forAccount: userId,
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

  test('skips the over-ceiling link and schedules its next page; a rename repairs discovery', async () => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const f = await fixture(overCeiling)
    const ids = await Promise.all(
      Array.from({ length: 26 }, () =>
        seedArticle(f, { ...overCeiling, handle: 'FormerWriter' }, true)
      )
    )
    const args = { userId: f.userId, cursor: null }
    const extra = { ...args, username: atLimit.handle }
    await expect(
      f.t.mutation(internal.handles.syncAuthorHandle, extra)
    ).rejects.toThrow()
    const existing = await f.t.mutation(
      internal.articles.refreshArticleDiscovery,
      {
        ids: [ids[0]!],
      }
    )
    expect(existing.skipped).toBe(0)
    const before = await roomRow(f, ids[0]!)
    expect(await f.t.mutation(internal.handles.syncAuthorHandle, args)).toEqual(
      { skipped: 25 }
    )
    expect(log).toHaveBeenCalledWith('handles.syncAuthorHandle', {
      skipped: 25,
    })
    expect(await roomRow(f, ids[0]!)).toEqual(before)
    expect(await roomRow(f, ids[1]!)).toBeNull()
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(log).toHaveBeenCalledWith('handles.syncAuthorHandle', { skipped: 1 })

    await f.writer.mutation(api.handles.changeHandle, {
      handle: 'CurrentWriter',
    })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const rows = await f.t.run((ctx) =>
      ctx.db.query('readingRoomArticles').collect()
    )
    expect(rows).toHaveLength(ids.length)
    expect(rows.every((row) => row.authorUsername === 'CurrentWriter')).toBe(
      true
    )
    expect((await roomRow(f, ids[0]!))?._id).toBe(before?._id)
    expect((await f.t.run((ctx) => ctx.db.get(ids[25]!)))?.authorUsername).toBe(
      'CurrentWriter'
    )
  })

  test.each([
    ['FormerWriter', 2],
    ['CurrentWriter', 2],
    ['FormerWriter', 26],
  ] as const)(
    'renaming to %s repairs missing and stale projections across %i articles',
    async (handle, count) => {
      vi.useFakeTimers()
      const log = vi.spyOn(console, 'info').mockImplementation(() => {})
      const f = await fixture(overCeiling)
      const articles = await Promise.all(
        Array.from({ length: count }, () => seedArticle(f, overCeiling, true))
      )
      const missing = articles[0]!
      const stale = articles[1]!
      const sync = () =>
        f.t.mutation(internal.handles.syncAuthorHandle, {
          userId: f.userId,
          cursor: null,
        })
      const backfill = () =>
        f.t.mutation(internal.readingRoomIndex.backfill, {})

      await backfill()
      await f.t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await backfill()).toEqual({ complete: true, skipped: 0 })
      expect(await roomRow(f, missing)).toBeNull()

      await f.t.run((ctx) =>
        ctx.db.patch(stale, { authorUsername: 'OlderWriter' })
      )
      await f.t.mutation(internal.articles.refreshArticleDiscovery, {
        ids: [stale],
      })
      const before = await roomRow(f, stale)
      expect(before?.authorUsername).toBe('OlderWriter')
      await f.t.run(async (ctx) => {
        for (const article of articles) {
          await ctx.db.patch(article, { authorUsername: 'FormerWriter' })
        }
        for (const username of ['OlderWriter', 'FormerWriter']) {
          await ctx.db.insert('usernameHistory', {
            userId: f.userId,
            username,
            usernameLower: username.toLowerCase(),
            retiredAt: 1,
          })
        }
      })

      const firstPage = Math.min(count, 25)
      expect(await sync()).toEqual({ skipped: firstPage })
      expect(log).toHaveBeenCalledWith('handles.syncAuthorHandle', {
        skipped: firstPage,
      })
      await f.t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await roomRow(f, missing)).toBeNull()
      expect(await roomRow(f, stale)).toEqual(before)

      expect(
        await f.writer.mutation(api.handles.changeHandle, { handle })
      ).toEqual({
        username: handle,
      })
      await f.t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await backfill()).toEqual({ complete: true, skipped: 0 })

      const projections = await f.t.run((ctx) =>
        ctx.db.query('readingRoomArticles').collect()
      )
      expect(projections).toHaveLength(count)
      expect(projections.every((row) => row.authorUsername === handle)).toBe(
        true
      )
      expect((await roomRow(f, stale))?._id).toBe(before?._id)
      expect(await roomRow(f, articles[count - 1]!)).toMatchObject({
        authorUsername: handle,
      })
    }
  )

  test('reconciles the bounded current display name when the link already matches', async () => {
    const f = await fixture(atLimit)
    const id = await seedArticle(f, atLimit, true)
    await f.t.mutation(internal.articles.refreshArticleDiscovery, { ids: [id] })
    const before = await roomRow(f, id)
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.userId, {
        name: overLimit.name,
        avatar: overLimit.avatar,
      })
      await ctx.db.patch(id, {
        authorName: 'n'.repeat(49),
        authorAvatar: undefined,
      })
    })

    expect(
      await f.t.mutation(internal.handles.syncAuthorHandle, {
        userId: f.userId,
        cursor: null,
      })
    ).toEqual({ skipped: 0 })

    expect(await roomRow(f, id)).toMatchObject({
      _id: before?._id,
      authorUsername: atLimit.handle,
      authorName: 'n'.repeat(49),
    })
    expect(
      (await f.t.run((ctx) => ctx.db.get(id)))?.authorAvatar
    ).toBeUndefined()
  })

  test('leaves matching article and discovery rows without a write', async () => {
    const f = await fixture(atLimit)
    const id = await seedArticle(f, atLimit, true)
    await f.t.mutation(internal.articles.refreshArticleDiscovery, { ids: [id] })
    const { _handler } = syncAuthorHandle as unknown as {
      _handler(
        ctx: MutationCtx,
        args: { userId: Id<'users'>; cursor: string | null }
      ): Promise<{ skipped: number }>
    }
    await f.t.run(async (ctx) => {
      const patch = vi.spyOn(ctx.db, 'patch')
      const insert = vi.spyOn(ctx.db, 'insert')
      const remove = vi.spyOn(ctx.db, 'delete')
      expect(await _handler(ctx, { userId: f.userId, cursor: null })).toEqual({
        skipped: 0,
      })
      expect(patch).not.toHaveBeenCalled()
      expect(insert).not.toHaveBeenCalled()
      expect(remove).not.toHaveBeenCalled()
    })
  })

  test('removes an unlistable discovery row even when the article link matches', async () => {
    const f = await fixture(atLimit)
    const id = await seedArticle(f, atLimit, true)
    await f.t.mutation(internal.articles.refreshArticleDiscovery, { ids: [id] })
    expect(await roomRow(f, id)).toBeTruthy()
    await f.t.run((ctx) => ctx.db.patch(id, { published: false }))

    await f.t.mutation(internal.handles.syncAuthorHandle, {
      userId: f.userId,
      cursor: null,
    })

    expect(await roomRow(f, id)).toBeNull()
  })
})

function roomRow(f: Fixture, articleId: Id<'articles'>) {
  return f.t.run((ctx) =>
    ctx.db
      .query('readingRoomArticles')
      .withIndex('by_article', (q) => q.eq('articleId', articleId))
      .unique()
  )
}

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

  test('refresh writes a mixed batch and counts the link it leaves untouched', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const f = await fixture(overCeiling)
    const valid = await seedArticle(f, atLimit, true)
    const legacy = await seedArticle(f, atLimit, true)
    const refresh = (ids: Id<'articles'>[]) =>
      f.t.mutation(internal.articles.refreshArticleDiscovery, { ids })
    await refresh([legacy])
    const preserved = await roomRow(f, legacy)
    await f.t.run(async (ctx) => {
      await ctx.db.patch(valid, { tags: ['notebook'] })
      await ctx.db.patch(legacy, {
        authorUsername: overCeiling.handle,
        title: 'Lighthouse revisited',
        tags: ['lantern'],
      })
    })
    expect(await refresh([valid, legacy])).toEqual({ updated: 2, skipped: 1 })
    expect(await roomRow(f, valid)).toMatchObject({
      authorUsername: atLimit.handle,
    })
    expect(await roomRow(f, legacy)).toEqual(preserved)
    const { legacyArticle, tags } = await f.t.run(async (ctx) => ({
      legacyArticle: await ctx.db.get(legacy),
      tags: (await ctx.db.query('articleTagLinks').collect())
        .map(({ tag }) => tag)
        .sort(),
    }))
    expect(legacyArticle?.searchContent).toContain('revisited')
    expect(tags).toEqual(['lantern', 'notebook'])
    expect(log.mock.calls).toEqual([
      ['articles.refreshArticleDiscovery', { skipped: 1 }],
    ])
    const extra = { ids: [legacy], authorUsername: atLimit.handle }
    await expect(
      f.t.mutation(internal.articles.refreshArticleDiscovery, extra)
    ).rejects.toThrow()
  })

  test('backfill checkpoints a mixed page, schedules the remainder, and becomes a no-op', async () => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const f = await fixture(atLimit)
    const valid = await seedArticle(f, atLimit, true)
    const legacy = await seedArticle(f, overCeiling, true)
    const rest = await Promise.all(
      Array.from({ length: 7 }, () => seedArticle(f, atLimit, true))
    )
    const state = () =>
      f.t.run((ctx) => ctx.db.query('readingRoomIndexState').unique())
    const scheduled = () =>
      f.t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())
    const backfill = () => f.t.mutation(internal.readingRoomIndex.backfill, {})

    expect(await backfill()).toEqual({ complete: false, skipped: 1 })
    expect((await state())?.cursor).toEqual(expect.any(String))
    const firstRow = await roomRow(f, valid)
    expect(firstRow).toBeTruthy()
    expect(await roomRow(f, legacy)).toBeNull()
    expect(await roomRow(f, rest[6]!)).toBeNull()
    expect(await scheduled()).toHaveLength(1)
    expect(log.mock.calls).toEqual([
      ['readingRoomIndex.backfill', { skipped: 1 }],
    ])

    expect(await backfill()).toEqual({ complete: true, skipped: 0 })
    expect(await state()).toMatchObject({ complete: true, cursor: null })
    expect(await roomRow(f, rest[6]!)).toBeTruthy()
    expect(await roomRow(f, valid)).toEqual(firstRow)
    // The queued continuation and the periodic cron use this same entry point.
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await backfill()).toEqual({ complete: true, skipped: 0 })
    expect(await scheduled()).toHaveLength(1)
    expect(log).toHaveBeenCalledTimes(1)
  })

  test.each(['refresh', 'backfill', 'scheduled handle sync'] as const)(
    '%s removes an unlistable row with an over-ceiling handle',
    async (writer) => {
      const f = await fixture(overCeiling)
      const id = await seedArticle(f, atLimit, true)
      const refresh = () =>
        f.t.mutation(internal.articles.refreshArticleDiscovery, { ids: [id] })
      await refresh()
      expect(await roomRow(f, id)).toBeTruthy()
      await f.t.run((ctx) =>
        ctx.db.patch(id, {
          authorUsername: overCeiling.handle,
          ...(writer === 'backfill'
            ? { title: 'Untitled' }
            : { published: false }),
        })
      )
      if (writer === 'backfill') {
        expect(
          await f.t.mutation(internal.readingRoomIndex.backfill, {})
        ).toEqual({
          complete: true,
          skipped: 0,
        })
      } else if (writer === 'scheduled handle sync') {
        expect(
          await f.t.mutation(internal.handles.syncAuthorHandle, {
            userId: f.userId,
            cursor: null,
          })
        ).toEqual({ skipped: 0 })
      } else {
        expect(await refresh()).toEqual({ updated: 1, skipped: 0 })
      }
      expect(await roomRow(f, id)).toBeNull()
      expect(
        await f.t.run((ctx) => ctx.db.query('readingRoomWriters').collect())
      ).toEqual([])
    }
  )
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
        forAccount: f.userId,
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
    const args = { articleId, ...selection, forAccount: f.userId }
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
