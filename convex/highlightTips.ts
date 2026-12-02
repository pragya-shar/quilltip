import { getTipArticleSummary } from './lib/tipArticleSummary'
import { internalQuery, query } from './_generated/server'
import { paginationOptsValidator } from 'convex/server'
import type { Doc } from './_generated/dataModel'
import { enrichWithUser } from './lib/enrich'
import { roundCents } from './lib/authorEarnings'
import {
  AGGREGATE_LIMIT,
  LIST_LIMIT,
  SENT_READ_LIMIT,
  clampPageSize,
  notUnacceptedTabRow,
  sentPageOptions,
  contractVersionOf,
  countByVersion,
  countsAsPaid,
  ownTipFields,
  paidToExpectedAuthor,
  sumBaseUnitsByToken,
} from './lib/tipReads'
import { v } from 'convex/values'
import { getAuthUserId } from '@convex-dev/auth/server'
import { verifiedStellarAddress } from './lib/walletVerification'

/**
 * Aggregate stats for one highlight: paid v1 and v2 tips. Reads at most
 * `AGGREGATE_LIMIT` rows; `complete` is false beyond that. Internal, like
 * `getByArticle`: the totals are amounts, and no screen reads them. Readers
 * see passage counts through `getArticleStats`.
 */
export const getByHighlight = internalQuery({
  args: {
    highlightId: v.string(),
  },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query('highlightTips')
      .withIndex('by_highlight', (q) => q.eq('highlightId', args.highlightId))
      .take(AGGREGATE_LIMIT + 1)
    const tips = rows.slice(0, AGGREGATE_LIMIT).filter(countsAsPaid)
    const totalAmountCents = roundCents(
      tips.reduce((sum, tip) => sum + tip.amountCents, 0)
    )
    return {
      tipCount: tips.length,
      totalAmountCents,
      totalAmountUsd: totalAmountCents / 100,
      byVersion: countByVersion(tips),
      grossBaseUnits: sumBaseUnitsByToken(tips),
      complete: rows.length <= AGGREGATE_LIMIT,
    }
  },
})

/**
 * An article's paid v1 and v2 passage tips, grouped by highlight, with their
 * amounts. Reads at most `AGGREGATE_LIMIT` rows (newest first). Internal: no
 * screen reads it.
 */
export const getByArticle = internalQuery({
  args: {
    articleId: v.id('articles'),
  },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query('highlightTips')
      .withIndex('by_article', (q) => q.eq('articleId', args.articleId))
      .order('desc')
      .take(AGGREGATE_LIMIT)
    return groupByHighlight(rows.filter(countsAsPaid)).map((group) => ({
      highlightId: group.highlightId,
      highlightText: group.text,
      startOffset: group.startOffset,
      endOffset: group.endOffset,
      totalAmountCents: group.totalAmountCents,
      tipCount: group.tipCount,
      grossBaseUnits: group.grossBaseUnits,
    }))
  },
})

/**
 * The caller's highlight tipping history. Intentionally returns rows in every
 * status (v1 PENDING / CONFIRMED / FAILED, v2 PREPARED to EXPIRED) so the
 * tipper sees in-flight and rejected tips — do NOT add a status filter here.
 * The one exception is a tab tip that was never accepted
 * (`notUnacceptedTabRow`, #739), left out inside the indexed scan before the
 * limit: at most `LIST_LIMIT` rows to show and `SENT_READ_LIMIT` rows read.
 * Rows are labelled by `contractVersion`. Use `listMySent` to page.
 */
export const getByTipper = query({
  args: {},
  handler: async (ctx) => {
    const tipperId = await getAuthUserId(ctx)
    if (!tipperId) return []

    const { page: tips } = await ctx.db
      .query('highlightTips')
      .withIndex('by_tipper', (q) => q.eq('tipperId', tipperId))
      .order('desc')
      .filter(notUnacceptedTabRow)
      .paginate({
        cursor: null,
        numItems: LIST_LIMIT,
        maximumRowsRead: SENT_READ_LIMIT,
      })
    return await Promise.all(
      tips.map(async (tip) => ({
        ...tip,
        contractVersion: contractVersionOf(tip),
        sourceArticle: await getTipArticleSummary(ctx, tip.articleId),
      }))
    )
  },
})

