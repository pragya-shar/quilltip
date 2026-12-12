import { defineTable } from 'convex/server'
import { v, type Infer } from 'convex/values'

export const withdrawalState = v.union(
  v.literal('queued'),
  v.literal('prepared'),
  v.literal('checking'),
  v.literal('received'),
  v.literal('claimed_elsewhere'),
  v.literal('failed'),
  v.literal('nothing_ready'),
  v.literal('held')
)

const observation = v.object({
  kind: v.union(v.literal('paid'), v.literal('zero'), v.literal('failed')),
  ledger: v.number(),
  amount: v.optional(v.string()),
})

export const withdrawalChange = v.union(
  v.object({ kind: v.literal('validate') }),
  v.object({
    kind: v.literal('prepare'),
    envelopeXdr: v.string(),
    txHash: v.string(),
    firstPossibleLedger: v.number(),
    maxTime: v.number(),
    maximumFee: v.string(),
    amount: v.string(),
  }),
  v.object({ kind: v.literal('authorize'), ledgerCloseTime: v.number() }),
  v.object({
    kind: v.literal('hold'),
    reason: v.string(),
  }),
  v.object({
    kind: v.literal('observe'),
    observation,
    chargedFee: v.optional(v.string()),
  }),
  v.object({
    kind: v.literal('expire'),
    feeKnownZero: v.boolean(),
  }),
  v.object({
    kind: v.literal('recheck_fee'),
    chargedFee: v.optional(v.string()),
    feeKnownZero: v.boolean(),
    windowClosed: v.boolean(),
  }),
  v.object({
    kind: v.literal('reconcile'),
    credit: v.optional(v.string()),
  })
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
    maximumFee: v.optional(v.string()),
    chargedFee: v.optional(v.string()),
    feeCheckAt: v.optional(v.number()),
    dispatched: v.optional(v.boolean()),
    observation: v.optional(observation),
    amount: v.optional(v.string()),
    reason: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index('by_user_active', ['userId', 'active'])
    .index('by_user', ['userId'])
    .index('by_state_updated', ['state', 'updatedAt'])
    .index('by_fee_check', ['source', 'feeCheckAt'])
    .index('by_source_open', ['network', 'source', 'sequenceOpen'])
    .index('by_contract_tx', ['chainEpoch', 'tabContractId', 'txHash']),

  tabWithdrawalAllowance: defineTable({
    granted: v.number(),
    used: v.number(),
    userId: v.optional(v.id('users')),
    chargedStroops: v.string(),
    outstandingMaximumStroops: v.string(),
  }),
}
