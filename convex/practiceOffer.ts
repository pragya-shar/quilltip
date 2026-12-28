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
 * With saved first tips on (`savedTips.ts`), and only while the fee for a new
 * account or a first gift is too high, it is `save` when a first tip can be
 * saved for later (`lib/savedOffer.ts`). A reader whose tip is saved is
 * offered nothing until it is sent or ended, and every grant offered leaves
 * the day's share kept for the tips that wait (`lib/savedShare.ts`).
 *
 * Of the Tab's readiness it reads `settlement_off` only, from the setting
 * on every call; the Tab's other causes (its cached state, the settler,
 * the acceptor) are checked by the tip itself, not here.
 */
import { StrKey } from '@stellar/stellar-sdk'
import { getAuthUserId } from './lib/liveSession'
import { v } from 'convex/values'
import { query, type QueryCtx } from './_generated/server'
import type { Doc, Id } from './_generated/dataModel'
import { HELD_TIP_CENTS } from './lib/chain/firstTipHold'
import { liveSavedTip } from './lib/chain/savedReader'
import { SAVED_DAYS, savedTipsEnabled } from './lib/chain/savedTip'
import { settlementOff } from './lib/chain/tabReadiness'
import { firstTipWay } from './lib/feeWait'
import { originalCredential, passkeyAccountFrom } from './lib/passkey/accountOf'
import { passkeyConsent } from './lib/passkey/sessionCredential'
import { tokensFor } from './lib/practiceTokens'
import {
  GRANT_FEE_COMMIT,
  feeBudgetAllows,
  practiceConfig,
  type EnvLike,
} from './lib/practiceConfig'
import { currentTotal, dayFees, dayRow } from './lib/practiceTotals'
import { savedOffer } from './lib/savedOffer'
import { sponsorEnabled } from './lib/sponsor/policy'
import { feesKeptForSaved, moneyKeptForSaved } from './lib/savedShare'
import { retryToCome } from './passkeyAccountStore'
import { isRegistrationOpen } from './passkeys'
import { openAlerts, utcDay } from './practiceStore'
import { signerReadinessRows } from './sponsorStore'
import { cachedXlmPrice } from './xlmPrice'

export type PracticeOffer =
  | { mode: 'grant'; giftCents: number }
  | {
      mode: 'save'
      giftCents: number
      /** The most a saved tip can be, and the days it waits at most. */
      maxCents: number
      days: number
    }
  | { mode: 'none'; giftCents: null }

/** What the settings alone can say: never that a tip is saved for later. */
type SettingsOffer = Exclude<PracticeOffer, { mode: 'save' }>

const NONE: SettingsOffer = { mode: 'none', giftCents: null }

/** The settings alone: `grant` only when every switch is on and they hold. */
export function practiceOffer(env: EnvLike): SettingsOffer {
  let giftCents: number
  try {
    giftCents = practiceConfig(env).giftCents
  } catch {
    return NONE
  }
  if (!sponsorEnabled(env)) return NONE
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
  const kept = await moneyKeptForSaved(ctx, {
    daily: cfg.dailyBudgetStroops,
    gift,
    day: dayKey,
    now,
  })
  if (today + gift + kept > cfg.dailyBudgetStroops) return false
  if ((await currentTotal(ctx)) + gift > cfg.totalBudgetStroops) return false
  // The first grant signs, so it commits its fee: a spent fee budget would
  // refuse it with `PRACTICE_BUSY` after the account was made.
  const feesKept = await feesKeptForSaved(ctx, {
    feeBudget: cfg.dailyFeeBudgetStroops,
    day: dayKey,
    now,
  })
  return feeBudgetAllows({
    first: true,
    ...(await dayFees(ctx, dayKey)),
    fee: GRANT_FEE_COMMIT + feesKept,
    budget: cfg.dailyFeeBudgetStroops,
  })
}

