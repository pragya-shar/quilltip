import { defineTable } from 'convex/server'
import { v, type Infer } from 'convex/values'

const withdrawalState = v.union(
  v.literal('queued'),
  v.literal('prepared'),
  v.literal('awaiting_index'),
  v.literal('not_sent'),
  v.literal('unconfirmed'),
  v.literal('nothing_ready'),
  v.literal('claimed_elsewhere')
)

export const withdrawalChange = v.union(
  v.object({ kind: v.literal('validate') }),
  v.object({
    kind: v.literal('prepare'),
    envelopeXdr: v.string(),
    txHash: v.string(),
    firstPossibleLedger: v.number(),
    maxTime: v.number(),
    amount: v.string(),
  }),
  v.object({ kind: v.literal('authorize'), ledgerCloseTime: v.number() }),
  v.object({ kind: v.literal('stop'), reason: v.string() }),
  v.object({ kind: v.literal('empty'), ledger: v.number() }),
  v.object({
    kind: v.literal('complete'),
    outcome: v.union(
      v.literal('paid'),
      v.literal('empty'),
      v.literal('failed'),
      v.literal('unconfirmed')
    ),
  }),
  v.object({ kind: v.literal('expire'), absenceProven: v.boolean() })
)

export type WithdrawalChange = Infer<typeof withdrawalChange>

export const withdrawalTables = {
  tabWithdrawals: defineTable({
    userId: v.id('users'),
    address: v.string(),
    verifiedAt: v.number(),
    network: v.literal('TESTNET'),
    chainEpoch: v.string(),
    tabContractId: v.string(),
    token: v.string(),
    state: withdrawalState,
    active: v.boolean(),
    indexedThroughAtRequest: v.number(),
    source: v.optional(v.string()),
    sequenceOpen: v.optional(v.boolean()),
    envelopeXdr: v.optional(v.string()),
    txHash: v.optional(v.string()),
    firstPossibleLedger: v.optional(v.number()),
    maxTime: v.optional(v.number()),
    dispatched: v.optional(v.boolean()),
    amount: v.optional(v.string()),
    reason: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index('by_user_active', ['userId', 'active'])
    .index('by_state_updated', ['state', 'updatedAt'])
    .index('by_source_open', ['network', 'source', 'sequenceOpen'])
    .index('by_contract_tx', ['chainEpoch', 'tabContractId', 'txHash']),

  tabWithdrawalAllowance: defineTable({
    granted: v.number(),
    used: v.number(),
    userId: v.optional(v.id('users')),
  }),

  // Originating session for each withdrawal job (dedicated table so
  // `tabWithdrawals` keeps its existing shape for clean rollbacks).
  tabWithdrawalOrigins: defineTable({
    withdrawalId: v.id('tabWithdrawals'),
    sessionId: v.id('authSessions'),
  }).index('by_withdrawal', ['withdrawalId']),
}