/**
 * Paginated highlight tipping history of the caller (every status but
 * unaccepted tab tips). A page reads at most `SENT_READ_LIMIT` rows, so it can
 * end at that cap with fewer than `numItems` rows, even none, and `isDone`
 * false. No client pages this list today; a caller that does must keep
 * offering more while `isDone` is false, whatever the length of the last page.
 */
export const listMySent = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const tipperId = await getAuthUserId(ctx)
    if (!tipperId) return { page: [], isDone: true, continueCursor: '' }
    const result = await ctx.db
      .query('highlightTips')
      .withIndex('by_tipper', (q) => q.eq('tipperId', tipperId))
      .order('desc')
      .filter(notUnacceptedTabRow)
      .paginate(sentPageOptions(args.paginationOpts))
    const page = await Promise.all(
      result.page.map(async (tip) => ({
        ...ownTipFields(tip),
        highlightId: tip.highlightId,
        highlightText: tip.highlightText,
        sourceArticle: await getTipArticleSummary(ctx, tip.articleId),
      }))
    )
    return { ...result, page }
  },
})

/**
 * Highlight tips received by the caller: paid v1 and v2 rows whose payment
 * reached the caller (a v2 `MISMATCH` only when the on-chain author address is
 * the caller's linked address). Mirrors tips.getUserReceivedTips. At most
 * `LIST_LIMIT` rows; use `listMyReceived` to page.
 */
export const getByAuthor = query({
  args: {},
  handler: async (ctx) => {
    const authorId = await getAuthUserId(ctx)
    if (!authorId) return []
    const user = await ctx.db.get(authorId)

    const rows = await ctx.db
      .query('highlightTips')
      .withIndex('by_author', (q) => q.eq('authorId', authorId))
      .order('desc')
      .take(AGGREGATE_LIMIT)
    const tips = rows
      .filter((tip) => paidToExpectedAuthor(tip, verifiedStellarAddress(user)))
      .slice(0, LIST_LIMIT)
    return await Promise.all(
      tips.map(async (tip) => ({
        ...tip,
        contractVersion: contractVersionOf(tip),
        sourceArticle: await getTipArticleSummary(ctx, tip.articleId),
      }))
    )
  },
})

/** Paginated highlight tips received by the caller (paid rows only). */
export const listMyReceived = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const authorId = await getAuthUserId(ctx)
    if (!authorId) return { page: [], isDone: true, continueCursor: '' }
    const user = await ctx.db.get(authorId)
    const result = await ctx.db
      .query('highlightTips')
      .withIndex('by_author', (q) => q.eq('authorId', authorId))
      .order('desc')
      .paginate({
        ...args.paginationOpts,
        numItems: clampPageSize(args.paginationOpts.numItems),
      })
    const page = await Promise.all(
      result.page
        .filter((tip) =>
          paidToExpectedAuthor(tip, verifiedStellarAddress(user))
        )
        .map(async (tip) => ({
          ...ownTipFields(tip),
          highlightId: tip.highlightId,
          highlightText: tip.highlightText,
          tipper: await enrichWithUser(ctx, tip.tipperId),
          sourceArticle: await getTipArticleSummary(ctx, tip.articleId),
        }))
    )
    return { ...result, page }
  },
})

/**
 * Aggregate stats for an article's highlight tips: paid v1 and v2 rows, so the
 * numbers match what the heatmap displays. Reads at most `AGGREGATE_LIMIT`
 * rows; `complete` is false beyond that.
 *
 * Amounts go only to the article's writer, by the server's auth: the totals,
 * `grossBaseUnits` and each top passage's `totalAmountCents`, with the top
 * passages ordered by amount. Everyone else, signed out too, gets counts
 * (`totalTips`, `uniqueTippers`, `byVersion`, each passage's `tipCount`), the
 * amount fields as null, and the top passages ordered by count.
 */
