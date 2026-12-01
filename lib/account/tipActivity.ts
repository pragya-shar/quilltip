import type { FunctionReturnType } from 'convex/server'
import type { api } from '@/convex/_generated/api'
import type { Id } from '@/types/convex'
import { articleHref } from '@/lib/library/bookmarks'
import { isUnacceptedTabRow } from '@/convex/lib/unacceptedTabTips'

export type TipActivitySources = {
  sentArticles: FunctionReturnType<typeof api.tips.getUserSentTips>
  receivedArticles: FunctionReturnType<typeof api.tips.getUserReceivedTips>
  sentPassages: FunctionReturnType<typeof api.highlightTips.getByTipper>
  receivedPassages: FunctionReturnType<typeof api.highlightTips.getByAuthor>
}
type ActivityBase = {
  key: string
  direction: 'sent' | 'received'
  status: string
  createdAt: number
  amountCents: number
  counterpart: string
  articleTitle: string
  articleHref: string | null
  message?: string
  failureReason?: string
  stellarTxId?: string
  stellarNetwork?: string
  stellarAmountXlm?: string
  /** v2: the gross in base units, for a tab tip the settled receipt's. */
  grossBaseUnits?: string
  amountUsdSuspicious?: boolean
  /** The contract generation the row was recorded with. */
  contractVersion: 'v1' | 'v2'
  /** How a v2 tip was paid: a direct or batch wallet payment, or a tab. */
  channel?: 'direct' | 'batch' | 'tab'
  /** v2 `MISMATCH` only: `author` when paid to the registered address. */
  mismatchReason?: string
}
export type TipActivityItem = ActivityBase &
  (
    | { kind: 'article'; id: Id<'tips'> }
    | {
        kind: 'passage'
        id: Id<'highlightTips'>
        highlightText: string
        highlightId: string
      }
  )

/**
 * A tab tip that was prepared but never accepted (#706): the one rule in
 * `convex/lib/unacceptedTabTips.ts`, which the sent-tip reads also apply
 * (#739). Kept here as a second guard on the rows the history shows.
 */
export function isUnacceptedTabTip(
  item: Pick<ActivityBase, 'channel' | 'status'>
): boolean {
  return isUnacceptedTabRow(item)
}

/**
 * Rows one received read returns at most: `LIST_LIMIT` in
 * `convex/lib/tipReads.ts` (a unit test keeps the two equal). Kept here so
 * the client does not import the server module.
 */
export const RECEIVED_READ_LIMIT = 100

/**
 * Which received reads returned their limit, so the list may be missing
 * older tips that the earnings figures count (#707).
 */
export function receivedReadsAtLimit(
  input: Pick<TipActivitySources, 'receivedArticles' | 'receivedPassages'>
): { articles: boolean; passages: boolean } {
  return {
    articles: input.receivedArticles.length >= RECEIVED_READ_LIMIT,
    passages: input.receivedPassages.length >= RECEIVED_READ_LIMIT,
  }
}

/** One row of any of the four reads, each kept as its own type. */
type SourceRow = {
  [K in keyof TipActivitySources]: TipActivitySources[K][number]
}[keyof TipActivitySources]

/**
 * The rows of the tip history, newest first, without unaccepted tab tips. A
 * tip on an article that is no longer published stays, with no link
 * (`articleHref` null): it still counts in the earnings (#707).
 */
export function normalizeTipActivity(
  input: TipActivitySources
): TipActivityItem[] {
  const rows: TipActivityItem[] = []
  for (const [direction, articles, passages] of [
    ['sent', input.sentArticles, input.sentPassages],
    ['received', input.receivedArticles, input.receivedPassages],
  ] as const) {
    // Declared, so the sent rows (a subset of the received rows' fields) do
    // not absorb the received rows and their `tipper` in an inferred union.
    const tips: SourceRow[] = [...articles, ...passages]
    for (const tip of tips) {
      const source = tip.sourceArticle
      const base: ActivityBase = {
        key: `${'highlightText' in tip ? 'highlightTips' : 'tips'}:${tip._id}:${direction}`,
        direction,
        status: tip.status,
        createdAt: tip.createdAt,
        amountCents: tip.amountCents,
        counterpart:
          tip.tipperId === tip.authorId
            ? 'yourself'
            : (direction === 'sent' ? tip.authorName : tip.tipperName) ||
              (direction === 'received' && 'tipper' in tip
                ? tip.tipper?.name || tip.tipper?.username
                : undefined) ||
              (direction === 'sent' ? 'Unknown writer' : 'Unknown reader'),
        articleTitle: source?.title || tip.articleTitle,
        articleHref: source
          ? articleHref({ username: source.authorUsername, slug: source.slug })
          : null,
        message: tip.message,
        failureReason: tip.failureReason,
        stellarTxId: tip.stellarTxId,
        stellarNetwork: tip.stellarNetwork,
        stellarAmountXlm: tip.stellarAmountXlm,
        grossBaseUnits: tip.grossBaseUnits,
        amountUsdSuspicious:
          'amountUsdSuspicious' in tip ? tip.amountUsdSuspicious : undefined,
        contractVersion: tip.contractVersion === 'v2' ? 'v2' : 'v1',
        channel: tip.channel,
        mismatchReason:
          'mismatchReason' in tip && typeof tip.mismatchReason === 'string'
            ? tip.mismatchReason
            : undefined,
      }
      rows.push(
        'highlightText' in tip
          ? {
              ...base,
              kind: 'passage',
              id: tip._id,
              highlightText: tip.highlightText,
              highlightId: tip.highlightId,
            }
          : { ...base, kind: 'article', id: tip._id }
      )
    }
  }
  return rows
    .filter((row) => !isUnacceptedTabTip(row))
    .sort((a, b) => b.createdAt - a.createdAt || a.key.localeCompare(b.key))
}
