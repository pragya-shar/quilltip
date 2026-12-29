/**
 * When the network's fee keeps a first gift from being sent, and when that is
 * over (saved first tips, `convex/savedTips.ts`). One answer for everyone,
 * kept on the two readiness rows, so the offer does not change back and forth
 * while the fee moves around its cap:
 * - it begins at the first check that finds the fee for a new account or a
 *   first gift over its cap, or when a real one is refused for it;
 * - it ends after `CALM_CHECKS` checks in a row with that fee at or under
 *   `FEE_CALM_PCT` percent of the cap.
 * Between the two the waiting tips are sent already: a fee under its cap is
 * paid, wherever it stands.
 */
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { savedTipsEnabled } from './chain/savedTip'

/** A fee at or under this part of its cap is calm, in percent. */
export const FEE_CALM_PCT = 80
/** Calm checks in a row that end the wait. */
export const CALM_CHECKS = 2
/** Two checks closer than this count as one. */
export const CHECK_APART_MS = 5 * 60_000

/**
 * The most a calm fee is for this cap, or undefined with saved tips off: the
 * checks then say only whether the fee fits, as without them.
 */
export function calmFee(cap: bigint): bigint | undefined {
  return savedTipsEnabled()
    ? (cap * BigInt(FEE_CALM_PCT)) / BigInt(100)
    : undefined
}

const OVER = ['deploy_fee_over_cap', 'grant_fee_over_cap']
const NEAR = ['deploy_fee_near_cap', 'grant_fee_near_cap']
const UNKNOWN = ['deploy_not_simulated', 'grant_not_simulated']

type Row = Doc<'signerReadiness'>
type FeeWait = Pick<Row, 'feeCalm' | 'feeHighUntil'>

const has = (warnings: string[], codes: string[]) =>
  warnings.some((w) => codes.includes(w))

/** A service's fee state after a check that found `check`. */
export function nextFeeWait(
  row: (FeeWait & Pick<Row, 'checkedAt'>) | null,
  check: { ready: boolean; warnings: string[] },
  now: number
): FeeWait {
  const before: FeeWait = {
    feeCalm: row?.feeCalm,
    feeHighUntil: row?.feeHighUntil,
  }
  if (has(check.warnings, OVER)) return { ...before, feeCalm: 0 }
  if (before.feeCalm === undefined) return before
  // A check that failed, or got no answer from the network, read no fee.
  if (!check.ready || has(check.warnings, UNKNOWN)) return before
  if (has(check.warnings, NEAR)) return { ...before, feeCalm: 0 }
  if (now - row!.checkedAt < CHECK_APART_MS) return before
  return before.feeCalm + 1 >= CALM_CHECKS
    ? { feeCalm: undefined, feeHighUntil: now }
    : { ...before, feeCalm: before.feeCalm + 1 }
}

function readinessRow(ctx: QueryCtx, service: 'sponsor' | 'practice') {
  return ctx.db
    .query('signerReadiness')
    .withIndex('by_service', (q) => q.eq('service', service))
    .unique()
}

/** A real deploy (`sponsor`) or gift (`practice`) was refused for its fee. */
export async function noteFeeRefused(
  ctx: MutationCtx,
  service: 'sponsor' | 'practice'
): Promise<void> {
  if (!savedTipsEnabled()) return
  const row = await readinessRow(ctx, service)
  if (row && row.feeCalm !== 0) await ctx.db.patch(row._id, { feeCalm: 0 })
}

/**
 * How a first tip goes now: `now`, `later` (the fee is too high, or was a
 * moment ago) or `none` (anything else is wrong). `highUntil` is when it was
 * last `later`, while it is `now`.
 */
export async function firstTipWay(ctx: QueryCtx): Promise<{
  way: 'now' | 'later' | 'none'
  highUntil: number
  practice: Row | null
  sponsor: Row | null
}> {
  const sponsor = await readinessRow(ctx, 'sponsor')
  const practice = await readinessRow(ctx, 'practice')
  let way: 'now' | 'later' = 'now'
  let highUntil = 0
  for (const row of [sponsor, practice]) {
    if (!row?.ready || has(row.warnings, UNKNOWN))
      return { way: 'none', highUntil: 0, practice, sponsor }
    if (row.feeCalm !== undefined || has(row.warnings, OVER)) way = 'later'
    highUntil = Math.max(highUntil, row.feeHighUntil ?? 0)
  }
  return { way, highUntil, practice, sponsor }
}
