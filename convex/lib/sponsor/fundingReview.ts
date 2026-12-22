/** Testnet operations only. A review cannot sign, submit, credit a balance
 * or book a fee. Only the existing worker may change the sponsor's totals. */
import type { Infer, ObjectType } from 'convex/values'
import { xdr } from '@stellar/stellar-sdk'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { canonicalJson, canonicalJsonBytes } from '../chain/canonicalJson'
import { readChainEnv, UNSET_CHAIN_EPOCH } from '../chain/env'
import { fundingAppliedOf } from '../chain/fundingApplied'
import { bytesToHex, sha256 } from '../chain/ids'
import type { listArgs, reviewArgs, reviewPlan } from './fundingCheckArgs'
import { applied, clearFundingWindow, fundingWindow } from './fundingReconcile'
import { asAdd, specForAdd, type Add } from './fundingStore'
import {
  checkRecordedAuth,
  checkSpec,
  SIGNATURE_EXPIRY_LEDGERS,
} from './policy'

const HISTORY_LIMIT = 8

// The two ranges partition the index. A parked conflict is in the first
// list with BOTH reasons. The second also sees receipts with no due time.
export async function listReviews(
  ctx: QueryCtx,
  { list, cursor }: ObjectType<typeof listArgs>
) {
  const page = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_funding_review', (q) =>
      list === 'parked'
        ? q.gt('fundingParked', undefined)
        : q.eq('fundingParked', undefined).eq('funding.conflict', true)
    )
    .paginate({ cursor, numItems: 50 })
  return {
    rows: page.page.map((row) => ({
      requestId: row.requestId,
      parked: row.fundingParked ?? null,
      conflict: !!row.funding?.conflict,
    })),
    complete: page.isDone,
    cursor: page.isDone ? null : page.continueCursor,
  }
}

// Keep approval material out of the plan. The version is only an optimistic
// concurrency check. It covers the entire record, including any active claim.
async function version(value: unknown) {
  return bytesToHex(await sha256(canonicalJsonBytes(value)))
}

// Reject inconsistent dispatch records even when the RPC has no answer.
// An unbooked envelope must keep its full hold through a reader decision.
function validDispatch(row: Add) {
  const f = row.funding
  if (row.txHash === undefined)
    return (
      row.status === 'prepared' ||
      row.status === 'submitting' ||
      (row.status === 'failed' && row.feeStroops === '0')
    )
  if (
    !/^[0-9a-f]{64}$/.test(row.txHash) ||
    !Number.isSafeInteger(row.signedAt) ||
    !Number.isSafeInteger(row.maxTime) ||
    !row.signedAt ||
    !row.maxTime ||
    row.signedAt >= row.maxTime
  )
    return false
  if (f.feeState === 'absent')
    return row.status === 'failed' && row.feeStroops === '0'
  if (!/^[1-9][0-9]{0,18}$/.test(row.feeStroops)) return false
  if (f.feeState === 'open')
    return row.fundingCommitUntil === Number.MAX_SAFE_INTEGER
  return (
    f.feeState === 'paid' &&
    (row.status === 'sent' || row.status === 'failed') &&
    Number.isSafeInteger(f.sponsorLedger) &&
    f.sponsorLedger! >= f.firstLedger
  )
}

async function eligible(ctx: QueryCtx, id: string) {
  const raw = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_request', (q) => q.eq('requestId', id))
    .unique()
  if (
    !raw?.fundingParked ||
    raw.fundingParked === 'damaged' ||
    raw.fundingParked === 'conflict' ||
    raw.funding?.conflict ||
    raw.funding?.evidence ||
    (raw.funding?.history?.length ?? 0) >= HISTORY_LIMIT
  )
    return null
  const row = asAdd(raw)
  const f = row.funding
  const chain = readChainEnv()
  if (
    chain.network !== f.network ||
    chain.chainEpoch === UNSET_CHAIN_EPOCH ||
    chain.chainEpoch !== f.chainEpoch ||
    chain.tabContractId !== f.tabContractId ||
    chain.tokenContractId !== f.tokenContractId ||
    !f.releasedAt ||
    !Number.isSafeInteger(f.firstLedger) ||
    f.firstLedger <= 0 ||
    f.firstLedger + SIGNATURE_EXPIRY_LEDGERS - 1 !== f.lastValid ||
    row.maxExpiration !== f.lastValid ||
    (!row.fundingOpen && f.feeState !== 'open') ||
    f.reason ||
    !validDispatch(row) ||
    !!f.execution !== !!f.receipt ||
    !!f.execution !== !!f.balanceAfter
  )
    return null
  const spec = specForAdd(row)
  checkSpec(spec)
  if (row.fundingOpen)
    checkRecordedAuth(
      row.entries.map((e) =>
        xdr.SorobanAuthorizationEntry.fromXdr(e, 'base64')
      ),
      spec
    )
  return { row, version: await version({ row, rpc: chain.rpcUrl }) }
}

