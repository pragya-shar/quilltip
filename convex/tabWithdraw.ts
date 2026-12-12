import { getAuthSessionId } from '@convex-dev/auth/server'
import { Asset, StrKey } from '@stellar/stellar-sdk'
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { readChainEnv, type ChainEnv } from './lib/chain/env'
import { openSettlements } from './lib/chain/settlementStore'
import { uniqueVerifiedUser } from './lib/chain/tabLedger'
import {
  CLAIM_ENVELOPE_CEILING,
  CLAIM_QUEUE_MS,
  CLAIM_SEND_MARGIN_SECONDS,
  matchesWithdrawalChain,
  openWithdrawal,
  withdrawalEnabled,
  withdrawalOpenFor,
  type Withdrawal,
  type WithdrawalAllowance,
} from './lib/chain/withdrawalPolicy'
import { caller, type Caller } from './lib/moneyViews'
import {
  withdrawalChange,
  type WithdrawalChange,
} from './schema/tabWithdrawals'

const ZERO = BigInt(0)
const READY_SCAN_LIMIT = 500
const CHECKING_RUN_LIMIT = 8

type State =
  | 'off'
  | 'not_eligible'
  | 'nothing_ready'
  | 'ready'
  | 'sending'
  | 'checking'
  | 'received'
  | 'claimed_elsewhere'
  | 'held'
  | 'failed'

type View = {
  state: State
  address: string | null
  amountBaseUnits: string | null
  reason: string | null
  jobId: Id<'tabWithdrawals'> | null
  canRequest: boolean
}

function view(state: State, fields: Partial<Omit<View, 'state'>> = {}): View {
  return {
    state,
    address: null,
    amountBaseUnits: null,
    reason: null,
    jobId: null,
    canRequest: false,
    ...fields,
  }
}

async function jobView(
  ctx: QueryCtx,
  job: Withdrawal,
  canRequest = false
): Promise<View> {
  const own = await ownClaim(ctx, job)
  if (own) {
    return view('received', {
      address: job.address,
      jobId: job._id,
      amountBaseUnits: own.amount,
      canRequest,
    })
  }
  const state =
    job.state === 'prepared'
      ? job.dispatched
        ? 'checking'
        : 'sending'
      : job.state === 'queued'
        ? 'sending'
        : job.state
  return view(state, {
    address: job.address,
    jobId: job._id,
    amountBaseUnits: job.amount ?? null,
    reason: job.reason ?? null,
    canRequest,
  })
}

function readAllowance(ctx: QueryCtx): Promise<WithdrawalAllowance | null> {
  return ctx.db.query('tabWithdrawalAllowance').unique()
}

function aggregate(row: WithdrawalAllowance | null) {
  return {
    allowanceGranted: row?.granted ?? 0,
    unitsUsed: row?.used ?? 0,
    chargedStroops: row?.chargedStroops ?? '0',
    outstandingMaximumStroops: row?.outstandingMaximumStroops ?? '0',
    envelopeCeilingStroops: CLAIM_ENVELOPE_CEILING.toString(),
  }
}

export const allowance = internalQuery({
  args: {},
  handler: async (ctx) => aggregate(await readAllowance(ctx)),
})

export const setAllowance = internalMutation({
  args: { granted: v.number(), userId: v.union(v.id('users'), v.null()) },
  handler: async (ctx, { granted, userId }) => {
    const row = await readAllowance(ctx)
    if (!Number.isSafeInteger(granted) || granted < (row?.granted ?? 0)) {
      throw new ConvexError({ code: 'INVALID_WITHDRAWAL_ALLOWANCE' })
    }
    if (userId && !(await ctx.db.get(userId))) {
      throw new ConvexError({ code: 'INVALID_WITHDRAWAL_WRITER' })
    }
    const id =
      row?._id ??
      (await ctx.db.insert('tabWithdrawalAllowance', {
        granted: 0,
        used: 0,
        chargedStroops: '0',
        outstandingMaximumStroops: '0',
      }))
    await ctx.db.patch(id, { granted, userId: userId ?? undefined })
    return aggregate(await ctx.db.get(id))
  },
})

async function indexedThrough(ctx: QueryCtx, chain: ChainEnv) {
  const cursor = await ctx.db
    .query('chainCursor')
    .withIndex('by_network', (q) => q.eq('network', chain.network))
    .first()
  return cursor?.chainEpoch === chain.chainEpoch &&
    cursor.status !== 'RESET_DETECTED' &&
    cursor.status !== 'BEHIND_RETENTION'
    ? cursor.lastLedger
    : 0
}

