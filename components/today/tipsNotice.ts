/** The writer's row on Today: the newest tip they have not seen here. */
export type TipsSummary = {
  /** The article's title. */
  title: string
  /** The words the tip was for; null for a tip on the whole article. */
  passage: string | null
}

/** What `thanks.pending` answers, as far as the row reads it. */
type Pending = {
  newestAt: number
  article: { title: string }
  /** Absent from a server that does not say. */
  passage?: string | null
}

/**
 * The row's words and article, or none when the newest tip with no thanks is one this
 * browser's Balance already showed (`seenAt`). It says no number: the
 * server counts tips not thanked, which a writer may have seen.
 */
export function tipsToShow(
  pending: Pending | null | undefined,
  seenAt: number | null
): TipsSummary | null | undefined {
  if (!pending) return pending
  if (seenAt !== null && pending.newestAt <= seenAt) return null
  return { title: pending.article.title, passage: pending.passage ?? null }
}
