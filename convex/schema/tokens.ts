import { defineTable } from 'convex/server'
import { v } from 'convex/values'
import { chainNetworkValidator } from '../lib/chain/schema'

/**
 * The cached state of each balance contract, one row per contract
 * (`convex/lib/chain/tokenTabState.ts`).
 *
 * A deployment with more than one token has one balance contract per token.
 * `chainConfig` keeps the state of the single contract named by
 * `TAB_CONTRACT_ID`; this table keeps the same state for every balance
 * contract, so each token's tips are offered only while its own contract is
 * ready.
 *
 * Registered, and empty until the config refresh writes one row per
 * balance contract. Nothing on the tip path reads it: today's tips use
 * `chainConfig` alone.
 */
export const tabContractStateFields = {
  network: chainNetworkValidator,
  chainEpoch: v.string(),
  tabContractId: v.string(),
  /** The contract's own `config().token`: the token contract it holds. */
  tokenContractId: v.optional(v.string()),
  /** `config().acceptor_keys`, lowercase hex (current first). */
  acceptorKeys: v.optional(v.array(v.string())),
  /** Holders of the contract's `settler` role, G addresses. */
  settlers: v.optional(v.array(v.string())),
  paused: v.optional(v.boolean()),
  /**
   * When one refresh last read every part above. A failed read keeps the
   * previous values; they count only while this is recent against
   * `refreshedAt` (`TAB_STATE_MAX_AGE_MS`).
   */
  stateReadAt: v.optional(v.number()),
  refreshedAt: v.number(),
  lastError: v.optional(v.string()),
}

/**
 * How far the indexer has read each balance contract other than
 * `TAB_CONTRACT_ID`, one row per contract and chain epoch. `chainCursor`
 * keeps the position of `TAB_CONTRACT_ID`, Core and NFT; its fields have the
 * same meaning here.
 *
 * Each contract has its own position, so a page of one that cannot be stored
 * stops only that one, and a contract that leaves `BALANCE_CONTRACTS` goes on
 * from its row when it is listed again. Empty until such a contract is
 * followed.
 *
 * The row is written before the first page is asked for, so its creation
 * time is before every ledger that the read does not cover on that side: a
 * receipt accepted later can only be paid in a ledger from `firstLedger` on.
 */
export const tabContractCursorFields = {
  network: chainNetworkValidator,
  chainEpoch: v.string(),
  tabContractId: v.string(),
  /**
   * The ledger the first read started at. It never changes: events of the
   * contract before it were not read.
   */
  firstLedger: v.number(),
  cursor: v.optional(v.string()),
  lastLedger: v.number(),
  /** Unix seconds. */
  lastLedgerCloseTime: v.number(),
  latestLedger: v.number(),
  oldestLedger: v.number(),
  lagLedgers: v.number(),
  /** A network reset is on `chainCursor`: it stops every contract. */
  status: v.union(
    v.literal('OK'),
    v.literal('LAGGING'),
    v.literal('BEHIND_RETENTION')
  ),
  /** First ledger to read when `cursor` is unset (a replay). */
  startLedger: v.optional(v.number()),
  statusReason: v.optional(v.string()),
  lastRunAt: v.optional(v.number()),
  lastError: v.optional(v.string()),
  updatedAt: v.number(),
}

export const tokensTables = {
  tabContractStates: defineTable(tabContractStateFields).index('by_contract', [
    'network',
    'tabContractId',
  ]),
  tabContractCursors: defineTable(tabContractCursorFields).index(
    'by_contract',
    ['network', 'chainEpoch', 'tabContractId']
  ),
}
