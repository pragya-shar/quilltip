/** What the writer's row on Today says about tips they have not seen. */
export type TipsSummary = { newestAt: number; label: string; title?: string }

/** What `thanks.pending` answers, as far as the row reads it. */
type Pending = { count: number; newestAt: number; article: { title: string } }

/** `thanks.pending` counts among the newest 20 tips; at 20 there can be more. */
const COUNTED = 20

/**
 * The row's words, or none when the newest tip not thanked is one this
 * browser's Balance already showed (`seenAt`). The count is of tips not
 * thanked, which are all new only to a person who has seen none here: after
 * that the row names the newest tip, which is new each time it shows.
 */
export function tipsToShow(
  pending: Pending | null | undefined,
  seenAt: number | null
): TipsSummary | null | undefined {
  if (!pending) return pending
  const { count, newestAt, article } = pending
  if (seenAt !== null && newestAt <= seenAt) return null
  return count > 1 && seenAt === null
    ? { newestAt, label: `${count}${count < COUNTED ? '' : '+'} new tips` }
    : { newestAt, label: 'A reader tipped', title: `“${article.title}”` }
}
