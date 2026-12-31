/**
 * Internal ledger functions of the tab settler
 * (docs/architecture/v2/03-tab-contract.md, section 3.8). The action in
 * `convex/tabSettler.ts` calls them; nothing here touches the network.
 */
import { v } from 'convex/values'
import { internal } from './_generated/api'
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import { chainNetworkValidator } from './lib/chain/schema'
import { acquireLease, releaseLease } from './lib/chain/lease'
import {
  beginSettlement,
  clearSettlementHolds,
  endSettlementHold,
  everyOpenSettlement,
  finishSettlement,
  noteSettlementAttempt,
  parkedPairs as readParkedPairs,
  readUncoveredPairs,
  recordSettlementPrepared,
  rejectVouchers,
  returnParkedPairs,
  selectSettlementCandidates,
  settlementWaits,
  sweepEndedPairs,
} from './lib/chain/settlementStore'
import {
  requestDrain as scheduleDrain,
  requestSettlement,
} from './lib/chain/settleSchedule'
import { tabError, type ClosedSoFar } from './lib/chain/tabLedger'
import { extraBalanceContracts, namedExtraContract } from './lib/chain/tokens'
import { openWithdrawal } from './lib/chain/withdrawalPolicy'

/**
 * Longer than a run (resolve, simulate, send and poll). A run that starts
 * while another holds the lease ends as `busy`; a run that stopped without
 * releasing it blocks settlement for at most this long.
 */
export const SETTLER_LEASE_TTL_MS = 8 * 60 * 1000
export const SWEEP_LIMIT = 200

/**
 * The balance contract a call works on: `TAB_CONTRACT_ID`, or the one it
 * names. Refuses a contract the deployment does not list.
 */
function tabChain(named?: string) {
  const chain = readChainEnv()
  const { tabContractId } = chain
  if (!tabContractId) {
    tabError('CHAIN_CONFIG_MISSING', 'TAB_CONTRACT_ID is not set.')
  }
  return {
    ...chain,
    tabContractId: namedExtraContract(named) ?? tabContractId,
  }
}

function takeSettlerLease(ctx: MutationCtx, holder: string, now: number) {
  const chain = readChainEnv()
  return acquireLease(ctx, {
    name: 'settler',
    holder,
    ttlMs: SETTLER_LEASE_TTL_MS,
    now,
    network: chain.network,
    chainEpoch: chain.chainEpoch,
  })
}

export const acquireSettlerLease = internalMutation({
  args: { holder: v.string() },
  handler: (ctx, args) => takeSettlerLease(ctx, args.holder, Date.now()),
})

/** A requested settler run that could not settle asks for another one. */
export const requestFollowUp = internalMutation({
  args: { followUp: v.number() },
  handler: async (ctx, args) =>
    requestSettlement(ctx, Date.now(), { followUp: args.followUp }),
})

/** A settler run that left pairs due starts the next one with no delay. */
export const requestDrain = internalMutation({
  args: { followUp: v.number() },
  handler: async (ctx, args) => scheduleDrain(ctx, { followUp: args.followUp }),
})

export const releaseSettlerLease = internalMutation({
  args: { holder: v.string() },
  handler: async (ctx, args) => {
    await releaseLease(ctx, { name: 'settler', holder: args.holder })
  },
})

const runScope = v.object({
  network: chainNetworkValidator,
  chainEpoch: v.string(),
  tabContractId: v.string(),
})

/** Older actions can finish during a deployment. Without the identity of the
 * run they cannot attest to the current contract. */
export const recordSettlerRun = internalMutation({
  args: {
    at: v.number(),
    holder: v.optional(v.string()),
    scope: v.optional(runScope),
  },
  handler: (ctx, args) => noteSettlerRun(ctx, args),
})

async function noteSettlerRun(
  ctx: MutationCtx,
  {
    at,
    holder,
    scope,
  }: {
    at: number
    holder?: string
    scope?: {
      network: 'TESTNET' | 'MAINNET'
      chainEpoch: string
      tabContractId: string
    }
  }
): Promise<void> {
  // An action and its mutation can run on different clocks. Bound drift,
  // and never move the success time ahead of this database transaction.
  const now = Date.now()
  if (
    !holder ||
    !scope ||
    !Number.isSafeInteger(at) ||
    at <= 0 ||
    at > now + 60_000
  )
    return
  const endedAt = Math.min(at, now)
  // A configuration change between an action and its final mutation
  // cannot prove which contract completed. Leave the marker untouched.
  let current: ReturnType<typeof readChainEnv>
  try {
    current = readChainEnv()
  } catch {
    return
  }
  if (
    current.network !== scope.network ||
    current.chainEpoch !== scope.chainEpoch ||
    current.tabContractId !== scope.tabContractId
  )
    return
  const lease = await ctx.db
    .query('chainLeases')
    .withIndex('by_name', (q) => q.eq('name', 'settler'))
    .unique()
  // An idle check records and releases in a single mutation. Other workers
  // must not attest to a run after the lease has changed hands.
  if (
    !lease ||
    lease.holder !== holder ||
    lease.network !== scope.network ||
    lease.chainEpoch !== scope.chainEpoch
  )
    return
  // The old worker knows only the lease. A missing, duplicate or
  // mismatched marker cannot attest to its run after a rollback.
  const rows = await ctx.db.query('settlerRunStatus').take(2)
  const [old, duplicate] = rows
  // Only a new, verified run can replace ambiguous markers. Bound repairs
  // to a single excess row per run. Readers still reject any duplicates.
  if (duplicate) await ctx.db.delete(duplicate._id)
  if (
    !duplicate &&
    old &&
    old.leaseId === lease._id &&
    old.at === lease.lastOkAt &&
    old.network === scope.network &&
    old.chainEpoch === scope.chainEpoch &&
    old.tabContractId === scope.tabContractId &&
    old.at >= endedAt
  )
    return
  const marker = { ...scope, at: endedAt, leaseId: lease._id }
  if (old) await ctx.db.replace(old._id, marker)
  else await ctx.db.insert('settlerRunStatus', marker)
  await ctx.db.patch(lease._id, { lastOkAt: endedAt })
}

