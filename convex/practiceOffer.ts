/**
 * What the first-tip sheet offers before any account exists: signed out,
 * global, nothing per user. It carries no secret and no figure about the
 * treasury.
 *
 * `grant`, with the gift in cents, only when a first grant would pass the
 * same checks `practice.grantFirst` makes before it signs, as far as they
 * do not depend on the reader:
 * - the settings: practice money on and its settings hold (testnet only),
 *   the sponsor that creates the passkey account on, passkey registration
 *   open, the Tab's settlement on, and the Tab not read as the code from
 *   before grants;
 * - both readiness rows ready, the sponsor's and the practice treasury's
 *   (what `sponsorStore.passkeyTipAvailable` requires), a new account's
 *   deploy and a first grant within their fee caps at the last check, and
 *   the gift not below the Tab's minimum deposit;
 * - no open practice alert;
 * - a current price, and room for one gift in today's budget, the total
 *   budget and one reader's caps, and for one first grant's fee in today's
 *   fee budget (`feeBudgetAllows`, as `practiceStore.reserve` checks it).
 * - signed in: the reader has not had a first grant yet (one that did not
 *   fail), since a first grant comes once per account.
 * Anything else is `none`, with `giftCents` null. The answers it can still
 * get wrong are listed in docs/operations/practice-money.md.
 *
 * Of the Tab's readiness it reads `settlement_off` only, from the setting
 * on every call; the Tab's other causes (its cached state, the settler,
 * the acceptor) are checked by the tip itself, not here.
 */
import { getAuthUserId } from '@convex-dev/auth/server'
import { v } from 'convex/values'
import { query, type QueryCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { settlementOff } from './lib/chain/tabReadiness'
import { tokensFor } from './lib/practiceTokens'
import {
  GRANT_FEE_COMMIT,
  feeBudgetAllows,
  practiceConfig,
  type EnvLike,
} from './lib/practiceConfig'
import { currentTotal, dayFees, dayRow } from './lib/practiceTotals'
import { isRegistrationOpen } from './passkeys'
import { openAlerts, utcDay } from './practiceStore'
import { signerReadinessRows } from './sponsorStore'
import { cachedXlmPrice } from './xlmPrice'

export type PracticeOffer =
  | { mode: 'grant'; giftCents: number }
  | { mode: 'none'; giftCents: null }

const NONE: PracticeOffer = { mode: 'none', giftCents: null }

/** The settings alone: `grant` only when every switch is on and they hold. */
export function practiceOffer(env: EnvLike): PracticeOffer {
  let giftCents: number
  try {
    giftCents = practiceConfig(env).giftCents
  } catch {
    return NONE
  }
  if (env.SPONSOR_ENABLED?.trim() !== 'true') return NONE
  if (!isRegistrationOpen(env)) return NONE
  if (settlementOff(env)) return NONE
  if ((env.TAB_PRE_GRANT_WASM?.trim() ?? '') !== '') return NONE
  return { mode: 'grant', giftCents }
}

/** The stored state: readiness, alerts, the price and the budgets, fees too. */
async function stateAllows(
  ctx: QueryCtx,
  env: EnvLike,
  giftCents: number,
  now: number
): Promise<boolean> {
  const rows = await signerReadinessRows(ctx)
  if (!rows) return false
  if (rows.practice.warnings.includes('gift_below_min_deposit')) return false
  const alerts = await openAlerts(ctx, now)
  if (alerts.unexplained.length > 0 || alerts.unindexed.length > 0) {
    return false
  }
  const price = await cachedXlmPrice(ctx)
  if (!price) return false
  const cfg = practiceConfig(env)
  // The first grant's tokens: the gift plus the margin.
  const gift = tokensFor(giftCents, price.priceUsd, cfg.marginPct)
  // A newcomer has had nothing yet, so one reader's caps refuse only a gift
  // above the daily cap; the settings hold the daily cap at most the total.
  if (gift > cfg.readerDailyStroops) return false
  const dayKey = utcDay(now)
  const day = await dayRow(ctx, dayKey)
  const today = day ? BigInt(day.givenStroops) : BigInt(0)
  if (today + gift > cfg.dailyBudgetStroops) return false
  if ((await currentTotal(ctx)) + gift > cfg.totalBudgetStroops) return false
  // The first grant signs, so it commits its fee: a spent fee budget would
  // refuse it with `PRACTICE_BUSY` after the account was made.
  return feeBudgetAllows({
    first: true,
    ...(await dayFees(ctx, dayKey)),
    fee: GRANT_FEE_COMMIT,
    budget: cfg.dailyFeeBudgetStroops,
  })
}

/** True when the signed-in reader already has a first grant that did not fail. */
async function started(ctx: QueryCtx, userId: Id<'users'>): Promise<boolean> {
  const first = await ctx.db
    .query('practiceGrants')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .filter((q) =>
      q.and(
        q.eq(q.field('kind'), 'session'),
        q.neq(q.field('status'), 'failed')
      )
    )
    .first()
  return first !== null
}

export const offer = query({
  args: {},
  returns: v.union(
    v.object({ mode: v.literal('grant'), giftCents: v.number() }),
    v.object({ mode: v.literal('none'), giftCents: v.null() })
  ),
  handler: async (ctx): Promise<PracticeOffer> => {
    const env = process.env
    const settings = practiceOffer(env)
    if (settings.mode === 'none') return NONE
    const userId = await getAuthUserId(ctx)
    if (userId && (await started(ctx, userId))) return NONE
    return (await stateAllows(ctx, env, settings.giftCents, Date.now()))
      ? settings
      : NONE
  },
})
