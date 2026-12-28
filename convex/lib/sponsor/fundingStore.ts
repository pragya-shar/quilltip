/**
 * Transaction boundaries for an add. These helpers have no public write
 * endpoint. The caller supplies the server's signer/backup policy, never a
 * client assertion. Re-read it inside every transaction granting authority.
 */
import { ConvexError } from 'convex/values'
import { Asset, StrKey, xdr } from '@stellar/stellar-sdk'
import { liveIdentity, type LiveIdentity } from '../liveSession'
import { internal } from '../../_generated/api'
import { FUNDING_CHECK, heldForReview, retryAt } from './fundingQueue'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import {
  activeFunding,
  checkCommit,
  consumeBalanceLimits,
  FUNDING_SLOTS,
  randomRequestId,
  utcDay,
} from '../../sponsorStore'
import { readChainEnv, UNSET_CHAIN_EPOCH } from '../chain/env'
import { bytesToHex } from '../chain/ids'
import { requireProtectedKey } from '../chain/keyProtection'
import { declareKey } from '../../tabs'
import { requireTabReady } from '../chain/tabReadiness'
import {
  MAX_KEY_LIFETIME_LEDGERS,
  uniqueVerifiedUser,
  requireTabChain,
  tabAccountForReader,
} from '../chain/tabLedger'
import { verifiedStellarAddress } from '../walletVerification'
import {
  fundingMode,
  checkRecordedAuth,
  checkSpec,
  commitStroops,
  refuse,
  REQUEST_TTL_MS,
  SIGNATURE_EXPIRY_LEDGERS,
  sponsorConfig,
  type BalanceCallSpec,
} from './policy'
import { storedSponsoredKey, SUBMIT_TIME_BOUND_S } from './run'

type Row = Doc<'sponsoredCalls'>
type Funding = NonNullable<Row['funding']>
export type Add = Row & {
  funding: Funding
  fundingIntentId: string
  fundingOpen: boolean
  userId: Id<'users'>
  call: 'deposit' | 'open_session'
}
export type Choice = {
  intentId: string
  previousId: string | null
  amount: string
  quotedCents?: number
  expectedUnlock: number
  cancelWithdrawal: boolean
} & (
  | { call: 'deposit'; key: null }
  | {
      call: 'open_session'
      key: NonNullable<Row['key']> & { extractable: false }
    }
)

type Session = {
  userId: Id<'users'>
  sessionId: Id<'authSessions'>
  reader: string
}
export type SignerPolicy = (
  ctx: QueryCtx,
  session: Session
) => Promise<{
  parentId: Id<'passkeyCredentials'>
  credentialId: string
  generation: number
  mayFund: boolean
} | null>

export function asAdd(row: Row | null): Add {
  if (
    !row?.funding ||
    !row.userId ||
    !row.fundingIntentId ||
    typeof row.fundingOpen !== 'boolean' ||
    (row.txHash !== undefined) !== (row.funding.feeState !== undefined) ||
    (row.status === 'pending') !==
      (row.funding.feeState === 'open' ||
        row.funding.feeState === 'unprovable') ||
    (row.call !== 'deposit' && row.call !== 'open_session')
  )
    refuse('SPONSOR_BAD_STATE', 'Missing funding record.')
  return row as Add
}

const ENDED_SESSION_CODES = new Set([
  'SESSION_RETIRED',
  'SESSION_EXPIRED',
  'SIGN_IN_AGAIN',
  'NOT_SIGNED_IN',
])

function isEndedSession(error: unknown): boolean {
  if (!(error instanceof ConvexError)) return false
  if (typeof error.data === 'string') return ENDED_SESSION_CODES.has(error.data)
  if (error.data && typeof error.data === 'object' && 'code' in error.data) {
    const code = (error.data as { code?: unknown }).code
    return typeof code === 'string' && ENDED_SESSION_CODES.has(code)
  }
  return false
}

