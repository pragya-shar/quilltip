/**
 * The practice money settings (`convex/practice.ts`), in the default
 * runtime, so the signed-out offer (`convex/practiceOffer.ts`) reads the
 * same rules as the grants.
 */
import { BASE_FEE, StrKey } from '@stellar/stellar-sdk'
import { assertBackendTestnet } from './networkGuard'
import { refuse } from './sponsor/policy'
import { MAX_KEY_DAYS } from './practiceKeyDays'

export type EnvLike = Record<string, string | undefined>

/**
 * Resource fee cap per grant, checked against the simulation's
 * `minResourceFee`. Measured on testnet on 30 November 2026 with the Tab of
 * the current contract set, on eight sent `grant_session` calls and 26
 * simulations, as the envelope's resource fee: 3,503,586 for the first grant
 * after the Tab's deploy and up to 3,505,274 simulated, then 2,697,269 to
 * 2,698,571 for each later one (the fees charged were 3,044,728 and 2,343,583
 * to 2,344,714). A `grant_gift` that only registers a new key simulated at
 * 643,291 for each of eight readers (not sent). Rent is 86 to 99% of the
 * fee charged: a grant writes five new persistent entries for the
 * reader, each kept for 120 days (`TTL_EXTEND_TO`), and a call that finds
 * the Tab's instance under 30 days left also extends the instance and its
 * code. The cap is the highest measured figure plus about 40%, for the rent
 * rate, which changes with the network's state size. At this cap a grant
 * costs the treasury at most 0.50001 XLM (cap plus the inclusion fee), and
 * that much is committed against the day's fee budget until the grant is
 * closed (`practiceStore.reserve`).
 */
export const GRANT_FEE_CAP = BigInt(5_000_000)

/** What one grant that signs commits against the day's fee budget. */
export const GRANT_FEE_COMMIT = GRANT_FEE_CAP + BigInt(BASE_FEE)

/**
 * Whether a grant fee commitment fits the day's fee budget, for everyone.
 * A first grant may use the whole budget. Later grants (a daily gift, a new
 * or renewed key) may together commit at most half of it, so they never
 * leave the day's first grants less than half: an account renewing keys,
 * or a few opened accounts, cannot use the newcomers' share. The signed-out
 * offer (`practiceOffer.ts`) and `practiceStore.reserve` both check it.
 */
export function feeBudgetAllows(o: {
  /** True for a first grant (`kind: 'session'`). */
  first: boolean
  /** Fees committed today by every grant. */
  committed: bigint
  /** Fees committed today by later grants (`gift` and `key`). */
  laterCommitted: bigint
  /** This grant's commitment. */
  fee: bigint
  budget: bigint
}): boolean {
  if (o.committed + o.fee > o.budget) return false
  return o.first || o.laterCommitted + o.fee <= o.budget / BigInt(2)
}

function intSetting(env: EnvLike, name: string, fallback: number): number {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN
  if (!Number.isSafeInteger(n) || n <= 0)
    refuse('PRACTICE_CONFIG_INVALID', `${name} must be a positive integer.`)
  return n
}

/**
 * The key life in days the server runs with, as `practiceConfig` resolves
 * `PRACTICE_KEY_DAYS` (default and cap `MAX_KEY_DAYS`), but without the
 * grants switch or any other setting, and without throwing: null when the
 * setting is not a whole number from 1 to the cap. A number only.
 */
export function keyDaysInForce(env: EnvLike = process.env): number | null {
  try {
    const n = intSetting(env, 'PRACTICE_KEY_DAYS', MAX_KEY_DAYS)
    return n <= MAX_KEY_DAYS ? n : null
  } catch {
    return null
  }
}

/** The tokens' margin over the cents for a price move: 20% unless set (0 to 100). */
export const DEFAULT_MARGIN_PCT = 20

function marginSetting(env: EnvLike): number {
  const raw = env.PRACTICE_PRICE_MARGIN_PCT?.trim()
  if (!raw) return DEFAULT_MARGIN_PCT
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN
  if (!Number.isSafeInteger(n) || n > 100)
    refuse(
      'PRACTICE_CONFIG_INVALID',
      'PRACTICE_PRICE_MARGIN_PCT must be a whole number from 0 to 100.'
    )
  return n
}

/**
 * The settings, checked in order: testnet only, `PRACTICE_GRANTS_ENABLED`
 * (else `PRACTICE_PAUSED`), then each value (else `PRACTICE_CONFIG_INVALID`).
 */
