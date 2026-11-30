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
  const rows = rules.includePassageTips
    ? [...input.articleRows, ...input.passageRows]
    : [...input.articleRows]
  const complete = rows.length <= RANKING_ROWS_PER_ARTICLE
  const testIds = rules.excludeTestAccounts ? input.testAccountIds : null
  if (testIds?.has(input.authorId)) {
    return { count: 0, complete, rowsRead: rows.length }
  }
  const count = rows
    .slice(0, RANKING_ROWS_PER_ARTICLE)
    .filter((row) => countsAsPaid(row) && !testIds?.has(row.tipperId)).length
  return { count, complete, rowsRead: rows.length }
}
