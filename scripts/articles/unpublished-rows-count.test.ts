/// <reference types="vite/client" />
// The release count of rows whose article is not published or missing
// (#972): numbers only, every page read in full. In memory (convex-test);
// nothing reaches a deployment.
import { convexTest } from 'convex-test'
import { describe, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { INCOMPLETE_PAGE_ERROR } from '../../convex/lib/completePage'
import { UNPUBLISHED_ROWS_PAGE_SIZE } from '../../convex/unpublishedRows'

// When set, every page the count reads is reported as split, as Convex
// would report a page that read too much data.
const split = vi.hoisted(() => ({
  status: null as 'SplitRequired' | 'SplitRecommended' | null,
}))
vi.mock('../../convex/lib/completePage', async (load) => {
  const real = await load<typeof import('../../convex/lib/completePage')>()
  return {
    ...real,
    requireCompletePage: <
      T extends { pageStatus?: 'SplitRecommended' | 'SplitRequired' | null },
    >(
      result: T
    ) =>
      real.requireCompletePage(
        split.status ? { ...result, pageStatus: split.status } : result
      ),
  }
})

const modules = import.meta.glob('../../convex/**/*.ts')

// Words seeded into the rows; none may come back.
const NAMES = ['Kept words', 'kept-words', 'Hidden words', 'hidden-words']

async function seed() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const writer = await ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'count-writer',
      createdAt: 1,
      updatedAt: 1,
    })
    const reader = await ctx.db.insert('users', {
      email: 'reader@example.test',
      username: 'count-reader',
      createdAt: 1,
      updatedAt: 1,
    })
    const article = (title: string, slug: string, published: boolean) =>
      ctx.db.insert('articles', {
        title,
        slug,
        content: { type: 'doc', content: [] },
        tags: [],
        published,
        authorId: writer,
        authorUsername: 'count-writer',
        createdAt: 1,
        updatedAt: 1,
      })
    const published = await article('Kept words', 'kept-words', true)
    const unpublished = await article('Hidden words', 'hidden-words', false)
    const missing = await article('Gone words', 'gone-words', true)
    await ctx.db.delete(missing)

    let n = 0
    const highlight = (
      articleId: Id<'articles'>,
      isPublic: boolean,
      removed = false
    ) =>
      ctx.db.insert('highlights', {
        articleId,
        userId: reader,
        articleTitle: 'Stored title',
        articleSlug: 'stored-slug',
        articleAuthor: 'count-writer',
        text: 'a passage',
        startOffset: 0,
        endOffset: 9,
        startContainerPath: '0',
        endContainerPath: '0',
        highlightId: `h${++n}`,
        isPublic,
        ...(removed ? { removedAt: 2 } : {}),
        createdAt: 1,
        updatedAt: 1,
      })
    // Published: public, private, removed. Unpublished: public, private,
    // removed. Missing: public.
    for (const articleId of [published, unpublished]) {
      await highlight(articleId, true)
      await highlight(articleId, false)
      await highlight(articleId, true, true)
    }
    await highlight(missing, true)

    const collectible = (
      articleId: Id<'articles'>,
      fields: {
        contractVersion?: 'v1' | 'v2'
        currentOwner?: Id<'users'>
        ownerAddress?: string
      }
    ) =>
      ctx.db.insert('articleNFTs', {
        articleId,
        tokenId: String(++n),
        metadataUrl: `https://example.test/${n}`,
        mintedBy: writer,
        mintedAt: 1,
        updatedAt: 1,
        ...fields,
      })
    await collectible(published, {
      contractVersion: 'v1',
      currentOwner: reader,
    })
    await collectible(unpublished, {
      contractVersion: 'v1',
      currentOwner: reader,
    })
    // A record from before the version field: counted as v1.
    await collectible(missing, { currentOwner: reader })
    // v1 with no owner, and a v2 row owned by address: not by-owner v1 rows.
    await collectible(unpublished, { contractVersion: 'v1' })
    await collectible(unpublished, {
      contractVersion: 'v2',
      currentOwner: reader,
      ownerAddress: `G${'A'.repeat(55)}`,
    })

    const tip = (articleId: Id<'articles'>) =>
      ctx.db.insert('tips', {
        articleId,
        tipperId: reader,
        authorId: writer,
        articleTitle: 'Stored title',
        articleSlug: 'stored-slug',
        amountUsd: 1,
        amountCents: 100,
        status: 'CONFIRMED',
        createdAt: 1,
        updatedAt: 1,
      })
    for (const articleId of [published, published, unpublished, missing])
      await tip(articleId)
    return { writer, reader, published, unpublished, missing }
  })
  return { t, ids }
}

