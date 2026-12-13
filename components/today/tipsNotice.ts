/** The writer's row on Today: the newest tip they have not seen here. */
export type TipsSummary = { title: string }

/** What `thanks.pending` answers, as far as the row reads it. */
type Pending = { newestAt: number; article: { title: string } }

/**
 * The row's article, or none when the newest tip with no thanks is one this
 * browser's Balance already showed (`seenAt`). It says no number: the
 * server counts tips not thanked, which a writer may have seen.
 */
export function tipsToShow(
  pending: Pending | null | undefined,
  seenAt: number | null
): TipsSummary | null | undefined {
  if (!pending) return pending
  if (seenAt !== null && pending.newestAt <= seenAt) return null
  return { title: pending.article.title }
}