export const listOpenSettlements = internalQuery({
  args: {},
  handler: async (ctx) => everyOpenSettlement(ctx),
})

/**
 * Pairs whose settle window ended become `UNPAID`, for any account status
 * (`sweepEndedPairs`).
 */
export const sweepExpired = internalMutation({
  args: {
    ledger: v.number(),
    limit: v.optional(v.number()),
    tabContractId: v.optional(v.string()),
  },
  handler: (ctx, args) =>
    sweep(ctx, {
      tabContractId: args.tabContractId,
      ledger: args.ledger,
      limit: Math.min(Math.max(1, args.limit ?? SWEEP_LIMIT), 500),
    }),
})

async function sweep(
  ctx: MutationCtx,
  args: { tabContractId?: string; ledger: number; limit: number },
  done?: ClosedSoFar
) {
  const extra = namedExtraContract(args.tabContractId)
  return sweepEndedPairs(ctx, {
    extra,
    ledger: extra ? args.ledger : await indexedLedgerAtMost(ctx, args.ledger),
    limit: args.limit,
    now: Date.now(),
    done,
  })
}

/**
 * The fallback run in one call, for when nothing waits (`settlementWaits`):
 * on each balance contract it closes the pairs whose window ended, and it
 * records that the settler still runs. `ledger` is the network's latest.
 *
 * With work, or with more pairs to close than one call takes, it starts
 * `settleDue` and leaves the rest to it. `busy`: another run has the lease,
 * and nothing was done.
 */
export const fallbackRun = internalMutation({
  args: { ledger: v.number(), scope: v.optional(runScope) },
  handler: async (
    ctx,
    { ledger, scope }
  ): Promise<{
    status: 'nothing_due' | 'started' | 'busy'
    /** Pairs of a listed contract that no sweep closes (`sweepEndedPairs`). */
    uncovered: Array<{ tabContractId: string; count: number }>
  }> => {
    const now = Date.now()
    const uncovered: Array<{ tabContractId: string; count: number }> = []
    const start = () =>
      ctx.scheduler.runAfter(0, internal.tabSettler.settleDue, {})
    if (await settlementWaits(ctx, now)) {
      await start()
      return { status: 'started', uncovered }
    }
    const holder = `settler-${now}-${Math.random().toString(36).slice(2)}`
    if (!(await takeSettlerLease(ctx, holder, now))) {
      return { status: 'busy', uncovered }
    }
    const done: ClosedSoFar = { pairs: 0, tips: 0 }
    let more = false
    const { tabContractId: own } = tabChain()
    for (const id of [own, ...extraBalanceContracts().contracts]) {
      const swept = await sweep(
        ctx,
        { tabContractId: id, ledger, limit: SWEEP_LIMIT },
        done
      )
      if (swept.uncovered) {
        uncovered.push({ tabContractId: id, count: swept.uncovered })
      }
      more = swept.more
      if (more) break
    }
    await releaseLease(ctx, { name: 'settler', holder })
    if (more) {
      await start()
      return { status: 'started', uncovered: [] }
    }
    await noteSettlerRun(ctx, { at: now, holder, scope })
    return { status: 'nothing_due', uncovered }
  },
})

/**
 * The sweep closes a pair only once the indexer has applied every ledger up to
 * the end of its window, so a settlement that landed in the last ledgers of
 * the window (for example a writer's `settle_own`) is counted before the pair
 * becomes `UNPAID`. Without an indexer cursor for this epoch, nothing closes.
 */
async function indexedLedgerAtMost(
  ctx: QueryCtx,
  ledger: number
): Promise<number> {
  const chain = readChainEnv()
  const cursor = await ctx.db
    .query('chainCursor')
    .withIndex('by_network', (q) => q.eq('network', chain.network))
    .first()
  if (!cursor || cursor.chainEpoch !== chain.chainEpoch) return 0
  return Math.min(ledger, cursor.lastLedger)
}

/** The fallback run puts parked pairs back in the queue when their time has come. */
export const returnParked = internalMutation({
  args: { now: v.number(), tabContractId: v.optional(v.string()) },
  handler: async (ctx, args) =>
    returnParkedPairs(ctx, tabChain(args.tabContractId), args.now),
})

