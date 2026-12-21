import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { addDaySpent } from '../../sponsorStore'
import { readChainEnv } from '../chain/env'
import { tabAccountForReader, tabKey } from '../chain/tabLedger'
import { asAdd, byRequest, closeUnreleased, type Add } from './fundingStore'
import {
  matchEffects,
  type DecodeReceipt,
  type ExecutionEvidence,
  type FeeEvidence,
} from './fundingProof'

// An open add or an outstanding fee has a next check.
// Exclude a missing time from the front of the queue even on a damaged row.
export async function due(ctx: QueryCtx) {
  const rows = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_funding_due', (q) =>
      q.gte('fundingNextCheckAt', 0).lte('fundingNextCheckAt', Date.now())
    )
    .take(20)
  return rows.map(asAdd)
}

function sameChain(row: Add) {
  const chain = readChainEnv()
  const f = row.funding
  return (
    f.network === chain.network &&
    f.chainEpoch === chain.chainEpoch &&
    f.tabContractId === chain.tabContractId &&
    f.tokenContractId === chain.tokenContractId
  )
}

// Local helper for a separately reviewed archival decision. A node outage,
// expired cursor or change to the active epoch never calls this. The
// envelope remains pending in the common record. Its maximum stays
// committed only on the original day and is never recorded as paid.
export async function endFeeReview(ctx: MutationCtx, reviewed: Add) {
  const row = await byRequest(ctx, reviewed.requestId)
  if (
    row._id !== reviewed._id ||
    row.status !== 'pending' ||
    row.funding.feeState !== 'open' ||
    !row.txHash ||
    row.txHash !== reviewed.txHash ||
    row.day !== reviewed.day ||
    row.feeStroops !== reviewed.feeStroops ||
    row.funding.reference !== reviewed.funding.reference ||
    row.funding.chainEpoch !== reviewed.funding.chainEpoch ||
    !row.maxTime ||
    Date.now() <= row.maxTime * 1000
  )
    return false
  await ctx.db.patch(row._id, {
    funding: { ...row.funding, feeState: 'unprovable' },
    fundingCommitUntil: undefined,
    fundingNextCheckAt: row.fundingOpen ? Date.now() : undefined,
    updatedAt: row.fundingOpen ? Date.now() : row.updatedAt,
  })
  return true
}

async function applied(ctx: QueryCtx, row: Add, decode: DecodeReceipt) {
  const f = row.funding
  const expected = f.receipt
  if (!f.execution || !expected) return false
  const { txHash, ledger } = f.execution
  const events = await ctx.db
    .query('chainEvents')
    .withIndex('by_tx', (q) => q.eq('txHash', txHash))
    .take(5)
  if (
    events.length > 4 ||
    events.some(
      (e) =>
        e.handled !== 'done' ||
        e.ledger !== ledger ||
        e.contractId !== f.tabContractId ||
        e.network !== f.network ||
        e.chainEpoch !== f.chainEpoch
    )
  )
    return false
  const actual = matchEffects(
    row,
    events.sort((a, b) => (a.eventId < b.eventId ? -1 : 1)),
    decode
  )
  if (
    !actual ||
    actual.balanceAfter !== f.balanceAfter ||
    actual.receipt.depositEventId !== expected.depositEventId ||
    actual.receipt.companionEventId !== expected.companionEventId ||
    actual.receipt.cancellationEventId !== expected.cancellationEventId ||
    actual.receipt.keyEventId !== expected.keyEventId ||
    actual.receipt.keyId !== expected.keyId
  )
    return false
  const account = await tabAccountForReader(ctx, {
    readerAddress: row.reader,
    tabContractId: f.tabContractId,
    chainEpoch: f.chainEpoch,
  })
  if (
    !account ||
    account.userId !== row.userId ||
    account.network !== f.network ||
    account.orderFence ||
    account.reconcileRequired ||
    !account.balanceEventId ||
    account.balanceEventId < expected.depositEventId ||
    !account.statusEventId ||
    account.statusEventId < expected.depositEventId
  )
    return false
  if (row.key) {
    if (expected.keyId === null) return false
    const key = await tabKey(ctx, account._id, expected.keyId)
    if (
      !key ||
      key.network !== f.network ||
      key.chainEpoch !== f.chainEpoch ||
      key.registeredEventId !== expected.keyEventId ||
      key.publicKey !== row.key.publicKey
    )
      return false
  }
  return true
}

