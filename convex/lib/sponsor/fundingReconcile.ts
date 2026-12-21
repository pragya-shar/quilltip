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
  type FundingRead,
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

// A negative RPC answer must agree with the index in this same mutation.
// Even a pending event matters. An incomplete local scan proves nothing.
async function clearWindow(ctx: QueryCtx, row: Add) {
  const { firstLedger, lastValid } = row.funding
  for (const type of ['funding_applied', 'deposited']) {
    const events = await ctx.db
      .query('chainEvents')
      .withIndex('by_type_ledger', (q) =>
        q.eq('type', type).gte('ledger', firstLedger).lte('ledger', lastValid)
      )
      .take(129)
    if (events.length > 128 || events.some((e) => e.topics[1] === row.reader))
      return false
  }
  return true
}

// Keep only bounded references. checkedAt comes from the start of the RPC
// read, never from this mutation, so a retried write is not another read.
function observe(f: Add['funding'], read: FundingRead) {
  const { checkedAt, txHash, eventId, otherTxHash, otherEventId } = read
  const hash = /^[0-9a-f]{64}$/
  const event = /^\d{19,20}-\d{10}$/
  if (
    f.conflict ||
    !Number.isSafeInteger(checkedAt) ||
    checkedAt <= 0 ||
    !hash.test(txHash) ||
    (eventId !== undefined && !event.test(eventId)) ||
    (otherTxHash !== undefined && !hash.test(otherTxHash)) ||
    (otherEventId !== undefined && !event.test(otherEventId))
  )
    return
  const first = f.evidence?.first
  if (first && first.checkedAt >= checkedAt) return
  const current = { checkedAt, txHash, eventId, otherTxHash, otherEventId }
  if (
    first &&
    first.txHash === txHash &&
    first.eventId === eventId &&
    first.otherTxHash === otherTxHash &&
    first.otherEventId === otherEventId
  ) {
    f.evidence = { first, second: current }
    f.conflict = true
  } else f.evidence = { first: current }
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
    row.funding.evidence?.first.checkedAt !==
      snapshot.funding.evidence?.first.checkedAt ||
    row.funding.conflict !== snapshot.funding.conflict ||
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
  const chain = readChainEnv()
  if (f.network !== chain.network || f.chainEpoch !== chain.chainEpoch) {
    await ctx.db.patch(row._id, {
      ...later,
      funding: row.fundingOpen ? { ...f, uncertain: true } : f,
    })
    return
  }
  // The sponsor envelope belongs to the network and epoch. Only a matching
  // Tab and token can establish the reader's outcome.
  const inScope =
    f.tabContractId === chain.tabContractId &&
    f.tokenContractId === chain.tokenContractId
  const found =
    row.fundingOpen && inScope && execution.kind === 'found' ? execution : null
  const charge =
    row.status === 'pending' &&
    f.feeState === 'open' &&
    fee.kind !== 'unknown' &&
    fee.hash === row.txHash
      ? fee
      : null
  const winner = f.execution ?? found?.proof.execution
  const companion = f.receipt ?? found?.proof.receipt
  const sent = charge
    ? charge.kind === 'paid' && charge.success
    : row.status === 'sent'
  const ledger = charge?.kind === 'paid' ? charge.ledger : f.sponsorLedger
  const checkedAt =
    charge && found
      ? Math.min(charge.checkedAt, found.checkedAt)
      : (charge?.checkedAt ??
        (row.status !== 'pending' ? found?.checkedAt : undefined))
  const feeMismatch =
    row.txHash &&
    winner &&
    companion &&
    checkedAt !== undefined &&
    (sent
      ? row.txHash !== winner.txHash || ledger !== winner.ledger
      : row.txHash === winner.txHash)
  if (feeMismatch) {
    observe(f, {
      checkedAt,
      txHash: row.txHash!,
      otherTxHash: winner.txHash,
      otherEventId: companion.companionEventId,
    })
  } else if (inScope && row.fundingOpen && execution.kind === 'contradiction') {
    observe(f, execution.read)
  } else if (!f.conflict) {
    // A verified matching execution supersedes a single inconsistent answer.
    // A pending disagreement about the sponsor needs another fee answer.
    const disputedFee = f.evidence && !f.evidence.first.eventId
    if (
      (found && !disputedFee) ||
      (disputedFee && checkedAt !== undefined && winner)
    )
      delete f.evidence
    if (found && !f.execution && !f.evidence) Object.assign(f, found.proof)
  }

  let status = row.status
  let feeStroops = row.feeStroops
  // Don't book a disputed fee or release its commitment on the first read.
  if (charge && (!feeMismatch || f.conflict)) {
    if (charge.kind === 'paid') {
      f.feeState = 'paid'
      status = charge.success ? 'sent' : 'failed'
      feeStroops = charge.fee
      f.sponsorLedger = charge.ledger
      await addDaySpent(ctx, row.day, BigInt(feeStroops))
    } else {
      f.feeState = 'absent'
      status = 'failed'
      feeStroops = '0'
    }
  }
  const pendingFee = f.feeState === 'open'
  const added =
    row.fundingOpen &&
    inScope &&
    !f.evidence &&
    !!f.execution &&
    (await applied(ctx, { ...row, funding: f }, decode))
  const absent =
    row.fundingOpen &&
    inScope &&
    !f.evidence &&
    execution.kind === 'absent' &&
    !f.execution &&
    status !== 'sent' &&
    status !== 'pending' &&
    (await clearWindow(ctx, row))
  const closed = !row.fundingOpen || (!f.conflict && (added || absent))
  if (!row.txHash && (f.execution || absent || now >= row.expiresAt)) {
    status = 'failed'
    feeStroops = '0'
  }
  f.uncertain =
    !!f.conflict ||
    !!f.evidence ||
    (!closed &&
      (!inScope ||
        execution.kind === 'contradiction' ||
        execution.kind === 'absent' ||
        (!f.execution && execution.kind === 'gap')))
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
  if (f.conflict && !row.funding.conflict) {
    // The operator can retrieve the evidence by request, without exposing
    // a reader address, credential, fee or transaction in the alert.
    console.error('[sponsor] FUNDING_CONFLICT', row.requestId)
    return { pollIndex: false, conflict: true }
  }
  return {
    pollIndex: inScope && !closed && !!f.execution && !added && !f.uncertain,
  }
}
