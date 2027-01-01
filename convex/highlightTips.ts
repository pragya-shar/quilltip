import { historyTips } from './lib/moneyViews'
import { accountsOnce } from './lib/enrich'
import { getTipArticleSummary } from './lib/tipArticleSummary'
import { internalQuery, query } from './_generated/server'
import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import type { Doc } from './_generated/dataModel'
import { roundCents } from './lib/authorEarnings'
import {
  AGGREGATE_LIMIT,
  LIST_LIMIT,
  clampPageSize,
  contractVersionOf,
  countByVersion,
  countsAsPaid,
  decodedCents,
  isSettledTabTip,
  ownTipFields,
  ownTipRow,
  paidToExpectedAuthor,
  receivedHighlightTipValidator,
  receivedTipFields,
  sumBaseUnitsByToken,
  tipperKey,
  withWriterNow,
} from './lib/tipReads'
import { v } from 'convex/values'
import { getAuthUserId } from './lib/liveSession'
import { verifiedStellarAddress } from './lib/walletVerification'

/**
 * Aggregate stats for one highlight: paid v1 and v2 tips. Reads at most
 * `AGGREGATE_LIMIT` rows; `complete` is false beyond that. Internal, like the
 * two below: the totals are amounts, which stay private. Readers see that a
 * passage resonated through `passages` (counts only).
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
 * Aggregate highlight groups for an article heatmap: paid v1 and v2 tips,
 * grouped by highlight. Raw tipper or Stellar data is never returned. Reads at
 * most `AGGREGATE_LIMIT` rows (newest first).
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
 * Rows are labelled by `contractVersion`. At most `LIST_LIMIT` rows; use
 * `listMySent` to page.
 */
export const getByTipper = query({
  args: {},
  handler: async (ctx) => {
    const tipperId = await getAuthUserId(ctx)
    if (!tipperId) return []

    const tips = await ctx.db
      .query('highlightTips')
      .withIndex('by_tipper', (q) => q.eq('tipperId', tipperId))
      .order('desc')
      .take(LIST_LIMIT)
    const accountOf = accountsOnce(ctx)
    const named = await Promise.all(
      tips.map((tip) => withWriterNow(tip, accountOf))
    )

    return await Promise.all(
      (await historyTips(ctx, named, 'sent')).map(async (tip) => ({
        ...ownTipRow(tip),
        contractVersion: contractVersionOf(tip),
        sourceArticle: await getTipArticleSummary(
          ctx,
          tip.articleId,
          accountOf
        ),
      }))
    )
  },
})

/** Paginated highlight tipping history of the caller (every status). */
export const listMySent = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const tipperId = await getAuthUserId(ctx)
    if (!tipperId) return { page: [], isDone: true, continueCursor: '' }
    const result = await ctx.db
      .query('highlightTips')
      .withIndex('by_tipper', (q) => q.eq('tipperId', tipperId))
      .order('desc')
      .paginate({
        ...args.paginationOpts,
        numItems: clampPageSize(args.paginationOpts.numItems),
      })
    const page = await Promise.all(
      (await historyTips(ctx, result.page, 'sent')).map(async (tip) => ({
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
  returns: v.array(receivedHighlightTipValidator),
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
      (await historyTips(ctx, tips, 'received')).map(async (tip) => ({
        _id: tip._id,
        ...receivedTipFields(tip, authorId),
        highlightText: tip.highlightText,
        sourceArticle: await getTipArticleSummary(ctx, tip.articleId),
      }))
    )
  },
})

