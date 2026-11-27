/**
 * What happens once, right after a sign-in made in this browser, before
 * the person is handed back: the lines they kept here while signed out move
 * into their account. Nothing here acts on an intent; an intent waits for
 * its own press.
 *
 * The kept-lines store and the merge belong to other packages (the Read
 * surface's browser store, the keeps backend). They plug in through
 * `setKeptLinesSource`; until they do, nothing is merged and nothing is
 * said.
 */

/** One kept line in the browser store, as the Read surface writes it. */
export type KeptLine = {
  articleId: string
  href: string
  title: string
  writerName: string
  quote: string
  startOffset: number
  endOffset: number
  contentVersion: number
  keptAt: number
}

/** What the merge takes for one line, and what it answers per call. */
export type KeepMergeItem = {
  articleId: string
  quote: string
  startOffset: number
  endOffset: number
  keptAt: number
}
export type KeepMergeResult = {
  added: number
  already: number
  skipped: number
}

export type KeptLinesSource = {
  read(): readonly KeptLine[]
  merge(items: KeepMergeItem[]): Promise<KeepMergeResult>
  clear(): void
}

/** The merge takes at most this many lines per call. */
export const KEEP_BATCH = 20
const QUOTE_MAX = 1000

let source: KeptLinesSource | null = null

/** Wires the kept-lines store and the merge (their owners call this). */
export function setKeptLinesSource(next: KeptLinesSource | null) {
  source = next
}

export type KeepsMergeOutcome =
  | { status: 'nothing' }
  | { status: 'merged'; added: number; already: number; skipped: number }
  | { status: 'failed' }

/**
 * Sends the browser's kept lines in batches, oldest first, so a line kept
 * twice keeps its first moment. The store is cleared only when every batch
 * succeeded; after a failure it stays, and the next sign-in tries again (a
 * repeated line adds nothing).
 */
export async function mergeKeptLines(
  from: KeptLinesSource | null = source
): Promise<KeepsMergeOutcome> {
  if (!from) return { status: 'nothing' }
  let lines: readonly KeptLine[]
  try {
    lines = from.read()
  } catch {
    return { status: 'failed' }
  }
  const items = [...lines]
    .filter((line) => line.quote.length > 0 && line.quote.length <= QUOTE_MAX)
    .sort((a, b) => a.keptAt - b.keptAt)
    .map(({ articleId, quote, startOffset, endOffset, keptAt }) => ({
      articleId,
      quote,
      startOffset,
      endOffset,
      keptAt,
    }))
  if (items.length === 0) return { status: 'nothing' }
  const total = { added: 0, already: 0, skipped: 0 }
  for (let at = 0; at < items.length; at += KEEP_BATCH) {
    try {
      const result = await from.merge(items.slice(at, at + KEEP_BATCH))
      total.added += result.added
      total.already += result.already
      total.skipped += result.skipped
    } catch {
      return { status: 'failed' }
    }
  }
  from.clear()
  return { status: 'merged', ...total }
}

/** What the person is told after a merge, or null when there is nothing to
 * tell. */
export function mergeNotice(outcome: KeepsMergeOutcome): string | null {
  if (outcome.status !== 'merged' || outcome.added === 0) return null
  const n = outcome.added
  return `Your shelf came with you · ${n} ${n === 1 ? 'line' : 'lines'} you kept in this browser ${n === 1 ? 'is' : 'are'} now on your account.`
}