async function owner(ctx: QueryCtx, policy: SignerPolicy) {
  let identity: LiveIdentity | null
  try {
    identity = await liveIdentity(ctx, true)
  } catch (error) {
    if (isEndedSession(error))
      return { kind: 'blocked', reason: 'sign-in' } as const
    throw error
  }
  if (!identity) return { kind: 'blocked', reason: 'sign-in' } as const
  const { userId, sessionId } = identity
  const chain = readChainEnv()
  const { network, chainEpoch, tabContractId, tokenContractId, passphrase } =
    chain
  const reader = verifiedStellarAddress(await ctx.db.get(userId), passphrase)
  if (
    !reader ||
    !StrKey.isValidContract(reader) ||
    !tabContractId ||
    chainEpoch === UNSET_CHAIN_EPOCH ||
    tokenContractId !== Asset.native().contractId(passphrase) ||
    (await uniqueVerifiedUser(ctx, reader, passphrase))?._id !== userId
  )
    return { kind: 'blocked', reason: 'account' } as const
  const signer = await policy(ctx, { userId, sessionId, reader })
  if (!signer) return { kind: 'blocked', reason: 'sign-in' } as const
  const { parentId, credentialId, generation, mayFund } = signer
  const parent = await ctx.db.get(parentId)
  if (
    parent?.userId !== userId ||
    parent.account?.stage !== 'deployed' ||
    parent.account.network !== passphrase ||
    parent.account.contractId !== reader ||
    !credentialId ||
    !Number.isSafeInteger(generation) ||
    generation < 0
  )
    return { kind: 'blocked', reason: 'account' } as const
  return {
    kind: 'owner',
    userId,
    parentId,
    binding: { sessionId, credentialId, generation },
    mayFund: mayFund && chain.v2Enabled,
    scope: { network, chainEpoch, reader, tabContractId, tokenContractId },
  } as const
}

type Owner = Extract<Awaited<ReturnType<typeof owner>>, { kind: 'owner' }>
function matches(row: Add, who: Owner) {
  const f = row.funding
  return (
    row.userId === who.userId &&
    row.reader === who.scope.reader &&
    f.parentId === who.parentId &&
    f.network === who.scope.network &&
    f.chainEpoch === who.scope.chainEpoch &&
    f.tabContractId === who.scope.tabContractId &&
    f.tokenContractId === who.scope.tokenContractId
  )
}

function view(row: Add) {
  const f = row.funding
  const request = {
    requestId: row.requestId,
    intentId: row.fundingIntentId,
    amountStroops: row.amount,
    quotedCents: f.quotedCents ?? null,
    call: row.call,
    key: row.key
      ? {
          publicKey: row.key.publicKey,
          validUntilLedger: row.key.validUntil,
          spendLimitStroops: row.key.spendLimit,
        }
      : null,
    expectedUnlockLedger: f.expectedUnlock,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    sponsorTxHash: row.txHash ?? null,
  }
  if (!row.fundingOpen) {
    if (f.reason === 'unknown')
      return {
        ...request,
        state: 'unknown',
        next: 'none',
        message: 'Quilltip could not confirm this add.',
      } as const
    if (f.receipt && f.execution)
      return {
        ...request,
        state: 'added',
        next: 'receipt',
        execution: f.execution,
        ...f.receipt,
      } as const
    if (f.reason)
      return {
        ...request,
        state: 'not-added',
        next: 'fresh-review',
        reason: f.reason,
      } as const
    refuse('SPONSOR_BAD_STATE', 'Missing funding outcome.')
  }
  if (row.fundingParked || heldForReview(row))
    return { ...request, state: 'under-review', next: 'check' } as const
  if (f.uncertain)
    return {
      ...request,
      state: 'unresolved',
      next: 'check',
    } as const
  if (f.execution && row.status === 'pending')
    return {
      ...request,
      state: 'confirmed',
      next: 'check',
      execution: f.execution,
    } as const
  if (f.execution)
    return {
      ...request,
      state: 'confirmed',
      next: 'wait-for-index',
      execution: f.execution,
    } as const
  if (row.status === 'reserved')
    return { ...request, state: 'preparing', next: 'stop-or-check' } as const
  if (row.status === 'prepared')
    return { ...request, state: 'review-released', next: 'check' } as const
  return { ...request, state: 'checking', next: 'check' } as const
}

