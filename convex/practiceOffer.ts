/**
 * What the first-tip sheet offers before any account exists: signed out,
 * from the settings alone. It carries no secret and no figure about the
 * treasury.
 *
 * - `grant`: practice money is on (`practiceConfig` holds, so testnet only),
 *   the sponsor that creates the passkey account is on, the Tab's settlement
 *   is on, and the server does not read the Tab as the code from before
 *   grants. `giftCents` is the gift.
 * - `none`: any of those is off; `giftCents` is null.
 *
 * A `grant` answer is an offer, not a promise: `practice.grantFirst` still
 * checks the price, the limits, the treasury's readiness and the caller's
 * session.
 */
import { v } from 'convex/values'
import { query } from './_generated/server'
import { settlementOff } from './lib/chain/tabReadiness'
import { practiceConfig, type EnvLike } from './lib/practiceConfig'

export type PracticeOffer =
  | { mode: 'grant'; giftCents: number }
  | { mode: 'none'; giftCents: null }

export function practiceOffer(env: EnvLike): PracticeOffer {
  const none = { mode: 'none', giftCents: null } as const
  let giftCents: number
  try {
    giftCents = practiceConfig(env).giftCents
  } catch {
    return none
  }
  if (env.SPONSOR_ENABLED?.trim() !== 'true') return none
  if (settlementOff(env)) return none
  if ((env.TAB_PRE_GRANT_WASM?.trim() ?? '') !== '') return none
  return { mode: 'grant', giftCents }
}

export const offer = query({
  args: {},
  returns: v.union(
    v.object({ mode: v.literal('grant'), giftCents: v.number() }),
    v.object({ mode: v.literal('none'), giftCents: v.null() })
  ),
  handler: async (): Promise<PracticeOffer> => practiceOffer(process.env),
})