async function addressCredit(ctx: QueryCtx, me: Caller & { address: string }) {
  const { address, chain } = me
  const [pairs, claims] = await Promise.all([
    ctx.db
      .query('tabVouchers')
      .withIndex('by_writer_chain', (q) =>
        q
          .eq('writerAddress', address)
          .eq('chainEpoch', chain.chainEpoch)
          .eq('tabContractId', chain.tabContractId!)
          .eq('authorId', me.userId)
      )
      .filter((q) => q.eq(q.field('tokenContractId'), chain.tokenContractId))
      .take(READY_SCAN_LIMIT + 1),
    ctx.db
      .query('tabClaims')
      .withIndex('by_epoch_recipient_ledger', (q) =>
        q.eq('chainEpoch', chain.chainEpoch).eq('recipient', address)
      )
      .take(READY_SCAN_LIMIT + 1),
  ])
  if (pairs.length > READY_SCAN_LIMIT || claims.length > READY_SCAN_LIMIT) {
    return null
  }
  const settled = pairs.reduce(
    (sum, pair) => sum + BigInt(pair.earnedNet),
    ZERO
  )
  const collected = claims.reduce(
    (sum, claim) =>
      claim.token === chain.tokenContractId ? sum + BigInt(claim.amount) : sum,
    ZERO
  )
  return settled > collected ? settled - collected : ZERO
}

function activeJob(ctx: QueryCtx, userId: Id<'users'>) {
  return ctx.db
    .query('tabWithdrawals')
    .withIndex('by_user_active', (q) =>
      q.eq('userId', userId).eq('active', true)
    )
    .unique()
}

async function eligibility(ctx: QueryCtx, me: Caller) {
  if (!me.address) return 'wallet_unverified'
  if (!StrKey.isValidEd25519PublicKey(me.address))
    return 'classic_wallet_required'
  if (
    !me.chain.tabContractId ||
    me.chain.tokenContractId !== Asset.native().contractId(me.chain.passphrase)
  ) {
    return 'chain_unavailable'
  }
  const owner = await uniqueVerifiedUser(ctx, me.address, me.chain.passphrase)
  return owner?._id === me.userId ? null : 'wallet_unverified'
}

export const status = query({
  args: { jobId: v.optional(v.id('tabWithdrawals')) },
  handler: async (ctx, { jobId }): Promise<View> => {
    const me = await caller(ctx)
    if (!me) return view('not_eligible', { reason: 'sign_in_required' })
    const selected = jobId ? await ctx.db.get(jobId) : null
    if (jobId && selected?.userId !== me.userId) {
      return view('not_eligible', { reason: 'withdrawal_unavailable' })
    }
    const active = await activeJob(ctx, me.userId)
    const enabled = withdrawalEnabled()
    if (selected?.active) {
      return !enabled && selected.state === 'queued'
        ? view('off')
        : jobView(ctx, selected)
    }
    if (!selected && active && (enabled || active.state !== 'queued')) {
      return jobView(ctx, active)
    }
    if (!enabled) return selected ? jobView(ctx, selected) : view('off')
    const reason = await eligibility(ctx, me)
    if (reason) {
      return selected
        ? jobView(ctx, selected)
        : view('not_eligible', { address: me.address, reason })
    }
    // The estimate takes 501 matches to detect overflow above 500 vouchers.
    // The token filter can scan further. Overflow reads as held when there
    // is no withdrawal outcome to display.
    const [credit, limits] = await Promise.all([
      addressCredit(ctx, { ...me, address: me.address! }),
      readAllowance(ctx),
    ])
    const hasAllowance = withdrawalOpenFor(limits, me.userId)
    const canRequest =
      !active && credit !== null && credit > ZERO && hasAllowance
    if (selected)
      return jobView(
        ctx,
        selected,
        canRequest && selected.address === me.address
      )
    const last = await ctx.db
      .query('tabWithdrawals')
      .withIndex('by_user', (q) => q.eq('userId', me.userId))
      .order('desc')
      .first()
    if (last && matchesWithdrawalChain(last, me.chain)) {
      const lastView = await jobView(
        ctx,
        last,
        canRequest && last.address === me.address
      )
      const oldOutcome =
        lastView.state === 'received' || lastView.state === 'claimed_elsewhere'
      if (
        lastView.state !== 'nothing_ready' &&
        !(canRequest && (oldOutcome || last.address !== me.address))
      ) {
        return lastView
      }
    }
    if (!hasAllowance) {
      return view('not_eligible', {
        address: me.address,
        reason: 'allowance_unavailable',
      })
    }
    if (credit === null) {
      return view('held', {
        address: me.address,
        reason: 'indexed_credit_unavailable',
      })
    }
    return view(canRequest ? 'ready' : 'nothing_ready', {
      address: me.address,
      amountBaseUnits: credit.toString(),
      canRequest,
    })
  },
})

