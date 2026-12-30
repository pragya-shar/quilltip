/**
 * Settlement soon after acceptance. An acceptance schedules one settler run,
 * so a tip reaches the chain within about a minute: `QUIET_SETTLE_AFTER_MS`
 * later when no tip came in the last `QUIET_MS`, else `DEFAULT_SETTLE_AFTER_MS`
 * later, so that tips close together share a transaction. A deployment needs
 * no setting for this.
 *
 * - One scheduled run per window: the `settle-request` lease is held for
 *   the delay, and acceptances inside it schedule nothing more. The run
 *   settles every pair that is ready when it starts (`requested`), whatever
 *   its age, so a tip accepted inside the window is not left behind. The
 *   first acceptance starts the window and later ones never extend it, so
 *   the delay is also the longest a tip waits for its run.
 * - A run that paid at least one pair and left pairs due starts the next
 *   run at once (`requestDrain`), up to `MAX_DRAIN_RUNS` more: a chain is
 *   at most 21 runs and 672 vouchers.
 * - The fallback run settles what a lost run left, by the due rules
 *   (`settler.ts`). While anything waits (`settlementWaits`) one starts every
 *   `SETTLE_CRON_MINUTES`. Every `SETTLE_IDLE_MINUTES` a small run looks after
 *   the rest (`tabSettler.settleFallback`).
 * - `TAB_SETTLE_AFTER_ACCEPT_MS` sets one delay for every run (1 s to
 *   10 min), also after a quiet time. The value `off` holds settlement: no
 *   run follows an acceptance, and the cron settles only closing tabs and
 *   keys near the end of their window (`HOLD_DUE_RULE`). Any other value that
 *   is not a delay in range is ignored, so a typo never slows settlement.
 * - Nothing here touches the network or a secret; the scheduled action runs
 *   the settler's own guards (`settlerConfig`).
 */
import { internal } from '../../_generated/api'
import type { MutationCtx } from '../../_generated/server'
import { readChainEnv } from './env'
import { acquireLease } from './lease'
import type { CycleResult } from './settler'

type EnvLike = Record<string, string | undefined>

export const SETTLE_REQUEST_LEASE = 'settle-request'
/** The delay between the first acceptance of a window and its settler run. */
export const DEFAULT_SETTLE_AFTER_MS = 15_000
/** The same delay for the first tip after a quiet time: nothing to wait for. */
export const QUIET_SETTLE_AFTER_MS = 1_000
/** The time without a tip that counts as quiet. */
export const QUIET_MS = 60_000
/** Shortest and longest delay a deployment may configure. */
export const MIN_SETTLE_AFTER_MS = 1_000
export const MAX_SETTLE_AFTER_MS = 10 * 60 * 1000
/** The value of `TAB_SETTLE_AFTER_ACCEPT_MS` that holds settlement. */
export const SETTLE_HOLD = 'off'
/** Minutes between fallback runs while anything waits for the settler. */
export const SETTLE_CRON_MINUTES = 1
/**
 * Minutes between the runs of `tabSettler.settleFallback`, which closes parked
 * pairs whose window ended, reads the settler's balance and records that the
 * settler still runs.
 */
export const SETTLE_IDLE_MINUTES = 10
/** Follow-up runs when a requested run finds a settlement still open. */
export const MAX_SETTLE_FOLLOW_UPS = 5
/**
 * Runs a first run may be followed by, each started because pairs were left
 * due: with the first run, a chain is at most 21 runs and 672 vouchers.
 */
export const MAX_DRAIN_RUNS = 20

/** The delay a deployment set, null while held, undefined without a valid one. */
function delaySet(env: EnvLike): number | null | undefined {
  const raw = env.TAB_SETTLE_AFTER_ACCEPT_MS?.trim()
  if (raw?.toLowerCase() === SETTLE_HOLD) return null
  if (!raw || !/^[0-9]{1,9}$/.test(raw)) return undefined
  const ms = Number(raw)
  return ms < MIN_SETTLE_AFTER_MS || ms > MAX_SETTLE_AFTER_MS ? undefined : ms
}