export const getArticleStats = query({
  args: {
    articleId: v.id('articles'),
    sinceMs: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ArticlePassageStats> => {
    const rows = await ctx.db
      .query('highlightTips')
      .withIndex('by_article', (q) => q.eq('articleId', args.articleId))
      .order('desc')
      .take(AGGREGATE_LIMIT + 1)
    const complete = rows.length <= AGGREGATE_LIMIT
    const tips = rows
      .slice(0, AGGREGATE_LIMIT)
      .filter(countsAsPaid)
      .filter(
        (tip) => args.sinceMs === undefined || tip.createdAt >= args.sinceMs
      )

    const counts = {
      totalTips: tips.length,
      uniqueTippers: new Set(tips.map((tip) => tip.tipperId)).size,
      byVersion: countByVersion(tips),
      complete,
    }
    const groups = groupByHighlight(tips)

    const article = await ctx.db.get(args.articleId)
    const isWriter =
      !!article && (await getAuthUserId(ctx)) === article.authorId
    if (!isWriter) {
      // Ties keep the newest passage first (the rows are newest first).
      const topHighlights = groups
        .sort((a, b) => b.tipCount - a.tipCount)
        .slice(0, 10)
        .map((group) => ({
          highlightId: group.highlightId,
          text: group.text,
          startOffset: group.startOffset,
          endOffset: group.endOffset,
          tipCount: group.tipCount,
          totalAmountCents: null,
          grossBaseUnits: null,
        }))
      return {
        ...counts,
        totalAmountCents: null,
        totalAmountUsd: null,
        grossBaseUnits: null,
        topHighlights,
      }
    }

    const totalAmountCents = roundCents(
      tips.reduce((sum, tip) => sum + tip.amountCents, 0)
    )
    const topHighlights = groups
      .sort((a, b) => b.totalAmountCents - a.totalAmountCents)
      .slice(0, 10)
    return {
      ...counts,
      totalAmountCents,
      totalAmountUsd: totalAmountCents / 100,
      grossBaseUnits: sumBaseUnitsByToken(tips),
      topHighlights,
    }
  },
})

/** One top passage of `getArticleStats`; amounts are null for readers. */
export type PassageStats = {
  highlightId: string
  text: string
  startOffset: number
  endOffset: number
  tipCount: number
  totalAmountCents: number | null
  grossBaseUnits: Record<string, string> | null
}

/** `getArticleStats`: counts for everyone, amounts for the writer only. */
export type ArticlePassageStats = {
  totalTips: number
  uniqueTippers: number
  byVersion: { v1: number; v2: number }
  complete: boolean
  totalAmountCents: number | null
  totalAmountUsd: number | null
  grossBaseUnits: Record<string, string> | null
  topHighlights: PassageStats[]
}

type HighlightGroup = {
  highlightId: string
  text: string
  startOffset: number
  endOffset: number
  totalAmountCents: number
  tipCount: number
  grossBaseUnits: Record<string, string>
}

function groupByHighlight(tips: Doc<'highlightTips'>[]): HighlightGroup[] {
  const groups = new Map<
    string,
    { group: HighlightGroup; rows: Doc<'highlightTips'>[] }
  >()
  for (const tip of tips) {
    let entry = groups.get(tip.highlightId)
    if (!entry) {
      entry = {
        group: {
          highlightId: tip.highlightId,
          text: tip.highlightText,
          startOffset: tip.startOffset,
          endOffset: tip.endOffset,
          totalAmountCents: 0,
          tipCount: 0,
          grossBaseUnits: {},
        },
        rows: [],
      }
      groups.set(tip.highlightId, entry)
    }
    entry.group.totalAmountCents = roundCents(
      entry.group.totalAmountCents + tip.amountCents
    )
    entry.group.tipCount += 1
    entry.rows.push(tip)
  }
  return [...groups.values()].map(({ group, rows }) => ({
    ...group,
    grossBaseUnits: sumBaseUnitsByToken(rows),
  }))
}