async function findIntent(ctx: QueryCtx, who: Owner, intentId: string) {
  return ctx.db
    .query('sponsoredCalls')
    .withIndex('by_owner_funding_intent', (q) =>
      q.eq('userId', who.userId).eq('fundingIntentId', intentId)
    )
    .unique()
}

async function recent(ctx: QueryCtx, who: Owner) {
  const { reader, network, chainEpoch, tabContractId, tokenContractId } =
    who.scope
  // An unfinished transfer fences this address in every epoch. Finished
  // receipts and the previous-id guard belong to the current scope only.
  const open = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_reader_funding_open', (q) =>
      q.eq('reader', reader).eq('fundingOpen', true)
    )
    .unique()
  const closed = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_reader_funding_open', (q) =>
      q
        .eq('reader', reader)
        .eq('fundingOpen', false)
        .eq('userId', who.userId)
        .eq('funding.parentId', who.parentId)
        .eq('funding.network', network)
        .eq('funding.chainEpoch', chainEpoch)
        .eq('funding.tabContractId', tabContractId)
        .eq('funding.tokenContractId', tokenContractId)
    )
    .order('desc')
    .take(10)
  // Stored amounts are decimal strings. Canonical positives sort above
  // '0', as do '00' and '0.0'. Block malformed values on the other side
  // too. Only the exact string '0' is unambiguous without a history review.
  const legacy = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_reader_funding_amount', (q) =>
      q.eq('reader', reader).eq('fundingOpen', undefined).gt('amount', '0')
    )
    .first()
  const malformed = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_reader_funding_amount', (q) =>
      q.eq('reader', reader).eq('fundingOpen', undefined).lt('amount', '0')
    )
    .first()
  if (legacy || malformed || (open && !matches(asAdd(open), who)))
    return { kind: 'blocked', reason: 'prior-add' } as const
  return {
    kind: 'current',
    scope: who.scope,
    open: open ? view(asAdd(open)) : null,
    recent: closed.map((r) => view(asAdd(r))),
    latestTerminalRequestId: closed[0]?.requestId ?? null,
  } as const
}

export async function current(ctx: QueryCtx, policy: SignerPolicy) {
  try {
    const who = await owner(ctx, policy)
    return who.kind === 'blocked' ? who : await recent(ctx, who)
  } catch {
    return { kind: 'blocked', reason: 'unavailable' } as const
  }
}

export async function result(
  ctx: QueryCtx,
  policy: SignerPolicy,
  intentId: string
) {
  try {
    const who = await owner(ctx, policy)
    if (who.kind === 'blocked') return who
    const row = await findIntent(ctx, who, intentId)
    if (!row) return { kind: 'not-found' } as const
    const add = asAdd(row)
    if (!matches(add, who))
      return { kind: 'blocked', reason: 'account' } as const
    return { kind: 'found', scope: who.scope, request: view(add) } as const
  } catch {
    return { kind: 'blocked', reason: 'unavailable' } as const
  }
}

export function specForAdd(
  row: Pick<Add, 'reader' | 'funding' | 'call' | 'amount' | 'key'>
): BalanceCallSpec {
  const {
    tabContractId,
    tokenContractId,
    expectedUnlock,
    reference,
    lastValid,
  } = row.funding
  return {
    reader: row.reader,
    tabContractId,
    tokenContractId,
    call: row.call,
    amount: BigInt(row.amount),
    key: row.key
      ? { ...row.key, spendLimit: BigInt(row.key.spendLimit) }
      : null,
    keyId: null,
    funding: { expectedUnlock, reference, lastValid },
  }
}

