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
 *   (what `sponsorStore.passkeyTipAvailable` requires), and the gift not
 *   below the Tab's minimum deposit;
 * - no open practice alert;
 * - a current price, and room for one gift in today's budget, the total
 *   budget and one reader's caps.
 * Anything else is `none`, with `giftCents` null.
 *
 * Of the Tab's readiness it reads `settlement_off` only, from the setting
 * on every call; the Tab's other causes (its cached state, the settler,
 * the acceptor) are checked by the tip itself, not here.
 */
import { v } from 'convex/values'
import { query, type QueryCtx } from './_generated/server'
import { settlementOff } from './lib/chain/tabReadiness'
import { tokensFor } from './lib/practiceTokens'
import { practiceConfig, type EnvLike } from './lib/practiceConfig'
import { currentTotal, dayRow } from './lib/practiceTotals'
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

/** The stored state: readiness, alerts, the price and the budgets. */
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
  if (gift > cfg.readerDailyStroops || gift > cfg.readerTotalStroops) {
    return false
  }
  const day = await dayRow(ctx, utcDay(now))
  const today = day ? BigInt(day.givenStroops) : BigInt(0)
  if (today + gift > cfg.dailyBudgetStroops) return false
  if ((await currentTotal(ctx)) + gift > cfg.totalBudgetStroops) return false
  return true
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
    return (await stateAllows(ctx, env, settings.giftCents, Date.now()))
      ? settings
      : NONE
  },
})
