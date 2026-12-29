/**
 * The practice money saved first tips may use, and what is kept for them
 * (`convex/savedTips.ts`). Every limit here is on top of the limits that hold
 * for any first gift; none of them is raised.
 *
 * - A day: saved tips use at most half of the day's practice money and half
 *   of its fees, and at least one gift. While tips wait, what they can still
 *   use of that half today is kept for them. Every other grant has the rest,
 *   and the other half as soon as no tip waits.
 * - The queue: at most `QUEUE_DAYS` such days, at most half of the gifts the
 *   practice treasury can pay above its floor, and at most half of the new
 *   accounts the sponsor can pay above its own. Counted again at every save,
 *   so no tip is saved that Quilltip already knows it cannot send. A tip that
 *   waits already is never ended by it.
 *
 * The day's practice money is the smaller of the setting and the Tab's own
 * daily limit, as the last readiness check read it.
 */
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { isWaiting, savedTipsEnabled, type SavedRow } from './chain/savedTip'
import { commitStroops } from './sponsor/policy'
import {
  GRANT_FEE_COMMIT,
  feeBudgetAllows,
  type practiceConfig,
} from './practiceConfig'
import { currentTotal, dayFees, dayRow } from './practiceTotals'

/** Days' worth of the saved tips' share that may wait. */
export const QUEUE_DAYS = 2
/** More rows than any queue holds. */
export const QUEUE_READ = 200

const ZERO = BigInt(0)
const TWO = BigInt(2)
const min = (a: bigint, b: bigint) => (a < b ? a : b)
const max = (a: bigint, b: bigint) => (a > b ? a : b)

type Practice = Pick<Doc<'signerReadiness'>, 'spendable' | 'grantLimits'> | null
type Sponsor = Pick<Doc<'signerReadiness'>, 'spendable'> | null

/** The practice treasury's last check: the Tab's limits and what it can pay. */
function practiceRow(ctx: QueryCtx) {
  return ctx.db
    .query('signerReadiness')
    .withIndex('by_service', (q) => q.eq('service', 'practice'))
    .unique()
}

/** The signed tips that wait, the next one to try first. */
export async function waitingTips(
  ctx: QueryCtx,
  now: number
): Promise<SavedRow[]> {
  return (
    await ctx.db
      .query('savedTips')
      .withIndex('by_status_try', (q) => q.eq('status', 'saved'))
      .take(QUEUE_READ)
  ).filter((row) => isWaiting(row, now))
}

/** Tips fixed and not signed yet: they may join the queue in minutes. */
async function unsignedTips(ctx: QueryCtx, now: number): Promise<number> {
  return (
    await ctx.db
      .query('savedTips')
      .withIndex('by_status_try', (q) =>
        q.eq('status', 'unsigned').gt('nextTryAt', now)
      )
      .take(QUEUE_READ)
  ).length
}

/** The most of the day's practice money saved tips use: at least one gift. */
function moneyShare(daily: bigint, gift: bigint, practice: Practice): bigint {
  const cap = practice?.grantLimits?.dailyCap
  const day = cap === undefined ? daily : min(daily, BigInt(cap))
  return max(day / TWO, gift)
}

/** The same of the day's fees: at least one gift's. */
const feeShare = (budget: bigint) => max(budget / TWO, GRANT_FEE_COMMIT)

/** Whether one more gift for a saved tip fits the saved tips' share today. */
export async function savedShareAllows(
  ctx: QueryCtx,
  o: { daily: bigint; feeBudget: bigint; gift: bigint; day: string }
): Promise<boolean> {
  const row = await dayRow(ctx, o.day)
  return (
    BigInt(row?.savedStroops ?? '0') + o.gift <=
      moneyShare(o.daily, o.gift, await practiceRow(ctx)) &&
    BigInt(row?.savedFeeStroops ?? '0') + GRANT_FEE_COMMIT <=
      feeShare(o.feeBudget)
  )
}

/** Waiting tips with no gift yet: one reserved is counted as given already. */
async function waitingForGift(ctx: QueryCtx, now: number): Promise<bigint> {
  if (!savedTipsEnabled()) return ZERO
  return BigInt((await waitingTips(ctx, now)).filter((r) => !r.grantId).length)
}

/** The day's practice money every other grant leaves for the waiting tips. */
export async function moneyKeptForSaved(
  ctx: QueryCtx,
  o: { daily: bigint; gift: bigint; day: string; now: number }
): Promise<bigint> {
  const waiting = await waitingForGift(ctx, o.now)
  if (waiting === ZERO) return ZERO
  const used = BigInt((await dayRow(ctx, o.day))?.savedStroops ?? '0')
  const share = moneyShare(o.daily, o.gift, await practiceRow(ctx))
  return max(ZERO, min(share - used, waiting * o.gift))
}