/** What the seed above holds, kind by kind. */
const SEEDED = {
  highlights: { rows: 7, notPublished: 4 },
  publicHighlights: { rows: 3, notPublished: 2 },
  collectibles: { rows: 5, notPublished: 4 },
  v1CollectiblesByOwner: { rows: 3, notPublished: 2 },
  tips: { rows: 4, notPublished: 2 },
}

describe('countUnpublishedArticleRows', () => {
  test('counts every kind as seeded, across pages', async () => {
    const { t } = await seed()
    // Highlights and collectibles take more than one page.
    expect(SEEDED.highlights.rows).toBeGreaterThan(UNPUBLISHED_ROWS_PAGE_SIZE)
    expect(SEEDED.collectibles.rows).toBeGreaterThan(UNPUBLISHED_ROWS_PAGE_SIZE)
    const result = await t.action(
      internal.unpublishedRows.countUnpublishedArticleRows,
      {}
    )
    expect(result).toEqual(SEEDED)
  })

  test('returns numbers only: no id, title, slug or handle', async () => {
    const { t, ids } = await seed()
    const text = JSON.stringify(
      await t.action(internal.unpublishedRows.countUnpublishedArticleRows, {})
    )
    for (const value of [
      ...NAMES,
      'count-writer',
      'count-reader',
      'Stored title',
      'stored-slug',
      ...Object.values(ids),
    ])
      expect(text).not.toContain(value)
    expect(text).toMatch(/^[{}":,a-zA-Z0-9]+$/)
  })

  test('publishing the article takes its rows out of the count', async () => {
    const { t, ids } = await seed()
    await t.run((ctx) => ctx.db.patch(ids.unpublished, { published: true }))
    const result = await t.action(
      internal.unpublishedRows.countUnpublishedArticleRows,
      {}
    )
    // Only the missing article's rows are left.
    expect(result).toEqual({
      highlights: { rows: 7, notPublished: 1 },
      publicHighlights: { rows: 3, notPublished: 1 },
      collectibles: { rows: 5, notPublished: 1 },
      v1CollectiblesByOwner: { rows: 3, notPublished: 1 },
      tips: { rows: 4, notPublished: 1 },
    })
  })

  test('an empty deployment counts zero', async () => {
    const t = convexTest(schema, modules)
    const result = await t.action(
      internal.unpublishedRows.countUnpublishedArticleRows,
      {}
    )
    for (const kind of Object.values(result))
      expect(kind).toEqual({ rows: 0, notPublished: 0 })
  })

  test('a page of the largest rows and their articles takes at most half the read limit', () => {
    const MiB = 1024 * 1024
    // A row and its article are at most 1 MiB each; a query reads at most 16 MiB.
    expect(UNPUBLISHED_ROWS_PAGE_SIZE).toBe(4)
    expect(UNPUBLISHED_ROWS_PAGE_SIZE * 2 * MiB).toBeLessThanOrEqual(
      (16 * MiB) / 2
    )
  })

  test.each(['SplitRequired', 'SplitRecommended'] as const)(
    '%s: a page not read in full stops the count with no result',
    async (status) => {
      const { t } = await seed()
      split.status = status
      try {
        let result: unknown = null
        const outcome = await t
          .action(internal.unpublishedRows.countUnpublishedArticleRows, {})
          .then(
            (value) => {
              result = value
              return 'returned'
            },
            (error: unknown) =>
              error instanceof Error ? error.message : String(error)
          )
        expect(result).toBeNull()
        expect(outcome).toContain(INCOMPLETE_PAGE_ERROR)
      } finally {
        split.status = null
      }
    }
  )
})