/** Paginated highlight tips received by the caller (paid rows only). */
export const listMyReceived = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(receivedHighlightTipValidator),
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
      (
        await historyTips(
          ctx,
          result.page.filter((tip) =>
            paidToExpectedAuthor(tip, verifiedStellarAddress(user))
          ),
          'received'
        )
      ).map(async (tip) => ({
        _id: tip._id,
        ...receivedTipFields(tip, authorId),
        highlightText: tip.highlightText,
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
 */
export const getArticleStats = internalQuery({
  args: {
    articleId: v.id('articles'),
    sinceMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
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

    const totalAmountCents = roundCents(
      tips.reduce((sum, tip) => sum + tip.amountCents, 0)
    )
    const topHighlights = groupByHighlight(tips)
      .sort((a, b) => b.totalAmountCents - a.totalAmountCents)
      .slice(0, 10)

    return {
      totalTips: tips.length,
      totalAmountCents,
      totalAmountUsd: totalAmountCents / 100,
      uniqueTippers: new Set(tips.map(tipperKey)).size,
      topHighlights,
      byVersion: countByVersion(tips),
      grossBaseUnits: sumBaseUnitsByToken(tips),
      complete,
    }
  },
})

const HOUR_MS = 60 * 60 * 1_000
const HOURS_IN_DAY = 24
// Keep room for the article, author and last row the pagination limit crosses.
const PASSAGE_STATS_BYTES = 8 * 1024 * 1024

function paidPassageMatches(tip: Doc<'highlightTips'>): boolean {
  if (contractVersionOf(tip) === 'v1' || isSettledTabTip(tip)) return true
  const paidKey = tip.onChainHighlightKey
  if (paidKey === undefined) return tip.status === 'CONFIRMED'
  return paidKey !== null && paidKey === tip.chainHighlightKey
}

/** Ranked tips paid to the caller on one of their published articles. */
export const getOwnArticlePassageStats = query({
  args: {
    articleId: v.id('articles'),
    window: v.union(v.literal('all'), v.literal('7d'), v.literal('30d')),
    asOfHour: v.number(),
  },
  returns: v.union(
    v.null(),
    v.object({
      complete: v.boolean(),
      totalTips: v.number(),
      uniqueTippers: v.number(),
      totalAmountCents: v.number(),
      topHighlights: v.array(
        v.object({
          highlightId: v.string(),
          text: v.string(),
          startOffset: v.number(),
          endOffset: v.number(),
          tipCount: v.number(),
          totalAmountCents: v.number(),
        })
      ),
    })
  ),
  handler: async (ctx, { articleId, window, asOfHour }) => {
    const caller = await getAuthUserId(ctx)
    if (!caller) return null
    const article = await ctx.db.get(articleId)
    if (!article?.published || article.authorId !== caller) return null
    const author = await ctx.db.get(caller)
    if (!author) return null
    const address = verifiedStellarAddress(author)
    if (!Number.isSafeInteger(asOfHour) || asOfHour < 0) return null
    const batch = await ctx.db
      .query('highlightTips')
      .withIndex('by_article', (q) => q.eq('articleId', articleId))
      .order('desc')
      .paginate({
        cursor: null,
        numItems: AGGREGATE_LIMIT + 1,
        maximumRowsRead: AGGREGATE_LIMIT + 1,
        maximumBytesRead: PASSAGE_STATS_BYTES,
      })
    // The client hour refreshes the subscription. The date range is derived
    // from the server clock so a caller cannot move the window.
    const since =
      window === 'all'
        ? 0
        : (Math.floor(Date.now() / HOUR_MS) -
            (window === '7d' ? 7 : 30) * HOURS_IN_DAY) *
          HOUR_MS
    const tips = batch.page
      .slice(0, AGGREGATE_LIMIT)
      .filter(
        (tip) =>
          tip.authorId === caller &&
          tip.createdAt >= since &&
          paidToExpectedAuthor(tip, address) &&
          paidPassageMatches(tip)
      )
    const topHighlights = groupByHighlight(tips, decodedCents)
      .sort((a, b) => b.totalAmountCents - a.totalAmountCents)
      .slice(0, 10)
      .map(({ grossBaseUnits: _, ...passage }) => passage)
    return {
      complete:
        batch.isDone &&
        batch.page.length <= AGGREGATE_LIMIT &&
        batch.pageStatus !== 'SplitRequired',
      totalTips: tips.length,
      uniqueTippers: new Set(tips.map(tipperKey)).size,
      totalAmountCents: roundCents(
        tips.reduce((sum, tip) => sum + decodedCents(tip), 0)
      ),
      topHighlights,
    }
  },
})

type HighlightGroup = {
  highlightId: string
  text: string
  startOffset: number
  endOffset: number
  totalAmountCents: number
  tipCount: number
  grossBaseUnits: Record<string, string>
}

function groupByHighlight(
  tips: Doc<'highlightTips'>[],
  cents: (tip: Doc<'highlightTips'>) => number = (tip) => tip.amountCents
): HighlightGroup[] {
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
      entry.group.totalAmountCents + cents(tip)
    )
    entry.group.tipCount += 1
    entry.rows.push(tip)
  }
  return [...groups.values()].map(({ group, rows }) => ({
    ...group,
    grossBaseUnits: sumBaseUnitsByToken(rows),
  }))
}
