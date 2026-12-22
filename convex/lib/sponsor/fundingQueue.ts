import type { Doc } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'

type Row = Doc<'sponsoredCalls'>
type Reason = NonNullable<Row['fundingParked']>

// Dispatch wakes one add directly. The sweep is for recovery. Four per
// minute bounds burst load. The network check, event page and fee leave
// room for two winners or up to twenty other deposits. Leave a minute after
// the action's limit before allowing another worker to reclaim a crash.
const MINUTE = 60_000
export const FUNDING_CHECK = {
  sweepMinutes: 1,
  firstDelay: 10_000,
  batch: 4,
  reads: 24,
  duration: MINUTE,
  claim: 2 * MINUTE,
  overdue: 15 * MINUTE,
  rpcTimeout: 10_000,
}

export function retryAt(createdAt: number, now: number) {
  const delay = Math.min(
    360 * MINUTE,
    Math.max(30_000, Math.floor((now - createdAt) / 10))
  )
  return now + delay
}

function report(row: Row, reason: Reason | 'overdue') {
  // Only the opaque request ID goes into the internal operator log.
  console.error('[sponsor] FUNDING_' + reason.toUpperCase(), row.requestId)
}

// The stored reason and conflict flag already identify the first transition.
// A fee conflict can arrive even when the reader's receipt closes normally.
export function reportChange(row: Row, parked?: Reason, conflict = false) {
  if (conflict && !row.funding?.conflict) report(row, 'conflict')
  if (parked && parked !== row.fundingParked && parked !== 'conflict')
    report(row, parked)
}

export function reviewHistory(row: Row) {
  return (row.funding ? row.funding.history : row.fundingDamageHistory) ?? []
}

function lastReview(row: Row) {
  const history = reviewHistory(row)
  return history[history.length - 1]
}

// Only a person may end a review after acknowledging it. New evidence
// raises the alarm again without itself deciding the payment.
export function heldForReview(row: Row) {
  return lastReview(row)?.decision === 'acknowledged'
}

// Used by the health read, both operator lists and the guarded review.
// A closed fee dispute is visible even though it has no scheduled check.
export function reviewStatus(row: Row, now: number) {
  const active =
    row.fundingNextCheckAt !== undefined && row.fundingNextCheckAt >= 0
  const overdue = active && now - row.createdAt >= FUNDING_CHECK.overdue
  const parked = row.fundingParked ?? null
  const conflict = !!row.funding?.conflict
  const reason = parked ?? (overdue ? ('overdue' as const) : null)
  const last = lastReview(row)
  const acknowledged =
    last?.decision === 'acknowledged' &&
    last.reason === reason &&
    last.conflict === conflict
  return {
    parked,
    conflict,
    overdue,
    acknowledged,
    needsAttention: active && !!reason && !acknowledged,
  }
}

export function alertOverdue(row: Row, now: number) {
  if (row.fundingAlertedAt !== undefined) return row.fundingAlertedAt
  const status = reviewStatus(row, now)
  if (!status.needsAttention || status.parked || status.conflict) return
  report(row, 'overdue')
  return now
}

// A parked reader stays listed even after the fee closes. A different
// epoch cannot answer for either half. There is no automatic unpark.
export function nextCheck(
  row: Row,
  now: number,
  readerOpen: boolean,
  feeOpen: boolean,
  reason = row.fundingParked
) {
  if (!readerOpen && !feeOpen) return undefined
  if (reason && (!feeOpen || reason === 'damaged' || reason === 'epoch'))
    return Number.MAX_SAFE_INTEGER
  const due = retryAt(row.createdAt, now)
  // A 20-minute-old row can back off by exactly the two-minute claim.
  // Consuming that claim must still invalidate a late copy of the answer.
  return due === row.fundingNextCheckAt ? due + 1 : due
}

// Validate each row in its own claim, never in the sweep.
export async function due(ctx: QueryCtx) {
  const rows = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_funding_due', (q) =>
      q.gte('fundingNextCheckAt', 0).lte('fundingNextCheckAt', Date.now())
    )
    .take(FUNDING_CHECK.batch)
  return rows.map((row) => row._id)
}

export async function fundingCounts(ctx: QueryCtx) {
  // The active slot limit does not cover parked unsigned reviews. Never
  // turn a truncated count into a reassuring zero.
  const limit = 400
  const rows = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_funding_due', (q) => q.gte('fundingNextCheckAt', 0))
    .take(limit + 1)
  const now = Date.now()
  const sample = rows.slice(0, limit).map((row) => reviewStatus(row, now))
  const alerts = sample.filter((state) => state.needsAttention)
  return {
    open: sample.length,
    overdue: alerts.filter((state) => state.overdue).length,
    parked: alerts.filter((state) => state.parked).length,
    capped: rows.length > limit,
  }
}

export async function needsAttention(ctx: QueryCtx) {
  try {
    const counts = await fundingCounts(ctx)
    if (counts.overdue || counts.parked) return true
    return counts.capped ? null : false
  } catch {
    return null
  }
}
