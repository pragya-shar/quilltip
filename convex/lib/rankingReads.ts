/**
 * The bounded read behind the browse ranking (lib/browseRanking.ts, #818).
 *
 * Convex limits one query's reads (convex 1.48.0, checked 2026-11-30):
 * CONVEX_BYTES_READ_LIMIT bytes and CONVEX_DOCUMENTS_READ_LIMIT documents.
 * The ranking keeps to RANKING_BYTE_BUDGET of the bytes, and stops counting
 * while the remaining budget is below RANKING_BYTE_RESERVE or the remaining
 * documents below RANKING_DOCUMENT_RESERVE: the candidates not counted then
 * fall outside the window and `rankingWindowShort` is set in the browse
 * meta, which reaches the client. The reading room's browse line reads it
 * (getBrowseContextMessage, #939): Featured, trending and "most tipped" then
 * say that some tips could not be counted. The listing still loads.
 *
 * scripts/tips/browse-ranking.test.ts pins the worst case under the budget
 * for rows of the measured full shape (every field present, strings at 64
 * characters, a message at 500). Strings have no length cap in the schema,
 * so that pin is a bound for rows up to that shape only; the run-time byte
 * guard below is the real protection.
 *
 * Rule T is checked per row (#923). A user row is read only for a tip row
 * that counts by the paid rule (its tipper), and then for the article's
 * writer; a row that does not count never causes a user read. A user row
 * has no byte bound of its own, so each user read must leave the reserve
 * whole even if the row is as large as Convex allows (CONVEX_MAX_DOCUMENT_
 * BYTES). Each user is read at most once per request. When a user read has
 * no room, counting stops (fail closed, no throw): that article and the
 * rest are not counted, and the meta sets `rankingWindowShort` and
 * `testAccountsIncomplete`. The listing still loads. The browse line reads
 * `rankingWindowShort`; nothing in the app reads `testAccountsIncomplete`
 * yet (only the tests do).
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
import { paidRowsInBound, tallyArticleTips } from './browseRankingTally'

const MiB = 1024 * 1024
/** Convex's bytes read per query. */
export const CONVEX_BYTES_READ_LIMIT = 16 * MiB
/** Convex's documents read per query. */
export const CONVEX_DOCUMENTS_READ_LIMIT = 32_000
/** The largest document Convex stores: the charge for one user read. */
export const CONVEX_MAX_DOCUMENT_BYTES = 1 * MiB
/** The ranking's share of the bytes: half, the rest for the listing. */
export const RANKING_BYTE_BUDGET = 8 * MiB
/** Counting stops below this many bytes left. */
export const RANKING_BYTE_RESERVE =
  CONVEX_BYTES_READ_LIMIT - RANKING_BYTE_BUDGET
/** Tip rows read per article at most, across both tables. */
export const RANKING_TIP_ROWS_PER_ARTICLE = RANKING_ROWS_PER_ARTICLE + 1
/** Users read per article at most: one tipper per counted row, the writer. */
export const RANKING_USERS_PER_ARTICLE = RANKING_ROWS_PER_ARTICLE + 1
/** Documents read per article at most. */
export const RANKING_DOCUMENTS_PER_ARTICLE =
  RANKING_TIP_ROWS_PER_ARTICLE + RANKING_USERS_PER_ARTICLE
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

/** Room for one more user read of any size, leaving the reserve whole. */
async function hasUserReadBudget(ctx: QueryCtx): Promise<boolean> {
  try {
    const { bytesRead } = await ctx.meta.getTransactionMetrics()
    return (
      bytesRead.remaining >= RANKING_BYTE_RESERVE + CONVEX_MAX_DOCUMENT_BYTES
    )
  } catch {
    return false
  }
}

/** A user's test flag, or null when there is no room to read the row. */
type FlagLookup = (id: Id<'users'>) => Promise<boolean | null>

/**
 * Reads a user's test flag at most once per request, each read charged as
 * a full-size document. A user who no longer exists is not flagged (their
 * tips count, as before).
 */
function flagLookup(ctx: QueryCtx): FlagLookup {
  const seen = new Map<string, boolean>()
  return async (id) => {
    const known = seen.get(id)
    if (known !== undefined) return known
    if (!(await hasUserReadBudget(ctx))) return null
    const flagged = (await ctx.db.get(id))?.isTestAccount === true
    seen.set(id, flagged)
    return flagged
  }
}

/**
 * The flagged accounts among an article's writer and the tippers of the
 * rows that count, or null when the budget ran out first. Nothing is read
 * when no row counts: the count is then 0 whoever the writer is.
 */
async function flaggedAmong(
  isFlagged: FlagLookup,
  authorId: Id<'users'>,
  paidRows: readonly { tipperId: Id<'users'> }[]
): Promise<Set<string> | null> {
  if (paidRows.length === 0) return new Set()
  const writer = await isFlagged(authorId)
  if (writer === null) return null
  if (writer) return new Set([authorId])
  const flagged = new Set<string>()
  for (const { tipperId } of paidRows) {
    const tipper = await isFlagged(tipperId)
    if (tipper === null) return null
    if (tipper) flagged.add(tipperId)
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
  const isFlagged = flagLookup(ctx)
  for (const article of window) {
    if (!(await hasRankingBudget(ctx))) {
      meta.rankingWindowShort = true
      break
    }
    const take = RANKING_TIP_ROWS_PER_ARTICLE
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
    let testAccountIds: Set<string> | null = null
    if (rules.excludeTestAccounts) {
      testAccountIds = await flaggedAmong(
        isFlagged,
        article.authorId,
        paidRowsInBound(articleRows, passageRows, rules)
      )
      if (testAccountIds === null) {
        // No room to check a flag: this article and the rest stay
        // uncounted, as outside the window.
        meta.rankingWindowShort = true
        meta.testAccountsIncomplete = true
        break
      }
    }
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
