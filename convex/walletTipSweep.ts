/**
 * The wallet tip sweep: one job a minute for every open wallet tip
 * (convex/walletTips.ts), however many there are. Nothing is scheduled per
 * tip, and a prepare costs no RPC call. With none open it runs every half
 * hour (convex/crons.ts), which keeps its read position within one page of
 * Core's events.
 *
 * Each run, under the `wallet-sweep` lease:
 * 1. `getHealth` gives the ledger bounds the network serves now.
 * 2. With no wallet tip open, the read position moves to the latest
 *    ledger: a tip prepared after that cannot land in a ledger that had
 *    already closed.
 * 3. Otherwise Core's events are read on from the kept position, one RPC
 *    page at a time, and the position is kept after each page. Every
 *    `Tipped` event whose `client_ref` belongs to a wallet tip is stored and
 *    applied as the indexer applies it (the indexer later skips it as a
 *    duplicate): a paid tip is confirmed, or held for review, whether or
 *    not its page recorded the hash.
 * 4. When the read reached the latest ledger, each wallet tip whose
 *    `maxTime` that ledger's close time has passed, with a margin, is
 *    resolved: linked to its event, or expired. A tip ends this way only
 *    when the reads cover it from its prepare (`coveredSince`). An expired
 *    or failed tip with no event is then deleted with its tip row, and the
 *    module's spent rate-limit rows are deleted.
 *
 * Only tips bound to the configured Core and epoch are resolved or
 * deleted: a tip from before a Core or epoch change stays open, and its
 * record is kept, until someone settles it.
 *
 * Coverage uses only ledger numbers and close times the network reports,
 * never an assumed ledger time. A run that fails (RPC down, a throw) keeps
 * its position and waits 1, 2, 4, 8, 16, then 30 minutes between tries,
 * without end; the next good run resumes where the last one stopped.
 *
 * RPC per run: one `getHealth`, plus `getEvents` pages while a wallet tip
 * is open (one page while Core is quiet). With the backend switch off and
 * no wallet tip open, a run stops before any RPC call or write.
 */
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalAction,
  internalMutation,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import { acquireLease, releaseLease } from './lib/chain/lease'
import { decodeRpcEvent, parseTippedEvent } from './lib/chain/events'
import { ingestEvents } from './lib/chain/indexerStore'
import {
  RpcError,
  createBackendRpcClient,
  type RawRpcEvent,
} from './lib/chain/rpc'
import {
  EXPIRY_COVERAGE_MARGIN_SECONDS,
  loadTipRows,
  resolveWithoutTransaction,
} from './lib/chain/submissionStore'
import { ledgerOfCursor, rawEventValidator, trimEvent } from './chain/indexer'
import {
  PREPARE_RATE_WINDOW_MS,
  walletTipsEnabled,
} from './lib/chain/tipPrepare'
import { RECORD_WINDOW_MS, WALLET_LIMIT_PREFIX } from './walletTips'

const LEASE = 'wallet-sweep'
const LEASE_TTL_MS = 55_000
/** A run stops starting new steps after this, well inside the lease. */
export const SWEEP_RUN_BUDGET_MS = 40_000
export const SWEEP_EVENTS_PAGE = 200
export const SWEEP_MAX_PAGES = 10
/** Wallet tips read per status per step of the resolve pass. */
export const SWEEP_RESOLVE_BATCH = 100
/** Rate-limit rows read per step of the prune pass. */
export const SWEEP_LIMIT_BATCH = 500
/**
 * When the reads restart at the oldest ledger RPC serves, tips prepared
 * this long after its close time are covered from their start: room for
 * the server's clock against the network's.
 */
export const SWEEP_CLOCK_MARGIN_MS = 60_000
/** Waits after 1, 2, 3 … failed runs in a row; the last one repeats. */
export const SWEEP_BACKOFF_MS = [
  60_000,
  2 * 60_000,
  4 * 60_000,
  8 * 60_000,
  16 * 60_000,
  30 * 60_000,
] as const