/**
 * The longest delay before the run an acceptance schedules, or null while
 * held. After a quiet time the run comes sooner (`requestSettlement`).
 */
export function settleAfterAcceptMs(env: EnvLike = process.env): number | null {
  const set = delaySet(env)
  return set === undefined ? DEFAULT_SETTLE_AFTER_MS : set
}

/**
 * Whether no tip came in the last `QUIET_MS`. Every tip is accepted before the
 * end of its window, and the request lease keeps the end of the last one.
 */
async function isQuiet(ctx: MutationCtx, now: number): Promise<boolean> {
  const last = await ctx.db
    .query('chainLeases')
    .withIndex('by_name', (q) => q.eq('name', SETTLE_REQUEST_LEASE))
    .unique()
  return !last || now - last.expiresAt >= QUIET_MS
}

/**
 * What follows a settler run, if anything.
 *
 * - `drain`: the run confirmed a settlement that paid at least one pair,
 *   and left pairs due, so the next run starts at once. A transaction
 *   confirms even when every voucher in it was skipped; such a run starts
 *   and continues no chain, so every run of a chain but the last paid a
 *   pair. The chain ends at `MAX_DRAIN_RUNS` drains.
 * - `follow-up`: a requested run met another run or an open settlement, so
 *   it asks again after the delay, so the tips that scheduled it do not wait
 *   for the cron. At most `MAX_SETTLE_FOLLOW_UPS` times.
 *
 * `followUp` counts both kinds, so a chain of runs is bounded whatever the
 * order of its results.
 */
export function nextRun(
  result: CycleResult,
  run: { requested: boolean; followUp: number }
): 'drain' | 'follow-up' | null {
  if (
    result.status === 'confirmed' &&
    result.remainingDue > 0 &&
    result.settled > 0
  ) {
    return run.followUp < MAX_DRAIN_RUNS ? 'drain' : null
  }
  if (
    run.requested &&
    (result.status === 'busy' || result.status === 'pending') &&
    run.followUp < MAX_SETTLE_FOLLOW_UPS
  ) {
    return 'follow-up'
  }
  return null
}

/**
 * Schedules one settler run after the delay unless one is already scheduled
 * inside that window. Returns whether it scheduled. A follow-up always waits
 * the full delay: the run it follows met another one or an open settlement.
 */
export async function requestSettlement(
  ctx: MutationCtx,
  now: number,
  options: { env?: EnvLike; followUp?: number } = {}
): Promise<boolean> {
  const env = options.env ?? process.env
  if (env.SETTLEMENT_ENABLED?.trim() !== 'true') return false
  const set = delaySet(env)
  if (set === null) return false
  const delay =
    set ??
    (!options.followUp && (await isQuiet(ctx, now))
      ? QUIET_SETTLE_AFTER_MS
      : DEFAULT_SETTLE_AFTER_MS)
  const chain = readChainEnv(env)
  const scheduled = await acquireLease(ctx, {
    name: SETTLE_REQUEST_LEASE,
    holder: `request-${now}-${Math.random().toString(36).slice(2)}`,
    ttlMs: delay,
    now,
    network: chain.network,
    chainEpoch: chain.chainEpoch,
  })
  if (!scheduled) return false
  await ctx.scheduler.runAfter(delay, internal.tabSettler.settleDue, {
    requested: true,
    followUp: options.followUp ?? 0,
  })
  return true
}

/**
 * Schedules the next settler run with no delay, after a run that left pairs
 * due. It takes no request lease: the settler's own lease keeps runs single
 * flight, and an acceptance in the meantime still schedules its own run.
 * Returns whether it scheduled.
 */
export async function requestDrain(
  ctx: MutationCtx,
  options: { env?: EnvLike; followUp: number }
): Promise<boolean> {
  const env = options.env ?? process.env
  if (env.SETTLEMENT_ENABLED?.trim() !== 'true') return false
  if (settleAfterAcceptMs(env) === null) return false
  if (options.followUp > MAX_DRAIN_RUNS) return false
  await ctx.scheduler.runAfter(0, internal.tabSettler.settleDue, {
    requested: true,
    followUp: options.followUp,
  })
  return true
}