export const request = mutation({
  args: { expectedUserId: v.id('users'), address: v.string() },
  handler: async (ctx, args): Promise<View> => {
    if (!withdrawalEnabled()) return view('off')
    const me = await caller(ctx)
    const sessionId = await getAuthSessionId(ctx)
    const session = sessionId && (await ctx.db.get(sessionId))
    if (
      me?.userId !== args.expectedUserId ||
      !session ||
      session.userId !== me.userId ||
      session.expirationTime <= Date.now()
    ) {
      return view('not_eligible', { reason: 'account_changed' })
    }
    if (me.address !== args.address) {
      return view('not_eligible', {
        reason: 'wallet_changed',
        address: me.address,
      })
    }
    const previous = await activeJob(ctx, me.userId)
    if (previous) return jobView(ctx, previous)
    const reason = await eligibility(ctx, me)
    if (reason) return view('not_eligible', { reason, address: me.address })
    if (!withdrawalOpenFor(await readAllowance(ctx), me.userId)) {
      return view('not_eligible', {
        reason: 'allowance_unavailable',
        address: me.address,
      })
    }
    const now = Date.now()
    const jobId = await ctx.db.insert('tabWithdrawals', {
      userId: me.userId,
      address: me.address,
      verifiedAt: me.user.stellarAddressVerifiedAt!,
      network: me.chain.network,
      chainEpoch: me.chain.chainEpoch,
      tabContractId: me.chain.tabContractId!,
      token: me.chain.tokenContractId!,
      indexedThroughAtRequest: await indexedThrough(ctx, me.chain),
      active: true,
      state: 'queued',
      updatedAt: now,
    })
    await ctx.scheduler.runAfter(0, internal.tabSettler.settleDue, {})
    return view('sending', { jobId, address: me.address })
  },
})

export const work = internalQuery({
  args: { source: v.string() },
  handler: async (
    ctx,
    { source }
  ): Promise<{
    open: Withdrawal | null
    queued: Withdrawal | null
    checking: Withdrawal[]
    feeChecks: Withdrawal[]
  }> => {
    const chain = readChainEnv()
    const [open, queued, checking, feeChecks] = await Promise.all([
      openWithdrawal(ctx, chain.network, source),
      ctx.db
        .query('tabWithdrawals')
        .withIndex('by_state_updated', (q) => q.eq('state', 'queued'))
        .first(),
      ctx.db
        .query('tabWithdrawals')
        .withIndex('by_state_updated', (q) => q.eq('state', 'checking'))
        .take(CHECKING_RUN_LIMIT),
      ctx.db
        .query('tabWithdrawals')
        .withIndex('by_fee_check', (q) =>
          q.eq('source', source).gt('feeCheckAt', 0)
        )
        .take(CHECKING_RUN_LIMIT),
    ])
    return { open, queued, checking, feeChecks }
  },
})

async function hold(ctx: MutationCtx, job: Withdrawal, reason: string) {
  await ctx.db.patch(job._id, {
    state: 'held',
    active: false,
    sequenceOpen: false,
    reason,
    updatedAt: Date.now(),
  })
}

async function stopReason(ctx: QueryCtx, job: Withdrawal, chain: ChainEnv) {
  if (!withdrawalEnabled()) return 'withdrawal_off'
  if (!matchesWithdrawalChain(job, chain)) return 'chain_changed'
  if (!job.dispatched && Date.now() - job._creationTime >= CLAIM_QUEUE_MS) {
    return 'request_expired'
  }
  const owner = await uniqueVerifiedUser(ctx, job.address, chain.passphrase)
  if (
    owner?._id !== job.userId ||
    owner.stellarAddressVerifiedAt !== job.verifiedAt
  ) {
    return 'wallet_changed'
  }
  return !job.dispatched &&
    !withdrawalOpenFor(await readAllowance(ctx), job.userId)
    ? 'allowance_unavailable'
    : null
}

async function closeFeeReserve(
  ctx: MutationCtx,
  job: Withdrawal,
  chargedFee?: string
) {
  if (!job.maximumFee || job.chargedFee !== undefined) return
  const row = await readAllowance(ctx)
  if (!row) throw new Error('Withdrawal allowance is missing')
  await ctx.db.patch(row._id, {
    chargedStroops: (
      BigInt(row.chargedStroops) + BigInt(chargedFee ?? '0')
    ).toString(),
    outstandingMaximumStroops: (
      BigInt(row.outstandingMaximumStroops) - BigInt(job.maximumFee)
    ).toString(),
  })
  if (chargedFee !== undefined) await ctx.db.patch(job._id, { chargedFee })
}

