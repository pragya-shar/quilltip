/**
 * `authorEarnings` updates for v2 direct and batch tips
 * (docs/architecture/v2/06-app-integration.md, section 6.2).
 *
 * Rule: when a direct or batch tip becomes `CONFIRMED` or `MISMATCH`,
 * `earned += net` for the on-chain recipient's user, and nothing when the
 * address belongs to no user. `net` is the recorded on-chain `Tipped.net`
 * (`netBaseUnits`), never a client value.
 *
 * - **Co-author splits.** `Tipped.net` covers every recipient. It is divided
 *   with the split that stood at the tip (`chain/tipSplit.ts`) and the
 *   contract's rule (I-2): each later recipient receives
 *   `floor(net × bps / 10,000)` and the first the remainder. A tip with
 *   co-authors waits until the indexer has its event. When the events do not
 *   say how it was divided, nobody is credited: the row is marked with
 *   `earningsSkipReason: 'split_unknown'`, and the tip stays paid and counted.
 * - **Idempotency.** A row is handled once; `earningsAppliedAt` marks it.
 * - **Review.** A `MISMATCH` row with `needsReview` (a payment field differs,
 *   or the transaction holds no `Tipped` event) is not credited: its stored
 *   token and gross are the prepared values, not the decoded ones. It is
 *   marked with `earningsSkipReason: 'needs_review'` for a reviewer.
 * - **Recipient.** The row's expected author is credited when their linked
 *   address is the on-chain address. Any other address is credited only when
 *   exactly one user links it, because a linked address is not proof of
 *   ownership.
 * - **Cents.** The display figures use the USD amount stored on the row at
 *   prepare (`amountCents`), in proportion to each recipient's share of gross.
 * - **List.** Each credit also writes one `directTipCredits` row for that
 *   user, with their share, which the writer's list of direct tips reads. It
 *   does not ask the wallet tip switch: a tip under way as the switch goes
 *   off is still paid and credited, and no later run writes its row.
 */
import {
  verifiedStellarAddress,
  walletNetworkPassphrase,
} from './walletVerification'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { BPS_DENOMINATOR } from './chain/fees'
import { verifiedHolders } from './chain/payoutWallet'
import { splitAtTip } from './chain/tipSplit'
import { creditAuthorEarnings, roundCents } from './authorEarnings'
import { contractVersionOf } from './tipReads'

export type TipTable = 'tips' | 'highlightTips'
type TipRow = Doc<'tips'> | Doc<'highlightTips'>

export type ApplyResult =
  | 'credited'
  | 'not_applicable'
  | 'already_applied'
  | 'no_amount'
  | 'needs_review'
  /** Nothing is written: a later sync asks again. */
  | 'waiting'
  | 'split_unknown'

const BASE_UNITS = /^[0-9]{1,39}$/

function parseBaseUnits(value: string | undefined): bigint | null {
  if (!value || !BASE_UNITS.test(value)) return null
  return BigInt(value)
}

/**
 * `(address, share)` per recipient of `net`. Uses the registered splits only
 * when their first recipient is the on-chain author; otherwise the author
 * receives all of `net`.
 */
export function recipientShares(
  net: bigint,
  onChainAuthor: string,
  splits: Array<{ recipient: string; bps: number }>
): Array<{ address: string; share: bigint }> {
  if (splits.length < 2 || splits[0]?.recipient !== onChainAuthor) {
    return [{ address: onChainAuthor, share: net }]
  }
  const denominator = BigInt(BPS_DENOMINATOR)
  const others = splits.slice(1).map((s) => ({
    address: s.recipient,
    share: (net * BigInt(s.bps)) / denominator,
  }))
  const rest = others.reduce((sum, o) => sum + o.share, BigInt(0))
  return [{ address: onChainAuthor, share: net - rest }, ...others]
}

function addBaseUnits(
  record: Record<string, string> | undefined,
  token: string,
  amount: bigint
): Record<string, string> {
  const current = parseBaseUnits(record?.[token]) ?? BigInt(0)
  return { ...record, [token]: (current + amount).toString() }
}

/** USD cents for `share`, proportional to the row's stored USD amount. */
export function shareCents(row: TipRow, share: bigint): number {
  const gross = parseBaseUnits(row.grossBaseUnits)
  if (!gross || gross <= BigInt(0)) return 0
  // Scale to 1e6 parts to keep precision before converting to a number.
  const parts = Number((share * BigInt(1_000_000)) / gross) / 1_000_000
  return roundCents(row.amountCents * parts)
}

