/**
 * Which tips rank an article in the browse views (#818): Featured, the
 * "most tipped" order and the tip part of the trending score. Pure, so the
 * listing query, the reading-room scan and the offline comparison
 * (scripts/ranking/compare-818.ts) rank with the same code.
 *
 * - **Rule.** A tip counts when `countsAsPaid` counts it (the article page's
 *   rule, #712). Passage tips count with article tips. Tips from a test
 *   account do not count, and an article whose writer is a test account
 *   gets no tip count at all (SHIPPED_RANKING_RULES).
 * - **Window.** Only the newest RANKING_WINDOW candidates of a listing are
 *   counted. An article outside the window has no count: it is never
 *   Featured, has no tip term in trending, and sorts by date after the
 *   window in "most tipped".
 * - **Bound.** Each article reads at most RANKING_ROWS_PER_ARTICLE + 1 rows
 *   across both tip tables, newest rows first in each (article tips, then
 *   passage tips). Above the bound the count is a lower bound
 *   (`complete: false`); it sorts as its value.
 * - **Ties.** Newest first: publishedAt, then creation time, then id. The
 *   key's `createdAt` is the article's `_creationTime` on every path (#923):
 *   the listing, the reading-room index and scan, and the comparison.
 *
 * The stored `articles.tipCount` and `totalTipsUsd` are not read.
 *
 * This file is imported by the client (the reading-room scan), so it holds
 * no row code; the count itself is in browseRankingTally.ts.
 */
/** Candidates counted per listing: the newest ones. */
export const RANKING_WINDOW = 20
/** Tip rows counted per article, across `tips` and `highlightTips`. */
export const RANKING_ROWS_PER_ARTICLE = 50

export type RankingRules = {
  /** Rule T: ignore test accounts as writers and as tippers. */
  readonly excludeTestAccounts: boolean
  /** Rule P: count passage tips with article tips. */
  readonly includePassageTips: boolean
}

/** The rules the app ships with. The switches exist for the comparison. */
export const SHIPPED_RANKING_RULES: RankingRules = Object.freeze({
  excludeTestAccounts: true,
  includePassageTips: true,
})

export type RankingTally = {
  /** Counted tips among the rows read (a lower bound when not complete). */
  count: number
  /** False when the article has more rows than the bound. */
  complete: boolean
  /** Tip rows read for this article, across both tables. */
  rowsRead: number
}

/**
 * Flags of the browse meta (`browseMeta`). They reach the client with the
 * listing and with articles:getRankingOrder. What reads each today:
 * - `rankingWindowShort`: the reading room's browse line
 *   (getBrowseContextMessage, #939);
 * - `rankingIncomplete` and `testAccountsIncomplete`: nothing in the app yet;
 *   only the tests read them.
 */
export type RankingMeta = {
  /** The read budget ran low: newer candidates were counted, the rest not. */
  rankingWindowShort?: boolean
  /** At least one article has more tip rows than the bound. */
  rankingIncomplete?: boolean
  /**
   * The read budget ran out while checking a test flag (#923): counting
   * stopped there, and `rankingWindowShort` is set too. Rule T itself holds
   * at any number of flagged accounts.
   */
  testAccountsIncomplete?: boolean
}

export type RankingKey = {
  id: string
  publishedAt?: number
  createdAt?: number
}

/** Newest first: publishedAt, then createdAt, then id (all descending). */
export function compareNewest(a: RankingKey, b: RankingKey): number {
  return (
    (b.publishedAt ?? 0) - (a.publishedAt ?? 0) ||
    (b.createdAt ?? 0) - (a.createdAt ?? 0) ||
    (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  )
}

/** The candidates a listing counts: the newest RANKING_WINDOW. */
export function rankingWindow<T>(
  candidates: readonly T[],
  keyOf: (candidate: T) => RankingKey
): T[] {
  return [...candidates]
    .sort((a, b) => compareNewest(keyOf(a), keyOf(b)))
    .slice(0, RANKING_WINDOW)
}

/** True when a view or sort orders by tips and so needs the counts. */
export function needsTipRanking(view: string, sort: string): boolean {
  return view === 'featured' || view === 'trending' || sort === 'most_tipped'
}
