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

export const tokensTables = {
  tabContractStates: defineTable(tabContractStateFields).index('by_contract', [
    'network',
    'tabContractId',
  ]),
}
