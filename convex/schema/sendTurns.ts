import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/** The line in front of each paying account (`convex/lib/sponsor/turns.ts`). */
export const sendTurnTables = {
  /**
   * One row for each send that holds its account's turn or waits for it, and
   * none once it is over: the table is as long as the line.
   */
  sendTurns: defineTable({
    account: v.union(v.literal('sponsor'), v.literal('treasury')),
    /** What is sent: the address of the account to open, the grant's id, or a
     * change of an account's passkeys or its rent (`backupAsk`, `rentAsk`). */
    ref: v.string(),
    /** The run that its turn starts. */
    run: v.union(
      v.object({
        kind: v.literal('deploy'),
        rowId: v.id('passkeyCredentials'),
        /** The attempt it takes over (`passkeyAccountStore.claimDeploy`). */
        takeover: v.optional(v.number()),
      }),
      v.object({ kind: v.literal('gift'), grantId: v.id('practiceGrants') })
    ),
    /** Lower goes first; the same rank goes in the order asked. */
    rank: v.number(),
    /** When it asked. For a change of passkeys that has the turn, the turn's
     * name too: a new one each time that a run claims in it (`askTurn`). */
    askedAt: v.number(),
    /** When it got the turn (ms). Absent while it waits. */
    heldAt: v.optional(v.number()),
    /** It waited before it got the turn. */
    waited: v.optional(v.boolean()),
    /** The end of this turn is watched (`sendTurns.watch`). */
    watched: v.optional(v.boolean()),
    /** Its first turn passed with no run: this is its last one. */
    again: v.optional(v.boolean()),
  })
    .index('by_line', ['account', 'heldAt', 'rank', 'askedAt'])
    .index('by_ref', ['ref']),
}
