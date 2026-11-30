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
 */
import type { Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import {
  RANKING_ROWS_PER_ARTICLE,
  SHIPPED_RANKING_RULES,
  TEST_ACCOUNT_LIMIT,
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
/** Counting stops below this many documents left: one article and room. */
export const RANKING_DOCUMENT_RESERVE = 2 * (RANKING_ROWS_PER_ARTICLE + 1) + 100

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
 * The flagged test accounts, read once through their index, at most
 * TEST_ACCOUNT_LIMIT. Null when there are more: rule T is then dropped for
 * this request.
 */
async function readTestAccountIds(
  ctx: QueryCtx
): Promise<ReadonlySet<string> | null> {
  const rows = await ctx.db
    .query('users')
    .withIndex('by_test_account', (q) => q.eq('isTestAccount', true))
    .take(TEST_ACCOUNT_LIMIT + 1)
  if (rows.length > TEST_ACCOUNT_LIMIT) return null
  return new Set(rows.map((row) => row._id))
}

/**
 * Count the window's articles, newest first, while the budget lasts. Each
 * reads at most RANKING_ROWS_PER_ARTICLE + 1 rows: article tips first, then
 * passage tips up to the same shared bound.
 */
export async function readRankingTallies(
  ctx: QueryCtx,
  window: readonly WindowArticle[],
  rules: RankingRules = SHIPPED_RANKING_RULES
): Promise<{ tallies: Map<string, RankingTally>; meta: RankingMeta }> {
  const tallies = new Map<string, RankingTally>()
  const meta: RankingMeta = {}
  if (window.length === 0) return { tallies, meta }
  let testAccountIds: ReadonlySet<string> | null = null
  if (rules.excludeTestAccounts) {
    testAccountIds = await readTestAccountIds(ctx)
    if (testAccountIds === null) meta.testAccountsIncomplete = true
  }
  for (const article of window) {
    if (!(await hasRankingBudget(ctx))) {
      meta.rankingWindowShort = true
      break
    }
    const take = RANKING_ROWS_PER_ARTICLE + 1
    const articleRows = await ctx.db
      .query('tips')
      .withIndex('by_article', (q) => q.eq('articleId', article.id))
      .take(take)
    const passageRows =
      rules.includePassageTips && articleRows.length < take
        ? await ctx.db
            .query('highlightTips')
            .withIndex('by_article', (q) => q.eq('articleId', article.id))
            .take(take - articleRows.length)
        : []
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
