import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/**
 * A person's own money in and out of their balance: one row for each event
 * the index applied. `added` is a `Deposited` that no grant made (practice
 * money has its grant), `withdrawn` a `Withdrawn`. For the list in Pocket
 * only: no balance and no total is read from it. A row names the account,
 * never a user or a wallet. Written by `convex/lib/chain/moneyMoves.ts`;
 * spread into `convex/schema.ts`.
 */
export const moneyMovesTables = {
  moneyMoves: defineTable({
    tabAccountId: v.id('tabAccounts'),
    chainEpoch: v.string(),
    /** Unique within one epoch: event ids start again after a reset. */
    eventId: v.string(),
    kind: v.union(v.literal('added'), v.literal('withdrawn')),
    /** Base units of `token`, above 0. */
    amount: v.string(),
    /** The token of the balance contract that published the event. */
    token: v.string(),
    ledger: v.number(),
    /** When that ledger closed, in Unix seconds, as `chainEvents` has it. */
    ledgerCloseTime: v.number(),
    txHash: v.string(),
  })
    // Once per event and epoch, checked before each insert.
    .index('by_event', ['eventId', 'chainEpoch'])
    // Newest first: event ids are in chain order.
    .index('by_account', ['tabAccountId', 'eventId']),
}
