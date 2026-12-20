/**
 * Whether a tip for the reader's present choice is already on its way with
 * no outcome yet: made on another device, or here before a reload. The
 * server refuses a second one for the same choice (`TAB_TIP_PENDING`); the
 * bar says so before a press, and takes none.
 */

/** A recent tip of the reader's, as `tabs.recentTipOutcomes` lists it. */
export type RecentOutcome = {
  requestId: string
  articleId: string
  amountCents: number
  state: string
  passage: { startOffset: number; endOffset: number; text: string } | null
}

export type PresentChoice = {
  articleId: string
  /** The chosen line, or null for the article. */
  line: { startOffset: number; endOffset: number; text: string } | null
  /** What a press would send, or null when no amount is chosen. */
  amountCents: number | null
}

/** No outcome yet: prepared and not answered, or held with its end unknown. */
const OPEN = new Set(['pending', 'uncertain'])

/**
 * The request the present choice would repeat: the same article, the same
 * line (or the article, for both), the same amount, and no outcome yet.
 * `own`: the bar's own request, whose phase the bar already shows. Another
 * amount, another line or an ended tip never matches.
 */
export function pendingForChoice(
  outcomes: readonly RecentOutcome[] | null | undefined,
  { articleId, line, amountCents }: PresentChoice,
  own: string | null
): string | null {
  if (!outcomes || amountCents === null) return null
  for (const outcome of outcomes) {
    if (
      !OPEN.has(outcome.state) ||
      outcome.requestId === own ||
      outcome.articleId !== articleId ||
      outcome.amountCents !== amountCents
    )
      continue
    const theirs = outcome.passage
    if (
      line === null
        ? theirs === null
        : theirs !== null &&
          theirs.startOffset === line.startOffset &&
          theirs.endOffset === line.endOffset &&
          theirs.text === line.text
    )
      return outcome.requestId
  }
  return null
}

/** Ended with the money moved: the only tips a line is marked for. */
const PAID = new Set(['accepted', 'settled'])

/**
 * The lines the reader has paid for on this article, for the marks of a
 * later visit: accepted or settled tips with a line. A tip still checked,
 * a refused one and a tip to the article give no mark. The view marks a
 * line only where its text still reads (`linesStillRead`).
 */
export function paidLines(
  outcomes: readonly RecentOutcome[] | null | undefined,
  articleId: string
): NonNullable<RecentOutcome['passage']>[] | undefined {
  if (!outcomes) return undefined
  const seen = new Set<string>()
  const lines: NonNullable<RecentOutcome['passage']>[] = []
  for (const { state, passage, articleId: on } of outcomes) {
    if (!PAID.has(state) || !passage || on !== articleId) continue
    const key = `${passage.startOffset}:${passage.endOffset}:${passage.text}`
    if (seen.has(key)) continue
    seen.add(key)
    lines.push({
      text: passage.text,
      startOffset: passage.startOffset,
      endOffset: passage.endOffset,
    })
  }
  return lines
}
