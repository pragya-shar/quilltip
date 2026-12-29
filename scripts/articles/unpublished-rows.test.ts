/// <reference types="vite/client" />
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { QueryCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import {
  countUnpublishedArticleRows,
  unpublishedRowPage,
} from '../../convex/unpublishedRows'

const modules = import.meta.glob('../../convex/**/*.ts')

test('the audit query and action are internal', () => {
  for (const fn of [unpublishedRowPage, countUnpublishedArticleRows]) {
    expect(fn).toHaveProperty('isInternal', true)
    expect(fn).not.toHaveProperty('isPublic', true)
  }
})
const history = { articleTitle: 'Original title', articleSlug: 'original-slug' }
const current = {
  title: 'Current title',
  slug: 'current-slug',
  authorUsername: 'writer',
}
const privateFields = {
  title: 'Private title',
  slug: 'private-slug',
  authorUsername: 'private-handle',
  excerpt: 'Private excerpt',
  coverImage: 'https://example.test/private-cover.png',
}

async function seed() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const timestamps = { createdAt: 1, updatedAt: 1 }
    const author = await ctx.db.insert('users', {
      username: 'writer',
      ...timestamps,
    })
    const reader = await ctx.db.insert('users', {
      username: 'reader',
      ...timestamps,
    })
    const article = await ctx.db.insert('articles', {
      ...current,
      authorId: author,
      published: true,
      content: {},
      ...timestamps,
    })
    return { author, reader, article }
  })
  const { author, reader, article } = ids
  const as = (user: typeof reader) => testReader(t, user)

  async function addRows(articleId: typeof article) {
    await t.run(async (ctx) => {
      for (const [isPublic, removedAt] of [
        [true, undefined],
        [false, undefined],
        [true, 2],
      ] as const) {
        await ctx.db.insert('highlights', {
          ...history,
          articleId,
          articleAuthor: 'writer',
          userId: reader,
          text: 'A saved line',
          startOffset: 0,
          endOffset: 12,
          startContainerPath: '0',
          endContainerPath: '0',
          highlightId: 'line-fixture',
          isPublic,
          removedAt,
          createdAt: 1,
          updatedAt: 1,
        })
      }
      for (const contractVersion of ['v1', 'v2'] as const) {
        await ctx.db.insert('articleNFTs', {
          articleId,
          tokenId: contractVersion,
          contractVersion,
          metadataUrl: 'https://example.test/collectible',
          mintedBy: author,
          currentOwner: reader,
          tipThreshold: 1000,
          mintedAt: 1,
          updatedAt: 1,
        })
      }
      await ctx.db.insert('tips', {
        ...history,
        articleId,
        tipperId: reader,
        authorId: author,
        amountUsd: 1,
        amountCents: 100,
        stellarTxId: 'fixture-confirmed',
        stellarNetwork: 'TESTNET',
        status: 'CONFIRMED',
        verifiedAt: 1,
        createdAt: 1,
        updatedAt: 1,
      })
    })
  }

  await addRows(article)
  return { t, ids, as, addRows }
}

test('sent and received history uses only the public article summary and retains the receipt', async () => {
  const { t, ids, as } = await seed()
  const legacy = () =>
    Promise.all([
      as(ids.reader).query(api.tips.getUserSentTips, {}),
      as(ids.author).query(api.tips.getUserReceivedTips, {}),
    ])
  const paginationOpts = { cursor: null, numItems: 10 }
  const paginated = async () => [
    (await as(ids.reader).query(api.tips.listMySentTips, { paginationOpts }))
      .page,
    (
      await as(ids.author).query(api.tips.listMyReceivedTips, {
        paginationOpts,
      })
    ).page,
  ]
  for (const rows of [...(await legacy()), ...(await paginated())]) {
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ sourceArticle: current })
  }

  await t.run((ctx) =>
    ctx.db.patch(ids.article, { ...privateFields, published: false })
  )
  for (const rows of [...(await legacy()), ...(await paginated())]) {
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      sourceArticle: null,
      amountCents: 100,
    })
    expect(rows[0]).not.toHaveProperty('article')
    for (const value of Object.values(privateFields)) {
      expect(JSON.stringify(rows)).not.toContain(value)
    }
  }
  const [sent, received] = await legacy()
  expect(sent[0]).toMatchObject(history)
  expect(received[0]).toMatchObject({ articleTitle: history.articleTitle })
})

