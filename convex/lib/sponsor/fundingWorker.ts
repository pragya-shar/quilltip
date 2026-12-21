/** Internal-only transaction boundaries. No worker can prepare, sign or send. */
import type { Infer } from 'convex/values'
import { internal } from '../../_generated/api'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { Id } from '../../_generated/dataModel'
import {
  stillCurrent,
  type claimKey,
  type fundingEvidence,
} from './fundingCheckArgs'
import { fundingAppliedOf } from '../chain/fundingApplied'
import { readChainEnv } from '../chain/env'
import {
  alertOverdue,
  due,
  FUNDING_CHECK,
  nextCheck,
  reportChange,
} from './fundingQueue'
import { fundingWindow, reconcile } from './fundingReconcile'
import { asAdd, closeUnreleased, specForAdd, type Add } from './fundingStore'
import { checkSpec } from './policy'

export async function sweep(ctx: MutationCtx): Promise<number> {
  const ids = await due(ctx)
  for (const id of ids)
    await ctx.scheduler.runAfter(0, internal.sponsor.checkFunding, { id })
  return ids.length
}

export async function claimDue(
  ctx: MutationCtx,
  { id }: { id: Id<'sponsoredCalls'> }
): Promise<Add | null> {
  const raw = await ctx.db.get(id)
  const now = Date.now()
  if (
    !raw ||
    raw.fundingNextCheckAt === undefined ||
    !(raw.fundingNextCheckAt >= 0 && raw.fundingNextCheckAt <= now)
  )
    return null

  let row: Add
  try {
    row = asAdd(raw)
    checkSpec(specForAdd(row))
    if (
      !Number.isSafeInteger(row.createdAt) ||
      row.createdAt > now ||
      !Number.isSafeInteger(row.funding.firstLedger) ||
      row.funding.firstLedger <= 0 ||
      row.funding.firstLedger > row.funding.lastValid ||
      (row.status === 'reserved' && row.funding.releasedAt !== undefined) ||
      (row.funding.feeState === 'open' &&
        (!row.signedAt ||
          !row.maxTime ||
          !/^[0-9a-f]{64}$/.test(row.txHash ?? '')))
    )
      throw new Error('Invalid funding record')
  } catch {
    reportChange(raw, 'damaged')
    await ctx.db.patch(id, {
      fundingParked: 'damaged',
      fundingNextCheckAt: Number.MAX_SAFE_INTEGER,
    })
    return null
  }
  if (!row.fundingOpen && row.funding.feeState !== 'open') {
    await ctx.db.patch(id, { fundingNextCheckAt: undefined })
    return null
  }
  if (row.status === 'reserved') {
    // No authorization left the server. No RPC or chain config needed.
    if (now >= row.expiresAt)
      await closeUnreleased(ctx, row.requestId, 'expired')
    else await ctx.db.patch(id, { fundingNextCheckAt: row.expiresAt })
    return null
  }
  const f = row.funding
  let reason = row.fundingParked
  try {
    const chain = readChainEnv()
    if (f.network !== chain.network || f.chainEpoch !== chain.chainEpoch)
      reason = 'epoch'
    else if (
      row.fundingOpen &&
      (f.tabContractId !== chain.tabContractId ||
        f.tokenContractId !== chain.tokenContractId)
    )
      reason ??= 'scope'
  } catch {
    // An unreadable configuration proves nothing about an earlier deployment.
    await ctx.db.patch(id, {
      fundingNextCheckAt: nextCheck(
        row,
        now,
        row.fundingOpen,
        f.feeState === 'open'
      ),
      fundingAlertedAt: alertOverdue(row, now),
    })
    return null
  }
  const parked =
    nextCheck(row, now, row.fundingOpen, f.feeState === 'open', reason) ===
    Number.MAX_SAFE_INTEGER
  reportChange(row, reason)
  const patch = {
    fundingParked: reason,
    fundingAlertedAt: reason ? row.fundingAlertedAt : alertOverdue(row, now),
    fundingNextCheckAt: parked
      ? Number.MAX_SAFE_INTEGER
      : now + FUNDING_CHECK.claim,
    funding: reason && row.fundingOpen ? { ...f, uncertain: true } : f,
  }
  await ctx.db.patch(id, patch)
  return parked ? null : { ...row, ...patch }
}

async function owned(ctx: QueryCtx, key: Infer<typeof claimKey>) {
  const row = await ctx.db.get(key.id)
  return row && stillCurrent(row, key) ? asAdd(row) : null
}

export async function checkWindow(
  ctx: QueryCtx,
  { key }: { key: Infer<typeof claimKey> }
) {
  const row = await owned(ctx, key)
  return row && row.fundingOpen && !row.fundingParked
    ? fundingWindow(ctx, row)
    : ('hold' as const)
}

export async function finishCheck(
  ctx: MutationCtx,
  {
    key,
    evidence,
  }: { key: Infer<typeof claimKey>; evidence: Infer<typeof fundingEvidence> }
): Promise<void> {
  const row = await owned(ctx, key)
  if (!row) return
  const now = Date.now()
  if (
    !evidence ||
    now >= key.next - FUNDING_CHECK.claim + FUNDING_CHECK.duration
  ) {
    await ctx.db.patch(row._id, {
      fundingNextCheckAt: nextCheck(
        row,
        now,
        row.fundingOpen,
        row.funding.feeState === 'open'
      ),
    })
    return
  }
  const result = await reconcile(
    ctx,
    row,
    evidence.execution,
    evidence.fee,
    fundingAppliedOf
  )
  if (result?.pollIndex)
    await ctx.scheduler.runAfter(0, internal.chain.indexer.pollEvents, {})
}