async function ownClaim(ctx: QueryCtx, job: Withdrawal) {
  if (!job.txHash || !job.dispatched) return null
  const hash = job.txHash
  const found = await ctx.db
    .query('tabClaims')
    .withIndex('by_epoch_tx', (q) =>
      q.eq('chainEpoch', job.chainEpoch).eq('txHash', hash)
    )
    .collect()
  return (
    found.find(
      (row) =>
        row.source === 'applied' &&
        row.userId === job.userId &&
        row.token === job.token &&
        row.recipient === job.address &&
        BigInt(row.amount) > ZERO
    ) ?? null
  )
}

async function outsideClaim(ctx: QueryCtx, job: Withdrawal, through: number) {
  return ctx.db
    .query('tabClaims')
    .withIndex('by_epoch_recipient_ledger', (q) =>
      q
        .eq('chainEpoch', job.chainEpoch)
        .eq('recipient', job.address)
        .gt('ledger', job.indexedThroughAtRequest)
        .lte('ledger', through)
    )
    .filter((q) =>
      q.and(
        q.eq(q.field('token'), job.token),
        q.neq(q.field('txHash'), job.txHash),
        q.neq(q.field('amount'), '0')
      )
    )
    .order('desc')
    .first()
}

async function reconcile(
  ctx: MutationCtx,
  job: Withdrawal,
  chain: ChainEnv,
  credit?: string
) {
  const observation = job.observation
  if (!observation || !matchesWithdrawalChain(job, chain)) {
    await hold(ctx, job, 'chain_changed')
    return
  }
  const own = observation.kind !== 'failed' ? await ownClaim(ctx, job) : null
  const indexed = await indexedThrough(ctx, chain)
  const converged = indexed >= observation.ledger
  let state: Withdrawal['state'] = 'checking'
  let amount: string | undefined
  let reason: string | undefined
  if (own) {
    state = 'received'
    amount = own.amount
  } else if (observation.kind === 'failed' && job.chargedFee === undefined) {
    state = 'held'
    reason = 'transfer_fee_unverified'
  } else if (
    observation.kind === 'failed' &&
    credit !== undefined &&
    BigInt(credit) > ZERO &&
    job.chargedFee !== undefined
  ) {
    state = 'failed'
    amount = credit
    reason = 'transfer_failed'
  } else if (converged && observation.kind !== 'paid') {
    const outside = await outsideClaim(ctx, job, observation.ledger)
    if (outside) {
      state = 'claimed_elsewhere'
      amount = outside.amount
    } else if (observation.kind === 'zero') {
      state = 'nothing_ready'
      amount = '0'
    } else if (credit === '0') {
      state = 'held'
      reason = 'credit_unverified'
    }
  }
  await ctx.db.patch(job._id, {
    state,
    active: job.active && state === 'checking',
    ...(state === 'checking' ? {} : { amount, reason }),
    updatedAt: Date.now(),
  })
}

async function prepare(
  ctx: MutationCtx,
  job: Withdrawal,
  source: string,
  chain: ChainEnv,
  input: Extract<WithdrawalChange, { kind: 'prepare' }>
) {
  if (job.state !== 'queued') return
  if (
    (await openWithdrawal(ctx, chain.network, source)) ||
    (await openSettlements(ctx)).length
  ) {
    return
  }
  const duplicate = await ctx.db
    .query('tabWithdrawals')
    .withIndex('by_contract_tx', (q) =>
      q
        .eq('chainEpoch', job.chainEpoch)
        .eq('tabContractId', job.tabContractId)
        .eq('txHash', input.txHash)
    )
    .first()
  if (duplicate) {
    await hold(ctx, job, 'duplicate_envelope')
    return
  }
  const maxFee = BigInt(input.maximumFee)
  const row = await readAllowance(ctx)
  if (!row || maxFee <= ZERO || maxFee > CLAIM_ENVELOPE_CEILING) {
    await hold(ctx, job, 'fee_ceiling')
    return
  }
  await ctx.db.patch(row._id, {
    outstandingMaximumStroops: (
      BigInt(row.outstandingMaximumStroops) + maxFee
    ).toString(),
  })
  const {
    envelopeXdr,
    txHash,
    firstPossibleLedger,
    maxTime,
    maximumFee,
    amount,
  } = input
  await ctx.db.patch(job._id, {
    state: 'prepared',
    sequenceOpen: true,
    source,
    envelopeXdr,
    txHash,
    firstPossibleLedger,
    maxTime,
    maximumFee,
    amount,
    updatedAt: Date.now(),
  })
}