/**
 * The user to credit for `address`: the row's expected author when they
 * verified that address, otherwise the only user that verified it. Unverified
 * links credit nobody; earnings already credited are not changed.
 */
async function userForAddress(
  ctx: QueryCtx,
  row: TipRow,
  address: string
): Promise<Doc<'users'> | null> {
  const network = walletNetworkPassphrase()
  const expected = await ctx.db.get(row.authorId)
  if (verifiedStellarAddress(expected, network) === address) return expected
  const holders = await verifiedHolders(ctx, address, network)
  return holders.length === 1 ? holders[0]! : null
}

/**
 * What the contract paid for a credited tip, or null when the stored events do
 * not say how it was divided: each share, and the share of each account. An
 * account stands for the wallet it proves today, so one that changed its wallet
 * since the tip is not here. `accounts` keeps each answer for the next tip of
 * the same writers.
 */
export async function paidShares(
  ctx: QueryCtx,
  row: TipRow,
  accounts: Map<string, Id<'users'> | null>
): Promise<{
  shares: bigint[]
  ofAccount: Map<Id<'users'>, bigint>
} | null> {
  const net = parseBaseUnits(row.netBaseUnits)
  const author = row.onChainAuthorAddress
  if (net === null || !author) return null
  const split = await splitAtTip(ctx, row, author)
  if (split.state !== 'known') return null
  const shares: bigint[] = []
  const ofAccount = new Map<Id<'users'>, bigint>()
  for (const { address, share } of recipientShares(net, author, split.splits)) {
    if (share <= BigInt(0)) continue
    shares.push(share)
    const key = `${row.authorId} ${address}`
    let account = accounts.get(key)
    if (account === undefined) {
      account = (await userForAddress(ctx, row, address))?._id ?? null
      accounts.set(key, account)
    }
    if (account) ofAccount.set(account, share)
  }
  return { shares, ofAccount }
}

async function articleTitle(ctx: MutationCtx, row: TipRow): Promise<string> {
  if ('articleTitle' in row && typeof row.articleTitle === 'string') {
    return row.articleTitle
  }
  const article = await ctx.db.get(row.articleId)
  return article?.title ?? ''
}

async function creditUser(
  ctx: MutationCtx,
  credit: {
    userId: Id<'users'>
    table: TipTable
    row: TipRow
    title: string
    token: string
    share: bigint
    now: number
  }
): Promise<void> {
  const cents = shareCents(credit.row, credit.share)
  await creditAuthorEarnings(ctx, {
    authorId: credit.userId,
    articleId: credit.row.articleId,
    articleTitle: credit.title,
    shareCents: cents,
    now: credit.now,
  })
  const earnings = await ctx.db
    .query('authorEarnings')
    .withIndex('by_user', (q) => q.eq('userId', credit.userId))
    .first()
  if (!earnings) return
  await ctx.db.patch(earnings._id, {
    earnedBaseUnits: addBaseUnits(
      earnings.earnedBaseUnits,
      credit.token,
      credit.share
    ),
    // The wallet part of earnedBaseUnits, a lifetime total (#552).
    walletEarnedBaseUnits: addBaseUnits(
      earnings.walletEarnedBaseUnits,
      credit.token,
      credit.share
    ),
    v2TipCount: (earnings.v2TipCount ?? 0) + 1,
    v2EarnedCents: roundCents((earnings.v2EarnedCents ?? 0) + cents),
  })
  // The writer's list of direct tips shows this share, for this writer.
  await ctx.db.insert('directTipCredits', {
    userId: credit.userId,
    chainEpoch: credit.row.chainEpoch ?? '',
    at: credit.row.createdAt,
    table: credit.table,
    tipId: credit.row._id,
    shareBaseUnits: credit.share.toString(),
    token: credit.token,
    shareCents: cents,
  })
}

/**
 * Credits one v2 row's net to its on-chain recipients, once. Safe to call
 * from any code path that just made a row `CONFIRMED` or `MISMATCH`, and from
 * the periodic sync.
 */