const LIMIT_WINDOW_MS = Math.max(PREPARE_RATE_WINDOW_MS, RECORD_WINDOW_MS)
/** Statuses the resolve pass reads, in order. */
const SWEPT_STATUSES = ['PREPARED', 'SUBMITTED', 'FAILED', 'EXPIRED'] as const
type SweptStatus = (typeof SWEPT_STATUSES)[number]

export type SweepResult =
  | 'off'
  | 'busy'
  | 'waiting'
  | 'idle'
  | 'read'
  | 'covered'
  | 'failed'

type SweepState = Doc<'walletTipSweep'>

async function stateOf(
  ctx: QueryCtx,
  chain: { network: 'TESTNET' | 'MAINNET'; chainEpoch: string }
): Promise<SweepState | null> {
  return ctx.db
    .query('walletTipSweep')
    .withIndex('by_network_epoch', (q) =>
      q.eq('network', chain.network).eq('chainEpoch', chain.chainEpoch)
    )
    .unique()
}

/**
 * True while a wallet tip may still be paid, or still has to be found:
 * prepared, sent, or failed without an event that put it under review.
 */
async function anyOpen(ctx: QueryCtx): Promise<boolean> {
  for (const status of ['PREPARED', 'SUBMITTED'] as const) {
    const row = await ctx.db
      .query('chainSubmissions')
      .withIndex('by_payer_status_max_time', (q) =>
        q.eq('payerKind', 'wallet').eq('status', status)
      )
      .first()
    if (row) return true
  }
  const failed = await ctx.db
    .query('chainSubmissions')
    .withIndex('by_payer_status_max_time', (q) =>
      q.eq('payerKind', 'wallet').eq('status', 'FAILED')
    )
    .filter((q) => q.neq(q.field('needsReview'), true))
    .first()
  return failed !== null
}

/**
 * Whether a run has work: a wallet tip is open, and the last failures do not
 * make it wait any more (`SWEEP_BACKOFF_MS`).
 */
export async function sweepIsDue(ctx: QueryCtx, now: number): Promise<boolean> {
  const chain = readChainEnv()
  if (!chain.coreContractId || !(await anyOpen(ctx))) return false
  const state = await stateOf(ctx, chain)
  return !state || state.retryAt <= now
}

async function patchState(
  ctx: MutationCtx,
  chain: { network: 'TESTNET' | 'MAINNET'; chainEpoch: string },
  patch: Partial<Omit<SweepState, '_id' | '_creationTime'>>,
  now: number
): Promise<void> {
  const state = await stateOf(ctx, chain)
  if (state) {
    await ctx.db.patch(state._id, { ...patch, updatedAt: now })
    return
  }
  await ctx.db.insert('walletTipSweep', {
    network: chain.network,
    chainEpoch: chain.chainEpoch,
    coveredSince: now,
    failures: 0,
    retryAt: 0,
    ...patch,
    updatedAt: now,
  })
}

export const beginRun = internalMutation({
  args: { holder: v.string() },
  handler: async (
    ctx,
    args
  ): Promise<
    | { go: false; why: 'off' | 'busy' | 'waiting' }
    | {
        go: true
        open: boolean
        cursor: string | null
        startLedger: number | null
        coveredSince: number | null
      }
  > => {
    const chain = readChainEnv()
    if (!chain.coreContractId) return { go: false, why: 'off' }
    // Switched off with no wallet tip left open: no RPC call, no write.
    if (!walletTipsEnabled() && !(await anyOpen(ctx))) {
      return { go: false, why: 'off' }
    }
    const now = Date.now()
    const state = await stateOf(ctx, chain)
    if (state && state.retryAt > now) return { go: false, why: 'waiting' }
    const leased = await acquireLease(ctx, {
      name: LEASE,
      holder: args.holder,
      ttlMs: LEASE_TTL_MS,
      now,
      network: chain.network,
      chainEpoch: chain.chainEpoch,
    })
    if (!leased) return { go: false, why: 'busy' }
    return {
      go: true,
      open: await anyOpen(ctx),
      cursor: state?.cursor ?? null,
      startLedger: state?.startLedger ?? null,
      coveredSince: state?.coveredSince ?? null,
    }
  },
})

