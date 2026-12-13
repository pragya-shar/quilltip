/**
 * The automatic collectible's sum and decision
 * (docs/architecture/v2/06-app-integration.md, section 6.3).
 *
 * Balance tips count when their receipt is `SETTLED`: paid on chain in full,
 * a final state. A partly paid receipt counts once it settles in full. Only
 * receipts of the current chain epoch (the index prefix) and of the XLM
 * balance contract count. A receipt has no contract field: its account
 * decides (`tabAccounts.tabContractId`, one account per reader and contract),
 * so a receipt of a second balance contract, held in another token, is never
 * added as if it were stroops. The caller checks that the balance contract
 * holds the threshold token.
 *
 * The read stops once Core plus the sum reaches the threshold, and after
 * `SUM_ROW_LIMIT` rows. Settled receipts never leave that state, so the
 * attested figure can be lower than what settled, never higher.
 */
import type { Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'

/** Settled receipts read at most for one article in one check. */
export const SUM_ROW_LIMIT = 2_000

export type TabSum = {
  /** Counted balance tips, in base units of the balance contract's token. */
  total: bigint
  /** Receipt rows read, counted or not. */
  rows: number
  /** Documents read: the rows and their accounts. */
  reads: number
  /** `SUM_ROW_LIMIT` rows were read and the sum is still short of `need`. */
  bounded: boolean
}

/**
 * Σ `amount` of the article's settled receipts on accounts of
 * `tabContractId`, read until the sum reaches `need`. `since` (ms) counts only
 * receipts settled at or after it; unset counts every settled receipt.
 */
export async function settledTabTotal(
  ctx: QueryCtx,
  args: {
    network: 'TESTNET' | 'MAINNET'
    chainEpoch: string
    articleKey: string
    tabContractId: string
    need: bigint
    since?: number
  }
): Promise<TabSum> {
  const zero = BigInt(0)
  let total = zero
  let rows = 0
  let reads = 0
  if (args.need <= zero) return { total, rows, reads, bounded: false }
  const contractOf = new Map<Id<'tabAccounts'>, string | null>()
  const settled = ctx.db
    .query('tabReceipts')
    .withIndex('by_epoch_article_status', (q) =>
      q
        .eq('chainEpoch', args.chainEpoch)
        .eq('articleKey', args.articleKey)
        .eq('status', 'SETTLED')
    )
  for await (const row of settled) {
    rows++
    reads++
    if (
      row.network === args.network &&
      (args.since === undefined || row.updatedAt >= args.since)
    ) {
      let contract = contractOf.get(row.tabAccountId)
      if (contract === undefined) {
        reads++
        contract = (await ctx.db.get(row.tabAccountId))?.tabContractId ?? null
        contractOf.set(row.tabAccountId, contract)
      }
      if (contract === args.tabContractId) {
        total += BigInt(row.amount)
        if (total >= args.need) return { total, rows, reads, bounded: false }
      }
    }
    if (rows >= SUM_ROW_LIMIT) return { total, rows, reads, bounded: true }
  }
  return { total, rows, reads, bounded: false }
}

/** The backend's decision: Core plus balance tips reach the threshold. */
export function reachesThreshold(
  coreTotal: bigint,
  tabTotal: bigint,
  threshold: bigint
): boolean {
  return coreTotal + tabTotal >= threshold
}
