/**
 * Whether this deployment can accept and settle tab tips now. Tab features
 * (opening, top-ups, tab tips) are offered only while it is true; direct
 * wallet tips do not depend on it.
 *
 * Ready means every one of these holds:
 *
 * - `SETTLEMENT_ENABLED=true`;
 * - the cached chain config (`chainConfig`) describes this epoch and Tab
 *   contract, and has the Tab's acceptor keys, `settler` role holders and
 *   pause state, all read by a refresh at most `TAB_STATE_MAX_AGE_MS` before
 *   the latest one (a failed read keeps the previous values, so after two
 *   failed hourly refreshes in a row they no longer count). Where the
 *   caller gives the time, that state must also have been read at most
 *   `TAB_STATE_MAX_SILENCE_MS` ago, so it stops counting when refreshes
 *   stop altogether;
 * - the Tab contract is not paused;
 * - `TAB_SETTLER_SECRET` parses as `settlerKeypair` parses it, and its
 *   address holds the Tab's `settler` role;
 * - `TAB_ACCEPTOR_SECRET` parses as acceptance parses it, and its public
 *   key (`acceptorPublicKeyHex`, the derivation acceptance uses) is one of
 *   the Tab's acceptor keys;
 * - where the refresh read the token the Tab holds (`tabTokenContractId`,
 *   its own `config().token`), it is `TOKEN_CONTRACT_ID`. Otherwise a tip
 *   would be priced in one token and paid in another. A row on which it was
 *   never read keeps the meaning it had before the token was read.
 *
 * It does not include `CHAIN_V2_ENABLED`, so it can be read before the
 * switch-on; tab features need both.
 *
 * The secrets are read from the environment on every evaluation, so a
 * corrected secret counts at once, without a redeploy. Chain state (role
 * holders, acceptor keys, pause) comes from the hourly cache; a refresh
 * (`chain/config:refreshChainConfig`) updates it at once.
 *
 * Nothing here returns or logs secret material: a cause names which check
 * failed, never a value. Only operators and the logs see causes; the public
 * reads see one boolean.
 */
import { ConvexError } from 'convex/values'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { readChainEnv } from './env'
import { acceptorPublicKeyHex } from './voucher'

type EnvLike = Record<string, string | undefined>

/**
 * How much older than the latest refresh the Tab's cached state may be: one
 * failed hourly refresh is tolerated, a second one in a row makes the state
 * count as missing. A role or key change on chain then stops counting as
 * unchanged once its reads keep failing.
 */
export const TAB_STATE_MAX_AGE_MS = 90 * 60 * 1000

/**
 * How long ago, by the server clock, the Tab's state may have been read
 * whole and still count, where the caller gives the time: two hourly
 * refreshes and a quarter of an hour.
 *
 * The limit above compares two stored times, so it only moves when a
 * refresh is stored. If refreshes stop (the cron is off, or every store
 * fails), the last state would count for ever: a Tab paused since, or a
 * settler or acceptor key removed since, would still read as ready. This
 * limit ends that. It is long enough for what the limit above already
 * allows: one failed hourly refresh leaves a state up to two hours old in
 * use, and the quarter covers the refresh's own duration and a late cron.
 *
 * Opening a tab and adding money apply it (they pass the time). Tab tips do
 * not yet: their check asks this rule without the time. Reads never do: a
 * read's answer must not depend on the clock.
 */
export const TAB_STATE_MAX_SILENCE_MS = 135 * 60 * 1000

/**
 * Logged when the clock limit alone refuses an operation: the reads still
 * say ready, so this line is how an operator learns why.
 */
export const TAB_STATE_STALE_LOG_CODE = 'TAB_NOT_READY_STATE_STALE'

/** In check order. Each has its own log code (`readinessLogCode`). */
export const TAB_READINESS_CAUSES = [
  'settlement_off',
  'config_missing',
  'paused',
  'settler_unset',
  'settler_malformed',
  'settler_not_listed',
  'acceptor_unset',
  'acceptor_malformed',
  'acceptor_not_listed',
  'token_mismatch',
] as const
export type TabReadinessCause = (typeof TAB_READINESS_CAUSES)[number]

export type TabReadiness = {
  ready: boolean
  causes: TabReadinessCause[]
}

/** `TAB_NOT_READY_SETTLER_MALFORMED` and so on. */
export function readinessLogCode(cause: TabReadinessCause): string {
  return `TAB_NOT_READY_${cause.toUpperCase()}`
}

type SecretState =
  | { status: 'unset' }
  | { status: 'malformed' }
  | { status: 'ok'; value: string }

/**
 * The settler's address from `TAB_SETTLER_SECRET`: a trimmed Stellar
 * secret seed, the rule `settlerKeypair` (`convex/tabSettler.ts`) applies.
 * It runs in the default runtime, so queries and mutations can call it;
 * `settlerKeypair` stays in the Node action that signs.
 */
export function settlerAddressOf(secret: string | undefined): SecretState {
  const value = secret?.trim()
  if (!value) return { status: 'unset' }
  if (!StrKey.isValidEd25519SecretSeed(value)) return { status: 'malformed' }
  return { status: 'ok', value: Keypair.fromSecret(value).publicKey() }
}

