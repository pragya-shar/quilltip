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
 * - **Not governed here.** `verifiedTipFilter` and `isVerifiedTip`
 *   (`lib/verifiedTips.ts`: `CONFIRMED` with `verifiedAt`) are a separate
 *   rule, used by the article, highlight and user tip stats and the v1 NFT
 *   threshold. The v2 NFT threshold is decided by the contract from
 *   `Core.article_total`, which tab tips never reach.
 * - **Amounts.** v2 base-unit amounts are the recorded on-chain values
 *   (`grossBaseUnits`, `feeBaseUnits`, `netBaseUnits` from the `Tipped` event),
 *   never a client value.
 * - **Bounds.** Array queries read at most `LIST_LIMIT` rows; aggregates read
 *   at most `AGGREGATE_LIMIT` rows and report `complete: false` beyond that.
 */
import { v } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { DatabaseReader } from '../_generated/server'
import { currentChainEpoch } from './chain/env'
import { enrichWithUser, type AccountOf, type PublicUser } from './enrich'
import { accountName, presentationAvatar } from './profileCopies'

export type TipRow = Doc<'tips'> | Doc<'highlightTips'>
export type ContractVersion = 'v1' | 'v2'

/** Rows returned by an array query. */
export const LIST_LIMIT = 100
/** Rows read by one aggregate. */
export const AGGREGATE_LIMIT = 2_000
/** Largest page a paginated query returns. */
export const MAX_PAGE_SIZE = 100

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

/** Credited cents at the tip’s quote, using approved decoded gross when applicable. */
export function decodedCents(row: TipRow): number {
  if (row.reviewResolution !== 'credit_decoded') return row.amountCents
  const expected = row.grossBaseUnits ? BigInt(row.grossBaseUnits) : BigInt(0)
  const decoded = row.onChainGrossBaseUnits
    ? BigInt(row.onChainGrossBaseUnits)
    : null
  if (decoded === null || expected <= BigInt(0)) return row.amountCents
  // The decoded amount at the row's own quote, rounded half up.
  const scaled = BigInt(row.amountCents) * decoded * BigInt(2) + expected
  return Number(scaled / (expected * BigInt(2)))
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
 * Who sent a tip, for counting distinct supporters: the account when there
 * is one, else the paying wallet (a tip from a wallet with no account), so
 * two wallets count as two readers and one wallet's tips as one.
 */
export function tipperKey(row: {
  _id: string
  tipperId?: Id<'users'>
  onChainTipperAddress?: string
  expectedTipperAddress?: string
}): string {
  if (row.tipperId) return row.tipperId
  const wallet = row.onChainTipperAddress ?? row.expectedTipperAddress
  return wallet ? `wallet:${wallet}` : `row:${row._id}`
}

/**
 * The fields the tipper of a tip may see about their own tip: the public
 * fields plus the verification outcome. Never for the writer who received it
 * (`receivedTipFields`).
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

/**
 * A tip with its writer's name and photo as the account has them now: the
 * copies on the row can be earlier ones. Without the account, neither.
 */
export async function withWriterNow<T extends TipRow>(
  tip: T,
  accountOf: AccountOf
): Promise<T> {
  const writer = await accountOf(tip.authorId)
  return {
    ...tip,
    authorName: accountName(writer) ?? undefined,
    authorAvatar: presentationAvatar(writer?.avatar),
  }
}

/**
 * A reader's own row, as the older lists of sent tips answer it, without what
 * was not written for the reader: an operator's note on a held payment, and
 * the share that the reader came from.
 */
export function ownTipRow<T extends Doc<'tips'> | Doc<'highlightTips'>>(
  tip: T
) {
  const { reviewNote: _note, sourceShareId: _share, ...own } = tip
  return own
}

const receivedFields = {
  articleId: v.id('articles'),
  /** The caller. */
  authorId: v.id('users'),
  articleTitle: v.string(),
  contractVersion: v.union(v.literal('v1'), v.literal('v2')),
  channel: v.optional(
    v.union(v.literal('direct'), v.literal('batch'), v.literal('tab'))
  ),
  status: v.string(),
  mismatchReason: v.optional(v.literal('author')),
  amountCents: v.number(),
  amountUsdSuspicious: v.optional(v.boolean()),
  stellarNetwork: v.optional(v.string()),
  stellarAmountXlm: v.optional(v.string()),
  grossBaseUnits: v.optional(v.string()),
  message: v.optional(v.string()),
  createdAt: v.number(),
  /** The caller tipped their own article. */
  fromSelf: v.boolean(),
  sourceArticle: v.union(
    v.null(),
    v.object({
      title: v.string(),
      slug: v.string(),
      authorUsername: v.string(),
    })
  ),
}

/** A received tip on an article, as its writer gets it. */
export const receivedTipValidator = v.object({
  _id: v.id('tips'),
  ...receivedFields,
})

/** A received tip on a line, as its writer gets it. */
export const receivedHighlightTipValidator = v.object({
  _id: v.id('highlightTips'),
  ...receivedFields,
  highlightText: v.string(),
})

/**
 * All that a writer gets of a tip they received. A tip shows no reader
 * identity (`convex/activity.ts`): no account, name, picture, address or
 * request of the reader, and not the transaction, which can name the paying
 * account. Each field is named here, never spread from the row, and the
 * queries' `returns` refuse any other.
 */
export function receivedTipFields(tip: TipRow, writerId: Id<'users'>) {
  return {
    articleId: tip.articleId,
    authorId: tip.authorId,
    articleTitle: tip.articleTitle,
    contractVersion: contractVersionOf(tip),
    channel: tip.channel,
    status: tip.status,
    // The one reason with words of its own on the page. The others name the
    // payment field that differed.
    mismatchReason:
      tip.mismatchReason === 'author' ? ('author' as const) : undefined,
    amountCents: tip.amountCents,
    amountUsdSuspicious:
      'amountUsdSuspicious' in tip ? tip.amountUsdSuspicious : undefined,
    stellarNetwork: tip.stellarNetwork,
    stellarAmountXlm: tip.stellarAmountXlm,
    grossBaseUnits: tip.grossBaseUnits,
    message: tip.message,
    createdAt: tip.createdAt,
    fromSelf: tip.tipperId === writerId,
  }
}

export async function withTipper<T extends { tipperId?: Id<'users'> }>(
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
