import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { Address } from '@stellar/stellar-sdk'
import { addDaySpent } from '../../sponsorStore'
import { readChainEnv } from '../chain/env'
import { tabAccountForReader, tabKey } from '../chain/tabLedger'
import { byRequest, closeUnreleased, type Add } from './fundingStore'
import {
  matchEffects,
  type DecodeReceipt,
  type ExecutionEvidence,
  type FeeEvidence,
  type FundingRead,
  type IndexedDeposit,
} from './fundingProof'
import { claimed, stillCurrent } from './fundingCheckArgs'
import { heldForReview, nextCheck, reportChange } from './fundingQueue'

const WINDOW_EVENTS = 2000
const MAX_DEPOSIT_LOOKUPS = 20

// The preliminary query locates possible deposits for transaction reads.
// Always repeat the full check inside the closing mutation. The cursor or
// events may have changed while those transactions were being read.
export async function fundingWindow(ctx: QueryCtx, row: Add) {
  const {
    firstLedger,
    lastValid,
    network,
    chainEpoch,
    tabContractId,
    reference,
  } = row.funding
  const cursor = await ctx.db
    .query('chainCursor')
    .withIndex('by_network', (q) => q.eq('network', network))
    .unique()
  if (
    !cursor ||
    cursor.chainEpoch !== chainEpoch ||
    !Number.isSafeInteger(cursor.lastLedger) ||
    cursor.lastLedger < lastValid ||
    cursor.status === 'RESET_DETECTED' ||
    cursor.status === 'BEHIND_RETENTION'
  )
    return 'hold' as const
  const deposits: IndexedDeposit[] = []
  const rawReader = new Address(row.reader).toScVal().toXdr('base64')
  for (const type of ['undecodable', 'funding_applied', 'deposited']) {
    const events = await ctx.db
      .query('chainEvents')
      .withIndex('by_type_ledger', (q) =>
        q.eq('type', type).gte('ledger', firstLedger).lte('ledger', lastValid)
      )
      .take(WINDOW_EVENTS + 1)
    if (events.length > WINDOW_EVENTS) return 'overflow' as const
    for (const e of events) {
      if (
        e.network !== network ||
        e.chainEpoch !== chainEpoch ||
        e.contractId !== tabContractId
      )
        continue
      if (type === 'undecodable') {
        if (e.topics.includes(row.reader) || e.topics.includes(rawReader))
          return 'hold' as const
        continue
      }
      if (e.topics[1] !== row.reader) continue
      if (type === 'funding_applied') {
        const ref = e.topics[2]
        if (
          typeof ref !== 'string' ||
          !/^[0-9a-f]{64}$/.test(ref) ||
          ref === reference
        )
          return 'hold' as const
        continue
      }
      if (deposits.length >= MAX_DEPOSIT_LOOKUPS) return 'overflow' as const
      deposits.push({ txHash: e.txHash, ledger: e.ledger, eventId: e.eventId })
    }
  }
  return deposits
}

export function clearFundingWindow(
  scan: Awaited<ReturnType<typeof fundingWindow>> | null,
  execution: ExecutionEvidence
) {
  return (
    execution.kind === 'absent' &&
    Array.isArray(scan) &&
    scan.every((e) =>
      execution.unrelated?.some(
        (other) =>
          other.txHash === e.txHash &&
          other.ledger === e.ledger &&
          other.eventId === e.eventId
      )
    )
  )
}

// Keep only bounded references. checkedAt comes from the start of the RPC
// read, never from this mutation, so a retried write is not another read.
// Repeated observations can hold work for review. The testnet operator
// cannot dismiss a contradiction or replace its evidence.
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
  return true
}

// Local helper for a separately reviewed archival decision. A node outage,
// expired cursor or change to the active epoch never calls this. The
// envelope remains pending in the common record. Its maximum stays
// committed only on the original day and is never recorded as paid.
export async function endFeeReview(ctx: MutationCtx, reviewed: Add) {
  const row = await byRequest(ctx, reviewed.requestId)
  if (
    row._id !== reviewed._id ||
    heldForReview(row) ||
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
    fundingNextCheckAt: nextCheck(row, Date.now(), row.fundingOpen, false),
    updatedAt: row.fundingOpen ? Date.now() : row.updatedAt,
  })
  return true
}