/** The acceptor's public key (hex) from `TAB_ACCEPTOR_SECRET`. */
export function acceptorKeyOf(secret: string | undefined): SecretState {
  if (!secret?.trim()) return { status: 'unset' }
  try {
    return {
      status: 'ok',
      value: acceptorPublicKeyHex(secret),
    }
  } catch {
    return { status: 'malformed' }
  }
}

/**
 * Pure evaluation over the environment and the cached chain config. With
 * `now` (the server clock, from an operation that adds funds or
 * acceptances) the Tab's state must also be recent by the clock
 * (`TAB_STATE_MAX_SILENCE_MS`); a state that is not counts as missing.
 */
export function evaluateTabReadiness(
  env: EnvLike,
  config: Doc<'chainConfig'> | null,
  now?: number
): TabReadiness {
  const chain = readChainEnv(env)
  const causes: TabReadinessCause[] = []
  if (env.SETTLEMENT_ENABLED?.trim() !== 'true') causes.push('settlement_off')

  const current =
    !!config &&
    !!chain.tabContractId &&
    config.chainEpoch === chain.chainEpoch &&
    config.tabContractId === chain.tabContractId &&
    config.tabStateReadAt !== undefined &&
    config.refreshedAt - config.tabStateReadAt <= TAB_STATE_MAX_AGE_MS &&
    (now === undefined ||
      now - config.tabStateReadAt <= TAB_STATE_MAX_SILENCE_MS)
  const acceptorKeys = current ? config.tabAcceptorKeys : undefined
  const settlers = current ? config.tabSettlers : undefined
  const paused = current ? config.paused.tab : undefined
  if (!acceptorKeys || !settlers || paused === undefined) {
    causes.push('config_missing')
  }
  if (paused === true) causes.push('paused')

  const settler = settlerAddressOf(env.TAB_SETTLER_SECRET)
  if (settler.status === 'unset') causes.push('settler_unset')
  else if (settler.status === 'malformed') causes.push('settler_malformed')
  else if (settlers && !settlers.includes(settler.value)) {
    causes.push('settler_not_listed')
  }

  const acceptor = acceptorKeyOf(env.TAB_ACCEPTOR_SECRET)
  if (acceptor.status === 'unset') causes.push('acceptor_unset')
  else if (acceptor.status === 'malformed') causes.push('acceptor_malformed')
  else if (acceptorKeys && !acceptorKeys.includes(acceptor.value)) {
    causes.push('acceptor_not_listed')
  }

  // The Tab holds another token than the settings name: its amounts would
  // be priced and shown in one token and paid in the other.
  if (
    current &&
    config.tabTokenContractId !== undefined &&
    chain.tokenContractId &&
    config.tabTokenContractId !== chain.tokenContractId
  ) {
    causes.push('token_mismatch')
  }

  return { ready: causes.length === 0, causes }
}

/** The cached chain config row for the configured network. */
export async function cachedChainConfig(
  ctx: QueryCtx,
  env: EnvLike = process.env
): Promise<Doc<'chainConfig'> | null> {
  const chain = readChainEnv(env)
  return ctx.db
    .query('chainConfig')
    .withIndex('by_network', (q) => q.eq('network', chain.network))
    .first()
}

/**
 * Readiness for a read: no clock, so the answer changes only when the
 * stored state or the settings change.
 */
export async function readTabReadiness(
  ctx: QueryCtx,
  env: EnvLike = process.env
): Promise<TabReadiness> {
  return evaluateTabReadiness(env, await cachedChainConfig(ctx, env))
}

/**
 * Refuses an operation that adds funds or acceptances to a tab while the
 * deployment is not ready. Withdrawals, cancellations and key revocations
 * never call it: a reader can always leave.
 *
 * It takes a mutation's context, so a read cannot call it: it reads the
 * server clock, and also refuses when the Tab's state has not been read
 * for too long (`TAB_STATE_MAX_SILENCE_MS`). When that limit alone
 * refuses, it logs one line with `TAB_STATE_STALE_LOG_CODE`: no secret,
 * only the two times.
 */
export async function requireTabReady(
  ctx: MutationCtx,
  env: EnvLike = process.env,
  now: number = Date.now()
): Promise<void> {
  const config = await cachedChainConfig(ctx, env)
  if (!evaluateTabReadiness(env, config, now).ready) {
    // Ready by every stored value and refused by the clock: the refresh
    // has stopped or keeps failing to store.
    if (evaluateTabReadiness(env, config).ready) {
      console.error(
        JSON.stringify({
          code: TAB_STATE_STALE_LOG_CODE,
          tabStateReadAt: config?.tabStateReadAt ?? null,
          refreshedAt: config?.refreshedAt ?? null,
          ageMs:
            config?.tabStateReadAt === undefined
              ? null
              : now - config.tabStateReadAt,
          limitMs: TAB_STATE_MAX_SILENCE_MS,
        })
      )
    }
    throw new ConvexError({
      code: 'TAB_NOT_READY',
      message: 'Quick tips are unavailable right now.',
    })
  }
}