/**
 * No wallet tip is open: the next read starts at `latestLedger`. Checked
 * again here, after RPC answered, so a tip prepared meanwhile keeps the
 * position where it was.
 */
export const skipAhead = internalMutation({
  args: { latestLedger: v.number(), closeTime: v.number() },
  handler: async (ctx, args): Promise<boolean> => {
    if (await anyOpen(ctx)) return false
    const chain = readChainEnv()
    const now = Date.now()
    await patchState(
      ctx,
      chain,
      {
        cursor: undefined,
        startLedger: args.latestLedger,
        coveredSince: now,
        coveredThrough: args.closeTime,
      },
      now
    )
    return true
  },
})

/**
 * The kept position is gone from RPC (or there is none): read from the
 * oldest ledger RPC serves. Tips prepared before that ledger closed (with
 * a margin) are no longer covered from their start.
 */
export const restartAt = internalMutation({
  args: { oldestLedger: v.number(), oldestCloseTime: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const chain = readChainEnv()
    const now = Date.now()
    const state = await stateOf(ctx, chain)
    const since = args.oldestCloseTime * 1000 + SWEEP_CLOCK_MARGIN_MS
    await patchState(
      ctx,
      chain,
      {
        cursor: undefined,
        startLedger: args.oldestLedger,
        coveredSince: Math.max(state?.coveredSince ?? 0, since),
      },
      now
    )
  },
})

/** The submission a `client_ref` belongs to, if it is a wallet tip. */
async function walletTipOf(
  ctx: QueryCtx,
  clientRef: string
): Promise<Id<'chainSubmissions'> | null> {
  for (const table of ['tips', 'highlightTips'] as const) {
    const rows = await ctx.db
      .query(table)
      .withIndex('by_client_ref', (q) => q.eq('clientRef', clientRef))
      .take(5)
    for (const row of rows) {
      if (!row.submissionId) continue
      const submission = await ctx.db.get(row.submissionId)
      if (submission?.payerKind === 'wallet') return submission._id
    }
  }
  return null
}

/**
 * One page read: the `Tipped` events of wallet tips are stored and
 * applied, and the position moves on. `coveredThrough` is set when the
 * page reached the latest ledger.
 */
export const applyPage = internalMutation({
  args: {
    events: v.array(rawEventValidator),
    clientRefs: v.array(v.string()),
    cursor: v.string(),
    coveredThrough: v.union(v.number(), v.null()),
  },
  handler: async (ctx, args): Promise<number> => {
    const chain = readChainEnv()
    const now = Date.now()
    const ours: RawRpcEvent[] = []
    for (const [index, raw] of args.events.entries()) {
      const ref = args.clientRefs[index]
      if (ref && (await walletTipOf(ctx, ref))) ours.push(raw)
    }
    if (ours.length > 0 && chain.coreContractId) {
      await ingestEvents(ctx, {
        events: ours,
        roles: { core: chain.coreContractId },
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        now,
      })
    }
    await patchState(
      ctx,
      chain,
      {
        cursor: args.cursor,
        ...(args.coveredThrough === null
          ? {}
          : { coveredThrough: args.coveredThrough }),
      },
      now
    )
    return ours.length
  },
})

async function hasEvent(
  ctx: QueryCtx,
  submission: Doc<'chainSubmissions'>
): Promise<boolean> {
  for (const clientRef of submission.clientRefs) {
    const event = await ctx.db
      .query('chainEvents')
      .withIndex('by_client_ref', (q) => q.eq('clientRef', clientRef))
      .first()
    if (event) return true
  }
  return false
}

/** Deletes an unsent wallet tip: its tip rows, then the submission. */
async function prune(
  ctx: MutationCtx,
  submission: Doc<'chainSubmissions'>
): Promise<void> {
  for (const { table, row } of await loadTipRows(ctx, submission)) {
    if (table === 'tips') await ctx.db.delete(row._id as Id<'tips'>)
    else await ctx.db.delete(row._id as Id<'highlightTips'>)
  }
  await ctx.db.delete(submission._id)
}

/**
 * One step of the resolve pass over the wallet tips of one status whose
 * `maxTime` the read has passed: linked or expired when the reads cover
 * them, then deleted when they ended unsent.
 */