function sameTerms(row: Add, choice: Choice) {
  return (
    row.funding.previousId === choice.previousId &&
    row.amount === choice.amount &&
    row.funding.quotedCents === choice.quotedCents &&
    row.call === choice.call &&
    row.funding.expectedUnlock === choice.expectedUnlock &&
    row.key?.publicKey === choice.key?.publicKey &&
    row.key?.validUntil === choice.key?.validUntil &&
    row.key?.spendLimit === choice.key?.spendLimit
  )
}

async function requireAvailable(ctx: MutationCtx, who: Owner) {
  await requireTabReady(ctx)
  const cfg = sponsorConfig()
  const withdrawal = await ctx.db
    .query('tabWithdrawals')
    .withIndex('by_user_active', (q) =>
      q.eq('userId', who.userId).eq('active', true)
    )
    .first()
  if (
    fundingMode() !== 'checked' ||
    !who.mayFund ||
    withdrawal ||
    cfg.tabContractId !== who.scope.tabContractId ||
    cfg.tokenContractId !== who.scope.tokenContractId
  )
    refuse('SPONSOR_UNAVAILABLE', 'Funding is unavailable.')
  return cfg
}

export async function reserve(
  ctx: MutationCtx,
  policy: SignerPolicy,
  choice: Choice,
  latestLedger: number | null
) {
  const who = await owner(ctx, policy)
  if (who.kind === 'blocked') return who
  if (choice.key) requireProtectedKey(choice.key.extractable)
  if (
    !/^[0-9a-f]{32}$/.test(choice.intentId) ||
    !/^[1-9][0-9]{0,30}$/.test(choice.amount) ||
    (choice.quotedCents !== undefined &&
      (!Number.isSafeInteger(choice.quotedCents) || choice.quotedCents <= 0)) ||
    choice.cancelWithdrawal !== (choice.expectedUnlock !== 0) ||
    (choice.key && !/^[1-9][0-9]{0,30}$/.test(choice.key.spendLimit))
  )
    refuse('SPONSOR_INVALID', 'Invalid funding choice.')
  const existing = await findIntent(ctx, who, choice.intentId)
  if (existing) {
    const row = asAdd(existing)
    if (!matches(row, who) || !sameTerms(row, choice))
      refuse('SPONSOR_INVALID', 'Funding choice changed.')
    return { kind: 'found', scope: who.scope, request: view(row) } as const
  }
  const history = await recent(ctx, who)
  if (
    history.kind === 'blocked' ||
    history.open ||
    // An archival unknown must not admit another choice on the same scope.
    history.recent[0]?.state === 'unknown' ||
    choice.previousId !== history.latestTerminalRequestId
  )
    return history
  const cfg = await requireAvailable(ctx, who)
  if (latestLedger === null)
    refuse('SPONSOR_UNAVAILABLE', 'The ledger is unavailable.')
  const lastValid = latestLedger + SIGNATURE_EXPIRY_LEDGERS
  if (
    !Number.isSafeInteger(latestLedger) ||
    latestLedger <= 0 ||
    lastValid > 0xffffffff ||
    (choice.key &&
      (choice.key.validUntil <= latestLedger ||
        choice.key.validUntil > latestLedger + MAX_KEY_LIFETIME_LEDGERS))
  )
    refuse('SPONSOR_INVALID', 'Invalid funding window.')
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  new DataView(bytes.buffer).setUint32(0, lastValid)
  const reference = bytesToHex(bytes)
  const { reader, ...scope } = who.scope
  const key = storedSponsoredKey(choice.key)
  const now = Date.now()
  if (
    (await activeFunding(ctx, now).take(FUNDING_SLOTS)).length >= FUNDING_SLOTS
  )
    refuse('SPONSOR_UNAVAILABLE', 'No money was sent. Please try again later.')
  const requestId = randomRequestId()
  const row = {
    requestId,
    userId: who.userId,
    reader,
    call: choice.call,
    amount: choice.amount,
    key,
    keyId: null,
    fundingOpen: true,
    fundingCommitUntil: now + REQUEST_TTL_MS,
    fundingIntentId: choice.intentId,
    fundingNextCheckAt: now + REQUEST_TTL_MS,
    funding: {
      ...scope,
      previousId: choice.previousId,
      quotedCents: choice.quotedCents,
      parentId: who.parentId,
      binding: who.binding,
      expectedUnlock: choice.expectedUnlock,
      reference,
      firstLedger: latestLedger + 1,
      lastValid,
      sponsorSource: cfg.publicKey,
    },
    status: 'reserved',
    entries: [],
    maxExpiration: 0,
    feeStroops: '0',
    day: utcDay(now),
    createdAt: now,
    updatedAt: now,
    expiresAt: now + REQUEST_TTL_MS,
  } as const
  checkSpec(specForAdd(row))
  await checkCommit(
    ctx,
    row.day,
    commitStroops(row.call),
    cfg.dailyBudgetStroops
  )
  await consumeBalanceLimits(ctx, who.userId, now)
  const id = await ctx.db.insert('sponsoredCalls', { ...row, entries: [] })
  return { kind: 'reserved', row: asAdd(await ctx.db.get(id)) } as const
}

