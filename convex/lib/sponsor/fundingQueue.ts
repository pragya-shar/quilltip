import type { Doc } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'

type Row = Doc<'sponsoredCalls'>
type Reason = NonNullable<Row['fundingParked']>

// Dispatch wakes one add directly. The sweep is for recovery. Four per
// minute bounds burst load. A page, two winners, a fee and up to twenty
// other deposits fit the per-request budget. Leave another minute after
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

export function alertOverdue(row: Row, now: number) {
  if (row.fundingAlertedAt !== undefined) return row.fundingAlertedAt
  if (
    row.fundingParked ||
    row.funding?.conflict ||
    now - row.createdAt < FUNDING_CHECK.overdue
  )
    return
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
  const sample = rows.slice(0, limit)
  return {
    open: sample.length,
    overdue: sample.filter(
      (row) => now - row.createdAt >= FUNDING_CHECK.overdue
    ).length,
    parked: sample.filter((row) => row.fundingParked).length,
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