export const resolveStep = internalMutation({
  args: {
    status: v.union(
      v.literal('PREPARED'),
      v.literal('SUBMITTED'),
      v.literal('FAILED'),
      v.literal('EXPIRED')
    ),
    cursor: v.union(v.string(), v.null()),
    closeTime: v.number(),
    coveredSince: v.number(),
  },
  handler: async (
    ctx,
    args
  ): Promise<{ cursor: string; done: boolean; pruned: number }> => {
    const now = Date.now()
    const chain = readChainEnv()
    const before = args.closeTime - EXPIRY_COVERAGE_MARGIN_SECONDS
    const page = await ctx.db
      .query('chainSubmissions')
      .withIndex('by_payer_status_max_time', (q) =>
        q
          .eq('payerKind', 'wallet')
          .eq('status', args.status as SweptStatus)
          .lte('maxTime', before)
      )
      .paginate({ cursor: args.cursor, numItems: SWEEP_RESOLVE_BATCH })
    let pruned = 0
    for (const row of page.page) {
      // The reads cover only this epoch's Core: a tip bound to another
      // Core or epoch is never resolved or deleted here, paid or not.
      if (
        row.chainEpoch !== chain.chainEpoch ||
        row.contractId !== chain.coreContractId
      ) {
        continue
      }
      const covered = row.createdAt >= args.coveredSince
      if (row.status === 'PREPARED' || row.status === 'SUBMITTED') {
        await resolveWithoutTransaction(ctx, {
          submissionId: row._id,
          now,
          ...(covered ? { scannedThrough: args.closeTime } : {}),
        })
      }
      const after = await ctx.db.get(row._id)
      if (
        after &&
        covered &&
        (after.status === 'EXPIRED' || after.status === 'FAILED') &&
        after.needsReview !== true &&
        !(await hasEvent(ctx, after))
      ) {
        await prune(ctx, after)
        pruned++
      }
    }
    return { cursor: page.continueCursor, done: page.isDone, pruned }
  },
})

/** One step of the prune pass over this module's rate-limit rows. */
export const pruneLimitsStep = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (
    ctx,
    args
  ): Promise<{ cursor: string; done: boolean; deleted: number }> => {
    const now = Date.now()
    const page = await ctx.db
      .query('rateLimits')
      .withIndex('by_key', (q) =>
        q.gte('key', WALLET_LIMIT_PREFIX).lt('key', `${WALLET_LIMIT_PREFIX}￿`)
      )
      .paginate({ cursor: args.cursor, numItems: SWEEP_LIMIT_BATCH })
    let deleted = 0
    for (const row of page.page) {
      // A spent window counts as no row: deleting it changes no limit.
      if (now - row.windowStart >= LIMIT_WINDOW_MS) {
        await ctx.db.delete(row._id)
        deleted++
      }
    }
    return { cursor: page.continueCursor, done: page.isDone, deleted }
  },
})