/**
 * No signer, transfer or credit here. The commit checks the same request the
 * reads observed. A claim or a recorded dispatch racing the scan wins.
 * The sponsor status resolves its fee. fundingOpen gates the next add.
 */
export async function reconcile(
  ctx: MutationCtx,
  snapshot: Add,
  execution: ExecutionEvidence,
  fee: FeeEvidence,
  decode: DecodeReceipt
) {
  const row = await byRequest(ctx, snapshot.requestId)
  const now = Date.now()
  if (
    (!row.fundingOpen && row.funding.feeState !== 'open') ||
    row.fundingOpen !== snapshot.fundingOpen ||
    row.funding.feeState !== snapshot.funding.feeState ||
    row._id !== snapshot._id ||
    row.status !== snapshot.status ||
    row.txHash !== snapshot.txHash ||
    row.funding.reference !== snapshot.funding.reference ||
    row.funding.execution?.txHash !== snapshot.funding.execution?.txHash
  )
    return
  if (row.status === 'reserved') {
    if (now >= row.expiresAt)
      await closeUnreleased(ctx, row.requestId, 'expired')
    return
  }
  const f = { ...row.funding }
  const later = {
    fundingNextCheckAt: now + 30000,
    // A fee-only pass cannot change the reader's receipt timestamp.
    updatedAt: row.fundingOpen ? now : row.updatedAt,
  }
  if (!sameChain(row)) {
    await ctx.db.patch(row._id, {
      ...later,
      funding: row.fundingOpen ? { ...f, uncertain: true } : f,
    })
    return
  }
  let status = row.status
  let feeStroops = row.feeStroops
  if (
    status === 'pending' &&
    f.feeState === 'open' &&
    fee.kind !== 'unknown' &&
    fee.hash === row.txHash
  ) {
    if (fee.kind === 'paid') {
      f.feeState = 'paid'
      status = fee.success ? 'sent' : 'failed'
      feeStroops = fee.fee
      f.sponsorLedger = fee.ledger
      await addDaySpent(ctx, row.day, BigInt(feeStroops))
    } else {
      f.feeState = 'absent'
      status = 'failed'
      feeStroops = '0'
    }
  }
  if (row.fundingOpen && execution.kind === 'found') {
    const p = execution.proof
    if (
      f.execution &&
      (f.execution.txHash !== p.execution.txHash ||
        f.execution.ledger !== p.execution.ledger ||
        f.receipt?.companionEventId !== p.receipt.companionEventId)
    )
      f.conflict = true
    else Object.assign(f, p)
  }
  if (
    (row.fundingOpen && execution.kind === 'conflict') ||
    (row.fundingOpen &&
      execution.kind === 'absent' &&
      (f.execution || status === 'sent')) ||
    (f.execution &&
      status === 'sent' &&
      (row.txHash !== f.execution.txHash ||
        f.sponsorLedger !== f.execution.ledger)) ||
    (f.execution && status === 'failed' && row.txHash === f.execution.txHash)
  )
    f.conflict = true
  // Once any transfer is proven, inhibit a delayed dispatch, even if the
  // indexer has yet to apply the deposit. An absent transfer is terminal
  // only after the reference deadline and complete coverage.
  const pendingFee = f.feeState === 'open'
  const added =
    row.fundingOpen &&
    !!f.execution &&
    (await applied(ctx, { ...row, funding: f }, decode))
  const absent =
    execution.kind === 'absent' &&
    !f.execution &&
    status !== 'sent' &&
    status !== 'pending'
  // Positive evidence is final once indexed, even if another source paid.
  // An unknown sponsor envelope still precludes claiming nothing landed.
  const closed = !row.fundingOpen || (!f.conflict && (added || absent))
  if (!row.txHash && (f.execution || absent || now >= row.expiresAt)) {
    status = 'failed'
    feeStroops = '0'
  }
  f.uncertain =
    !!f.conflict || (!closed && !f.execution && execution.kind === 'gap')
  if (closed) {
    delete f.binding
    if (absent) f.reason = f.sponsorLedger !== undefined ? 'failed' : 'expired'
  }
  await ctx.db.patch(row._id, {
    ...later,
    status,
    feeStroops,
    funding: f,
    fundingOpen: !closed,
    fundingCommitUntil:
      pendingFee || status === 'prepared' || status === 'submitting'
        ? row.fundingCommitUntil
        : undefined,
    fundingNextCheckAt:
      closed && !pendingFee ? undefined : later.fundingNextCheckAt,
    entries: closed ? [] : row.entries,
  })
  return { pollIndex: !closed && !!f.execution && !added && !f.conflict }
}
