/** Internal only. Compare every receipt and voucher in one consistent
 * snapshot. On any limit or ambiguous link, return no partial answer. */
import { internalQuery } from '../_generated/server'
import type { Doc } from '../_generated/dataModel'
import {
  isStellarAddressVerified,
  walletNetworkPassphrase,
} from '../lib/walletVerification'
import { MAX_RECEIPTS_PER_PAIR } from '../lib/chain/voucher'

type Voucher = Doc<'tabVouchers'>
type Receipt = Doc<'tabReceipts'>
const key = (row: Voucher | Receipt) =>
  JSON.stringify([row.tabAccountId, row.keyId, row.writerAddress])

export const count = internalQuery({
  args: {},
  handler: async (ctx) => {
    const counts = {
      pairs: 0,
      receipts: 0,
      mixedPairs: 0,
      receiptsInMixedPairs: 0,
      mismatchedReceipts: 0,
      walletsVerifiedByMultipleAccounts: 0,
      unsettledReceiptsInMixedPairs: 0,
      inconsistentSequences: 0,
    }
    const stop = () => new Error('Incomplete voucher audit. No count.')
    const budget = async () => {
      const { bytesRead } = await ctx.meta.getTransactionMetrics()
      if (bytesRead.used > 7 * 1024 * 1024) throw stop()
    }
    // One extra row detects a truncated scan. Retain only fields used in
    // the comparison. Do not log addresses, signatures or reader data.
    const pairs = new Map<
      string,
      {
        voucher: Pick<Voucher, 'chainEpoch' | 'network' | 'seq' | 'authorId'>
        sequences: Set<number>
        size: number
        mismatches: number
        unsettled: number
      }
    >()
    for await (const row of ctx.db.query('tabVouchers')) {
      const id = key(row)
      if (++counts.pairs > 500 || pairs.has(id)) throw stop()
      const { chainEpoch, network, seq, authorId } = row
      pairs.set(id, {
        voucher: { chainEpoch, network, seq, authorId },
        sequences: new Set(),
        size: 0,
        mismatches: 0,
        unsettled: 0,
      })
      if (counts.pairs % 32 === 0) await budget()
    }
    await budget()
    for await (const receipt of ctx.db.query('tabReceipts')) {
      const pair = pairs.get(key(receipt))
      if (
        !pair ||
        ++counts.receipts > 2000 ||
        pair.voucher.network !== receipt.network ||
        pair.voucher.chainEpoch !== receipt.chainEpoch ||
        ++pair.size > MAX_RECEIPTS_PER_PAIR
      )
        throw stop()
      if (receipt.authorId !== pair.voucher.authorId) pair.mismatches++
      if (receipt.status !== 'SETTLED') pair.unsettled++
      if (
        Number.isSafeInteger(receipt.seq) &&
        receipt.seq >= 1 &&
        receipt.seq <= pair.voucher.seq
      )
        pair.sequences.add(receipt.seq)
      if (counts.receipts % 32 === 0) await budget()
    }
    await budget()
    for (const pair of pairs.values()) {
      if (
        pair.size === 0 ||
        pair.size !== pair.voucher.seq ||
        pair.size !== pair.sequences.size
      )
        counts.inconsistentSequences++
      if (!pair.mismatches) continue
      counts.mixedPairs++
      counts.receiptsInMixedPairs += pair.size
      counts.mismatchedReceipts += pair.mismatches
      counts.unsettledReceiptsInMixedPairs += pair.unsettled
    }
    const network = walletNetworkPassphrase()
    const wallets = new Map<string, number>()
    let links = 0
    for await (const user of ctx.db
      .query('users')
      .withIndex('by_stellar_address', (q) => q.gt('stellarAddress', ''))) {
      if (++links > 500) throw stop()
      if (links % 32 === 0) await budget()
      const address = user.stellarAddress
      if (!address || !isStellarAddressVerified(user, network)) continue
      const proofs = (wallets.get(address) ?? 0) + 1
      wallets.set(address, proofs)
      if (proofs === 2) counts.walletsVerifiedByMultipleAccounts++
    }
    await budget()
    return counts
  },
})