export const advance = internalMutation({
  args: {
    jobId: v.id('tabWithdrawals'),
    source: v.string(),
    holder: v.string(),
    change: withdrawalChange,
  },
  handler: async (
    ctx,
    { jobId, source, holder, change }
  ): Promise<Withdrawal | null> => {
    const lease = await ctx.db
      .query('chainLeases')
      .withIndex('by_name', (q) => q.eq('name', 'settler'))
      .unique()
    if (lease?.holder !== holder || lease.expiresAt <= Date.now()) return null
    const job = await ctx.db.get(jobId)
    if (!job || (job.source && job.source !== source)) return null
    const feeCheck = job.feeCheckAt !== undefined
    if (!job.active && !(feeCheck && change.kind === 'recheck_fee')) return null
    const chain = readChainEnv()
    switch (change.kind) {
      case 'validate':
      case 'prepare':
      case 'authorize': {
        const reason = await stopReason(ctx, job, chain)
        if (reason) {
          if (
            !job.dispatched &&
            (reason !== 'withdrawal_off' || job.state === 'queued')
          ) {
            await closeFeeReserve(ctx, job, '0')
            await hold(ctx, job, reason)
          }
          return null
        }
        if (change.kind === 'validate') {
          if (
            job.state !== 'queued' ||
            (await openWithdrawal(ctx, chain.network, source)) ||
            (await openSettlements(ctx)).length
          )
            return null
          return job
        }
        if (change.kind === 'prepare') {
          await prepare(ctx, job, source, chain, change)
          break
        }
        if (job.state !== 'prepared' || !job.sequenceOpen) return null
        if (
          job.maxTime === undefined ||
          !Number.isSafeInteger(change.ledgerCloseTime) ||
          change.ledgerCloseTime <= 0 ||
          job.maxTime - change.ledgerCloseTime <= CLAIM_SEND_MARGIN_SECONDS
        )
          return null
        if ((await openSettlements(ctx)).length) return null
        if (!job.dispatched) {
          const row = (await readAllowance(ctx))!
          await ctx.db.patch(row._id, { used: row.used + 1 })
          await ctx.db.patch(job._id, {
            dispatched: true,
            updatedAt: Date.now(),
          })
        }
        break
      }
      case 'hold':
        if (job.state === 'queued') await hold(ctx, job, change.reason)
        break
      case 'observe':
        if (job.state === 'queued' && change.observation.kind !== 'zero')
          return null
        if (job.state !== 'queued' && job.state !== 'prepared') return null
        if (change.chargedFee !== undefined)
          await closeFeeReserve(ctx, job, change.chargedFee)
        await ctx.db.patch(job._id, {
          state: 'checking',
          sequenceOpen: false,
          observation: change.observation,
          feeCheckAt:
            job.dispatched && change.chargedFee === undefined
              ? Date.now()
              : undefined,
          ...(change.observation.amount === undefined
            ? {}
            : { amount: change.observation.amount }),
          updatedAt: Date.now(),
        })
        break
      case 'expire': {
        if (job.state !== 'prepared') return null
        const feeKnownZero =
          !job.dispatched ||
          (change.feeKnownZero && !(await ownClaim(ctx, job)))
        if (feeKnownZero) {
          await closeFeeReserve(ctx, job, '0')
          await hold(ctx, job, 'envelope_expired')
        } else {
          await hold(ctx, job, 'fee_unverified')
          await ctx.db.patch(job._id, { feeCheckAt: Date.now() })
        }
        break
      }
      case 'recheck_fee': {
        if (!feeCheck) return null
        const own = await ownClaim(ctx, job)
        const absence = change.feeKnownZero && !own && !job.observation
        const chargedFee = change.chargedFee ?? (absence ? '0' : undefined)
        const feeCheckComplete = chargedFee !== undefined || change.windowClosed
        if (feeCheckComplete) await closeFeeReserve(ctx, job, chargedFee)
        await ctx.db.patch(job._id, {
          feeCheckAt: feeCheckComplete ? undefined : Date.now(),
          ...(own && job.state !== 'received'
            ? {
                state: 'received',
                active: false,
                amount: own.amount,
                reason: undefined,
                updatedAt: Date.now(),
              }
            : {}),
        })
        break
      }
      case 'reconcile':
        if (job.state === 'checking')
          await reconcile(ctx, job, chain, change.credit)
        break
    }
    return ctx.db.get(job._id)
  },
})
