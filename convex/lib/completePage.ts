/**
 * A count over a paged table must read every row. Convex marks a page that
 * read too much data with `pageStatus` (convex/server pagination types):
 * 'SplitRequired' when the page "might be incomplete", and
 * 'SplitRecommended' when it should be split with `splitCursor`. The types
 * do not say that a 'SplitRecommended' page is complete, so a count stops on
 * either status. The error names no row, value or id.
 */
export const INCOMPLETE_PAGE_ERROR =
  'A page was not read in full, so the count stops without a result.'

export function requireCompletePage<
  T extends { pageStatus?: 'SplitRecommended' | 'SplitRequired' | null },
>(result: T): T {
  if (
    result.pageStatus === 'SplitRequired' ||
    result.pageStatus === 'SplitRecommended'
  )
    throw new Error(INCOMPLETE_PAGE_ERROR)
  return result
}
