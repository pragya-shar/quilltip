import type { FunctionReturnType } from 'convex/server'
import type { api } from '@/convex/_generated/api'
import type { Id } from '@/types/convex'
import { articleHref } from '@/lib/library/bookmarks'

export type TipActivitySources = {
  sentArticles: FunctionReturnType<typeof api.tips.getUserSentTips>
  receivedArticles: FunctionReturnType<typeof api.tips.getUserReceivedTips>
  sentPassages: FunctionReturnType<typeof api.highlightTips.getByTipper>
  receivedPassages: FunctionReturnType<typeof api.highlightTips.getByAuthor>
}
type SentRow = (
  | TipActivitySources['sentArticles']
  | TipActivitySources['sentPassages']
)[number]
type ReceivedRow = (
  | TipActivitySources['receivedArticles']
  | TipActivitySources['receivedPassages']
)[number]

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
      }
  )

/**
 * A tab tip that was prepared but never accepted (#706): a refused or
 * abandoned submit leaves it `PREPARED`, and the expiry cron moves it to
 * `EXPIRED`. It moved no value, so it is not a sent tip.
 */
export function isUnacceptedTabTip(
  item: Pick<ActivityBase, 'channel' | 'status'>
): boolean {
  return (
    item.channel === 'tab' &&
    (item.status === 'PREPARED' || item.status === 'EXPIRED')
  )
}

/**
 * What only the reader's own row says. A writer is not told who tipped, and
 * gets no transaction, which can name the paying account: nothing of the kind
 * is read from a received row, also when an older answer still carries it.
 */
function sideOf(
  row:
    | { direction: 'sent'; tip: SentRow }
    | { direction: 'received'; tip: ReceivedRow }
): Pick<ActivityBase, 'counterpart' | 'failureReason' | 'stellarTxId'> {
  if (row.direction === 'received')
    return { counterpart: row.tip.fromSelf ? 'yourself' : 'A reader' }
  const { tip } = row
  return {
    counterpart:
      tip.tipperId === tip.authorId
        ? 'yourself'
        : tip.authorName || 'Unknown writer',
    failureReason: tip.failureReason,
    stellarTxId: tip.stellarTxId,
  }
}

/** The rows of the tip history, newest first, without unaccepted tab tips. */
export function normalizeTipActivity(
  input: TipActivitySources
): TipActivityItem[] {
  const rows: TipActivityItem[] = []
  for (const row of [
    ...[...input.sentArticles, ...input.sentPassages].map(
      (tip) => ({ direction: 'sent', tip }) as const
    ),
    ...[...input.receivedArticles, ...input.receivedPassages].map(
      (tip) => ({ direction: 'received', tip }) as const
    ),
  ]) {
    const { direction, tip } = row
    const source = tip.sourceArticle
    const base: ActivityBase = {
      key: `${'highlightText' in tip ? 'highlightTips' : 'tips'}:${tip._id}:${direction}`,
      direction,
      status: tip.status,
      createdAt: tip.createdAt,
      amountCents: tip.amountCents,
      ...sideOf(row),
      articleTitle: source?.title || tip.articleTitle,
      articleHref: source
        ? articleHref({ username: source.authorUsername, slug: source.slug })
        : null,
      message: tip.message,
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
          }
        : { ...base, kind: 'article', id: tip._id }
    )
  }
  return rows
    .filter((row) => !isUnacceptedTabTip(row))
    .sort((a, b) => b.createdAt - a.createdAt || a.key.localeCompare(b.key))
}