// Used only by the internal action. Never print this intermediate read.
export async function readReview(
  ctx: QueryCtx,
  { requestId }: { requestId: string }
) {
  const current = await eligible(ctx, requestId)
  if (!current) return null
  return {
    ...current,
    deposits: current.row.fundingOpen
      ? await fundingWindow(ctx, current.row)
      : ('hold' as const),
  }
}

type Args = ObjectType<typeof reviewArgs>
type Plan = Infer<typeof reviewPlan>
type Evidence = NonNullable<Args['evidence']>

function feeAgrees(
  row: Add,
  fee: Evidence['fee'],
  winner: Add['funding']['execution']
) {
  if (!row.txHash) return !row.funding.feeState
  if (row.funding.feeState === 'open') {
    if (fee.kind === 'unknown') return !!winner && row.fundingOpen
    if (fee.hash !== row.txHash) return false
    if (fee.kind === 'paid' && fee.success)
      return winner?.txHash === row.txHash && winner.ledger === fee.ledger
  } else if (row.status === 'sent') {
    return (
      winner?.txHash === row.txHash &&
      winner.ledger === row.funding.sponsorLedger
    )
  }
  return winner?.txHash !== row.txHash
}

async function decide(
  ctx: QueryCtx,
  row: Add,
  { execution, fee }: Evidence
): Promise<Plan['decision'] | null> {
  const f = row.funding
  if (!row.fundingOpen) {
    if (
      !f.execution ||
      !feeAgrees(row, fee, f.execution) ||
      !(await applied(ctx, row, fundingAppliedOf))
    )
      return null
    return 'resume-fee'
  }
  if (execution.kind === 'found') {
    const proof = execution.proof
    if (
      !feeAgrees(row, fee, proof.execution) ||
      (f.execution &&
        (canonicalJson(f.execution) !== canonicalJson(proof.execution) ||
          canonicalJson(f.receipt) !== canonicalJson(proof.receipt) ||
          f.balanceAfter !== proof.balanceAfter)) ||
      !(await applied(
        ctx,
        { ...row, funding: { ...f, ...proof } },
        fundingAppliedOf
      ))
    )
      return null
    return 'added'
  }
  if (
    execution.kind !== 'absent' ||
    f.execution ||
    !feeAgrees(row, fee, undefined) ||
    !execution.unrelated
  )
    return null
  const scan = await fundingWindow(ctx, row)
  if (
    !Array.isArray(scan) ||
    scan.length !== execution.unrelated.length ||
    !clearFundingWindow(scan, execution)
  )
    return null
  // A paid failure still has to be booked exactly once on the original
  // day. Even a negative fee answer belongs to the ordinary worker.
  return f.feeState === 'open' ? 'resume-fee' : 'not-added'
}

async function evaluate(ctx: QueryCtx, args: Args) {
  const { evidence } = args
  if (!evidence) return null
  const current = await eligible(ctx, args.requestId)
  if (!current || current.version !== args.version) return null
  const { row } = current
  const { execution, fee } = evidence
  const decision = await decide(ctx, row, evidence)
  if (!decision) return null
  // Compare observations, ignoring only the time of each independent read.
  const state = await version({
    version: current.version,
    execution:
      'checkedAt' in execution ? { ...execution, checkedAt: 0 } : execution,
    fee: 'checkedAt' in fee ? { ...fee, checkedAt: 0 } : fee,
  })
  const plan = {
    requestId: row.requestId,
    reason: row.fundingParked!,
    decision,
    state,
    txHash:
      execution.kind === 'found'
        ? execution.proof.execution.txHash
        : (row.txHash ?? null),
  }
  return { row, plan }
}

export async function previewReview(ctx: QueryCtx, args: Args) {
  return (await evaluate(ctx, args))?.plan ?? null
}

export async function applyReview(
  ctx: MutationCtx,
  args: Args & { approve: Plan }
) {
  const result = await evaluate(ctx, args)
  if (!result || canonicalJson(result.plan) !== canonicalJson(args.approve))
    return false
  const {
    row,
    plan: { reason, decision, txHash },
  } = result
  const now = Date.now()
  const f = row.funding
  const history = [...(f.history ?? []), { at: now, reason, decision, txHash }]
  if (decision === 'resume-fee') {
    await ctx.db.patch(row._id, {
      fundingParked: undefined,
      fundingNextCheckAt: now,
      funding: { ...f, history },
    })
    return true
  }
  const execution = args.evidence!.execution
  const proof = execution.kind === 'found' ? execution.proof : {}
  const pending = f.feeState === 'open'
  await ctx.db.patch(row._id, {
    fundingParked: undefined,
    fundingOpen: false,
    fundingNextCheckAt: pending ? now : undefined,
    fundingCommitUntil: pending ? row.fundingCommitUntil : undefined,
    status: row.txHash ? row.status : 'failed',
    feeStroops: row.txHash ? row.feeStroops : '0',
    entries: [],
    updatedAt: now,
    funding: {
      ...f,
      ...proof,
      binding: undefined,
      uncertain: false,
      history,
      reason:
        decision === 'not-added'
          ? f.sponsorLedger !== undefined
            ? 'failed'
            : 'expired'
          : undefined,
    },
  })
  return true
}