/** True when the signed-in reader already has a first grant that did not fail. */
export async function started(
  ctx: QueryCtx,
  userId: Id<'users'>
): Promise<boolean> {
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

/** The offer as `userId` meets it, or a signed-out reader (null). */
export async function offerFor(
  ctx: QueryCtx,
  userId: Id<'users'> | null,
  now: number
): Promise<PracticeOffer> {
  const env = process.env
  const settings = practiceOffer(env)
  if (settings.mode === 'none') return NONE
  if (userId && (await started(ctx, userId))) return NONE
  if (savedTipsEnabled(env)) {
    if (userId && (await liveSavedTip(ctx, userId, now))) return NONE
    const save = await savedOffer(ctx, { now })
    if (save)
      return {
        mode: 'save',
        giftCents: save.giftCents,
        maxCents: HELD_TIP_CENTS,
        days: SAVED_DAYS,
      }
    if ((await firstTipWay(ctx)).way !== 'now') return NONE
  }
  return (await stateAllows(ctx, env, settings.giftCents, now))
    ? settings
    : NONE
}

/** The address of a passkey account that did not open, once its deploy is not
 * tried any more. Null for one that is still tried (`retryToCome`): it may
 * open. */
async function notOpened(
  ctx: QueryCtx,
  o: {
    original: Doc<'passkeyCredentials'> | null
    passphrase: string
    now: number
  }
): Promise<string | null> {
  const account = passkeyAccountFrom(o.original, o.passphrase)
  if (account?.stage !== 'failed') return null
  return (await retryToCome(ctx, account, o.now)) ? null : account.contractId
}

/**
 * The passkey of a reader who never had their first gift, when one would be
 * given now, or a tip be saved for one: their first tip may start again, and
 * its start signs in with this passkey only. Their account is open, or it did
 * not open and no try is to come. A tip that is only saved opens nothing now:
 * for it the account may still be tried. Else null. For a caller that knows
 * the account has had no balance and that no gift of theirs was sent or waits
 * (`balance.session`). Nothing is reserved or opened by it: each start counts
 * against the limits as any other does.
 */
export async function firstTipAgain(
  ctx: QueryCtx,
  o: {
    userId: Id<'users'>
    /** Their verified address: a wallet's never gets a first gift. Null: none
     * yet, as for an account that did not open. */
    address: string | null
    /** Their passkey's row (`originalCredential`), read with no address. */
    original: Doc<'passkeyCredentials'> | null
    passphrase: string
    now: number
  }
): Promise<string | null> {
  let reader = o.address ?? (await notOpened(ctx, o))
  let offered: PracticeOffer | null = null
  // Only while the fee is high can a tip be saved: that is asked first, so an
  // account that is opened at an ordinary price costs two rows, not an offer.
  if (
    !reader &&
    o.original &&
    savedTipsEnabled(process.env) &&
    (await firstTipWay(ctx)).way === 'later'
  ) {
    offered = await offerFor(ctx, o.userId, o.now)
    if (offered.mode === 'save')
      reader = passkeyAccountFrom(o.original, o.passphrase)?.contractId ?? null
  }
  if (!reader || !StrKey.isValidContract(reader)) return null
  // Whether the account may have it at all: its start asks for the passkey
  // when this session is too old.
  const consent = await passkeyConsent(ctx, { ...o, reader, sessionId: null })
  if (consent === 'PRACTICE_NOT_PASSKEY') return null
  offered ??= await offerFor(ctx, o.userId, o.now)
  if (offered.mode === 'none') return null
  const row = o.original ?? (await originalCredential(ctx, o.userId))
  return row?.credentialId ?? null
}

export const offer = query({
  args: {},
  returns: v.union(
    v.object({ mode: v.literal('grant'), giftCents: v.number() }),
    v.object({
      mode: v.literal('save'),
      giftCents: v.number(),
      maxCents: v.number(),
      days: v.number(),
    }),
    v.object({ mode: v.literal('none'), giftCents: v.null() })
  ),
  handler: async (ctx): Promise<PracticeOffer> =>
    offerFor(ctx, await getAuthUserId(ctx), Date.now()),
})
