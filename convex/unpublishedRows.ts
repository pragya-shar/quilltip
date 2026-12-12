import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { internalAction, internalQuery } from './_generated/server'
import { getPublishedArticle } from './lib/publishedArticle'

// Four records plus their articles use at most 8 MiB, half the query read limit.
const PAGE_SIZE = 4
const TABLES = ['highlights', 'articleNFTs', 'tips'] as const
const primaryCount = {
  highlights: 'highlights',
  articleNFTs: 'collectibles',
  tips: 'tips',
} as const

const count = v.object({ rows: v.number(), notPublished: v.number() })
const counts = v.object({
  highlights: count,
  publicHighlights: count,
  collectibles: count,
  v1CollectiblesByOwner: count,
  tips: count,
})
const pageResult = v.object({
  counts,
  continueCursor: v.string(),
  isDone: v.boolean(),
})

function emptyCounts(): typeof counts.type {
  return {
    highlights: { rows: 0, notPublished: 0 },
    publicHighlights: { rows: 0, notPublished: 0 },
    collectibles: { rows: 0, notPublished: 0 },
    v1CollectiblesByOwner: { rows: 0, notPublished: 0 },
    tips: { rows: 0, notPublished: 0 },
  }
}

function addRow(bucket: typeof count.type, published: boolean) {
  bucket.rows++
  if (!published) bucket.notPublished++
}

export const unpublishedRowPage = internalQuery({
  args: {
    table: v.union(
      v.literal('highlights'),
      v.literal('articleNFTs'),
      v.literal('tips')
    ),
    cursor: v.union(v.string(), v.null()),
  },
  returns: pageResult,
  handler: async (ctx, { table, cursor }) => {
    const page = await ctx.db
      .query(table)
      .paginate({ cursor, numItems: PAGE_SIZE })
    if (
      page.pageStatus === 'SplitRequired' ||
      page.pageStatus === 'SplitRecommended'
    ) {
      throw new Error(
        'A page was not read in full, so the count stops without a result.'
      )
    }

    const result = emptyCounts()
    const publication = new Map<Id<'articles'>, boolean>()
    for (const row of page.page) {
      let published = publication.get(row.articleId)
      if (published === undefined) {
        published = (await getPublishedArticle(ctx, row.articleId)) !== null
        publication.set(row.articleId, published)
      }
      addRow(result[primaryCount[table]], published)
      if ('isPublic' in row && row.isPublic && row.removedAt === undefined) {
        addRow(result.publicHighlights, published)
      }
      if (
        'tokenId' in row &&
        row.contractVersion !== 'v2' &&
        row.currentOwner !== undefined
      ) {
        addRow(result.v1CollectiblesByOwner, published)
      }
    }
    return {
      counts: result,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    }
  },
})

/** Counts historical rows whose articles are unpublished or missing. */
export const countUnpublishedArticleRows = internalAction({
  args: {},
  returns: counts,
  handler: async (ctx) => {
    const total = emptyCounts()
    for (const table of TABLES) {
      let cursor: string | null = null
      for (;;) {
        const page: typeof pageResult.type = await ctx.runQuery(
          internal.unpublishedRows.unpublishedRowPage,
          { table, cursor }
        )
        for (const name of Object.keys(total) as Array<keyof typeof total>) {
          total[name].rows += page.counts[name].rows
          total[name].notPublished += page.counts[name].notPublished
        }
        if (page.isDone) break
        cursor = page.continueCursor
      }
    }
    return total
  },
})
