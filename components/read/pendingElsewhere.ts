/**
 * Whether a tip for the reader's present choice is already on its way with
 * no outcome yet: made on another device, here before a reload, or by a
 * press of this page that stopped. The bar holds a new press for the same
 * choice while one is pending, uncertain or able to refresh. A press made
 * before this read has answered still goes through the server's own check.
 */

/** A recent tip of the reader's, as `tabs.recentTipOutcomes` lists it. */
export type RecentOutcome = {
  requestId: string
  /** Verified by the server for the same reader and choice. */
  replacedByRequestId?: string
  /** The old id is closed but the original press can still refresh. */
  mayRefresh?: true
  articleId: string
  amountCents: number
  state: string
  /** A server reservation can end without settling the old receipt. */
  blocksForMs?: number
  priorSession?: true
  passage: { startOffset: number; endOffset: number; text: string } | null
}

/** A subscription need not change just because a prepare has aged out.
 * Count down only the server's remaining interval. An uncertain receipt
 * stays uncertain. A possible refresh stops holding the choice at zero. */
export function watchChoiceDeadlines(
  rows: readonly RecentOutcome[] | undefined,
  update: (rows: readonly RecentOutcome[] | undefined) => void
) {
  update(rows)
  if (!rows) return () => {}
  const next = [...rows]
  const timers = rows.map((row, i) =>
    row.blocksForMs
      ? setTimeout(() => {
          next[i] = { ...row, blocksForMs: 0 }
          update([...next])
        }, row.blocksForMs)
      : undefined
  )
  return () => timers.forEach(clearTimeout)
}

export type PresentChoice = {
  articleId: string
  /** The chosen line, or null for the article. */
  line: { startOffset: number; endOffset: number; text: string } | null
  /** What a press would send, or null when no amount is chosen. */
  amountCents: number | null
}

/** No outcome yet: prepared and not answered (pending), or with its end
 * unknown (uncertain). The page holds a press for both. */
const OPEN = new Set(['pending', 'uncertain'])

/** The request that holds the present choice, and whether this page made it. */
export type ChoiceHolder = {
  requestId: string
  own: boolean
  priorSession?: true
}

/**
 * The request the present choice would repeat: the same article, the same
 * line (or the article, for both), the same amount, and no outcome yet.
 * `own`: whether this page used the request id itself. Its request still
 * holds the choice (the server would refuse a press), but it is never
 * called an earlier tip; another one is preferred. Another amount, another
 * line or an ended tip never matches.
 */
export function pendingForChoice(
  outcomes: readonly RecentOutcome[] | null | undefined,
  { articleId, line, amountCents }: PresentChoice,
  own: (requestId: string) => boolean = () => false
): ChoiceHolder | null {
  if (!outcomes || amountCents === null) return null
  let ours: ChoiceHolder | null = null
  for (const outcome of outcomes) {
    const refreshing =
      outcome.state === 'failed' &&
      outcome.mayRefresh &&
      (outcome.blocksForMs ?? 0) > 0
    if (
      (!OPEN.has(outcome.state) && !refreshing) ||
      outcome.blocksForMs === 0 ||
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
    ) {
      if (outcome.priorSession && outcome.state === 'pending')
        return { requestId: outcome.requestId, own: false, priorSession: true }
      if (!own(outcome.requestId))
        return { requestId: outcome.requestId, own: false }
      ours ??= { requestId: outcome.requestId, own: true }
    }
  }
  return ours
}

/** Ended with the money moved: the only tips a line is marked for. */
export const PAID = new Set(['accepted', 'settled'])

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