/** The day's fees every other grant leaves for the waiting tips. */
export async function feesKeptForSaved(
  ctx: QueryCtx,
  o: { feeBudget: bigint; day: string; now: number }
): Promise<bigint> {
  const waiting = await waitingForGift(ctx, o.now)
  if (waiting === ZERO) return ZERO
  const used = BigInt((await dayRow(ctx, o.day))?.savedFeeStroops ?? '0')
  return max(
    ZERO,
    min(feeShare(o.feeBudget) - used, waiting * GRANT_FEE_COMMIT)
  )
}

type PracticeSettings = Pick<
  ReturnType<typeof practiceConfig>,
  | 'dailyBudgetStroops'
  | 'dailyFeeBudgetStroops'
  | 'totalBudgetStroops'
  | 'readerDailyStroops'
>

/** Whether one reader may have a gift of this size: the settings, the Tab. */
function giftFits(
  cfg: PracticeSettings,
  gift: bigint,
  practice: Practice
): boolean {
  const caps = practice?.grantLimits
  return (
    caps !== undefined &&
    [
      cfg.readerDailyStroops,
      cfg.dailyBudgetStroops,
      BigInt(caps.dailyCap),
      BigInt(caps.readerCap),
      BigInt(caps.keyCap),
    ].every((limit) => gift <= limit)
  )
}

/**
 * Whether a first gift for a saved tip can be reserved now, by every limit
 * that would refuse it. Asked before a run starts: an account made for a tip
 * whose gift cannot follow would be paid for nothing.
 */
export async function savedGiftHasRoom(
  ctx: QueryCtx,
  o: { cfg: PracticeSettings; gift: bigint; day: string }
): Promise<boolean> {
  const { cfg, gift, day } = o
  const practice = await practiceRow(ctx)
  if (!giftFits(cfg, gift, practice)) return false
  const given = BigInt((await dayRow(ctx, day))?.givenStroops ?? '0')
  const daily = min(
    cfg.dailyBudgetStroops,
    BigInt(practice!.grantLimits!.dailyCap)
  )
  return (
    given + gift <= daily &&
    (await currentTotal(ctx)) + gift <= cfg.totalBudgetStroops &&
    feeBudgetAllows({
      first: true,
      ...(await dayFees(ctx, day)),
      fee: GRANT_FEE_COMMIT,
      budget: cfg.dailyFeeBudgetStroops,
    }) &&
    (await savedShareAllows(ctx, {
      daily: cfg.dailyBudgetStroops,
      feeBudget: cfg.dailyFeeBudgetStroops,
      gift,
      day,
    }))
  )
}

/** How many tips may wait at once, by the settings and the last checks. */
export function queueLimit(
  cfg: PracticeSettings,
  gift: bigint,
  practice: Practice,
  sponsor: Sponsor
): number {
  // What one of the two can pay was not read: nothing may wait for it.
  if (
    practice?.spendable === undefined ||
    sponsor?.spendable === undefined ||
    gift <= ZERO
  )
    return 0
  const perDay = min(
    moneyShare(cfg.dailyBudgetStroops, gift, practice) / gift,
    feeShare(cfg.dailyFeeBudgetStroops) / GRANT_FEE_COMMIT
  )
  const gifts = BigInt(practice.spendable) / TWO / (gift + GRANT_FEE_COMMIT)
  // Each saved tip is a newcomer's, whose account is still to be made.
  const accounts = BigInt(sponsor.spendable) / TWO / commitStroops('deploy')
  const payable = min(gifts, accounts)
  return Number(max(ZERO, min(BigInt(QUEUE_DAYS) * perDay, payable)))
}

/**
 * Whether one more tip may be saved, and how many one connection may save a
 * day (a quarter of the queue, and at least one).
 */
export async function saveRoom(
  ctx: QueryCtx,
  o: {
    cfg: PracticeSettings
    gift: bigint
    practice: Practice
    sponsor: Sponsor
    now: number
  }
): Promise<{ ok: boolean; perConnection: number }> {
  const { cfg, gift } = o
  const limit = queueLimit(cfg, gift, o.practice, o.sponsor)
  const perConnection = Math.max(1, Math.floor(limit / 4))
  const no = { ok: false, perConnection }
  if (limit === 0 || !giftFits(cfg, gift, o.practice)) return no
  const queued =
    (await waitingTips(ctx, o.now)).length + (await unsignedTips(ctx, o.now))
  if (queued >= limit) return no
  const total = (await currentTotal(ctx)) + gift * BigInt(queued + 1)
  return { ok: total <= cfg.totalBudgetStroops, perConnection }
}