export async function byRequest(ctx: QueryCtx, requestId: string) {
  return asAdd(
    await ctx.db
      .query('sponsoredCalls')
      .withIndex('by_request', (q) => q.eq('requestId', requestId))
      .unique()
  )
}

async function requireStage(
  ctx: MutationCtx,
  policy: SignerPolicy,
  requestId: string,
  status: Row['status']
) {
  const who = await owner(ctx, policy)
  if (who.kind !== 'owner') refuse('SPONSOR_UNAVAILABLE', 'Sign in again.')
  const row = await byRequest(ctx, requestId)
  const b = row.funding.binding
  if (
    !row.fundingOpen ||
    !matches(row, who) ||
    row.status !== status ||
    row.funding.execution ||
    row.funding.uncertain ||
    row.fundingParked ||
    heldForReview(row) ||
    Date.now() >= row.expiresAt ||
    !b ||
    b.sessionId !== who.binding.sessionId ||
    b.credentialId !== who.binding.credentialId ||
    b.generation !== who.binding.generation
  )
    refuse('SPONSOR_BAD_STATE', 'This review is unavailable.')
  const cfg = await requireAvailable(ctx, who)
  if (row.funding.sponsorSource !== cfg.publicKey)
    refuse('SPONSOR_BAD_STATE', 'The sponsor changed.')
  return { row, cfg }
}

// Cancellation can win only before any authorization was handed out.
export async function stop(
  ctx: MutationCtx,
  policy: SignerPolicy,
  requestId: string
) {
  const who = await owner(ctx, policy)
  if (who.kind !== 'owner') return who
  const found = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_request', (q) => q.eq('requestId', requestId))
    .unique()
  if (!found?.funding || found.userId !== who.userId)
    return { kind: 'not-found' } as const
  const row = asAdd(found)
  if (!matches(row, who)) return { kind: 'not-found' } as const
  if (row.status === 'reserved' && row.fundingOpen)
    await closeUnreleased(ctx, row.requestId, 'stopped')
  return result(ctx, policy, row.fundingIntentId)
}

export async function closeUnreleased(
  ctx: MutationCtx,
  requestId: string,
  reason: 'stopped' | 'refused' | 'expired'
) {
  const row = await byRequest(ctx, requestId)
  if (
    row.status !== 'reserved' ||
    heldForReview(row) ||
    !row.fundingOpen ||
    row.funding.releasedAt !== undefined
  )
    return
  await ctx.db.patch(row._id, {
    status: 'failed',
    fundingOpen: false,
    fundingCommitUntil: undefined,
    fundingNextCheckAt: undefined,
    funding: { ...row.funding, binding: undefined, reason },
    updatedAt: Date.now(),
  })
}

