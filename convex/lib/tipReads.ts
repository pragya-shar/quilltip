/**
 * Shared rules for the tip read queries (docs/architecture/v2/06-app-integration.md,
 * sections 6.1 to 6.3).
 *
 * - **Labelling.** Every row is labelled `v1` or `v2` by `contractVersion`. A
 *   row without the field predates payments v2 and is `v1` (the backfill sets
 *   it explicitly).
 * - **Counting.** A v1 row counts once the server verified it (`CONFIRMED`
 *   with `verifiedAt`). A v2 row counts when it is `CONFIRMED`, or `MISMATCH`
 *   without `needsReview`, with `verifiedAt`: both mean the payment reached
 *   the on-chain author, who may differ from the expected one. A `MISMATCH`
 *   with `needsReview` (a payment field differs, or no `Tipped` event) is left
 *   out until an operator resolves it (`reviewResolution`): `credit_decoded`
 *   counts it with the decoded on-chain amounts, `no_credit` keeps it out.
 *   The decoded values are stored next to the expected ones (`onChain*`).
 *   A tab tip (`channel: 'tab'`) has no transaction of its own and never gets
 *   `verifiedAt`: it counts once its receipt settled on chain, which the
 *   indexer applies from the pair's `TabSettled` payment (`SETTLED` with
 *   `earningsAppliedAt`, set with the earnings credit in `setReceiptStatus`).
 *   A receipt only partly paid stays out until it is `SETTLED`, although the
 *   lifetime count includes it from its first paid part (#707).
 * - **One rule for figures (#712).** Every tip count or total a reader or a
 *   writer sees uses `countsAsPaid`, through `countedTipStats` for the
 *   article and passage stats. The table "Which tips count" in
 *   docs/architecture/v2/06-app-integration.md lists each figure.
 * - **Not governed here.** `verifiedTipFilter` and `isVerifiedTip`
 *   (`lib/verifiedTips.ts`: `CONFIRMED` with `verifiedAt`) are a separate
 *   rule, kept on purpose for the v1 NFT threshold, the v1 cleanup, the
 *   earnings backfill and `users.getUserStats` (whose tip fields no screen
 *   shows). The v2 NFT threshold is decided by the contract from
 *   `Core.article_total`, which tab tips never reach.
 * - **Amounts.** v2 base-unit amounts are the recorded on-chain values
 *   (`grossBaseUnits`, `feeBaseUnits`, `netBaseUnits` from the `Tipped` event),
 *   never a client value.
 * - **Bounds.** Array queries read at most `LIST_LIMIT` rows; aggregates read
 *   at most `AGGREGATE_LIMIT` rows and report `complete: false` beyond that.
 */
import type {
  ExpressionOrValue,
  FilterBuilder,
  NamedTableInfo,
} from 'convex/server'
import type { DataModel, Doc, Id } from '../_generated/dataModel'
import type { DatabaseReader } from '../_generated/server'
import { roundCents } from './authorEarnings'
import { currentChainEpoch } from './chain/env'
import { enrichWithUser, type PublicUser } from './enrich'
import {
  UNACCEPTED_TAB_CHANNEL,
  UNACCEPTED_TAB_STATUSES,
} from './unacceptedTabTips'

export { isUnacceptedTabRow } from './unacceptedTabTips'

export type TipRow = Doc<'tips'> | Doc<'highlightTips'>
export type ContractVersion = 'v1' | 'v2'

/** Rows returned by an array query. */
export const LIST_LIMIT = 100
/** Rows read by one aggregate. */
export const AGGREGATE_LIMIT = 2_000
/** Largest page a paginated query returns. */
export const MAX_PAGE_SIZE = 100

/**
 * Rows a sent-tip read scans at most for one list or page: the filter that
 * leaves out unaccepted tab tips runs on the scanned rows, so without this a
 * tipper with many of them would make one read scan all their rows (#739).
 */
export const SENT_READ_LIMIT = 1_000

type TipsInfo = NamedTableInfo<DataModel, 'tips'>
type HighlightTipsInfo = NamedTableInfo<DataModel, 'highlightTips'>

/**
 * Query filter: not an unaccepted tab tip. The same rule as
 * `isUnacceptedTabRow`, from the same constants.
 */
