/**
 * Whether a first tip can be saved now (`convex/savedTips.ts`): what the
 * signed-out offer says (`practiceOffer.offer`) and what the save asks again.
 *
 * Only while the fee for a new account or a first gift is too high
 * (`feeWait.ts`), with everything else as a first gift needs it: practice
 * money on, both services ready, no open alert, a current price, a gift the
 * Tab takes and that covers the tip, and room in the queue.
 */
import type { QueryCtx } from '../_generated/server'
import { HELD_TIP_CENTS } from './chain/firstTipHold'
import { centsToStroops } from './chain/tabLedger'
import { savedTipsEnabled } from './chain/savedTip'
import { firstTipWay } from './feeWait'
import { practiceConfig } from './practiceConfig'
import { tokensFor } from './practiceTokens'
import { saveRoom } from './savedShare'
import { openAlerts } from '../practiceStore'
import { cachedXlmPrice } from '../xlmPrice'

/** A press made while the fee was too high may still be saved this long. */
export const WAY_GRACE_MS = 10 * 60_000

export async function savedOffer(
  ctx: QueryCtx,
  o: {
    now: number
    /** The save itself: the way is fixed at the press, not at the call. */
    pressed?: boolean
  }
): Promise<{
  giftCents: number
  price: NonNullable<Awaited<ReturnType<typeof cachedXlmPrice>>>
  perConnection: number
} | null> {
  if (!savedTipsEnabled()) return null
  let cfg: ReturnType<typeof practiceConfig>
  try {
    cfg = practiceConfig()
  } catch {
    return null
  }
  if (cfg.giftCents < HELD_TIP_CENTS) return null
  const { way, highUntil, practice, sponsor } = await firstTipWay(ctx)
  if (
    way !== 'later' &&
    !(way === 'now' && o.pressed && o.now - highUntil <= WAY_GRACE_MS)
  )
    return null
  if (practice!.warnings.includes('gift_below_min_deposit')) return null
  const alerts = await openAlerts(ctx, o.now)
  if (alerts.unexplained.length > 0 || alerts.unindexed.length > 0) return null
  const price = await cachedXlmPrice(ctx)
  if (!price) return null
  const gift = tokensFor(cfg.giftCents, price.priceUsd, cfg.marginPct)
  if (gift < centsToStroops(HELD_TIP_CENTS, price.priceUsd)) return null
  const room = await saveRoom(ctx, {
    cfg,
    gift,
    practice,
    sponsor,
    now: o.now,
  })
  return room.ok
    ? { giftCents: cfg.giftCents, price, perConnection: room.perConnection }
    : null
}
