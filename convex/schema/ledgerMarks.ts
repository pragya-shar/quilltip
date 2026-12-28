import { defineTable } from 'convex/server'
import { v } from 'convex/values'
import { chainNetworkValidator } from '../lib/chain/schema'

/** A slower copy of the ledger clock (`convex/lib/chain/ledgerMark.ts`). */
export const ledgerMarkTables = {
  /**
   * Where the ledger stood, one row per network. `chainCursor` holds the same
   * and more, but changes each minute, and every open page whose answer read
   * it is asked again each time. This row changes about every ten minutes, or
   * at once when it no longer tells the ledger.
   */
  ledgerMarks: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    /** `chainCursor.latestLedger` as read at `readAt` (ms). */
    latestLedger: v.number(),
    readAt: v.number(),
    /** The event job stopped and waits for an operator. */
    stopped: v.boolean(),
  }).index('by_network', ['network']),
}
