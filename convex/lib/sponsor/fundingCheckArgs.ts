/** The worker sends only the version it read and its bounded evidence.
 * Validators live outside the scheduler and sponsor modules so they can
 * initialize before any internal function is registered. */
import { v, type Infer } from 'convex/values'
import type { Add } from './fundingStore'
import type { Doc } from '../../_generated/dataModel'
import {
  fundingAuthorization,
  fundingRead,
  fundingDecision,
  fundingParkReason,
  fundingReviewReason,
  sponsorTables,
  fundingReceipt,
} from '../../schema/sponsor'
import { reviewHistory } from './fundingQueue'

// Dispatch or a subsequent claim invalidates every outstanding read.
// Do not pass a whole signed request back as a mutation argument.
export const claimKey = v.object({
  id: v.id('sponsoredCalls'),
  next: v.number(),
  status: v.string(),
  requestId: v.string(),
  reference: v.string(),
  feeHash: v.optional(v.string()),
  feeState: v.optional(v.string()),
  open: v.boolean(),
  parked: v.optional(v.string()),
  firstRead: v.optional(v.number()),
  disputed: v.optional(v.boolean()),
  winner: v.optional(v.string()),
  reviews: v.optional(v.number()),
})

export function claimed(row: Add) {
  return {
    id: row._id,
    next: row.fundingNextCheckAt!,
    status: row.status,
    requestId: row.requestId,
    reference: row.funding.reference,
    feeHash: row.txHash,
    feeState: row.funding.feeState,
    open: row.fundingOpen,
    parked: row.fundingParked,
    firstRead: row.funding.evidence?.first.checkedAt,
    disputed: row.funding.conflict,
    winner: row.funding.execution?.txHash,
    reviews: reviewHistory(row).length,
  }
}

export function stillCurrent(
  row: Doc<'sponsoredCalls'>,
  key: Infer<typeof claimKey>
) {
  return (
    row._id === key.id &&
    row.fundingNextCheckAt === key.next &&
    row.status === key.status &&
    row.requestId === key.requestId &&
    row.funding?.reference === key.reference &&
    row.fundingOpen === key.open &&
    row.txHash === key.feeHash &&
    row.funding.feeState === key.feeState &&
    row.fundingParked === key.parked &&
    row.funding.evidence?.first.checkedAt === key.firstRead &&
    row.funding.conflict === key.disputed &&
    reviewHistory(row).length === (key.reviews ?? 0) &&
    row.funding.execution?.txHash === key.winner
  )
}

const checkedAt = v.number()
const hash = v.string()
const execution = v.union(
  v.object({
    kind: v.union(
      v.literal('waiting'),
      v.literal('gap'),
      v.literal('unavailable')
    ),
  }),
  v.object({
    kind: v.literal('found'),
    checkedAt,
    proof: v.object({
      execution: v.object({
        txHash: hash,
        ledger: v.number(),
        authorization: fundingAuthorization,
      }),
      balanceAfter: v.string(),
      receipt: fundingReceipt,
    }),
  }),
  v.object({ kind: v.literal('contradiction'), read: fundingRead }),
  v.object({
    kind: v.literal('absent'),
    checkedAt,
    unrelated: v.optional(
      v.array(
        v.object({
          txHash: hash,
          ledger: v.number(),
          eventId: v.string(),
        })
      )
    ),
  })
)
const fee = v.union(
  v.object({ kind: v.literal('unknown') }),
  v.object({ kind: v.literal('absent'), hash, checkedAt }),
  v.object({
    kind: v.literal('paid'),
    hash,
    checkedAt,
    fee: v.string(),
    ledger: v.number(),
    success: v.boolean(),
  })
)

export const fundingEvidence = v.union(v.null(), v.object({ execution, fee }))

// The operator gets a plan. Only the internal read passes prepared entries.
const requestId = v.string()
const nullable = v.union(v.string(), v.null())

export const listArgs = {
  list: v.union(v.literal('parked'), v.literal('conflict')),
  cursor: nullable,
}
export const listPage = v.object({
  rows: v.array(
    v.object({
      requestId,
      parked: v.union(fundingParkReason, v.null()),
      conflict: v.boolean(),
      acknowledged: v.boolean(),
      overdue: v.boolean(),
      needsAttention: v.boolean(),
    })
  ),
  cursor: nullable,
  complete: v.boolean(),
})

export const reviewPlan = v.object({
  requestId,
  reason: fundingReviewReason,
  decision: fundingDecision,
  txHash: nullable,
  state: v.string(),
})
export const reviewResult = v.union(
  v.object({ status: v.literal('preview'), plan: reviewPlan }),
  v.object({ status: v.literal('unproven'), plan: v.optional(reviewPlan) }),
  v.object({
    status: v.union(
      v.literal('applied'),
      v.literal('checking'),
      v.literal('changed'),
      v.literal('check-history')
    ),
  })
)

export const reviewInput = v.union(
  v.null(),
  v.object({ version: v.string(), row: v.null() }),
  v.object({
    row: v.object({
      ...sponsorTables.sponsoredCalls.validator.fields,
      _id: v.id('sponsoredCalls'),
      _creationTime: v.number(),
    }),
    version: v.string(),
    deposits: v.union(
      v.literal('hold'),
      v.literal('overflow'),
      v.array(
        v.object({
          txHash: v.string(),
          ledger: v.number(),
          eventId: v.string(),
        })
      )
    ),
  })
)

export const reviewArgs = {
  requestId,
  version: v.string(),
  evidence: fundingEvidence,
  historyLost: v.boolean(),
  eventDigest: nullable,
}
