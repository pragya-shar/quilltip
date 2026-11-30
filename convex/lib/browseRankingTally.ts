/**
 * The count of one article's tips for the browse ranking (#818); the rules
 * are in browseRanking.ts. Server and comparison script only.
 */
import {
  RANKING_ROWS_PER_ARTICLE,
  type RankingRules,
  type RankingTally,
} from './browseRanking'
import { countsAsPaid, type PaidFields } from './tipReads'

export type RankingTipRow = PaidFields & { tipperId: string }

/**
 * Count one article's tips. `articleRows` and `passageRows` are the rows as
 * read (at most RANKING_ROWS_PER_ARTICLE + 1 together); `testAccountIds` holds
 * the flagged accounts among the writer and these rows' tippers, or is null
 * when rule T is off. A tipper not in the set counts, also when the user no
 * longer exists.
 */
export function tallyArticleTips(input: {
  authorId: string
  articleRows: readonly RankingTipRow[]
  passageRows: readonly RankingTipRow[]
  testAccountIds: ReadonlySet<string> | null
  rules: RankingRules
}): RankingTally {
  const { rules } = input
  const rows = rowsOf(input.articleRows, input.passageRows, rules)
  const complete = rows.length <= RANKING_ROWS_PER_ARTICLE
  const testIds = rules.excludeTestAccounts ? input.testAccountIds : null
  if (testIds?.has(input.authorId)) {
    return { count: 0, complete, rowsRead: rows.length }
  }
  const count = paidRowsInBound(
    input.articleRows,
    input.passageRows,
    rules
  ).filter((row) => !testIds?.has(row.tipperId)).length
  return { count, complete, rowsRead: rows.length }
}

function rowsOf<A, P>(
  articleRows: readonly A[],
  passageRows: readonly P[],
  rules: RankingRules
): (A | P)[] {
  return rules.includePassageTips
    ? [...articleRows, ...passageRows]
    : [...articleRows]
}

/**
 * The rows the count looks at: within the bound, and counted by the paid
 * rule. Only their tippers (and then the writer) need a test-flag read.
 */
export function paidRowsInBound<
  A extends RankingTipRow,
  P extends RankingTipRow,
>(
  articleRows: readonly A[],
  passageRows: readonly P[],
  rules: RankingRules
): (A | P)[] {
  return rowsOf(articleRows, passageRows, rules)
    .slice(0, RANKING_ROWS_PER_ARTICLE)
    .filter((row) => countsAsPaid(row))
}