export function notUnacceptedTabRow(
  q: FilterBuilder<TipsInfo>
): ExpressionOrValue<boolean>
export function notUnacceptedTabRow(
  q: FilterBuilder<HighlightTipsInfo>
): ExpressionOrValue<boolean>
export function notUnacceptedTabRow(
  q: FilterBuilder<TipsInfo> | FilterBuilder<HighlightTipsInfo>
): ExpressionOrValue<boolean> {
  const builder = q as FilterBuilder<TipsInfo>
  return builder.not(
    builder.and(
      builder.eq(builder.field('channel'), UNACCEPTED_TAB_CHANNEL),
      builder.or(
        ...UNACCEPTED_TAB_STATUSES.map((status) =>
          builder.eq(builder.field('status'), status)
        )
      )
    )
  )
}

/** Statuses read by counting queries, for both versions. */
export const PAID_STATUSES = ['CONFIRMED', 'MISMATCH'] as const

export function contractVersionOf(tip: {
  contractVersion?: ContractVersion
}): ContractVersion {
  return tip.contractVersion ?? 'v1'
}

type PaidFields = {
  status: string
  verifiedAt?: number
  contractVersion?: ContractVersion
  channel?: 'direct' | 'batch' | 'tab'
  earningsAppliedAt?: number
  needsReview?: boolean
  reviewResolution?: 'credit_decoded' | 'no_credit'
}

/**
 * True for a tab tip whose receipt settled on chain: the settlement credited
 * its earnings (`earningsAppliedAt`) when it set `SETTLED`.
 */
export function isSettledTabTip(tip: PaidFields): boolean {
  return (
    contractVersionOf(tip) === 'v2' &&
    tip.channel === 'tab' &&
    tip.status === 'SETTLED' &&
    typeof tip.earningsAppliedAt === 'number' &&
    tip.earningsAppliedAt > 0
  )
}

/**
 * True when the payment of this row happened and the server verified it from
 * chain data: a verified transaction, or a tab receipt settled on chain.
 */
export function countsAsPaid(tip: PaidFields): boolean {
  if (isSettledTabTip(tip)) return true
  if (typeof tip.verifiedAt !== 'number' || tip.verifiedAt <= 0) return false
  if (contractVersionOf(tip) === 'v2') {
    if (tip.needsReview === true || tip.reviewResolution === 'no_credit') {
      return false
    }
    return tip.status === 'CONFIRMED' || tip.status === 'MISMATCH'
  }
  return tip.status === 'CONFIRMED'
}

/**
 * The rows of one aggregate read that count (`countsAsPaid`), with their
 * count and USD total. Read at most `AGGREGATE_LIMIT + 1` rows: beyond
 * `AGGREGATE_LIMIT` the figures cover the first `AGGREGATE_LIMIT` rows only
 * and `complete` is false, so a screen shows them as a lower bound.
 */
export function countedTipStats<R extends PaidFields & { amountCents: number }>(
  rows: readonly R[]
): { tips: R[]; count: number; amountCents: number; complete: boolean } {
  const tips = rows.slice(0, AGGREGATE_LIMIT).filter(countsAsPaid)
  return {
    tips,
    count: tips.length,
    amountCents: roundCents(
      tips.reduce((sum, tip) => sum + tip.amountCents, 0)
    ),
    complete: rows.length <= AGGREGATE_LIMIT,
  }
}

/**
 * True when the payment of a counted row reached `authorId`. For v2
 * `MISMATCH`, the on-chain author received it, so it is the expected author's
 * only when that author's linked address equals the on-chain address. A
 * settled tab tip paid the address recorded at prepare, whose earnings the
 * settlement credited to `authorId`.
 */
export function paidToExpectedAuthor(
  tip: TipRow,
  authorStellarAddress: string | null | undefined
): boolean {
  if (!countsAsPaid(tip)) return false
  if (
    contractVersionOf(tip) === 'v1' ||
    tip.status === 'CONFIRMED' ||
    isSettledTabTip(tip)
  ) {
    return true
  }
  return (
    !!authorStellarAddress && tip.onChainAuthorAddress === authorStellarAddress
  )
}

/**
 * Pagination options for a sent-tip page: the page size clamped, and the rows
 * read capped at `SENT_READ_LIMIT` (a client may ask for less, not more).
 */
export function sentPageOptions<T extends { numItems: number }>(
  options: T & { maximumRowsRead?: number }
): T & { maximumRowsRead: number } {
  return {
    ...options,
    numItems: clampPageSize(options.numItems),
    maximumRowsRead: Math.min(
      options.maximumRowsRead ?? SENT_READ_LIMIT,
      SENT_READ_LIMIT
    ),
  }
}

export function clampPageSize(numItems: number): number {
  if (!Number.isFinite(numItems) || numItems < 1) return 1
  return Math.min(Math.floor(numItems), MAX_PAGE_SIZE)
}

