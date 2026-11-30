/**
 * The bounded read behind the browse ranking (lib/browseRanking.ts, #818).
 *
 * Convex limits one query's reads (convex 1.48.0, checked 2026-11-30):
 * CONVEX_BYTES_READ_LIMIT bytes and CONVEX_DOCUMENTS_READ_LIMIT documents.
 * The ranking keeps to RANKING_BYTE_BUDGET of the bytes, and stops counting
 * while the remaining budget is below RANKING_BYTE_RESERVE or the remaining
 * documents below RANKING_DOCUMENT_RESERVE: the candidates not counted then
 * fall outside the window and `rankingWindowShort` is set in the browse
 * meta, which reaches the client. No screen shows the flag today (not
 * built). The listing still loads.
 *
 * scripts/tips/browse-ranking.test.ts pins the worst case under the budget
 * for rows of the measured full shape (every field present, strings at 64
 * characters, a message at 500). Strings have no length cap in the schema,
 * so that pin is a bound for rows up to that shape only; the run-time byte
 * guard below is the real protection.
 *
 * Rule T is checked per row (#923): the writer and the tipper of each row
 * read are looked up by ID, once per request, inside the same guard. So the
 * rule holds at any number of flagged accounts, and no read comes before
 * the first budget check.
 */
import type { Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import {
  RANKING_ROWS_PER_ARTICLE,
  SHIPPED_RANKING_RULES,
  type RankingMeta,
  type RankingRules,
  type RankingTally,
} from './browseRanking'
import { tallyArticleTips } from './browseRankingTally'

const MiB = 1024 * 1024
/** Convex's bytes read per query. */
export const CONVEX_BYTES_READ_LIMIT = 16 * MiB
/** Convex's documents read per query. */
export const CONVEX_DOCUMENTS_READ_LIMIT = 32_000
/** The ranking's share of the bytes: half, the rest for the listing. */
export const RANKING_BYTE_BUDGET = 8 * MiB
/** Counting stops below this many bytes left. */
export const RANKING_BYTE_RESERVE =
  CONVEX_BYTES_READ_LIMIT - RANKING_BYTE_BUDGET
/** Tip rows read per article at most, across both tables. */
const TIP_ROWS_PER_ARTICLE = RANKING_ROWS_PER_ARTICLE + 1
/** Users read per article at most: the writer and one tipper per row. */
export const RANKING_USERS_PER_ARTICLE = TIP_ROWS_PER_ARTICLE + 1
/** Documents read per article at most. */
export const RANKING_DOCUMENTS_PER_ARTICLE =
  TIP_ROWS_PER_ARTICLE + RANKING_USERS_PER_ARTICLE
/** Counting stops below this many documents left: one article and room. */
export const RANKING_DOCUMENT_RESERVE = RANKING_DOCUMENTS_PER_ARTICLE + 100

export type WindowArticle = { id: Id<'articles'>; authorId: Id<'users'> }

/** True while the query may still count one more article. */
async function hasRankingBudget(ctx: QueryCtx): Promise<boolean> {
  try {
    const { bytesRead, documentsRead } = await ctx.meta.getTransactionMetrics()
    return (
      bytesRead.remaining >= RANKING_BYTE_RESERVE &&
      documentsRead.remaining >= RANKING_DOCUMENT_RESERVE
    )
  } catch {
    // No metrics, no counting: the listing loads without tip ranks.
    return false
  }
}

/**
 * Whether a user carries the test flag, read by ID once per request. A user
 * who no longer exists is not flagged (their tips count, as before).
 */
async function isTestAccount(
  ctx: QueryCtx,
  id: Id<'users'>,
  seen: Map<string, boolean>
): Promise<boolean> {
  const known = seen.get(id)
  if (known !== undefined) return known
  const flagged = (await ctx.db.get(id))?.isTestAccount === true
  seen.set(id, flagged)
  return flagged
}

/**
 * The flagged accounts among an article's writer and tippers. The tippers
 * are not read when the writer is flagged: the article then counts nothing.
 */
async function flaggedAmong(
  ctx: QueryCtx,
  authorId: Id<'users'>,
  rows: readonly { tipperId: Id<'users'> }[],
  seen: Map<string, boolean>
): Promise<Set<string>> {
  if (await isTestAccount(ctx, authorId, seen)) return new Set([authorId])
  const flagged = new Set<string>()
  for (const { tipperId } of rows) {
    if (await isTestAccount(ctx, tipperId, seen)) flagged.add(tipperId)
  }
  return flagged
}

/**
 * Count the window's articles, newest first, while the budget lasts. Each
 * reads at most RANKING_ROWS_PER_ARTICLE + 1 rows: article tips first, then
 * passage tips up to the same shared bound, newest rows first in each table
 * (#923), so above the bound the count covers the most recent tips.
 */
export async function readRankingTallies(
  ctx: QueryCtx,
  window: readonly WindowArticle[],
  rules: RankingRules = SHIPPED_RANKING_RULES
): Promise<{ tallies: Map<string, RankingTally>; meta: RankingMeta }> {
  const tallies = new Map<string, RankingTally>()
  const meta: RankingMeta = {}
  const seen = new Map<string, boolean>()
  for (const article of window) {
    if (!(await hasRankingBudget(ctx))) {
      meta.rankingWindowShort = true
      break
    }
    const take = TIP_ROWS_PER_ARTICLE
    const articleRows = await ctx.db
      .query('tips')
      .withIndex('by_article', (q) => q.eq('articleId', article.id))
      .order('desc')
      .take(take)
    const passageRows =
      rules.includePassageTips && articleRows.length < take
        ? await ctx.db
            .query('highlightTips')
            .withIndex('by_article', (q) => q.eq('articleId', article.id))
            .order('desc')
            .take(take - articleRows.length)
        : []
    const testAccountIds = rules.excludeTestAccounts
      ? await flaggedAmong(
          ctx,
          article.authorId,
          [...articleRows, ...passageRows],
          seen
        )
      : null
    const tally = tallyArticleTips({
      authorId: article.authorId,
      articleRows,
      passageRows,
      testAccountIds,
      rules,
    })
    if (!tally.complete) meta.rankingIncomplete = true
    tallies.set(article.id, tally)
  }
  return { tallies, meta }
}