export const finishRun = internalMutation({
  args: {
    holder: v.string(),
    ok: v.boolean(),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<void> => {
    const chain = readChainEnv()
    const now = Date.now()
    if (args.ok) {
      await patchState(
        ctx,
        chain,
        { failures: 0, retryAt: 0, lastError: undefined },
        now
      )
    } else {
      const failures = ((await stateOf(ctx, chain))?.failures ?? 0) + 1
      const wait =
        SWEEP_BACKOFF_MS[Math.min(failures, SWEEP_BACKOFF_MS.length) - 1]!
      await patchState(
        ctx,
        chain,
        {
          failures,
          retryAt: now + wait,
          lastError: (args.error ?? 'failed').slice(0, 500),
        },
        now
      )
    }
    await releaseLease(ctx, { name: LEASE, holder: args.holder })
  },
})

/** The `client_ref` of a raw `Tipped` event, or null for any other event. */
function tippedRef(raw: RawRpcEvent): string | null {
  try {
    return parseTippedEvent(decodeRpcEvent(raw))?.clientRef ?? null
  } catch {
    return null
  }
}

/** Cron, every half hour, and every minute while `sweepIsDue`. */
export const run = internalAction({
  args: {},
  handler: async (ctx): Promise<SweepResult> => {
    const holder = crypto.randomUUID()
    const begun = await ctx.runMutation(internal.walletTipSweep.beginRun, {
      holder,
    })
    if (!begun.go) return begun.why
    const startedAt = Date.now()
    const inBudget = () => Date.now() - startedAt < SWEEP_RUN_BUDGET_MS
    let result: SweepResult = 'read'
    try {
      const chain = readChainEnv()
      const rpc = createBackendRpcClient()
      const health = await rpc.getHealth()
      if (!begun.open) {
        const moved: boolean = await ctx.runMutation(
          internal.walletTipSweep.skipAhead,
          {
            latestLedger: health.latestLedger,
            closeTime: health.latestLedgerCloseTime,
          }
        )
        if (moved) result = 'idle'
      }
      if (result !== 'idle') {
        let cursor = begun.cursor
        let startLedger = begun.startLedger
        let coveredSince = begun.coveredSince
        const kept = cursor ? ledgerOfCursor(cursor) : startLedger
        if (kept === null || kept < health.oldestLedger) {
          await ctx.runMutation(internal.walletTipSweep.restartAt, {
            oldestLedger: health.oldestLedger,
            oldestCloseTime: health.oldestLedgerCloseTime,
          })
          cursor = null
          startLedger = health.oldestLedger
          coveredSince = Math.max(
            coveredSince ?? 0,
            health.oldestLedgerCloseTime * 1000 + SWEEP_CLOCK_MARGIN_MS
          )
        }
        let closeTime: number | null = null
        for (let n = 0; n < SWEEP_MAX_PAGES && inBudget(); n++) {
          const page = await rpc.getEvents({
            filters: [
              { type: 'contract', contractIds: [chain.coreContractId!] },
            ],
            pagination: cursor
              ? { cursor, limit: SWEEP_EVENTS_PAGE }
              : { limit: SWEEP_EVENTS_PAGE },
            ...(cursor ? {} : { startLedger: startLedger ?? undefined }),
          })
          const reached = page.cursor ? ledgerOfCursor(page.cursor) : null
          const covered =
            page.events.length < SWEEP_EVENTS_PAGE &&
            reached !== null &&
            reached >= page.latestLedger
          const tipped = page.events.flatMap((raw) => {
            const ref = tippedRef(raw)
            return ref ? [{ raw: trimEvent(raw), ref }] : []
          })
          if (!page.cursor) break
          await ctx.runMutation(internal.walletTipSweep.applyPage, {
            events: tipped.map((t) => t.raw),
            clientRefs: tipped.map((t) => t.ref),
            cursor: page.cursor,
            coveredThrough: covered ? page.latestLedgerCloseTime : null,
          })
          if (covered) {
            closeTime = page.latestLedgerCloseTime
            break
          }
          if (page.cursor === cursor) break
          cursor = page.cursor
        }
        if (closeTime !== null && coveredSince !== null) {
          result = 'covered'
          for (const status of SWEPT_STATUSES) {
            let at: string | null = null
            while (inBudget()) {
              const step: { cursor: string; done: boolean } =
                await ctx.runMutation(internal.walletTipSweep.resolveStep, {
                  status,
                  cursor: at,
                  closeTime,
                  coveredSince,
                })
              if (step.done) break
              at = step.cursor
            }
          }
        }
      }
      let at: string | null = null
      while (inBudget()) {
        const step: { cursor: string; done: boolean } = await ctx.runMutation(
          internal.walletTipSweep.pruneLimitsStep,
          { cursor: at }
        )
        if (step.done) break
        at = step.cursor
      }
      await ctx.runMutation(internal.walletTipSweep.finishRun, {
        holder,
        ok: true,
      })
      return result
    } catch (error) {
      const message =
        error instanceof RpcError || error instanceof Error
          ? error.message
          : String(error)
      console.warn(
        'walletTipSweep.run failed; it backs off and resumes',
        message
      )
      await ctx.runMutation(internal.walletTipSweep.finishRun, {
        holder,
        ok: false,
        error: message,
      })
      return 'failed'
    }
  },
})