/**
 * The token and gross a v2 row paid: the decoded on-chain values when the
 * row has them, else the prepared values (equal for a verified match).
 */
export function paidTokenAndGross(tip: TipRow): {
  token: string | undefined
  gross: string | undefined
} {
  return {
    token: tip.onChainTokenContractId ?? tip.tokenContractId,
    gross: tip.onChainGrossBaseUnits ?? tip.grossBaseUnits,
  }
}

/** Base-unit fields of a v2 row; null for v1 rows. */
function chainAmounts(tip: TipRow) {
  if (contractVersionOf(tip) !== 'v2') return null
  const paid = paidTokenAndGross(tip)
  return {
    tokenContractId: paid.token ?? null,
    grossBaseUnits: paid.gross ?? null,
    feeBaseUnits: tip.feeBaseUnits ?? null,
    netBaseUnits: tip.netBaseUnits ?? null,
    channel: tip.channel ?? null,
  }
}

/**
 * The fields of a tip that any viewer may see. No email, no internal review
 * fields, no expected or quote values.
 */
export function publicTipFields(tip: TipRow) {
  return {
    _id: tip._id,
    articleId: tip.articleId,
    contractVersion: contractVersionOf(tip),
    status: tip.status,
    amountCents: tip.amountCents,
    amountUsd: tip.amountUsd,
    message: tip.message,
    network: tip.stellarNetwork ?? null,
    stellarTxId: tip.stellarTxId ?? null,
    chain: chainAmounts(tip),
    createdAt: tip.createdAt,
  }
}

/** The public fields plus the highlight passage of a highlight tip. */
export function publicHighlightTipFields(tip: Doc<'highlightTips'>) {
  return {
    ...publicTipFields(tip),
    highlightId: tip.highlightId,
    highlightText: tip.highlightText,
    startOffset: tip.startOffset,
    endOffset: tip.endOffset,
  }
}

/**
 * The fields the tipper or the author of a tip may see about their own tip:
 * the public fields plus the verification outcome.
 */
export function ownTipFields(tip: TipRow) {
  return {
    ...publicTipFields(tip),
    failureReason: tip.failureReason,
    mismatchReason: tip.mismatchReason,
    onChainAuthorAddress: tip.onChainAuthorAddress ?? null,
    verifiedAt: tip.verifiedAt,
    updatedAt: tip.updatedAt,
  }
}

export async function withTipper<T extends { tipperId: Id<'users'> }>(
  db: DatabaseReader,
  tip: T
): Promise<PublicUser | null> {
  return await enrichWithUser({ db }, tip.tipperId)
}

/**
 * The v2 chain record of an article in the current `CHAIN_EPOCH`, if any.
 * Rows from an earlier epoch (a previous testnet deployment) are ignored.
 */
export async function chainArticleFor(
  db: DatabaseReader,
  articleId: Id<'articles'>,
  chainEpoch: string = currentChainEpoch()
): Promise<Doc<'chainArticles'> | null> {
  const rows = await db
    .query('chainArticles')
    .withIndex('by_article', (q) => q.eq('articleId', articleId))
    .take(20)
  return rows.find((row) => row.chainEpoch === chainEpoch) ?? null
}

/** `chainArticles.totals` of a registered article, empty otherwise. */
export function registeredTotals(
  chainArticle: Doc<'chainArticles'> | null
): Record<string, string> {
  if (!chainArticle || chainArticle.status !== 'REGISTERED') return {}
  return chainArticle.totals
}

/** Number of rows per contract version. */
export function countByVersion(tips: TipRow[]): { v1: number; v2: number } {
  const out = { v1: 0, v2: 0 }
  for (const tip of tips) out[contractVersionOf(tip)] += 1
  return out
}

/**
 * Σ recorded on-chain gross per token over v2 rows, as decimal strings. v1
 * rows have no base-unit record and are left out.
 */
export function sumBaseUnitsByToken(tips: TipRow[]): Record<string, string> {
  const sums = new Map<string, bigint>()
  for (const tip of tips) {
    if (contractVersionOf(tip) !== 'v2') continue
    const { token, gross } = paidTokenAndGross(tip)
    if (!token || !gross || !/^[0-9]{1,39}$/.test(gross)) continue
    sums.set(token, (sums.get(token) ?? BigInt(0)) + BigInt(gross))
  }
  return Object.fromEntries(
    [...sums.entries()].map(([token, sum]) => [token, sum.toString()])
  )
}
