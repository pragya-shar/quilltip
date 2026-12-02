/** One passage's tips, as the article page's notes show them. */
export type PassageTips = {
  count: number
  /** The passage's tips in USD: for the article's writer only, else null. */
  totalUsd: number | null
  /**
   * False when the read stopped at its row bound: the count and the amount
   * are then lower bounds. Required, so a value built without the read's
   * `complete` does not compile.
   */
  complete: boolean
}

/**
 * The tips of each top passage from `highlightTips.getArticleStats`, by
 * highlight. That read stops at a fixed number of rows and then returns
 * `complete: false`; every figure it gives is then a lower bound (#817).
 */
export function passageTipsByHighlight(
  stats:
    | {
        topHighlights: {
          highlightId: string
          tipCount: number
          /** Null unless the viewer is the article's writer. */
          totalAmountCents: number | null
        }[]
        complete: boolean
      }
    | null
    | undefined
): Record<string, PassageTips> {
  if (!stats?.topHighlights) return {}
  return Object.fromEntries(
    stats.topHighlights.map((h) => [
      h.highlightId,
      {
        count: h.tipCount,
        totalUsd:
          h.totalAmountCents === null ? null : h.totalAmountCents / 100,
        complete: stats.complete,
      },
    ])
  )
}