/**
 * Settlement health, for operators: the pairs parked now (a confirmed
 * settlement skipped them for a reason the settler does not handle), when
 * the oldest was parked, and how many have used every return. Of every
 * balance contract, or of the one `tabContractId` names. For one beside
 * `TAB_CONTRACT_ID` it also counts the pairs past their window that no sweep
 * closes (`uncovered`, see `sweepEndedPairs`).
 */
export const parkedPairs = internalQuery({
  args: { tabContractId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const chain = tabChain(args.tabContractId)
    const parked = await readParkedPairs(ctx, chain, args.tabContractId)
    return namedExtraContract(args.tabContractId)
      ? { ...parked, uncovered: await readUncoveredPairs(ctx, chain) }
      : parked
  },
})

export const selectCandidates = internalQuery({
  args: {
    ledger: v.number(),
    now: v.number(),
    tabContractId: v.optional(v.string()),
  },
  handler: async (ctx, { tabContractId, ...at }) =>
    selectSettlementCandidates(ctx, tabChain(tabContractId), at),
})

export const rejectSettlementVouchers = internalMutation({
  args: {
    items: v.array(
      v.object({ voucherId: v.id('tabVouchers'), reason: v.string() })
    ),
  },
  handler: async (ctx, args) => rejectVouchers(ctx, args.items, Date.now()),
})

export const begin = internalMutation({
  args: {
    voucherIds: v.array(v.id('tabVouchers')),
    cumulatives: v.array(v.string()),
    submitter: v.string(),
    maxTime: v.number(),
    closeTime: v.optional(v.number()),
    source: v.optional(v.string()),
    tabContractId: v.optional(v.string()),
  },
  handler: async (ctx, { source, tabContractId, ...args }) => {
    const chain = tabChain(tabContractId)
    const withdrawal = source
      ? await openWithdrawal(ctx, chain.network, source)
      : await ctx.db
          .query('tabWithdrawals')
          .withIndex('by_state_updated', (q) => q.eq('state', 'prepared'))
          .filter((q) => q.eq(q.field('network'), chain.network))
          .first()
    if (withdrawal) throw new Error('A withdrawal holds the settlement source')
    return beginSettlement(ctx, chain, { ...args, now: Date.now() })
  },
})

export const recordPrepared = internalMutation({
  args: {
    settlementId: v.id('tabSettlements'),
    reference: v.string(),
    txHash: v.union(v.string(), v.null()),
    envelopeXdr: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) =>
    recordSettlementPrepared(
      ctx,
      args.settlementId,
      {
        reference: args.reference,
        txHash: args.txHash,
        envelopeXdr: args.envelopeXdr,
      },
      Date.now()
    ),
})

export const noteAttempt = internalMutation({
  args: { settlementId: v.id('tabSettlements'), error: v.string() },
  handler: async (ctx, args) =>
    noteSettlementAttempt(ctx, args.settlementId, args.error, Date.now()),
})

/** Ends the hold of an open settlement on other work (`endSettlementHold`). */
export const endHold = internalMutation({
  args: { settlementId: v.id('tabSettlements'), closeTime: v.number() },
  handler: async (ctx, args) =>
    endSettlementHold(ctx, args.settlementId, args.closeTime, Date.now()),
})

/**
 * Before a rollback to code from before `tabSettlements.holdEndedAt`
 * (internal): removes the field, which older code refuses when its schema is
 * pushed. Turn settlement off first, or the next run can write it again.
 * Without `apply` it is a dry run that counts the rows. One page per call;
 * repeat with `cursor` until `isDone`.
 *
 *   bunx convex run tabSettlement:clearHoldEnds '{}'
 *   bunx convex run tabSettlement:clearHoldEnds '{"apply":true}'
 */
export const clearHoldEnds = internalMutation({
  args: {
    apply: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) =>
    clearSettlementHolds(ctx, {
      apply: args.apply === true,
      cursor: args.cursor ?? null,
    }),
})

const outcomeValidator = v.union(
  v.object({
    kind: v.literal('settled'),
    reader: v.string(),
    writer: v.string(),
    keyId: v.number(),
    cumulative: v.string(),
    paidAfter: v.string(),
    gross: v.string(),
    fee: v.string(),
  }),
  v.object({
    kind: v.literal('skipped'),
    reader: v.string(),
    writer: v.string(),
    keyId: v.number(),
    cumulative: v.string(),
    reason: v.number(),
  })
)

export const finish = internalMutation({
  args: {
    settlementId: v.id('tabSettlements'),
    result: v.union(
      v.object({
        status: v.literal('CONFIRMED'),
        txHash: v.string(),
        ledger: v.number(),
        outcomes: v.array(outcomeValidator),
      }),
      v.object({
        status: v.union(v.literal('FAILED'), v.literal('EXPIRED')),
        reason: v.string(),
        txHash: v.optional(v.string()),
      })
    ),
  },
  handler: async (ctx, args) =>
    finishSettlement(ctx, args.settlementId, args.result, Date.now()),
})
