/** One-time operator count following the change to writer-bound vouchers.
 * No identity, payment data, or pagination state leaves the action. This is
 * a scan across pages, not an atomic snapshot across the whole database. */
import { v } from 'convex/values'
import { internal } from '../_generated/api'
import { internalAction, internalQuery } from '../_generated/server'
import {
  isStellarAddressVerified,
  walletNetworkPassphrase,
} from '../lib/walletVerification'
import { pairReceipts } from '../lib/chain/tabLedger'
import { MAX_RECEIPTS_PER_PAIR } from '../lib/chain/voucher'

const totals = () => ({
  pairs: 0,
  receipts: 0,
  mixedPairs: 0,
  receiptsInMixedPairs: 0,
  mismatchedReceipts: 0,
  walletsVerifiedByMultipleAccounts: 0,
  unsettledReceiptsInMixedPairs: 0,
  inconsistentSequences: 0,
})
type Totals = ReturnType<typeof totals>
type Batch = { counts: Totals; next: string | null }

export const page = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }): Promise<Batch> => {
    // At most ten vouchers of 256 receipts apiece, plus overflow checks.
    const rows = await ctx.db
      .query('tabVouchers')
      .paginate({ cursor, numItems: 10 })
    const counts = totals()
    for (const pair of rows.page) {
      const entries = await pairReceipts(ctx, pair)
      if (entries.length > MAX_RECEIPTS_PER_PAIR)
        throw new Error('Pair exceeds the receipt limit. No full count.')
      counts.pairs++
      counts.receipts += entries.length
      if (
        pair.seq !== entries.length ||
        entries.some((entry, index) => entry.seq !== index + 1)
      )
        counts.inconsistentSequences++
      const mismatch = entries.filter(
        (row) => row.authorId !== pair.authorId
      ).length
      if (mismatch === 0) continue
      counts.mixedPairs++
      counts.receiptsInMixedPairs += entries.length
      counts.mismatchedReceipts += mismatch
      counts.unsettledReceiptsInMixedPairs += entries.filter(
        (row) => row.status !== 'SETTLED'
      ).length
    }
    return { counts, next: rows.isDone ? null : rows.continueCursor }
  },
})

// Current proofs only. An old wallet that was unlinked does not count
// as a current proof. Only the first verified account counts an address.
export const walletPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }): Promise<Batch> => {
    const counts = totals()
    const network = walletNetworkPassphrase()
    const rows = await ctx.db
      .query('users')
      .withIndex('by_stellar_address', (q) => q.gt('stellarAddress', ''))
      .paginate({ cursor, numItems: 12 })
    for (const user of rows.page) {
      const address = user.stellarAddress
      if (!address || !isStellarAddressVerified(user, network)) continue
      const linked = await ctx.db
        .query('users')
        .withIndex('by_stellar_address', (q) => q.eq('stellarAddress', address))
        .take(51)
      if (linked.length > 50)
        throw new Error('Too many wallet links for a complete count.')
      const proved = linked.filter((row) =>
        isStellarAddressVerified(row, network)
      )
      if (proved.length > 1 && proved[0]!._id === user._id)
        counts.walletsVerifiedByMultipleAccounts++
    }
    return { counts, next: rows.isDone ? null : rows.continueCursor }
  },
})

export const count = internalAction({
  args: {},
  handler: async (ctx): Promise<Totals> => {
    const result = totals()
    for (const wallets of [false, true]) {
      let cursor: string | null = null
      do {
        const batch: Batch = wallets
          ? await ctx.runQuery(internal.chain.tabPairOwners.walletPage, {
              cursor,
            })
          : await ctx.runQuery(internal.chain.tabPairOwners.page, { cursor })
        for (const key of Object.keys(result) as Array<keyof Totals>)
          result[key] += batch.counts[key]
        if (batch.next !== null && batch.next === cursor)
          throw new Error('Pair count made no progress.')
        cursor = batch.next
      } while (cursor !== null)
    }
    return result
  },
})
