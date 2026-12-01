import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalAction, internalQuery } from './_generated/server'
import { requireCompletePage } from './lib/completePage'
import { getPublishedArticle } from './lib/publishedArticle'

/**
 * Read-only count of the rows whose article is not published, or no longer
 * exists (#972), for the release check before and after the deploy. The
 * highlight, collectible and tip reads name such an article no more; the
 * count shows how many rows that affects. A number above zero is expected
 * data, not a stop. Counts only: no id, title, slug or handle.
 *
 *   npx convex run unpublishedRows:countUnpublishedArticleRows
 *
 * The deployment is the one the CLI is pointed at; the function takes no
 * argument and writes nothing.
 */

/**
 * Rows per page. Each row reads its article too: a row and an article are
 * at most 1 MiB each, and a query may read 16 MiB. Four rows and their four
 * articles take at most half of that, which leaves the other half for the
 * query's own other reads and for a read added later, the rule of the other
 * counts (#946). A page Convex did not read in full stops the count
 * (`requireCompletePage`).
 */
export const UNPUBLISHED_ROWS_PAGE_SIZE = 4

const kind = v.object({ rows: v.number(), notPublished: v.number() })

/**
 * Each table and the kinds counted in it. A kind holds the rows it selects
 * and, of those, the rows whose article is not published or missing.
 */
const KINDS = {
  highlights: {
    // Every highlight.
    highlights: () => true,
    // What a read for another person returns: public and not removed.
    publicHighlights: (row: Doc<'highlights'>) =>
      row.isPublic && row.removedAt === undefined,
  },
  articleNFTs: {
    // Every collectible, v1 and v2.
    collectibles: () => true,
    // v1 rows the owner reads find through `currentOwner`.
    v1CollectiblesByOwner: (row: Doc<'articleNFTs'>) =>
      row.contractVersion !== 'v2' && row.currentOwner !== undefined,
  },
  // The sent and received tip reads both read these rows.
  tips: { tips: () => true },
} as const satisfies {
  [T in Table]: Record<string, (row: Doc<T>) => boolean>
}

type Table = 'highlights' | 'articleNFTs' | 'tips'
const TABLES = Object.keys(KINDS) as Table[]
const table = v.union(
  v.literal('highlights'),
  v.literal('articleNFTs'),
  v.literal('tips')
)

const counts = v.object({
  highlights: kind,
  publicHighlights: kind,
  collectibles: kind,
  v1CollectiblesByOwner: kind,
  tips: kind,
})
type Counts = typeof counts.type

const zero = (): Counts => ({
  highlights: { rows: 0, notPublished: 0 },
  publicHighlights: { rows: 0, notPublished: 0 },
  collectibles: { rows: 0, notPublished: 0 },
  v1CollectiblesByOwner: { rows: 0, notPublished: 0 },
  tips: { rows: 0, notPublished: 0 },
})

/** One page of one table, counted. Called by `countUnpublishedArticleRows`. */
export const unpublishedRowPage = internalQuery({
  args: { table, cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    counts,
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, { table, cursor }) => {
    // A page Convex did not read in full stops the count.
    const page = requireCompletePage(
      await ctx.db
        .query(table)
        .paginate({ cursor, numItems: UNPUBLISHED_ROWS_PAGE_SIZE })
    )
    const kinds = KINDS[table] as Record<
      string,
      (row: (typeof page.page)[number]) => boolean
    >
    const published = new Map<Id<'articles'>, boolean>()
    const result = zero()
    for (const row of page.page) {
      let named = published.get(row.articleId)
      if (named === undefined) {
        named = (await getPublishedArticle(ctx, row.articleId)) !== null
        published.set(row.articleId, named)
      }
      for (const [name, selects] of Object.entries(kinds)) {
        if (!selects(row)) continue
        const count = result[name as keyof Counts]
        count.rows += 1
        if (!named) count.notPublished += 1
      }
    }
    return {
      counts: result,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    }
  },
})

/** Every highlight, collectible and tip row, page by page. Counts only. */
export const countUnpublishedArticleRows = internalAction({
  args: {},
  returns: counts,
  handler: async (ctx) => {
    const total = zero()
    for (const table of TABLES) {
      let cursor: string | null = null
      for (;;) {
        const page: {
          counts: Counts
          continueCursor: string
          isDone: boolean
        } = await ctx.runQuery(internal.unpublishedRows.unpublishedRowPage, {
          table,
          cursor,
        })
        for (const name of Object.keys(total) as (keyof Counts)[]) {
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