test('saved passage and all four collectible reads remove current metadata for every caller', async () => {
  const { t, ids, as } = await seed()
  // Both have another article out, so anyone may list what they hold or made.
  await t.run(async (ctx) => {
    for (const authorId of [ids.reader, ids.author])
      await ctx.db.insert('articles', {
        ...current,
        slug: 'another',
        authorId,
        published: true,
        content: {},
        createdAt: 1,
        updatedAt: 1,
      })
  })
  const callers = [t, as(ids.reader), as(ids.author)]
  for (const published of [true, false, null]) {
    if (published === false) {
      await t.run((ctx) =>
        ctx.db.patch(ids.article, { ...privateFields, published })
      )
    }
    if (published === null) await t.run((ctx) => ctx.db.delete(ids.article))

    for (const caller of callers) {
      const owned = { ownerId: ids.reader }
      const minted = { userId: ids.author }
      const reads = await Promise.all([
        caller.query(api.highlights.getUserHighlights, { userId: ids.reader }),
        caller.query(api.nfts.getNFTsByOwner, owned),
        caller
          .query(api.nfts.getNFTsByOwnerPaginated, owned)
          .then(({ nfts }) => nfts),
        caller.query(api.nfts.getUserMintedNFTs, minted),
        caller
          .query(api.nfts.getUserMintedNFTsPaginated, minted)
          .then(({ nfts }) => nfts),
      ])
      const [highlights] = reads
      expect(highlights).toHaveLength(caller === callers[1] ? 2 : 1)
      expect(highlights[0]).toMatchObject({ ...history, text: 'A saved line' })
      for (const rows of reads) {
        expect(rows.length).toBeGreaterThan(0)
        for (const row of rows) {
          if (published) expect(row.article).toMatchObject(current)
          else expect(row.article).toBeNull()
        }
        for (const value of Object.values(privateFields)) {
          expect(JSON.stringify(rows)).not.toContain(value)
        }
      }
    }
  }
})

test('the operator audit returns only counts across pages, including missing articles', async () => {
  const { t, ids, addRows } = await seed()
  const missing = await t.run(async (ctx) => {
    const articleId = await ctx.db.insert('articles', {
      ...current,
      authorId: ids.author,
      published: true,
      content: {},
      createdAt: 1,
      updatedAt: 1,
    })
    await ctx.db.delete(articleId)
    return articleId
  })
  for (let i = 0; i < 4; i++) await addRows(missing)
  const audit = () =>
    t.action(internal.unpublishedRows.countUnpublishedArticleRows, {})
  const expected = (unavailable: number) => ({
    highlights: { rows: 15, notPublished: unavailable * 3 },
    publicHighlights: { rows: 5, notPublished: unavailable },
    collectibles: { rows: 10, notPublished: unavailable * 2 },
    v1CollectiblesByOwner: { rows: 5, notPublished: unavailable },
    tips: { rows: 5, notPublished: unavailable },
  })
  expect(await audit()).toEqual(expected(4))
  await t.run((ctx) =>
    ctx.db.patch(ids.article, { ...privateFields, published: false })
  )
  expect(await audit()).toEqual(expected(5))
  await t.run((ctx) => ctx.db.patch(ids.article, { published: true }))
  expect(await audit()).toEqual(expected(4))
})

test.each(['SplitRequired', 'SplitRecommended'] as const)(
  'the audit refuses a %s page',
  async (pageStatus) => {
    const paginate = vi.fn().mockResolvedValue({ page: [], pageStatus })
    const ctx = { db: { query: () => ({ paginate }) } } as unknown as QueryCtx
    const { _handler } = unpublishedRowPage as unknown as {
      _handler(
        ctx: QueryCtx,
        args: { table: 'tips'; cursor: null }
      ): Promise<unknown>
    }
    await expect(
      _handler(ctx, { table: 'tips', cursor: null })
    ).rejects.toThrow('A page was not read in full')
    expect(paginate).toHaveBeenCalledWith({ cursor: null, numItems: 4 })
  }
)