export async function applied(ctx: QueryCtx, row: Add, decode: DecodeReceipt) {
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
    !stillCurrent(row, claimed(snapshot))
  )
    return
  if (row.status === 'reserved') {
    if (now >= row.expiresAt)
      await closeUnreleased(ctx, row.requestId, 'expired')
    return
  }
  const f = { ...row.funding }
  const later = {
    // A fee-only pass cannot change the reader's receipt timestamp.
    updatedAt: row.fundingOpen ? now : row.updatedAt,
  }
  const chain = readChainEnv()
  if (f.network !== chain.network || f.chainEpoch !== chain.chainEpoch) {
    reportChange(row, 'epoch')
    await ctx.db.patch(row._id, {
      ...later,
      fundingParked: 'epoch',
      fundingNextCheckAt: Number.MAX_SAFE_INTEGER,
      funding: row.fundingOpen ? { ...f, uncertain: true } : f,
    })
    return
  }
  // The sponsor envelope belongs to the network and epoch. Only a matching
  // Tab and token can establish the reader's outcome.
  const inScope =
    !row.fundingParked &&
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
  // A fee disagreement names the envelope and the winning companion. A
  // dispute over which execution won (or whether one occurred) has no
  // such authority to close the reader's review.
  const feeOnly = () =>
    !!f.evidence?.first.otherEventId && !f.evidence.first.eventId
  if (found && !f.execution && !f.conflict) {
    Object.assign(f, found.proof)
    if (!feeOnly()) delete f.evidence
  } else if (inScope && row.fundingOpen && execution.kind === 'contradiction') {
    observe(f, execution.read)
  }

  const winner = f.execution
  const sent = charge
    ? charge.kind === 'paid' && charge.success
    : row.status === 'sent'
  const ledger = charge?.kind === 'paid' ? charge.ledger : f.sponsorLedger
  const checkedAt =
    charge?.checkedAt ??
    (row.status !== 'pending' ? found?.checkedAt : undefined)
  const feeMismatch =
    row.txHash &&
    winner &&
    f.receipt &&
    checkedAt !== undefined &&
    (sent
      ? row.txHash !== winner.txHash || ledger !== winner.ledger
      : row.txHash === winner.txHash)
  if (feeMismatch && (!f.evidence || feeOnly())) {
    const recorded = observe(f, {
      checkedAt,
      txHash: row.txHash!,
      otherTxHash: winner.txHash,
      otherEventId: f.receipt!.companionEventId,
    })
    // A booked fee will never be fetched again. The winning proof and
    // the stored outcome already disagree. Keep the actual observation,
    // report it once and let the indexed receipt stand independently.
    if (recorded && f.feeState !== 'open') f.conflict = true
  } else if (!feeMismatch && charge && feeOnly() && !f.conflict) {
    delete f.evidence
  }

  const scan =
    row.fundingOpen && inScope && execution.kind === 'absent' && !winner
      ? await fundingWindow(ctx, row)
      : null
  const clear = clearFundingWindow(scan, execution)
  if (
    sent &&
    clear &&
    row.txHash &&
    execution.kind === 'absent' &&
    !f.evidence?.first.eventId
  )
    observe(f, { txHash: row.txHash, checkedAt: execution.checkedAt })

  let status = row.status
  let feeStroops = row.feeStroops
  // A negative answer cannot release the maximum while the sponsor may
  // have won. In particular, repeated absence never beats its own receipt.
  const resolvedCharge =
    charge?.kind === 'paid'
      ? !feeMismatch || (f.conflict && feeOnly())
      : !feeMismatch &&
        (winner ? winner.txHash !== row.txHash : clear && !f.evidence)
  // The sponsor paid this fee even if the reader's add is still held.
  // Book it and retire its maximum in the same mutation. Only a pending,
  // open envelope can reach this point, including on a repeated claim.
  if (charge?.kind === 'paid' && resolvedCharge) {
    f.feeState = 'paid'
    status = charge.success ? 'sent' : 'failed'
    feeStroops = charge.fee
    f.sponsorLedger = charge.ledger
    await addDaySpent(ctx, row.day, BigInt(feeStroops))
  }
  // A fee alone neither decides nor reopens the reader's review. Keep
  // watching for execution evidence. A negative fee read still waits.
  if (heldForReview(row)) {
    const parked =
      row.fundingParked ??
      (!inScope
        ? 'scope'
        : scan === 'overflow'
          ? 'overflow'
          : f.conflict
            ? 'conflict'
            : found || clear
              ? 'evidence'
              : undefined)
    reportChange(row, parked, f.conflict)
    await ctx.db.patch(row._id, {
      status,
      feeStroops,
      fundingCommitUntil:
        f.feeState === 'paid' ? undefined : row.fundingCommitUntil,
      funding: f,
      fundingParked: parked,
      fundingNextCheckAt: nextCheck(
        row,
        now,
        row.fundingOpen,
        f.feeState === 'open',
        parked
      ),
    })
    return
  }
  if (charge?.kind === 'absent' && resolvedCharge) {
    f.feeState = 'absent'
    status = 'failed'
    feeStroops = '0'
  }
  const pendingFee = f.feeState === 'open'
  const executionDispute = (f.evidence || f.conflict) && !feeOnly()
  const added =
    row.fundingOpen &&
    inScope &&
    !executionDispute &&
    !!winner &&
    (await applied(ctx, { ...row, funding: f }, decode))
  const absent =
    clear &&
    !f.evidence &&
    !f.conflict &&
    status !== 'sent' &&
    status !== 'pending'
  const closed = !row.fundingOpen || added || absent
  if (!row.txHash && (f.execution || absent || now >= row.expiresAt)) {
    status = 'failed'
    feeStroops = '0'
  }
  const parked =
    row.fundingParked ??
    (row.fundingOpen && !inScope
      ? 'scope'
      : scan === 'overflow'
        ? 'overflow'
        : f.conflict && executionDispute
          ? 'conflict'
          : undefined)
  // A failed search tells us nothing new while the same approval is
  // still usable. Never clear an earlier gap or ignore a returned event.
  const unavailable =
    execution.kind === 'unavailable' &&
    (row.txHash !== undefined || now >= row.expiresAt || !!f.uncertain)
  f.uncertain =
    !!parked ||
    !!executionDispute ||
    (!closed &&
      (!inScope ||
        execution.kind === 'contradiction' ||
        execution.kind === 'absent' ||
        (!f.execution && (execution.kind === 'gap' || unavailable))))
  if (closed) {
    delete f.binding
    if (absent) f.reason = f.sponsorLedger !== undefined ? 'failed' : 'expired'
  }
  reportChange(row, parked, f.conflict)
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
    fundingParked: parked,
    fundingNextCheckAt: nextCheck(row, now, !closed, pendingFee, parked),
    entries: closed ? [] : row.entries,
  })
  if (scan === 'overflow') return { pollIndex: false, overflow: true }
  if (f.conflict && !row.funding.conflict) {
    return { pollIndex: false, conflict: true }
  }
  return {
    pollIndex: inScope && !closed && !!f.execution && !added && !f.uncertain,
  }
}