export function practiceConfig(env: EnvLike = process.env) {
  assertBackendTestnet(env)
  if (env.PRACTICE_GRANTS_ENABLED?.trim() !== 'true') {
    refuse('PRACTICE_PAUSED', 'Practice money is paused for now.')
  }
  const tab = env.TAB_CONTRACT_ID?.trim() ?? ''
  if (!StrKey.isValidContract(tab))
    refuse('PRACTICE_CONFIG_INVALID', 'TAB_CONTRACT_ID is not set.')
  const treasuryPublicKey = env.PRACTICE_TREASURY_PUBLIC_KEY?.trim() ?? ''
  if (!StrKey.isValidEd25519PublicKey(treasuryPublicKey))
    refuse(
      'PRACTICE_CONFIG_INVALID',
      'PRACTICE_TREASURY_PUBLIC_KEY is not an account address.'
    )
  const keyDays = intSetting(env, 'PRACTICE_KEY_DAYS', MAX_KEY_DAYS)
  if (keyDays > MAX_KEY_DAYS)
    refuse(
      'PRACTICE_CONFIG_INVALID',
      `PRACTICE_KEY_DAYS must be at most ${MAX_KEY_DAYS}.`
    )
  const stroops = (name: string, fallback: number) =>
    BigInt(intSetting(env, name, fallback))
  const cfg = {
    tabContractId: tab,
    treasuryPublicKey,
    giftCents: intSetting(env, 'PRACTICE_GIFT_CENTS', 500),
    /** The tokens' margin over the cents, in percent. */
    marginPct: marginSetting(env),
    /** A grant smaller than this sends nothing: the Tab's `min_deposit` (1 XLM). */
    minGrantStroops: stroops('PRACTICE_MIN_GRANT_STROOPS', 10_000_000),
    keyDays,
    /** Practice money given per UTC day, for everyone. Default 500 XLM. */
    dailyBudgetStroops: stroops('PRACTICE_DAILY_BUDGET_STROOPS', 5_000_000_000),
    /** Practice money given in all, ever. Default 2,000 XLM. */
    totalBudgetStroops: stroops(
      'PRACTICE_TOTAL_BUDGET_STROOPS',
      20_000_000_000
    ),
    /**
     * Grant fees per UTC day, for everyone: each grant that signs commits
     * the grant fee cap plus the inclusion fee (0.50001 XLM). Default 10 XLM.
     */
    dailyFeeBudgetStroops: stroops(
      'PRACTICE_DAILY_FEE_BUDGET_STROOPS',
      100_000_000
    ),
    /** One reader's practice money per UTC day. Default 100 XLM. */
    readerDailyStroops: stroops('PRACTICE_READER_DAILY_STROOPS', 1_000_000_000),
    /** One reader's practice money in all, ever. Default 300 XLM. */
    readerTotalStroops: stroops('PRACTICE_READER_TOTAL_STROOPS', 3_000_000_000),
    /** The treasury's floor. Default 10 XLM. */
    minTreasury: stroops('PRACTICE_MIN_TREASURY_STROOPS', 100_000_000),
    /**
     * The treasury's ceiling: above it readiness warns (`above_ceiling`) and
     * the operator sends the excess back, since the balance is what a stolen
     * treasury key can take. Default 500 XLM.
     */
    maxTreasury: stroops('PRACTICE_MAX_TREASURY_STROOPS', 5_000_000_000),
  }
  if (cfg.maxTreasury <= cfg.minTreasury)
    refuse(
      'PRACTICE_CONFIG_INVALID',
      'PRACTICE_MAX_TREASURY_STROOPS must be above PRACTICE_MIN_TREASURY_STROOPS.'
    )
  if (cfg.readerDailyStroops > cfg.readerTotalStroops)
    refuse(
      'PRACTICE_CONFIG_INVALID',
      'PRACTICE_READER_DAILY_STROOPS must be at most PRACTICE_READER_TOTAL_STROOPS.'
    )
  if (cfg.dailyBudgetStroops > cfg.totalBudgetStroops)
    refuse(
      'PRACTICE_CONFIG_INVALID',
      'PRACTICE_DAILY_BUDGET_STROOPS must be at most PRACTICE_TOTAL_BUDGET_STROOPS.'
    )
  return cfg
}