export async function applyV2TipEarnings(
  ctx: MutationCtx,
  table: TipTable,
  rowId: Id<'tips'> | Id<'highlightTips'>,
  now: number
): Promise<ApplyResult> {
  const row = (await ctx.db.get(rowId)) as TipRow | null
  if (
    !row ||
    contractVersionOf(row) !== 'v2' ||
    (row.status !== 'CONFIRMED' && row.status !== 'MISMATCH')
  ) {
    return 'not_applicable'
  }
  if (row.earningsAppliedAt !== undefined) return 'already_applied'

  const mark = async (skipReason?: string) => {
    const patch = {
      earningsAppliedAt: now,
      ...(skipReason ? { earningsSkipReason: skipReason } : {}),
    }
    if (table === 'tips') {
      await ctx.db.patch(row._id as Id<'tips'>, patch)
    } else {
      await ctx.db.patch(row._id as Id<'highlightTips'>, patch)
    }
  }

  if (typeof row.verifiedAt !== 'number' || row.verifiedAt <= 0) {
    // The chain layer sets the status and verifiedAt together; a paid status
    // without it is left for review instead of blocking the sync.
    await mark('unverified')
    return 'needs_review'
  }
  if (row.needsReview) {
    await mark('needs_review')
    return 'needs_review'
  }
  if (row.reviewResolution === 'no_credit') {
    await mark('review_no_credit')
    return 'needs_review'
  }

  // Earnings follow the decoded event (section 6.4).
  const net = parseBaseUnits(row.netBaseUnits)
  const token = row.onChainTokenContractId ?? row.tokenContractId
  const author = row.onChainAuthorAddress
  if (net === null || net <= BigInt(0) || !token || !author) {
    await mark('no_amount')
    return 'no_amount'
  }

  const split = await splitAtTip(ctx, row, author)
  if (split.state === 'waiting') return 'waiting'
  if (split.state === 'unknown') {
    console.error(
      JSON.stringify({ code: 'TIP_SPLIT_UNKNOWN', table, tipId: row._id })
    )
    await mark('split_unknown')
    return 'split_unknown'
  }
  const shares = recipientShares(net, author, split.splits)
  const title = await articleTitle(ctx, row)
  for (const { address, share } of shares) {
    if (share <= BigInt(0)) continue
    const user = await userForAddress(ctx, row, address)
    if (!user) continue
    await creditUser(ctx, {
      userId: user._id,
      table,
      row,
      title,
      token,
      share,
      now,
    })
  }
  await mark()
  return 'credited'
}

/** Rows handled per (table, status) in one sync run. */
export const SYNC_BATCH = 50
/** Rows read for them: tips that wait for their event stay in the range, and
 * must not keep the ones behind them from their credit. */
export const SYNC_READ = 200

export const SYNC_SOURCES: Array<{
  table: TipTable
  paidStatus: 'CONFIRMED' | 'MISMATCH'
}> = [
  { table: 'tips', paidStatus: 'CONFIRMED' },
  { table: 'tips', paidStatus: 'MISMATCH' },
  { table: 'highlightTips', paidStatus: 'CONFIRMED' },
  { table: 'highlightTips', paidStatus: 'MISMATCH' },
]

/** The v2 paid rows of one source that the sync has not handled yet. */
const uncredited = (
  db: QueryCtx['db'],
  { table, paidStatus }: (typeof SYNC_SOURCES)[number]
) =>
  db
    .query(table)
    .withIndex('by_version_status_earnings', (q) =>
      q
        .eq('contractVersion', 'v2')
        .eq('status', paidStatus)
        .eq('earningsAppliedAt', undefined)
    )

/** Whether the sync has a row to handle. */
export async function hasV2TipsToCredit(ctx: QueryCtx): Promise<boolean> {
  for (const source of SYNC_SOURCES) {
    if (await uncredited(ctx.db, source).first()) return true
  }
  return false
}

/**
 * One bounded pass over v2 paid rows that the sync has not handled yet,
 * through the `by_version_status_earnings` index. Handling a row sets
 * `earningsAppliedAt`, which moves it out of the index range, so the next
 * pass starts where this one stopped. No cursor is kept, so a row confirmed
 * late or out of order is still found. A tip that waits for its event is left
 * in the range and looked past. `more` is true when a source may have more
 * rows to handle now.
 */
export async function syncV2TipEarningsBatch(
  ctx: MutationCtx,
  now: number
): Promise<{ credited: number; more: boolean }> {
  let credited = 0
  let more = false
  for (const source of SYNC_SOURCES) {
    let handled = 0
    for (const row of await uncredited(ctx.db, source).take(SYNC_READ)) {
      const result = await applyV2TipEarnings(ctx, source.table, row._id, now)
      if (result === 'credited') credited += 1
      if (result !== 'waiting') handled += 1
      if (handled === SYNC_BATCH) break
    }
    if (handled === SYNC_BATCH) more = true
  }
  return { credited, more }
}