export async function release(
  ctx: MutationCtx,
  policy: SignerPolicy,
  requestId: string,
  entries: string[],
  latestLedger: number
) {
  const { row, cfg } = await requireStage(ctx, policy, requestId, 'reserved')
  if (
    entries.length !== 1 ||
    !Number.isInteger(latestLedger) ||
    latestLedger < row.funding.firstLedger - 1 ||
    latestLedger >= row.funding.lastValid
  )
    refuse('SPONSOR_INVALID', 'The review expired.')
  checkRecordedAuth(
    entries.map((e) => xdr.SorobanAuthorizationEntry.fromXdr(e, 'base64')),
    specForAdd(row)
  )
  const fee = commitStroops(row.call)
  const now = Date.now()
  const day = utcDay(now)
  await checkCommit(ctx, day, fee, cfg.dailyBudgetStroops)
  if (row.key) {
    const account = await tabAccountForReader(ctx, {
      readerAddress: row.reader,
      tabContractId: row.funding.tabContractId,
      chainEpoch: row.funding.chainEpoch,
    })
    const user = await ctx.db.get(row.userId)
    if (!user || (account && account.userId !== row.userId))
      refuse('SPONSOR_BAD_STATE', 'The reader changed.')
    await declareKey(
      ctx,
      { user, account, readerAddress: row.reader, chain: requireTabChain() },
      { publicKey: row.key.publicKey, extractable: false },
      now
    )
  }
  await ctx.db.patch(row._id, {
    status: 'prepared',
    entries,
    maxExpiration: row.funding.lastValid,
    day,
    feeStroops: fee.toString(),
    funding: { ...row.funding, releasedAt: now },
    updatedAt: now,
    fundingNextCheckAt: retryAt(row.createdAt, now),
  })
}

export async function claim(
  ctx: MutationCtx,
  policy: SignerPolicy,
  requestId: string
) {
  const { row } = await requireStage(ctx, policy, requestId, 'prepared')
  await ctx.db.patch(row._id, { status: 'submitting', updatedAt: Date.now() })
  return row
}

export async function dispatch(
  ctx: MutationCtx,
  policy: SignerPolicy,
  requestId: string,
  txHash: string,
  fee: string,
  maxTime: number,
  source: string
) {
  // A pending replay reads result() instead. Only a still-unhashed claim
  // can receive permission to sign, and all sponsored calls share the index.
  const { row } = await requireStage(ctx, policy, requestId, 'submitting')
  const now = Date.now()
  if (
    source !== row.funding.sponsorSource ||
    !/^[0-9a-f]{64}$/.test(txHash) ||
    !/^[1-9][0-9]{0,18}$/.test(fee) ||
    BigInt(fee) > BigInt(row.feeStroops) ||
    !Number.isSafeInteger(maxTime) ||
    maxTime <= Math.floor(now / 1000) ||
    maxTime > Math.floor(now / 1000) + SUBMIT_TIME_BOUND_S ||
    (await ctx.db
      .query('sponsoredCalls')
      .withIndex('by_funding_tx', (q) => q.eq('txHash', txHash))
      .first())
  )
    refuse('SPONSOR_BAD_STATE', 'Invalid funding dispatch.')
  await ctx.db.patch(row._id, {
    status: 'pending',
    funding: { ...row.funding, feeState: 'open' },
    fundingCommitUntil: Number.MAX_SAFE_INTEGER,
    txHash,
    feeStroops: fee,
    maxTime,
    signedAt: Math.floor(now / 1000),
    updatedAt: now,
    fundingNextCheckAt: now + FUNDING_CHECK.firstDelay,
  })
  // This mutation precedes the send. Give the ledger time to include it.
  await ctx.scheduler.runAfter(
    FUNDING_CHECK.firstDelay,
    internal.sponsor.checkFunding,
    {
      id: row._id,
    }
  )
}
