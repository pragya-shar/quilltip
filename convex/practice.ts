'use node'
/**
 * Testnet practice money from the practice treasury, through the Tab's grant
 * entry points (the treasury holds the Tab's `grantor` role).
 *
 * - `grantFirst` (signed in, once per account): `grant_session` gives the
 *   reader's passkey account the gift and registers the device key the
 *   reader's browser made, with a cap of the whole gift, for
 *   `PRACTICE_KEY_DAYS` days. The first tip needs no signature of the
 *   reader's own. The contract lets that key spend gift only.
 *   It takes the device key only from a session the reader's passkey made
 *   (its registration, or a sign-in with it) in the last ten minutes, and
 *   records that passkey's credential id with the grant. It is refused
 *   while the Tab's settlement is off (`settlement_off`).
 * - `grantDaily` (signed in, within the daily caps): `grant_gift` adds
 *   the gift and raises the newest live granted key's cap by it, so there is
 *   no new approval; with no live granted key it registers the device key
 *   the browser presents as a new granted key.
 * - `grantKey` (signed in, after the first): `grant_gift` with no money
 *   registers the device key the browser presents as a new granted key for
 *   the unspent gift (a new phone, or a key that ended).
 *   Every granted key spends the gift only.
 * - A new device key, from any of the three (other than a proven renewal),
 *   is taken only from a session the reader's passkey made in the last ten
 *   minutes, on an account that signs in with it only; the grant row keeps
 *   that passkey's credential id. A gift that raises a live key needs none.
 * - `reconcile` (internal, cron): closes open grants from the network's
 *   answer, from any day, while grants are off too.
 * - `checkReadiness` (internal, cron): the treasury's readiness check.
 *
 * Order: sign-in, the testnet guard, `PRACTICE_GRANTS_ENABLED`, the price,
 * the limits (`practiceStore.reserve`: reader and refill caps, a daily
 * treasury budget, a daily fee budget, a per-user window), and only then
 * the network: the
 * latest ledger (for a new key's life), readiness, the treasury key for
 * signing.
 *
 * Readiness fails closed: the treasury secret parses and derives
 * `PRACTICE_TREASURY_PUBLIC_KEY`, the account holds the floor plus one gift,
 * and a signed simulation shows it holds the Tab's `grantor` role.
 *
 * A grant's record (hash and time bound) is written before it is sent. Only
 * the node's refusal means "not sent"; anything else after signing waits for
 * the network. Errors reach the client as a code and a fixed sentence.
 * `PRACTICE_REFUSALS` lists the codes for the sheet.
 */
import { liveIdentity } from './lib/liveSession'
import { requireProtectedKey } from './lib/chain/keyProtection'
import {
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { ConvexError, v } from 'convex/values'
import {
  validRequestId,
  type PreparedTabTip,
  type PressAnswer,
} from './lib/chain/tabLedger'
import type { AcceptedAnswer } from './lib/chain/tipRequestState'
import { parseTipFields } from './lib/chain/tipArgs'
import { forAccountArg, requireForAccount } from './lib/forAccount'
import { api, internal } from './_generated/api'
import { action, internalAction, type ActionCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { readChainEnv } from './lib/chain/env'
import { latestLedger } from './lib/chain/latestLedger'
import { createRpcClient, withinMs, type RpcFetch } from './lib/chain/rpc'
import {
  ownTransactionEvents,
  type ConfirmedTransaction,
} from './lib/chain/ownEvents'
import { rolesOf, trimEvent } from './chain/indexer'
import {
  DEPLOY_SEND_WAIT_MS,
  DEPLOY_WAIT_CHECKS,
  DEPLOY_WAIT_SHORT_CHECKS,
  DEPLOY_WAIT_SHORT_STEP_MS,
  DEPLOY_WAIT_STEP_MS,
  deployWaitStep,
  deploySendWaitMs,
} from './lib/practiceDeployWait'
import { noteStage, type FirstTipStage } from './lib/firstTipStages'
import { acceptHold, type AcceptAnswer } from './firstTips'
import { endsSavedTip } from './savedTips'
import { freshProcess, processMark, takeFirstWork } from './lib/nodeProcess'
import { deployAccount } from './passkeyDeploy'
import type { AskBounds } from './sponsor'
import { savedTipsEnabled } from './lib/chain/savedTip'
import { settlementOff } from './lib/chain/tabReadiness'
import { calmFee } from './lib/feeWait'
import { acceptorPublicKeyHex } from './lib/chain/voucher'
import {
  GRANT_FEE_CAP,
  practiceConfig,
  type EnvLike,
} from './lib/practiceConfig'
import type { CallerGate } from './lib/passkey/callerGate'
import { firstGate } from './lib/practiceConnection'
import { tokensFor } from './lib/practiceTokens'
import {
  codeOf,
  errorDetail,
  toClientError,
  writeDetail,
} from './lib/sponsor/clientError'
import { NotQueued, READINESS_TTL_MS, refuse } from './lib/sponsor/policy'
import {
  knownNotLanded,
  lookupSent,
  probeFee,
  sendAsSource,
  sendsOn,
  stoppable,
  type FeeProbe,
  type SendHooks,
} from './lib/sponsor/run'

/** What the newcomer sheet shows for each refusal: never a dead end. */
export const PRACTICE_REFUSALS = [
  'PRACTICE_PAUSED',
  'PRACTICE_NOT_READY',
  'PRACTICE_EMPTY',
  'PRACTICE_BUSY',
  'PRACTICE_CONNECTION_LIMIT',
  'PRACTICE_TODAY_USED',
  'PRACTICE_ALREADY_STARTED',
  'PRACTICE_NOT_STARTED',
  'PRACTICE_NOT_PASSKEY',
  'PRACTICE_PRICE_UNAVAILABLE',
  'PRACTICE_PENDING',
  'PRACTICE_KEY_NEEDED',
  'PRACTICE_KEY_USED',
  'PRACTICE_NO_GIFT',
  'PRACTICE_RATE_LIMITED',
  'PRACTICE_RENEWAL_INVALID',
  'PRACTICE_NOT_RENEWABLE',
  'PRACTICE_CAP_REACHED',
  'PRACTICE_ACCOUNT_FAILED',
  'PRACTICE_ACCOUNT_FEE',
  'PRACTICE_ACCOUNT_WAITING',
  'PRACTICE_ACCOUNT_IN_USE',
  'PRACTICE_RETRY_LATER',
  'PRACTICE_INDEX_WAITING',
  'PRACTICE_TIP_SAVED',
  'SIGN_IN_AGAIN',
] as const

/** Ledgers per day at about 5 s each. */
export const DAY_LEDGERS = 17_280
const UNAVAILABLE = 'Practice money is not available right now.'

export { GRANT_FEE_CAP, practiceConfig }

type Config = ReturnType<typeof practiceConfig>

type PracticeErrorData = {
  code: string
  message: string
  resetAt?: number
  /** `savesTips`, on a first gift refused for its fee. */
  savesTips?: true
}

/** Refusals of ours whose sentences were written for the client. */
const CLIENT_CODES = new Set([
  'NOT_SIGNED_IN',
  'PRACTICE_REFILL_CHANGED',
  'PRACTICE_PAUSED',
  'PRACTICE_BUSY',
  'PRACTICE_CONNECTION_LIMIT',
  'PRACTICE_TODAY_USED',
  'PRACTICE_ALREADY_STARTED',
  'PRACTICE_NOT_STARTED',
  'PRACTICE_NOT_PASSKEY',
  'PRACTICE_PRICE_UNAVAILABLE',
  'PRACTICE_INVALID',
  'PRACTICE_PENDING',
  'PRACTICE_KEY_NEEDED',
  'PRACTICE_KEY_USED',
  'PRACTICE_NO_GIFT',
  'PRACTICE_RATE_LIMITED',
  'PRACTICE_RENEWAL_INVALID',
  'PRACTICE_NOT_RENEWABLE',
  'PRACTICE_CAP_REACHED',
  'PRACTICE_ACCOUNT_FAILED',
  'PRACTICE_ACCOUNT_FEE',
  'PRACTICE_ACCOUNT_WAITING',
  'PRACTICE_ACCOUNT_IN_USE',
  'PRACTICE_RETRY_LATER',
  'PRACTICE_INDEX_WAITING',
  'PRACTICE_TIP_SAVED',
  'SIGN_IN_AGAIN',
  // PRACTICE_EMPTY is not here: its refusal carries figures for operators,
  // so the caller gets the fixed "not available right now".
])

const WAITING = 'Waiting for Stellar testnet to confirm it.'

/**
 * The client's view of an error, a code and a fixed sentence:
 * - our own refusals keep the sentence written for the client;
 * - configuration and readiness codes say only "not available right now";
 * - network outcomes follow the sponsor's rules, where "Nothing was sent" is
 *   said only when that is known.
 */
function toPracticeError(
  error: unknown,
  signed = false
): ConvexError<PracticeErrorData> {
  const code = codeOf(error)
  if (code && CLIENT_CODES.has(code)) {
    const message =
      error instanceof ConvexError
        ? (error.data as PracticeErrorData).message
        : (error as Error).message
    if (code === 'PRACTICE_CONNECTION_LIMIT' && error instanceof ConvexError) {
      const { resetAt } = error.data as PracticeErrorData
      if (typeof resetAt === 'number')
        return new ConvexError({ code, message, resetAt })
    }
    return new ConvexError({ code, message })
  }
  if (code && !code.startsWith('SPONSOR_')) {
    return new ConvexError({ code, message: UNAVAILABLE })
  }
  const e = toClientError(error, signed)
  const renamed: Record<string, string> = {
    SPONSOR_PENDING: 'PRACTICE_PENDING',
    SPONSOR_FAILED: 'PRACTICE_FAILED',
  }
  return renamed[e.data.code]
    ? new ConvexError({ code: renamed[e.data.code]!, message: e.data.message })
    : e
}

/**
 * The one way a public entry reports an error: the code alone in its own log
 * line (a development deployment returns log lines to the caller), the detail
 * to the scheduled operator log, and a code with a fixed sentence to the
 * caller.
 */
async function report(
  ctx: ActionCtx,
  error: unknown,
  signed: boolean
): Promise<ConvexError<PracticeErrorData>> {
  const client = toPracticeError(error, signed)
  const code = codeOf(error)
  if (!code || !CLIENT_CODES.has(code)) {
    console.error(`[practice] ${client.data.code}`)
    try {
      await ctx.scheduler.runAfter(0, internal.sponsorStore.logDetail, {
        source: 'practice',
        ...errorDetail(error),
      })
    } catch {
      // The caller's answer does not depend on the operator log.
    }
  }
  return client
}

/** A first gift, or its account, over the fee Quilltip pays. */
const FEE_REFUSALS = new Set(['SPONSOR_FEE_OVER_CAP', 'PRACTICE_ACCOUNT_FEE'])

/**
 * A first gift refused for its fee while first tips can be saved for later
 * (`savedTips.ts`) says so: the page then reads the offer once more, which
 * can be to save this tip. With saved tips off the refusal is as it always
 * was, and the page has nothing to read or wait for.
 */
function savesTips(
  refused: ConvexError<PracticeErrorData>
): ConvexError<PracticeErrorData> {
  return FEE_REFUSALS.has(refused.data.code) && savedTipsEnabled()
    ? new ConvexError({ ...refused.data, savesTips: true as const })
    : refused
}

async function requireCaller(ctx: ActionCtx) {
  const identity = await liveIdentity(ctx)
  if (!identity)
    throw new ConvexError({ code: 'NOT_SIGNED_IN', message: 'Sign in first.' })
  return identity
}

/** The configured network's passphrase, or null with no chain configured. */
function chainPassphrase(): string | null {
  try {
    return readChainEnv().passphrase
  } catch {
    return null
  }
}

/** `timeoutMs` bounds each request; without it a request has no bound. */
function rpcServer(url: string, timeoutMs?: number) {
  return new rpc.Server(url, {
    allowHttp: url.startsWith('http://'),
    ...(timeoutMs ? { timeout: timeoutMs } : {}),
  })
}

// ----- Readiness -----

type Readiness = {
  ready: boolean
  failed: string[]
  warnings: string[]
  fingerprint: string
  /** The Tab's own limits, for the refill offer (`practiceStore.refillOffer`). */
  grantLimits?: { dailyCap: string; readerCap: string; keyCap: string }
  /** What the treasury can pay above its floor, only with saved first tips
   * on: at most half of it may be promised to them (`lib/savedShare.ts`). */
  spendable?: string
}

/**
 * Whether `TAB_PRE_GRANT_WASM` is set to anything: the server then reads a
 * Tab without grant views as the code from before grants. No grant may be
 * made while it is set.
 */
function preGrantWasmSet(): boolean {
  return (process.env.TAB_PRE_GRANT_WASM?.trim() ?? '') !== ''
}

/** The public address the treasury secret derives, or null when it does not parse. */
function derivedPublicKey(): string | null {
  const raw = process.env.PRACTICE_TREASURY_SECRET?.trim() ?? ''
  return StrKey.isValidEd25519SecretSeed(raw)
    ? Keypair.fromSecret(raw).publicKey()
    : null
}

/** The raw ed25519 public key (hex) of a Stellar address or secret, or null. */
function rawKeyHex(value: string | undefined): string | null {
  const v = value?.trim() ?? ''
  try {
    if (StrKey.isValidEd25519PublicKey(v)) {
      return Buffer.from(StrKey.decodeEd25519PublicKey(v)).toString('hex')
    }
    if (StrKey.isValidEd25519SecretSeed(v)) {
      return Buffer.from(Keypair.fromSecret(v).rawPublicKey()).toString('hex')
    }
  } catch {
    return null
  }
  return null
}

/**
 * Whether the treasury's key is also the settler's, the acceptor's or the
 * sponsor's. Each must be its own key, so that one leaked value never both
 * registers keys and cashes out. Compares public keys only.
 */
function sharedKey(treasuryPublicKey: string): boolean {
  const treasury = rawKeyHex(treasuryPublicKey)
  if (!treasury) return false
  let acceptor: string | null = null
  const acceptorSecret = process.env.TAB_ACCEPTOR_SECRET?.trim()
  if (acceptorSecret) {
    try {
      acceptor = acceptorPublicKeyHex(acceptorSecret)
    } catch {
      acceptor = null
    }
  }
  return [
    rawKeyHex(process.env.TAB_SETTLER_SECRET),
    acceptor,
    rawKeyHex(process.env.SPONSOR_SECRET),
    rawKeyHex(process.env.SPONSOR_PUBLIC_KEY),
  ].includes(treasury)
}

/**
 * A hash of the settings and of the key the secret derives (its public
 * address). No digest of the secret itself is stored anywhere.
 */
function fingerprint(
  cfg: Config,
  rpcUrl: string,
  derived: string | null
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        tab: cfg.tabContractId,
        publicKey: cfg.treasuryPublicKey,
        floor: cfg.minTreasury.toString(),
        ceiling: cfg.maxTreasury.toString(),
        gift: cfg.giftCents,
        margin: cfg.marginPct,
        rpc: rpcUrl,
        key: derived ?? 'invalid',
      })
    )
    .digest('hex')
}

/** The first grant's call: the key may spend the whole gift, and only it. */
function firstGrantOp(
  cfg: Config,
  g: {
    reader: string
    amount: bigint
    devicePublicKey: string
    validUntil: number | undefined
  }
): xdr.Operation {
  const amount = nativeToScVal(g.amount, { type: 'i128' })
  return Operation.invokeContractFunction({
    contract: cfg.tabContractId,
    function: 'grant_session',
    args: [
      new Address(cfg.treasuryPublicKey).toScVal(),
      new Address(g.reader).toScVal(),
      amount,
      xdr.ScVal.scvBytes(Buffer.from(g.devicePublicKey, 'hex')),
      nativeToScVal(g.validUntil, { type: 'u32' }),
      amount,
    ],
  })
}

/**
 * The treasury's readiness. Never logs or returns the secret or anything
 * derived from it except the comparison's result.
 */
async function checkTreasury(
  ctx: ActionCtx,
  cfg: Config,
  derived: string | null
): Promise<Readiness & { lastCall?: true }> {
  const chain = readChainEnv()
  const fp = fingerprint(cfg, chain.rpcUrl, derived)
  const warnings: string[] = []
  const failed: string[] = []
  const raw = process.env.PRACTICE_TREASURY_SECRET?.trim() ?? ''
  if (derived === null) {
    return {
      ready: false,
      failed: ['secret_invalid'],
      warnings,
      fingerprint: fp,
    }
  }
  const key = Keypair.fromSecret(raw)
  if (derived !== cfg.treasuryPublicKey) {
    return {
      ready: false,
      failed: ['secret_mismatch'],
      warnings,
      fingerprint: fp,
    }
  }
  // Practice money needs the Tab with the grant views; the setting for the
  // code from before them must be unset (`chain/tabReconcile`).
  if (preGrantWasmSet()) failed.push('pre_grant_wasm_set')
  if (sharedKey(cfg.treasuryPublicKey)) failed.push('key_shared')
  const { alerts, price } = await ctx.runQuery(
    internal.practiceStore.checkState,
    { now: Date.now() }
  )
  if (alerts.unexplained > 0) failed.push('unexplained_grant')
  if (alerts.unindexed > 0) failed.push('grant_not_indexed')
  const net = rpcServer(chain.rpcUrl)
  let latestLedger = 0
  let spendable: string | undefined
  if (!price) failed.push('price_unavailable')
  try {
    const entry = await net.getAccountEntry(cfg.treasuryPublicKey)
    const balance = BigInt(
      String((entry as unknown as { balance: unknown }).balance)
    )
    const gift = price
      ? tokensFor(cfg.giftCents, price.priceUsd, cfg.marginPct)
      : BigInt(0)
    if (balance < cfg.minTreasury + gift) failed.push('below_floor_plus_gift')
    if (savedTipsEnabled()) {
      const above = balance - cfg.minTreasury
      spendable = (above > BigInt(0) ? above : BigInt(0)).toString()
    }
    // Anyone can pay XLM into the treasury, so a balance above the ceiling
    // is an operator alert (send the excess back), not a stop.
    if (balance > cfg.maxTreasury) warnings.push('above_ceiling')
  } catch {
    failed.push('account_unreadable')
  }
  try {
    // A real transaction signed by the treasury, simulated and never sent:
    // the account loads, the key signs, and the Tab says it holds the role.
    const account = await net.getAccount(cfg.treasuryPublicKey)
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: chain.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: cfg.tabContractId,
          function: 'has_role',
          args: [
            new Address(cfg.treasuryPublicKey).toScVal(),
            xdr.ScVal.scvSymbol('grantor'),
          ],
        })
      )
      .setTimeout(60)
      .build()
    tx.sign(key)
    const sim = await net.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(sim)) failed.push('simulation_failed')
    else {
      const retval = (sim as rpc.Api.SimulateTransactionSuccessResponse).result
        ?.retval
      const role = retval ? scValToNative(retval) : null
      if (role === null || role === undefined) failed.push('not_grantor')
    }
  } catch {
    failed.push('simulation_failed')
  }
  try {
    // The Tab refuses a gift below its `min_deposit` (`BelowMinimumDeposit`):
    // the gift at the current price must reach it, with a margin of 25%
    // for the price to move before a warning.
    const account = await net.getAccount(cfg.treasuryPublicKey)
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: chain.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: cfg.tabContractId,
          function: 'config',
          args: [],
        })
      )
      .setTimeout(60)
      .build()
    const sim = await net.simulateTransaction(tx)
    latestLedger = sim.latestLedger
    const retval = rpc.Api.isSimulationError(sim)
      ? undefined
      : (sim as rpc.Api.SimulateTransactionSuccessResponse).result?.retval
    const config = retval
      ? (scValToNative(retval) as { min_deposit?: unknown } | null)
      : null
    const minDeposit =
      config && config.min_deposit !== undefined
        ? BigInt(String(config.min_deposit))
        : BigInt(0)
    if (minDeposit <= BigInt(0)) failed.push('config_unreadable')
    else {
      // A top-up between the two would be refused by the Tab.
      if (cfg.minGrantStroops < minDeposit) {
        failed.push('min_grant_below_min_deposit')
      }
    }
    if (minDeposit > BigInt(0) && price) {
      // The first grant's tokens: the gift plus the margin.
      const gift = tokensFor(cfg.giftCents, price.priceUsd, cfg.marginPct)
      // Not a failure: it refuses gifts only (in the grant), never a key
      // renewal, which moves no money.
      if (gift < minDeposit) warnings.push('gift_below_min_deposit')
      else if (gift * BigInt(4) < minDeposit * BigInt(5)) {
        warnings.push('gift_near_min_deposit')
      }
    }
  } catch {
    failed.push('config_unreadable')
  }
  let grantLimits: Readiness['grantLimits']
  try {
    // The Tab's grant limits, set by its admin: with none set every grant
    // is refused, and a limit below the gift refuses every gift.
    const account = await net.getAccount(cfg.treasuryPublicKey)
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: chain.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: cfg.tabContractId,
          function: 'grant_limits',
          args: [],
        })
      )
      .setTimeout(60)
      .build()
    const sim = await net.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(sim)) failed.push('grant_limits_unreadable')
    else {
      const retval = (sim as rpc.Api.SimulateTransactionSuccessResponse).result
        ?.retval
      const limits = retval
        ? (scValToNative(retval) as {
            daily_cap?: unknown
            reader_cap?: unknown
            key_cap?: unknown
          } | null)
        : null
      if (!limits || limits.daily_cap === undefined) {
        failed.push('grant_limits_unset')
      } else {
        const caps = [limits.daily_cap, limits.reader_cap, limits.key_cap].map(
          (x) => BigInt(String(x ?? 0))
        )
        const [dailyCap, readerCap, keyCap] = caps.map(String)
        grantLimits = {
          dailyCap: dailyCap!,
          readerCap: readerCap!,
          keyCap: keyCap!,
        }
        if (price) {
          const gift = tokensFor(cfg.giftCents, price.priceUsd, cfg.marginPct)
          const least = caps.reduce((a, b) => (b < a ? b : a))
          if (least < gift) failed.push('grant_limits_below_gift')
        }
      }
    }
  } catch {
    failed.push('grant_limits_unreadable')
  }
  // A first grant to a reader nobody is, simulated and never sent: over its
  // fee cap, or refused, stops the offer (`FIRST_TIP_STOPS`), not the grants
  // of readers who started.
  if (failed.length === 0 && price) {
    const fee = await probeFee(
      net,
      chain.passphrase,
      key,
      firstGrantOp(cfg, {
        reader: StrKey.encodeContract(randomBytes(32)),
        amount: tokensFor(cfg.giftCents, price.priceUsd, cfg.marginPct),
        devicePublicKey: randomBytes(32).toString('hex'),
        validUntil: latestLedger + cfg.keyDays * DAY_LEDGERS,
      }),
      GRANT_FEE_CAP,
      calmFee(GRANT_FEE_CAP)
    )
    if (fee === 'over_cap') warnings.push('grant_fee_over_cap')
    if (fee === 'near_cap') warnings.push('grant_fee_near_cap')
    if (fee === 'not_simulated') warnings.push('grant_not_simulated')
  }
  return {
    ready: failed.length === 0,
    failed,
    warnings,
    fingerprint: fp,
    lastCall: true,
    ...(grantLimits ? { grantLimits } : {}),
    ...(spendable !== undefined ? { spendable } : {}),
  }
}

/** Runs, records and logs the check, as the sponsor's (`sponsor.ts`). */
async function runCheck(
  ctx: ActionCtx,
  cfg: Config,
  derived: string | null,
  timed = false
): Promise<Readiness> {
  const { lastCall, ...found } = await checkTreasury(ctx, cfg, derived)
  const warnings = await ctx.runMutation(
    internal.sponsorStore.recordReadiness,
    { service: 'practice', ...found, lastCall }
  )
  const r = { ...found, warnings }
  if (!r.ready || warnings.length > 0) {
    const line = {
      source: 'practice',
      code: r.ready ? 'PRACTICE_READY_WITH_WARNINGS' : 'PRACTICE_NOT_READY',
      detail: [...r.failed, ...warnings].join(', '),
    }
    if (timed) writeDetail(line)
    else await ctx.scheduler.runAfter(0, internal.sponsorStore.logDetail, line)
  }
  if (r.warnings.includes('above_ceiling')) {
    // The operator sends the treasury's excess back to the funding account.
    console.error(JSON.stringify({ code: 'PRACTICE_TREASURY_ABOVE_CEILING' }))
  }
  return r
}

const WAIT_STEP_MS = 250
const WAIT_LIMIT_MS = 10_000

/**
 * Refuses unless the latest check for these settings and key passed
 * recently; one caller runs a missing or stale check under the lease, the
 * others wait for its result.
 */
async function requireReady(ctx: ActionCtx, cfg: Config): Promise<string[]> {
  const derived = derivedPublicKey()
  const fp = fingerprint(cfg, readChainEnv().rpcUrl, derived)
  let seen = 0
  const current = async () => {
    const row = await ctx.runQuery(internal.sponsorStore.readiness, {
      service: 'practice',
    })
    seen = row?.checkedAt ?? 0
    return row &&
      row.fingerprint === fp &&
      Date.now() - row.checkedAt < READINESS_TTL_MS
      ? row
      : null
  }
  let row = await current()
  if (!row) {
    if (
      await ctx.runMutation(internal.sponsorStore.leaseReadinessCheck, {
        service: 'practice',
        seen,
      })
    ) {
      const r = await runCheck(ctx, cfg, derived)
      if (!r.ready)
        refuse('PRACTICE_NOT_READY', 'The practice treasury is not ready.')
      return r.warnings
    }
    for (
      let waited = 0;
      !row && waited < WAIT_LIMIT_MS;
      waited += WAIT_STEP_MS
    ) {
      await new Promise((r) => setTimeout(r, WAIT_STEP_MS))
      row = await current()
    }
  }
  if (!row?.ready)
    refuse('PRACTICE_NOT_READY', 'The practice treasury is not ready.')
  return row.warnings ?? []
}

/** Runs the treasury's readiness check (cron, and on demand). */
export const checkReadiness = internalAction({
  args: {},
  handler: async (ctx): Promise<Readiness | null> => {
    let cfg: Config
    try {
      cfg = practiceConfig()
    } catch {
      await ctx.runMutation(internal.sponsorStore.recordReadiness, {
        service: 'practice',
        ready: false,
        failed: ['config'],
        warnings: [],
        fingerprint: '',
      })
      return null
    }
    return runCheck(ctx, cfg, derivedPublicKey(), true)
  },
})

// ----- Grants -----

type GrantArgs =
  | {
      kind: 'session'
      gate?: CallerGate
      requestId?: string
      /** Only the hold's scheduled retry can continue without a page. */
      retryHoldId?: Id<'firstTipHolds'>
      /** The gift of a saved first tip (`sendSaved`): `reserve` asks for that
       * tip's own checks in place of a page and a passkey used just now. */
      savedTipId?: Id<'savedTips'>
      devicePublicKey: string
      /** The caller's session: `reserve` checks the passkey made it. */
      sessionId: Id<'authSessions'> | null
      /** The mark's answer: a new account's first ask, once per account
       * (`practiceStore.markFirstAsk`), starts its gift's reads beside the
       * reservation (`earlyTreasuryReads`). */
      firstAsk?: Promise<FirstAsk>
    }
  | {
      kind: 'gift'
      refillFor?: string
      devicePublicKey?: string
      /** For a gift that comes with a new key (`reserve`). */
      sessionId: Id<'authSessions'> | null
    }
  | {
      kind: 'key'
      devicePublicKey: string
      renewal?: { replaces: number; nonce: string; signature: string }
      /**
       * Only a renewal: a request whose key cannot be renewed is refused
       * (`PRACTICE_NOT_RENEWABLE`) instead of becoming a new phone.
       */
      renewOnly?: boolean
      /** For a key that is not a proven renewal (`reserve`). */
      sessionId: Id<'authSessions'> | null
    }

export type GrantResult = {
  txHash: string
  ledger: number
  amount: string
  keyId: number | null
  spendLimit: string | null
  validUntil: number | null
  /**
   * True when the index has applied the grant's ledger, so the next tip can
   * use it. The grant's cents are always recorded before a result returns.
   * False only when the index did not catch up within the wait: the client
   * waits on `balance.session` until the granted key and the cents show.
   */
  ready: boolean
  /**
   * The first tip, prepared with the granted key (`grantFirst` with `tip`),
   * as `tabs.prepareTip` would answer it for the same request id. Absent
   * when it was not asked, the grant is not ready, or the prepare was
   * refused: the page then prepares as before.
   */
  prepared?: PreparedTabTip & Partial<PressAnswer>
  /** This press's tip was accepted already, and its answer was lost. */
  accepted?: AcceptedAnswer
  /** Why the prepare was refused, for a page that named its press: the next
   * prepare has to know the number the server has now. */
  tipRefused?: { code: string; tipRevision?: string }
  /**
   * The press's held first tip (`firstTips`), as the hold's row stands
   * after this answer's acceptance: `accepted`, still `waiting`, or
   * `failed` (never accepted). Absent with no hold for the press. `waiting`
   * too where the end of the tip cannot be told now: `firstTips.state` says
   * so, and a page reads any other word here as no answer at all.
   */
  hold?: 'accepted' | 'waiting' | 'failed'
}

/**
 * Answers to a first gift's ask that leave its held tip to the gift: it may
 * still land, or another ask answers for it. The page asks again on these
 * too (`components/newcomer/live/services.ts`).
 */
const GIFT_WAIT_CODES = new Set([
  'PRACTICE_PENDING',
  'PRACTICE_ACCOUNT_WAITING',
  'PRACTICE_INDEX_WAITING',
  'PRACTICE_BAD_STATE',
  'NOT_SIGNED_IN',
])

/** How long a grant waits for the index to apply it (`PRACTICE_INDEX_WAIT_MS`). */
function indexWaitMs(env: EnvLike = process.env): number {
  const raw = env.PRACTICE_INDEX_WAIT_MS?.trim()
  const n = raw ? Number(raw) : 10_000
  return Number.isSafeInteger(n) && n >= 0 && n <= 30_000 ? n : 10_000
}

/** Between two tries while another run holds the indexer, or the node lags. */
const INDEX_RETRY_MS = 250

/** Resolves after `ms`, or at once when `stop` aborts. */
function sleep(ms: number, stop: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (stop.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      stop.removeEventListener('abort', done)
      resolve()
    }
    stop.addEventListener('abort', done)
  })
}

/**
 * Waits, up to `indexWaitMs`, until the index has applied `ledger`, asking
 * the indexer to run meanwhile. False once `stop` aborts. Never throws: the
 * grant is already done.
 */
async function waitForIndex(
  ctx: ActionCtx,
  ledger: number,
  stop: AbortSignal = new AbortController().signal
): Promise<boolean> {
  const deadline = Date.now() + indexWaitMs()
  const indexed = () =>
    ctx.runQuery(internal.practiceStore.indexedThrough, {
      ledger,
      chainEpoch: readChainEnv().chainEpoch,
    })
  for (;;) {
    if (stop.aborted) return false
    try {
      if (await indexed()) return true
      if (Date.now() >= deadline || stop.aborted) return false
      await ctx.runAction(internal.chain.indexer.pollEvents, {})
      if (await indexed()) return true
    } catch {
      // The index is not reachable now; the client waits on the session.
    }
    if (Date.now() >= deadline) return false
    await sleep(INDEX_RETRY_MS, stop)
  }
}

/** At most this many events in the one read of a grant's ledger. */
const OWN_EVENTS_LIMIT = 200

/**
 * A first grant's own events, read for its ledger as soon as it is
 * confirmed, and stored at once (`indexer.ingestOwnTransaction`): the next
 * tip then waits for no run of the indexer. Stored only when the read
 * holds exactly the events of the grant's own confirmed result, with the
 * ids that result places them at (`ownTransactionEvents`); the store
 * applies all of them or none. True when the index has seen the grant
 * (`indexedAt`). False on anything else, or once `stop` aborts, and never
 * throws: the index wait beside it answers instead (`waitForIndex`).
 */
async function indexOwnGrant(
  ctx: ActionCtx,
  grantId: Id<'practiceGrants'>,
  tx: ConfirmedTransaction,
  stop: AbortSignal
): Promise<boolean> {
  try {
    const chain = readChainEnv()
    const contracts = Object.values(rolesOf(chain)) as string[]
    const read = createRpcClient({
      url: chain.rpcUrl,
      // Stopped with the read: its own bound's signal, if any, still holds.
      fetch: ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
        fetch(input, {
          ...init,
          signal: init?.signal ? AbortSignal.any([init.signal, stop]) : stop,
        })) as unknown as RpcFetch,
      timeoutMs: ASK_RPC_TIMEOUT_MS,
    })
    const page = await withinMs(
      read.getEvents({
        startLedger: tx.ledger,
        filters: [{ type: 'contract', contractIds: contracts }],
        pagination: { limit: OWN_EVENTS_LIMIT },
      }),
      ASK_RPC_TIMEOUT_MS,
      'getEvents'
    )
    const events = ownTransactionEvents(
      page.events,
      tx,
      contracts,
      OWN_EVENTS_LIMIT
    )
    if (!events || stop.aborted) return false
    const stored = await ctx.runMutation(
      internal.chain.indexer.ingestOwnTransaction,
      { txHash: tx.hash, events: events.map(trimEvent) }
    )
    if (!stored) return false
    return await ctx.runQuery(internal.practiceStore.grantSeen, { grantId })
  } catch {
    return false
  }
}

/**
 * `ready`: true as soon as one of `waits` answers true, and the others are
 * stopped then; false once every one has answered false. `ended`: once
 * every one has ended, the stopped ones at their next check. None of them
 * throws.
 */
function firstTrue(waits: ((stop: AbortSignal) => Promise<boolean>)[]): {
  ready: Promise<boolean>
  ended: Promise<unknown>
} {
  const stop = new AbortController()
  const runs = waits.map((wait) => wait(stop.signal).catch(() => false))
  const ready = new Promise<boolean>((resolve) => {
    let left = runs.length
    for (const run of runs)
      void run.then((answer) => {
        left--
        if (answer || left === 0) {
          stop.abort()
          resolve(answer)
        }
      })
  })
  return { ready, ended: Promise.all(runs) }
}

/** How long an action waits for the calls it stopped (`endStopped`). */
const STOPPED_WAIT_MS = 2_000

/**
 * Waits, up to STOPPED_WAIT_MS, for calls this action stopped, or no longer
 * needs, to end: a call an action leaves running when it returns may or may
 * not complete.
 */
async function endStopped(calls: Promise<unknown>[]): Promise<void> {
  if (calls.length === 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.all(calls),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOPPED_WAIT_MS)
    }),
  ])
  clearTimeout(timer)
}

/** One send's own progress: whether it signed, and the hash it signed. */
type SendState = {
  signed: boolean
  hash?: string
  /**
   * Calls the send stopped and the action still waits for, after its
   * answer is ready (`endStopped`). Absent: the send waits for them itself.
   */
  stopped?: Promise<unknown>[]
}

/**
 * `stopped`: where the calls the grant stopped go, for the caller to wait
 * for before its action returns. Absent: the grant waits for them.
 */
async function grant(
  ctx: ActionCtx,
  userId: Id<'users'>,
  g: GrantArgs,
  stopped?: Promise<unknown>[]
): Promise<GrantResult> {
  const state: SendState = { signed: false, stopped: stopped ?? [] }
  const first: { deploy?: FirstDeploy; reads?: EarlyReads } = {}
  try {
    try {
      return await grantSteps(ctx, userId, g, state, first)
    } catch (error) {
      // A raise refused at the Tab's key cap, with a device key at hand:
      // once more, now with a new key (the reservation sees why it failed).
      if (
        g.kind === 'gift' &&
        g.devicePublicKey &&
        !state.signed &&
        codeOf(error) === 'PRACTICE_KEY_NEEDED'
      ) {
        return await grantSteps(ctx, userId, g, state, first)
      }
      throw error
    }
  } catch (error) {
    const refused = await report(ctx, error, state.signed)
    throw g.kind === 'session' ? savesTips(refused) : refused
  } finally {
    // Any answer, a refusal's too, ends the first deploy's part here, and
    // stops waiting for the gift's early reads (none starts after this; a
    // read already asked goes on at the node, under its own timeout).
    first.reads?.stop.abort()
    await endFirstDeploy(first.deploy)
    if (!stopped) await endStopped(state.stopped!)
  }
}

/** The answer of `practiceStore.markFirstAsk`. */
type FirstAsk = 'first' | 'first_deployed' | 'no'

/** The treasury reads a reserved grant's send needs (`sendGrant`). No
 * `source`: not read early (the account is deployed, and the send reads
 * the treasury's account again itself). */
type TreasuryReads = {
  latest: Promise<number>
  entry: ReturnType<rpc.Server['getAccountEntry']>
  source?: ReturnType<rpc.Server['getAccount']>
}

/** A first ask's treasury reads, asked beside its reservation, and what
 * ends the wait for them. Null reads: none were asked (not the account's
 * first ask). `answered`: the mark has answered. */
type EarlyReads = {
  stop: AbortController
  answered: boolean
  reads: Promise<TreasuryReads | null>
}

/**
 * The gift's reads of the treasury (its entry, the latest ledger and, for
 * an account not yet deployed, the treasury's account), asked as soon as
 * this ask is known to be the account's first (`firstAsk`), beside the
 * reservation. Reads only: nothing is claimed, signed or counted. After the
 * ask's answer none starts, and nothing waits for one already asked
 * (`grant`). `sendGrant` reads again any that failed.
 */
function earlyTreasuryReads(
  cfg: Config,
  firstAsk: Promise<FirstAsk>
): EarlyReads {
  const stop = new AbortController()
  const early: EarlyReads = {
    stop,
    answered: false,
    reads: firstAsk.then((answer): TreasuryReads | null => {
      early.answered = true
      noteStage(answer === 'no' ? 'grant_not_marked' : 'grant_marked')
      if (answer === 'no' || stop.signal.aborted) return null
      const within = (limitMs: number) =>
        stoppable(rpcServer(readChainEnv().rpcUrl, limitMs), stop.signal)
      const server = within(ASK_RPC_TIMEOUT_MS)
      const r: TreasuryReads = {
        latest: latestLedger(server, { limitMs: ASK_RPC_TIMEOUT_MS, within }),
        entry: server.getAccountEntry(cfg.treasuryPublicKey),
        ...(answer === 'first'
          ? { source: server.getAccount(cfg.treasuryPublicKey) }
          : {}),
      }
      const asked = [r.latest, r.entry, r.source]
      for (const p of asked) p?.catch(() => {})
      void Promise.allSettled(asked).then(() => noteStage('grant_early_read'))
      return r
    }),
  }
  early.reads.catch(() => {})
  return early
}

/**
 * The early reads for the send, only if the mark had answered when the send
 * starts: the send never waits for the mark. Otherwise they are given up
 * (none starts after this) and the send reads as it would without them.
 */
function earlyIfAnswered(
  early: EarlyReads | undefined
): Promise<TreasuryReads | null> | undefined {
  if (!early) return undefined
  if (early.answered) return early.reads
  early.stop.abort()
  noteStage('grant_early_given_up')
  return undefined
}

/**
 * The account's first deploy, started by a first grant's ask at once
 * (`startFirstDeploy`), beside the grant's reads and reservation.
 */
type FirstDeploy = {
  stop: AbortController
  /** The deploy's bounds: `signBy` moves to the gift's wait's end once the
   * grant is reserved (`grantSteps`). */
  ask: AskBounds
  /** The account's address, once the deploy is signed and recorded. */
  signed: Promise<string>
  run: Promise<unknown>
}

/**
 * Starts the account's first deploy in this action, before the grant's
 * reservation, when no run has claimed it yet (the scheduled one can start
 * late: a Node action's cold start). Only for an ask `reserve` would take
 * on who asks, and not for a replay (`practiceStore.firstGrantDeployRow`):
 * that is the deploy the scheduled run sends anyway, and it claims the
 * first attempt only, so the scheduled run then does nothing. A failure
 * here is retried by its own scheduled retry, at the usual backoff. The
 * sponsor signs the deploy and the treasury the gift: two source accounts,
 * never one sequence number (`sharedKey` refuses a treasury that is the
 * sponsor).
 *
 * Bounded by this request: the short read bound, and nothing signed after
 * its own first wait (`signBy`, moved to the gift's wait's end once the
 * grant is reserved) or once the ask's part ends. A first attempt stopped
 * before it signed is given back to the scheduled run, which starts it at
 * once (`passkeyAccountStore.giveBackInline`). The ask ends it
 * (`endFirstDeploy`) when its gift is sent, and at any refusal or failure
 * first: a deploy not signed yet is never signed, and one already sent gets
 * one last read of its transaction. If this action stops after the claim,
 * the claim's check takes the attempt over
 * (`passkeyAccountStore.checkInlineDeploy`).
 */
function startFirstDeploy(
  ctx: ActionCtx,
  userId: Id<'users'>,
  sessionId: Id<'authSessions'> | null
): FirstDeploy | undefined {
  const waitMs = deploySendWaitMs()
  if (waitMs === 0) return undefined
  const signBy = Date.now() + waitMs
  const stop = new AbortController()
  let onSigned: (contractId: string) => void = () => {}
  const signed = new Promise<string>((resolve) => (onSigned = resolve))
  const ask: AskBounds = {
    readTimeoutMs: ASK_RPC_TIMEOUT_MS,
    sendTimeoutMs: CHECK_RPC_TIMEOUT_MS,
    signBy,
    stop: stop.signal,
    onSigned: (contractId) => onSigned(contractId),
  }
  const run = ctx
    .runQuery(internal.practiceStore.firstGrantDeployRow, {
      userId,
      ...(sessionId ? { sessionId } : {}),
      passphrase: readChainEnv().passphrase,
      now: Date.now(),
    })
    .then((row) => (row ? deployAccount(ctx, row, { ask }) : undefined))
    .catch((error) => report(ctx, error, false))
  return { stop, ask, signed, run }
}

/** Ends the ask's part of the first deploy, and waits for it to end. */
async function endFirstDeploy(deploy: FirstDeploy | undefined): Promise<void> {
  if (!deploy) return
  deploy.stop.abort()
  await deploy.run
}

function validDeviceKey(key: string): boolean {
  return /^[0-9a-f]{64}$/.test(key) && !/^0+$/.test(key)
}

/** `GiftKey::Raise(id)` or `GiftKey::New(public_key, valid_until)`. */
function giftKeyVal(
  raiseKeyId: number | null,
  devicePublicKey: string | undefined,
  validUntil: number | undefined
): xdr.ScVal {
  if (raiseKeyId !== null) {
    return xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol('Raise'),
      nativeToScVal(raiseKeyId, { type: 'u32' }),
    ])
  }
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('New'),
    xdr.ScVal.scvBytes(Buffer.from(devicePublicKey ?? '', 'hex')),
    nativeToScVal(validUntil, { type: 'u32' }),
  ])
}

async function grantSteps(
  ctx: ActionCtx,
  userId: Id<'users'>,
  g: GrantArgs,
  state: SendState,
  first: { deploy?: FirstDeploy; reads?: EarlyReads }
): Promise<GrantResult> {
  const cfg = practiceConfig()
  // The first grant registers a key that spends on the Tab: never while
  // the Tab's settlement is off (the offer says `none` then too).
  if (g.kind === 'session' && settlementOff(process.env)) {
    refuse('PRACTICE_PAUSED', 'Practice money is paused for now.')
  }
  // Never while the server reads the Tab as the code from before grants.
  if (preGrantWasmSet()) {
    refuse('PRACTICE_NOT_READY', 'The practice treasury is not ready.')
  }
  // The treasury's key is its own, checked before anything else (no network).
  if (sharedKey(cfg.treasuryPublicKey)) {
    refuse('PRACTICE_NOT_READY', 'The practice treasury is not ready.')
  }
  const device = g.devicePublicKey
  if (
    (g.kind !== 'gift' || device !== undefined) &&
    !validDeviceKey(device ?? '')
  ) {
    throw new ConvexError({
      code: 'PRACTICE_INVALID',
      message: 'Invalid device key.',
    })
  }
  // A first grant starts its account's first deploy now, beside the reads
  // and the reservation below: the deploy is then on its way before the
  // gift is ready to sign.
  // Not for a saved first tip: its account is there before its gift.
  if (g.kind === 'session' && !g.savedTipId && !first.deploy) {
    first.deploy = startFirstDeploy(ctx, userId, g.sessionId)
  }
  // A new account's first ask, once per account: its gift's reads start
  // now too (the exception in the rule at the reservation below).
  if (g.kind === 'session' && g.firstAsk && !first.reads) {
    first.reads = earlyTreasuryReads(cfg, g.firstAsk)
  }
  const chain = readChainEnv()
  // Every limit before any network read, except the reads of a new
  // account's first ask, at most once per account: its gift's three reads
  // of the treasury (`earlyTreasuryReads`, only for an ask
  // `practiceStore.markFirstAsk` marked first) run beside this reservation.
  // They claim, sign and count nothing, and a refusal stops them. The
  // reservation first answers the same browser asking again, then needs a
  // current price: the grant's tokens are the cents plus the margin at that
  // price, reusing the tokens already there.
  const reserved = await ctx.runMutation(internal.practiceStore.reserve, {
    userId,
    kind: g.kind,
    ...(g.kind === 'session' && g.gate ? { gate: g.gate } : {}),
    ...(g.kind === 'session' && g.requestId ? { requestId: g.requestId } : {}),
    ...(g.kind === 'session' && g.retryHoldId
      ? { retryHoldId: g.retryHoldId }
      : {}),
    ...(g.kind === 'session' && g.savedTipId
      ? { savedTipId: g.savedTipId }
      : {}),
    ...(g.kind === 'gift' && g.refillFor !== undefined
      ? { refillFor: g.refillFor }
      : {}),
    cents: g.kind === 'key' ? 0 : cfg.giftCents,
    marginPct: cfg.marginPct,
    minGrantStroops: cfg.minGrantStroops.toString(),
    ...(device ? { devicePublicKey: device } : {}),
    ...(g.kind === 'key' && g.renewal ? { renewal: g.renewal } : {}),
    ...(g.kind === 'key' && g.renewOnly ? { renewOnly: true } : {}),
    ...(g.sessionId ? { sessionId: g.sessionId } : {}),
    passphrase: chain.passphrase,
    tabContractId: cfg.tabContractId,
    chainEpoch: chain.chainEpoch,
    dailyBudgetStroops: cfg.dailyBudgetStroops.toString(),
    totalBudgetStroops: cfg.totalBudgetStroops.toString(),
    readerDailyStroops: cfg.readerDailyStroops.toString(),
    readerTotalStroops: cfg.readerTotalStroops.toString(),
    dailyFeeBudgetStroops: cfg.dailyFeeBudgetStroops.toString(),
    keyDays: cfg.keyDays,
    now: Date.now(),
  })
  if ('replay' in reserved) {
    const { replay } = reserved
    if (replay.status !== 'sent' || !replay.txHash) {
      throw new ConvexError({ code: 'PRACTICE_PENDING', message: WAITING })
    }
    // The gift landed and its account did not open: the same answers as
    // before a grant (`practiceStore.reserve`). The gift stays with the
    // address, for the retry that opens it.
    if (replay.account === 'fee' || replay.account === 'failed') {
      throw new ConvexError(ACCOUNT_REFUSALS[replay.account])
    }
    if (replay.account === 'opening') {
      throw new ConvexError({ code: 'PRACTICE_PENDING', message: WAITING })
    }
    return {
      txHash: replay.txHash,
      ledger: replay.ledger ?? 0,
      amount: replay.amount,
      keyId: replay.keyId ?? (replay.kind === 'session' ? 0 : null),
      spendLimit: replay.kind === 'session' ? replay.amount : null,
      validUntil: replay.validUntil,
      ready: await waitForIndex(ctx, replay.ledger ?? 0),
    }
  }
  if ('refused' in reserved) {
    throw new ConvexError({
      code: reserved.refused,
      message:
        reserved.refused === 'PRACTICE_NOT_RENEWABLE'
          ? 'This practice key was not renewed. Nothing changed.'
          : 'This renewal could not be checked. Try again.',
    })
  }
  // A whole gift was already available, or the reservation credited its
  // cents atomically because the existing tokens covered them.
  if (
    'alreadyFull' in reserved ||
    (g.kind === 'gift' &&
      reserved.amount === '0' &&
      reserved.raiseKeyId !== null)
  ) {
    return {
      txHash: '',
      ledger: 0,
      amount: '0',
      keyId: 'alreadyFull' in reserved ? null : reserved.raiseKeyId,
      spendLimit: null,
      validUntil: null,
      ready: true,
    }
  }
  const { grantId, reader, raiseKeyId, newKey, deployed } = reserved
  if (g.kind === 'session') noteStage('grant_reserved')
  const amount = BigInt(reserved.amount)
  const reservation: Reservation = {
    grantId,
    userId,
    kind: g.kind,
    reader,
    amount,
    raiseKeyId,
    newKey,
    devicePublicKey: device ?? null,
  }
  if (!deployed) {
    // Reserved now; prepared at once beside the account's deploy, and
    // signed only after that deploy is signed for its send.
    const waitMs = deploySendWaitMs()
    if (waitMs === 0) {
      // No first wait: every check is scheduled (`sendWhenDeployed`).
      await ctx.scheduler.runAfter(
        deployWaitStep(1),
        internal.practice.sendWhenDeployed,
        { grantId, attempt: 1 }
      )
      throw new ConvexError({ code: 'PRACTICE_PENDING', message: WAITING })
    }
    // The first check runs here, in this action: no other action has to
    // start first, so the grant can be on its way within the deploy's
    // ledger. The second check is scheduled before it, for when it would
    // come after this one, so the send goes on if this action stops; it
    // leaves a reservation signed meanwhile alone.
    const waitEnd = Date.now() + waitMs
    // The deploy may be signed for as long as the gift waits for it.
    if (first.deploy) {
      first.deploy.ask.signBy = Math.max(first.deploy.ask.signBy, waitEnd)
    }
    await ctx.scheduler.runAfter(
      waitMs + deployWaitStep(2),
      internal.practice.sendWhenDeployed,
      { grantId, attempt: 2 }
    )
    // The account's first deploy, started by this ask before its
    // reservation (`startFirstDeploy`), tells the send once it is signed, so
    // the gift is signed with no read in between; a deploy sent by another
    // run is seen by the send's reads (`waitForDeploySend`). The deploy's
    // part ends once the gift's does: this answer comes as soon as it would
    // without the deploy here, plus at most one short read of a deploy
    // already sent.
    let sent: GrantResult
    try {
      sent = await sendGrant(
        ctx,
        cfg,
        reservation,
        state,
        {
          claim: {
            deployBy: waitEnd,
            claimBy: waitEnd,
            rpcTimeoutMs: ASK_RPC_TIMEOUT_MS,
            keepOpen: true,
            ...(first.deploy ? { deploySigned: first.deploy.signed } : {}),
          },
        },
        earlyIfAnswered(first.reads)
      )
    } catch (error) {
      await endFirstDeploy(first.deploy)
      if (await waitAfterUnsent(ctx, grantId, state, error)) {
        throw new ConvexError({ code: 'PRACTICE_PENDING', message: WAITING })
      }
      throw error
    }
    // Sent beside the deploy: until the deploy is recorded no tip can be
    // accepted from the account, so the answer is the one the same browser
    // gets when it asks again (`deviceReplay`).
    const replayNow = () =>
      device
        ? ctx.runQuery(internal.practiceStore.deviceReplay, {
            userId,
            devicePublicKey: device,
            kind: g.kind,
            day: new Date().toISOString().slice(0, 10),
            passphrase: chain.passphrase,
          })
        : Promise.resolve(null)
    // The gift's record and index come at once now, and the deploy beside
    // it, in the same ledger, is often recorded a moment later. While a
    // deploy of this address can still land or be recorded, its record is
    // waited for, at most `DEPLOY_RECORD_WAIT_MS`; the run here goes on
    // reading its result meanwhile. A deploy that cannot land soon is not
    // waited for: the reader's next ask answers. No sleep runs past the
    // bound: the last read starts at it, and only that read ends after it.
    const recordBy = Date.now() + DEPLOY_RECORD_WAIT_MS
    // The ask's part of the deploy, if it started one, ends after this
    // wait (`endFirstDeploy`): until then it reads its own result.
    const deploying: Promise<unknown> = first.deploy?.run ?? Promise.resolve()
    let deployEnded = false
    void deploying.then(() => {
      deployEnded = true
    })
    let now = await replayNow()
    while (
      now?.account === 'opening' &&
      Date.now() < recordBy &&
      (await deployLanding(ctx, reader)) &&
      Date.now() < recordBy
    ) {
      const step = new Promise((resolve) =>
        setTimeout(
          resolve,
          Math.min(DEPLOY_RECORD_POLL_MS, recordBy - Date.now())
        )
      )
      await (deployEnded ? step : Promise.race([deploying, step]))
      now = await replayNow()
    }
    await endFirstDeploy(first.deploy)
    if (now?.account === 'opening' && Date.now() < recordBy) {
      now = await replayNow()
    }
    if (now?.account === 'fee' || now?.account === 'failed') {
      throw new ConvexError(ACCOUNT_REFUSALS[now.account])
    }
    if (now?.account !== 'open') {
      throw new ConvexError({ code: 'PRACTICE_PENDING', message: WAITING })
    }
    return sent
  }
  return sendGrant(
    ctx,
    cfg,
    reservation,
    state,
    undefined,
    earlyIfAnswered(first.reads)
  ).catch((error: unknown) => {
    // In line: the same browser asking again gets this gift. Not queued: it
    // was closed with nothing sent or paid, and a first gift is asked for
    // again, as when it is sent beside its account's deploy.
    if (
      error instanceof WaitsForTurn ||
      (g.kind === 'session' && error instanceof NotQueued)
    )
      throw new ConvexError({ code: 'PRACTICE_PENDING', message: WAITING })
    throw error
  })
}

/** How long a first grant's answer waits for the deploy beside it to be
 * recorded, once the gift is recorded (`grantSteps`). */
const DEPLOY_RECORD_WAIT_MS = 1_500
/** Between two reads of that record. */
const DEPLOY_RECORD_POLL_MS = 150

/** A deploy of this address is on its way (`pending`) or landed (`sent`),
 * and inside its time bound: its record can still come soon. */
async function deployLanding(ctx: ActionCtx, reader: string) {
  const ours = await ctx.runQuery(internal.passkeyAccountStore.ourDeploys, {
    contractId: reader,
  })
  return ours.some(
    (d) =>
      (d.status === 'pending' || d.status === 'sent') &&
      d.maxTime !== null &&
      d.maxTime * 1000 > Date.now()
  )
}

/**
 * Whether the first check run by the ask (`grantFirst`) answers "wait" for
 * a failure: never a refusal that says nothing was sent while the gift can
 * still be on its way.
 * - Not on its way within the wait, or claimed or closed by the second
 *   check: the checks go on.
 * - Not queued by the node (another treasury transaction took its
 *   sequence number, or the node takes no more now): `sendGrant` closed
 *   it with nothing sent and its amount and fee given back, so the
 *   reader's next ask reserves it again.
 * - Nothing signed here, and the second check signed or sent it.
 * - Nothing signed here, and not one of our refusals (a network read that
 *   failed or ran over its bound): the reservation stays open, and the
 *   second check carries on. Logged for the operator.
 */
async function waitAfterUnsent(
  ctx: ActionCtx,
  grantId: Id<'practiceGrants'>,
  state: SendState,
  error: unknown
): Promise<boolean> {
  if (
    error instanceof DeployNotSent ||
    error instanceof ReservationClosed ||
    error instanceof ClaimBusy ||
    error instanceof WaitsForTurn ||
    error instanceof NotQueued
  ) {
    return true
  }
  if (state.signed) return false
  // A read that fails here is no proof that nothing was sent.
  const elsewhere = await ctx
    .runQuery(internal.practiceStore.grantSignedOrSent, { grantId })
    .catch(() => true)
  if (elsewhere) return true
  const code = codeOf(error)
  if (code === 'PRACTICE_BAD_STATE') return true
  if (code !== null) return false
  await report(ctx, error, false)
  return true
}

/** What a first grant answers when its account did not open. */
const ACCOUNT_REFUSALS = {
  fee: {
    code: 'PRACTICE_ACCOUNT_FEE',
    message:
      'Stellar testnet fees are higher than Quilltip can pay right now, so your account did not open.',
  },
  failed: {
    code: 'PRACTICE_ACCOUNT_FAILED',
    message: 'Your account did not open. Try again.',
  },
} as const

/** The account's deploy was not signed within the wait: nothing was signed
 * here either, and the reservation stays open for the next check. */
export class DeployNotSent extends Error {}

/** The reservation was signed or closed by another run meanwhile: that run
 * answers for it, and nothing was signed here. */
class ReservationClosed extends Error {}

/** Another run holds the claim to sign the reservation (`claimToSign`):
 * that run signs it, and nothing was signed here. */
class ClaimBusy extends Error {}

/** Another gift has the treasury's turn (`claimToSign`): nothing was signed,
 * the reservation stays open, and its own turn starts the run that sends it
 * (`sendWhenDeployed`). */
class WaitsForTurn extends Error {}

/**
 * Every grant bounds the treasury read between the final claim and
 * the signature. If the claim itself answers too late, `markSigned`
 * closes the expired claim before signing. The first check, run by the
 * ask itself (`grantFirst`), has the tighter bound, as do the reads of the
 * account's deploy it runs beside the gift, so a hung read cannot hold the
 * reader's page. A read that runs over its bound is a failure that
 * is not a refusal: the ask answers "wait", and the safety-net check
 * carries on. The two runs can still overlap (a slow claim can put the
 * ask's signature after the safety-net check starts): the claim keeps them
 * apart, not the timing.
 *
 * The send and the confirmation reads, after the signature, are bounded by
 * `CHECK_RPC_TIMEOUT_MS` in both runs, and a send whose answer is unknown is
 * followed to its result like any other (`sendAsSource`'s
 * `confirmUnknownSend`): a node that takes the gift but answers late never
 * leaves the reader waiting for the reconciler.
 */
const ASK_RPC_TIMEOUT_MS = 1_500
const CHECK_RPC_TIMEOUT_MS = 10_000

/** How often the send looks for a deploy another run sends. */
const DEPLOY_SEND_POLL_MS = 100

/**
 * Waits until the reserved account's deploy is signed and on its way
 * (`reservedGrant.deploySent`), or until `o.signed` names the reader: the
 * deploy this run started was signed and recorded, so nothing is read for
 * it. Returns whether it waited at all. Throws when nothing may be
 * signed: `DeployNotSent` once `deadline` (ms) has passed or once `o.stop`
 * ends it (the claim beside it failed), or the refusal that closes the
 * reservation.
 */
export async function waitForDeploySend(
  ctx: ActionCtx,
  grantId: Id<'practiceGrants'>,
  deadline: number,
  o: { reader: string; signed?: Promise<string>; stop: AbortSignal }
): Promise<boolean> {
  let seen = false
  let waited = false
  // Settles only for the reader's own deploy: a signal for another address
  // wakes nothing, so the reads keep their pace.
  const signedHere = o.signed?.then((contractId) =>
    contractId === o.reader ? void (seen = true) : new Promise<void>(() => {})
  )
  const stopped = new Promise<void>((resolve) =>
    o.stop.addEventListener('abort', () => resolve(), { once: true })
  )
  // A deploy signed already: seen before the first read.
  await Promise.resolve()
  for (;;) {
    if (seen) return waited
    if (o.stop.aborted) throw new DeployNotSent()
    const r = await ctx.runQuery(internal.practiceStore.reservedGrant, {
      grantId,
      passphrase: readChainEnv().passphrase,
    })
    // Signed by the other check, or closed meanwhile (the reconciler):
    // nothing is signed for it here.
    if (!r) throw new ReservationClosed()
    if (r.gone) refuse('PRACTICE_NOT_PASSKEY', 'The account has moved.')
    if (r.failed) {
      const why = ACCOUNT_REFUSALS[r.feeOverCap ? 'fee' : 'failed']
      refuse(why.code, why.message)
    }
    if (r.deployed || r.deploySent) return waited
    // In line: its turn starts this gift again.
    if (r.waits || Date.now() >= deadline) throw new DeployNotSent()
    waited = true
    await Promise.race([
      new Promise((resolve) => setTimeout(resolve, DEPLOY_SEND_POLL_MS)),
      stopped,
      ...(signedHere ? [signedHere] : []),
    ])
  }
}

/**
 * Claims the reservation for this run to sign (`claimToSign`), with the
 * checks that come right before signing. Throws when nothing may be signed
 * here: `ReservationClosed`, `ClaimBusy`, `WaitsForTurn`, or the refusal that
 * closes it. Returns whether it has the treasury's turn: always, unless it is
 * claimed `beside` a deploy that is not signed yet.
 */
async function claimToSign(
  ctx: ActionCtx,
  grantId: Id<'practiceGrants'>,
  claim: string,
  beside: boolean
): Promise<boolean> {
  const c = await ctx.runMutation(internal.practiceStore.claimToSign, {
    grantId,
    claim,
    ...(beside ? { beside } : {}),
    now: Date.now(),
  })
  if (c.ok) return c.turn !== false
  if (c.why === 'closed') throw new ReservationClosed()
  if (c.why === 'busy') throw new ClaimBusy()
  if (c.why === 'turn') throw new WaitsForTurn()
  refuse(
    c.code,
    c.code === 'SIGN_IN_AGAIN'
      ? 'Sign in again with your passkey.'
      : 'The practice treasury is not ready.'
  )
}

/** No open alert, and the session the grant was asked from still there: both
 * asked at once, and an alert refuses first. */
async function requireGrantable(
  ctx: ActionCtx,
  grantId: Id<'practiceGrants'>
): Promise<void> {
  const live = ctx.runQuery(internal.practiceStore.grantSessionLive, {
    grantId,
  })
  live.catch(() => {})
  // Open alerts, read now: readiness can come from a row checked up to
  // `READINESS_TTL_MS` ago, before an alert opened.
  const alerts = await ctx.runQuery(internal.practiceStore.alertState, {
    now: Date.now(),
  })
  if (alerts.unexplained > 0 || alerts.unindexed > 0) {
    refuse('PRACTICE_NOT_READY', 'The practice treasury is not ready.')
  }
  // The session the grant was asked from, still there: a reader who
  // signed out meanwhile has no device key left in that browser. The gift
  // comes with a new key at their next passkey sign-in.
  if (!(await live)) {
    refuse('SIGN_IN_AGAIN', 'Sign in again with your passkey.')
  }
}

/** A reservation the treasury signs and sends (`sendGrant`). */
type Reservation = {
  grantId: Id<'practiceGrants'>
  userId: Id<'users'>
  kind: GrantArgs['kind']
  reader: string
  amount: bigint
  raiseKeyId: number | null
  newKey: boolean
  devicePublicKey: string | null
}

/**
 * How a run that may overlap another run on the same reservation signs it:
 * only after it claimed it (`claimToSign`), with each network request bounded.
 */
type SendOptions = {
  claim: {
    /** The account is not deployed yet: wait until then (ms) for its
     * deploy to be signed (`waitForDeploySend`). */
    deployBy?: number
    /** Not signed after then (ms): the next check signs it instead. */
    claimBy?: number
    rpcTimeoutMs: number
    /** A failure before signing that is not a refusal leaves the
     * reservation open for the next check, and answers "wait". */
    keepOpen?: boolean
    /** The address whose deploy this run started, once that deploy is
     * signed and recorded (`startFirstDeploy`): no read waits for it. */
    deploySigned?: Promise<string>
  }
}

/**
 * Sends a reserved grant. Its checks (the alerts and the session, readiness,
 * the balance floor) and the call's simulation start at once. With
 * `opts.claim` this run claims the reservation only after both have passed,
 * whose own checks (the alerts and the session, again) are then the last
 * before the signature; with `deployBy` it signs only after the account's
 * deploy is signed (`waitForDeploySend`). The call's hash is recorded
 * (`markSigned`) before it is sent.
 */
async function sendGrant(
  ctx: ActionCtx,
  cfg: Config,
  r: Reservation,
  state: SendState,
  opts?: SendOptions,
  early?: Promise<TreasuryReads | null>
): Promise<GrantResult> {
  const { grantId, reader, raiseKeyId, newKey, amount } = r
  const device = r.devicePublicKey ?? undefined
  const g = { kind: r.kind, devicePublicKey: device } as {
    kind: GrantArgs['kind']
    devicePublicKey: string
  }
  const chain = readChainEnv()
  // Timing lines for a first grant only (`lib/firstTipStages`).
  const stage = (name: FirstTipStage) => {
    if (r.kind === 'session') noteStage(name)
  }
  stage('grant_send_start')
  const claim = randomUUID()
  let validUntil: number | undefined
  let claimed = false
  const hooks: SendHooks = {
    onStage: (name) => stage(`grant_${name}`),
    ...(opts
      ? {
          beforeSign: async () => {
            const { deployBy, claimBy, deploySigned } = opts.claim
            // Asked for only now, after the checks and the simulation: the
            // claim's own checks are the last before the signature.
            // Claimed beside the first look at the deploy: a deploy already
            // signed leaves nothing to wait for. After a wait the claim is
            // taken again, so its checks (the alerts, the session) still
            // come after the wait, right before the signature.
            const endWait = new AbortController()
            const beside = deployBy !== undefined
            const claiming = claimToSign(ctx, grantId, claim, beside).then(
              (turn) => {
                claimed = true
                return turn
              }
            )
            claiming.catch(() => {})
            const waiting =
              deployBy === undefined
                ? undefined
                : waitForDeploySend(ctx, grantId, deployBy, {
                    reader,
                    ...(deploySigned ? { signed: deploySigned } : {}),
                    stop: endWait.signal,
                  })
            waiting?.catch(() => {})
            try {
              // Either one's failure ends the other: the wait stops at once.
              const [waited, turn] = await Promise.all([waiting, claiming])
              if (claimBy !== undefined && Date.now() > claimBy) {
                throw new DeployNotSent()
              }
              if (
                (waited || !turn) &&
                !(await claimToSign(ctx, grantId, claim, beside))
              ) {
                // The deploy that was signed failed meanwhile.
                throw new DeployNotSent()
              }
              stage('grant_claimed')
            } catch (error) {
              // Nothing signed here: a claim taken beside the wait is given
              // back, so the next check need not wait for it to age.
              endWait.abort()
              await Promise.allSettled([waiting, claiming])
              if (claimed) {
                claimed = false
                await ctx
                  .runMutation(internal.practiceStore.releaseClaim, {
                    grantId,
                    claim,
                  })
                  .catch(() => {})
              }
              throw error
            }
          },
        }
      : {
          beforeSign: async () => {
            await claimToSign(ctx, grantId, claim, false)
          },
        }),
    reserveSignature: async (hash, _fee, maxTime) => {
      const result = await ctx.runMutation(internal.practiceStore.markSigned, {
        grantId,
        txHash: hash,
        maxTime,
        ...(validUntil !== undefined ? { validUntil } : {}),
        beforeSign: true,
        claim,
        now: Date.now(),
      })
      if (result === 'expired') {
        refuse(
          'PRACTICE_RETRY_LATER',
          'Practice money could not be checked right now. Nothing was sent.'
        )
      }
      state.signed = true
      state.hash = hash
    },
  }
  try {
    // Again at the send: a send deferred until the deploy
    // (`sendWhenDeployed`) runs minutes after the reservation's checks.
    // Inside the `try`, so a refusal here closes the reservation at once.
    if (preGrantWasmSet() || sharedKey(cfg.treasuryPublicKey)) {
      refuse('PRACTICE_NOT_READY', 'The practice treasury is not ready.')
    }
    const readLimitMs = opts?.claim.rpcTimeoutMs ?? CHECK_RPC_TIMEOUT_MS
    const server = rpcServer(chain.rpcUrl, readLimitMs)
    // The network reads the checks below need, all asked for now, and the
    // backend's own checks beside them. The refusals keep their order: the
    // alerts and the session first, then readiness, then the balance floor,
    // then the simulation's, then the claim's.
    const grantable = requireGrantable(ctx, grantId)
    const readiness = requireReady(ctx, cfg)
    // A first ask's reads, asked beside its reservation
    // (`earlyTreasuryReads`), stand in for these; one that failed is asked
    // again here. Its sequence number is used only where it is read again
    // before signing (`opts`: `beforeSign`, then `rebuild`).
    const pre = early ? await early.catch(() => null) : null
    const or = <T>(asked: Promise<T> | undefined, read: () => Promise<T>) =>
      asked ? asked.catch(() => read()) : read()
    const ledger = () =>
      latestLedger(server, {
        limitMs: readLimitMs,
        within: (limitMs) => rpcServer(chain.rpcUrl, limitMs),
      })
    const latest = newKey ? or(pre?.latest, ledger) : null
    const entry = or(pre?.entry, () =>
      server.getAccountEntry(cfg.treasuryPublicKey)
    )
    const source = or(opts ? pre?.source : undefined, () =>
      server.getAccount(cfg.treasuryPublicKey)
    )
    for (const p of [latest, entry, source, grantable, readiness]) {
      p?.catch(() => {})
    }
    void Promise.allSettled([latest, entry, source]).then(() =>
      stage('grant_read')
    )
    const checks = (async () => {
      await grantable
      await latest
      const warnings = await readiness
      // A gift below the Tab's minimum deposit is refused; a new key for an
      // unspent gift moves no money, so it goes on.
      if (g.kind !== 'key' && warnings.includes('gift_below_min_deposit')) {
        refuse('PRACTICE_NOT_READY', 'The practice treasury is not ready.')
      }
      const balance = BigInt(
        String(((await entry) as unknown as { balance: unknown }).balance)
      )
      if (balance < cfg.minTreasury) {
        // The figures are for operators (the scheduled log), never the caller.
        refuse(
          'PRACTICE_EMPTY',
          `Treasury balance ${balance} is below the floor ${cfg.minTreasury}.`
        )
      }
      stage('grant_checked')
    })()
    checks.catch(() => {})
    const sending = (async () => {
      if (latest) {
        validUntil = (await latest) + cfg.keyDays * DAY_LEDGERS
      }
      const treasury = Keypair.fromSecret(
        process.env.PRACTICE_TREASURY_SECRET?.trim() ?? ''
      )
      const op =
        g.kind === 'session'
          ? firstGrantOp(cfg, {
              reader,
              amount,
              devicePublicKey: g.devicePublicKey,
              validUntil,
            })
          : Operation.invokeContractFunction({
              contract: cfg.tabContractId,
              function: 'grant_gift',
              args: [
                new Address(treasury.publicKey()).toScVal(),
                new Address(reader).toScVal(),
                nativeToScVal(amount, { type: 'i128' }),
                giftKeyVal(raiseKeyId, device, validUntil),
              ],
            })
      return sendAsSource(
        opts
          ? sendsOn(server, rpcServer(chain.rpcUrl, CHECK_RPC_TIMEOUT_MS))
          : server,
        chain.passphrase,
        treasury,
        op,
        GRANT_FEE_CAP,
        // Readiness, one of the checks, also says that the key signing here
        // and the configured address match.
        { ...hooks, signAfter: checks },
        await source,
        { confirmUnknownSend: opts !== undefined }
      )
    })()
    sending.catch(() => {})
    // A refusal by the checks comes before one by the simulation.
    await checks
    const result = await sending
    // The grant is confirmed: `finish` marks it sent and records its cents
    // in one step, before anything returns. Both calls return the granted
    // key's id. `grant_session` lands only on
    // an unused account, so its id is 0.
    const returned = result.returnValue
      ? Number(scValToNative(result.returnValue))
      : null
    const keyId =
      g.kind === 'session' ? (returned ?? 0) : (returned ?? raiseKeyId)
    await ctx.runMutation(internal.practiceStore.finish, {
      grantId,
      txHash: result.hash,
      ...(keyId !== null ? { keyId } : {}),
      ledger: result.ledger,
      now: Date.now(),
    })
    stage('grant_recorded')
    // The next tip needs the index to have applied the grant, so the first
    // press after the grant is not refused: wait for the index here, and,
    // for a first grant, store its own events beside that wait. The first
    // to see the grant indexed answers, and the other is stopped.
    const own =
      g.kind === 'session' &&
      result.applicationOrder !== undefined &&
      result.operationEvents !== undefined
        ? {
            hash: result.hash,
            ledger: result.ledger,
            applicationOrder: result.applicationOrder,
            operationEvents: result.operationEvents,
          }
        : null
    const race = firstTrue([
      (stop) => waitForIndex(ctx, result.ledger, stop),
      ...(own
        ? [(stop: AbortSignal) => indexOwnGrant(ctx, grantId, own, stop)]
        : []),
    ])
    const ready = await race.ready
    // The stopped wait ends at its next check, which can be one
    // `pollEvents`: waited for after the answer is ready, not before it.
    if (state.stopped) state.stopped.push(race.ended)
    else await endStopped([race.ended])
    if (ready) stage('grant_indexed')
    if (!ready) {
      await ctx.scheduler.runAfter(0, internal.chain.indexer.pollEvents, {})
    }
    return {
      txHash: result.hash,
      ledger: result.ledger,
      amount: amount.toString(),
      keyId,
      spendLimit: g.kind === 'session' ? amount.toString() : null,
      validUntil: validUntil ?? null,
      ready,
    }
  } catch (error) {
    // Nothing was signed, and the reservation waits for the next check, or
    // another run answers for it.
    if (
      error instanceof DeployNotSent ||
      error instanceof ReservationClosed ||
      error instanceof ClaimBusy ||
      error instanceof WaitsForTurn
    ) {
      throw error
    }
    const code = codeOf(error)
    // Nothing signed here, and the grant is signed, closed or claimed by
    // another run (`markSigned`): that run answers for it.
    if (!state.signed && code === 'PRACTICE_BAD_STATE') throw error
    // Nothing signed here, and not a refusal (a network read that failed
    // or ran over its bound): the reservation stays open for the next
    // check, which can claim it.
    if (!state.signed && code === null && opts?.claim.keepOpen) {
      if (claimed) {
        await ctx
          .runMutation(internal.practiceStore.releaseClaim, { grantId, claim })
          .catch(() => {})
      }
      throw error
    }
    // A first gift refused for its fee, nothing signed: first tips wait for
    // everyone until the checks find it well under its cap again.
    if (
      code === 'SPONSOR_FEE_OVER_CAP' &&
      r.kind === 'session' &&
      savedTipsEnabled()
    ) {
      await ctx
        .runMutation(internal.sponsorStore.noteGiftFee, {})
        .catch(() => {})
    }
    const tab = tabRefusal(error)
    // A raise the Tab refused at its key cap: the reservation closes with a
    // code that makes the next gift today come with a new key.
    const keyCap = tab === 56 && raiseKeyId !== null
    // Closed here only when the outcome is known: the node refused the
    // envelope, the network answered FAILED, or nothing was signed yet.
    // Anything else after signing waits for the reconciler.
    if (
      code === 'SPONSOR_SEND_REFUSED' ||
      code === 'SPONSOR_TX_FAILED' ||
      !state.signed
    ) {
      // Only this call's own hash is closed by force. A call that signed
      // nothing closes only a reservation nobody signed: the first check
      // (run by `grantFirst`) and its safety-net continuation can overlap,
      // and one may have signed a grant that can still land.
      await ctx.runMutation(internal.practiceStore.fail, {
        grantId,
        error: keyCap ? 'PRACTICE_KEY_CAP' : (code ?? 'PRACTICE_FAILED'),
        ...(state.signed ? { force: true, txHash: state.hash } : {}),
        noFee: error instanceof NotQueued,
        now: Date.now(),
      })
    }
    if (tab !== null) {
      // A refusal by the Tab after the server's own caps passed: the
      // server's settings are above the contract's (operator log only).
      console.error(
        JSON.stringify({
          code: 'PRACTICE_TAB_REFUSED',
          tabCode: tab,
          name: TAB_ERROR_NAMES[tab] ?? 'other',
        })
      )
    }
    // A first grant the Tab refused with `GrantAccountInUse` (49, nothing
    // sent), for a reader whose earlier first grant was closed as unknown.
    // 49 says only that the account is in use (a balance, a key or a
    // withdrawal): the Tab's granted key 0 is what proves that first grant
    // landed. A read; nothing is sent, and no answer is never a proof.
    if (
      tab === 49 &&
      r.kind === 'session' &&
      (await ctx.runQuery(internal.practiceStore.hasUnprovenClosedFirst, {
        userId: r.userId,
      }))
    ) {
      const granted = await readGrantedFirstKey(cfg, r.reader)
      if (granted === true) {
        await ctx.runMutation(internal.practiceStore.recordStartProven, {
          userId: r.userId,
          now: Date.now(),
        })
        throw new ConvexError({
          code: 'PRACTICE_ALREADY_STARTED',
          message: 'Your practice money was already given.',
        })
      }
      if (granted === false) {
        throw new ConvexError({
          code: 'PRACTICE_ACCOUNT_IN_USE',
          message: 'Practice money is not available for this account.',
        })
      }
      throw new ConvexError({
        code: 'PRACTICE_RETRY_LATER',
        message:
          'Practice money could not be checked right now. Nothing was sent.',
      })
    }
    if (keyCap) {
      throw new ConvexError({
        code: 'PRACTICE_KEY_NEEDED',
        message: 'Practice money needs a new device key on this phone.',
      })
    }
    // 56 on anything but a raise can only be a first grant above `key_cap`
    // (a new key is capped, never refused): a settings mismatch.
    const mapped =
      tab === 56
        ? TAB_REFUSALS[53]
        : tab !== null
          ? TAB_REFUSALS[tab]
          : undefined
    if (mapped) throw new ConvexError(mapped)
    throw error
  }
}

/**
 * The Tab's `is_granted_key(reader, 0)`, by simulation (nothing is sent):
 * true when the reader's key 0 was registered by a grant, that is, a first
 * grant landed. Null when the read fails or the node cannot be reached.
 */
async function readGrantedFirstKey(
  cfg: Config,
  reader: string
): Promise<boolean | null> {
  try {
    const chain = readChainEnv()
    const net = rpcServer(chain.rpcUrl)
    const account = await net.getAccount(cfg.treasuryPublicKey)
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: chain.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: cfg.tabContractId,
          function: 'is_granted_key',
          args: [
            new Address(reader).toScVal(),
            nativeToScVal(0, { type: 'u32' }),
          ],
        })
      )
      .setTimeout(60)
      .build()
    const sim = await net.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(sim)) return null
    const retval = (sim as rpc.Api.SimulateTransactionSuccessResponse).result
      ?.retval
    if (!retval) return null
    const value = scValToNative(retval)
    // Only a boolean answers the question; anything else is no answer.
    return typeof value === 'boolean' ? value : null
  } catch {
    return null
  }
}

export {
  DEPLOY_SEND_WAIT_MS,
  DEPLOY_WAIT_CHECKS,
  DEPLOY_WAIT_SHORT_CHECKS,
  DEPLOY_WAIT_SHORT_STEP_MS,
  DEPLOY_WAIT_STEP_MS,
  deployWaitStep,
}

/**
 * Sends a grant reserved before its passkey account's deploy was recorded
 * (internal, scheduled by the grant). The first check prepares the grant
 * while the deploy is prepared and signs it once the deploy is signed for
 * its send (`waitForDeploySend`), so one ledger close can confirm both. Each
 * later check sends it when the deploy is on its way or recorded.
 *
 * With a first wait set (`PRACTICE_DEPLOY_SEND_WAIT_MS`), `grantFirst`
 * runs the first check itself, in its own action, and schedules the second
 * as a safety net for when it would come after that first check. The two
 * can overlap. Each claims the reservation before it signs (`claimToSign`):
 * only the claiming run signs, the other signs nothing and leaves it (the
 * second check looks again later, in case the first stops before it signs).
 * `markSigned` takes one hash, from the claiming run only, and a run that
 * signed nothing never closes a signed reservation.
 *
 * The Tab grants to an address that has no contract yet, and only the
 * granted device key can spend the gift (`passkeyAccountOf`). No tip is
 * accepted before the deploy is recorded: until then the address is not
 * the reader's verified address. A deploy that fails after the gift was sent
 * leaves the gift at that address, where the retry deploys the account.
 *
 * `attempt` 0: started by a turn in the line of the treasury, or of the
 * sponsor for its account (`lib/sponsor/turns.ts`). It waits for the deploy as
 * the first check does, and schedules no check: a gift reserved before its
 * account's deploy has its own, and one that waits in line again gets
 * another turn.
 *
 * A reservation that was signed, finished or failed meanwhile is left
 * alone. An account row that no longer names the address, or a deploy not
 * on its way within the wait, closes the reservation as failed and gives
 * its amount back.
 */
export const sendWhenDeployed = internalAction({
  args: { grantId: v.id('practiceGrants'), attempt: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const state: SendState = { signed: false }
    // Not forced: this run signed nothing when it closes here, so a hash
    // written meanwhile (by the first check `grantFirst` runs) is left to
    // the run that signed it.
    const fail = (error: string) =>
      ctx.runMutation(internal.practiceStore.fail, {
        grantId: args.grantId,
        error,
        now: Date.now(),
      })
    /** The next check, or the end of the wait. */
    const checkAgain = async () => {
      if (args.attempt === 0) return
      if (args.attempt >= DEPLOY_WAIT_CHECKS) {
        return void (await fail('PRACTICE_DEPLOY_WAIT'))
      }
      await ctx.scheduler.runAfter(
        deployWaitStep(args.attempt + 1),
        internal.practice.sendWhenDeployed,
        { grantId: args.grantId, attempt: args.attempt + 1 }
      )
    }
    try {
      const chain = readChainEnv()
      const r = await ctx.runQuery(internal.practiceStore.reservedGrant, {
        grantId: args.grantId,
        passphrase: chain.passphrase,
      })
      if (!r) return
      if (r.gone) return void (await fail('PRACTICE_NOT_PASSKEY'))
      // A deploy that failed: closed now, not after the whole wait.
      if (r.failed) {
        return void (await fail(
          r.feeOverCap ? 'PRACTICE_ACCOUNT_FEE' : 'PRACTICE_ACCOUNT_FAILED'
        ))
      }
      const deployWaitMs = args.attempt <= 1 ? deploySendWaitMs() : 0
      if (r.waits || (!r.deployed && !r.deploySent && deployWaitMs === 0)) {
        return await checkAgain()
      }
      await sendGrant(
        ctx,
        practiceConfig(),
        {
          grantId: args.grantId,
          userId: r.userId,
          kind: r.kind,
          reader: r.reader,
          amount: BigInt(r.amount),
          raiseKeyId: r.raiseKeyId,
          newKey:
            r.kind !== 'gift' ||
            (r.devicePublicKey !== null && r.raiseKeyId === null),
          devicePublicKey: r.devicePublicKey,
        },
        state,
        {
          claim: {
            ...(r.deployed ? {} : { deployBy: Date.now() + deployWaitMs }),
            rpcTimeoutMs: CHECK_RPC_TIMEOUT_MS,
          },
        }
      )
      // Sent and indexed: the first tip held for this gift is accepted now
      // (it waits for the account's record if that is still to come).
      if (r.kind === 'session' && r.devicePublicKey) {
        await acceptGiftHold(ctx, r.userId, r.devicePublicKey)
      }
    } catch (error) {
      // Not on its way yet, in line, or claimed by the first check, which can
      // still stop before it signs: the next check looks again.
      if (
        error instanceof DeployNotSent ||
        error instanceof ClaimBusy ||
        error instanceof WaitsForTurn
      ) {
        return await checkAgain()
      }
      // The first check signed it meanwhile: that run sends it.
      if (error instanceof ReservationClosed) return
      if (!state.signed && codeOf(error) === 'PRACTICE_BAD_STATE') return
      // `sendGrant` closes what it knows; the rest is for the operator log.
      if (!state.signed) await fail(codeOf(error) ?? 'PRACTICE_FAILED')
      await report(ctx, error, state.signed)
    }
  },
})

/**
 * The first tip held for a first gift now sent and indexed: accepted now.
 * Never changes the gift's own answer: a hold not accepted here is asked
 * again by its own check.
 */
async function acceptGiftHold(
  ctx: ActionCtx,
  userId: Id<'users'>,
  devicePublicKey: string
): Promise<void> {
  try {
    const holdId = await ctx.runQuery(internal.firstTips.holdForGift, {
      userId,
      devicePublicKey,
    })
    if (holdId) await acceptHold(ctx, { holdId })
  } catch {
    // The hold's check accepts it within its life.
  }
}

/**
 * Asks again for the first gift of a held first tip whose gift the network
 * did not queue, as an open page asks (internal, scheduled by
 * `firstTips.check` a bounded number of times): under the hold's own
 * session and device key, through the same reservation, which answers the
 * same grant to every ask. Sent and indexed, the hold is accepted; refused
 * for good, it fails. Anything else leaves it to its next check.
 */
export const askGiftAgain = internalAction({
  args: { holdId: v.id('firstTipHolds') },
  handler: async (ctx, args): Promise<void> => {
    const ask = await ctx.runQuery(internal.firstTips.giftAsk, args)
    if (!ask) return
    let granted: GrantResult
    try {
      granted = await grant(ctx, ask.userId, {
        kind: 'session',
        retryHoldId: args.holdId,
        devicePublicKey: ask.devicePublicKey,
        sessionId: ask.sessionId,
      })
    } catch (error) {
      const code = codeOf(error)
      if (code !== null && !GIFT_WAIT_CODES.has(code)) {
        await ctx.runMutation(internal.firstTips.failHold, {
          holdId: args.holdId,
          failure: code,
        })
      }
      return
    }
    if (granted.ready) await acceptHold(ctx, args)
  },
})

/** The most one run for a saved first tip takes: well inside an action's ten
 * minutes, which its row allows for (`RUN_MS`). */
const SAVED_RUN_LIMIT_MS = 7 * 60_000
/** Between two looks at something of the tip that is on its way, and how
 * many looks one run makes. */
const SAVED_LOOK_MS = 2_000
const SAVED_LOOKS = 45

/**
 * Whether a first gift to this reader fits its fee cap now, by simulation:
 * nothing is signed, sent or counted.
 */
async function probeFirstGift(
  ctx: ActionCtx,
  cfg: Config,
  to: { reader: string; devicePublicKey: string }
): Promise<FeeProbe> {
  const chain = readChainEnv()
  const price = await ctx.runQuery(api.xlmPrice.getCachedXlmPrice, {})
  const secret = process.env.PRACTICE_TREASURY_SECRET?.trim() ?? ''
  if (!price || !StrKey.isValidEd25519SecretSeed(secret)) return 'not_simulated'
  try {
    const net = rpcServer(chain.rpcUrl, CHECK_RPC_TIMEOUT_MS)
    const ledger = await latestLedger(net)
    return await probeFee(
      net,
      chain.passphrase,
      Keypair.fromSecret(secret),
      firstGrantOp(cfg, {
        reader: to.reader,
        amount: tokensFor(cfg.giftCents, price.priceUsd, cfg.marginPct),
        devicePublicKey: to.devicePublicKey,
        validUntil: ledger + cfg.keyDays * DAY_LEDGERS,
      }),
      GRANT_FEE_CAP
    )
  } catch {
    return 'not_simulated'
  }
}

/**
 * Sends one saved first tip (internal, started by `savedTips.startNext`, one
 * run at a time): makes the account if it is not there, gives the first gift
 * and accepts the tip, each only when `savedTips.step` says so after all of
 * the tip's checks. The gift's fee is simulated for this reader before the
 * account is made and again before the gift is reserved, so nothing is spent
 * on a tip whose next step costs too much. What does not succeed now waits
 * for a later run; only a refusal that can never change ends the tip.
 */
export const sendSaved = internalAction({
  args: { tipId: v.id('savedTips') },
  handler: async (ctx, { tipId }): Promise<void> => {
    const until = Date.now() + SAVED_RUN_LIMIT_MS
    const wait = async (why: string): Promise<void> => {
      await ctx.runMutation(internal.savedTips.waitMore, { tipId, why })
    }
    const tried = new Set<string>()
    let looks = 0
    try {
      while (Date.now() < until) {
        const next = await ctx.runMutation(internal.savedTips.step, { tipId })
        if (next.do === 'stop') return
        if (next.do === 'wait') return await wait(next.why)
        if (next.do === 'look') {
          if (looks >= SAVED_LOOKS) return await wait(next.why)
          // The index is asked for the gift once, whenever that comes.
          if (next.why === 'index' && !tried.has('index')) {
            tried.add('index')
            await ctx.scheduler.runAfter(
              0,
              internal.chain.indexer.pollEvents,
              {}
            )
          }
          looks += 1
          await new Promise((r) => setTimeout(r, SAVED_LOOK_MS))
          continue
        }
        // Each step once in a run: one that changed nothing is not repeated.
        if (tried.has(next.do)) return await wait(next.do)
        tried.add(next.do)
        if (next.do === 'accept') {
          const answer = await ctx.runMutation(internal.savedTips.accept, {
            tipId,
          })
          if (answer.status === 'wait') await wait(answer.why)
          return
        }
        const cfg = practiceConfig()
        await requireReady(ctx, cfg)
        const fee = await probeFirstGift(ctx, cfg, next)
        if (fee === 'over_cap') {
          await ctx.runMutation(internal.sponsorStore.noteGiftFee, {})
          return await wait('fee')
        }
        if (fee === 'not_simulated') return await wait('network')
        if (next.do === 'deploy') {
          await deployAccount(ctx, next.credential)
          continue
        }
        try {
          await grant(ctx, next.userId, {
            kind: 'session',
            savedTipId: tipId,
            devicePublicKey: next.devicePublicKey,
            sessionId: next.sessionId,
          })
        } catch (error) {
          // Signed and not confirmed yet: the next steps look for it.
          if (!GIFT_WAIT_CODES.has(codeOf(error) ?? '')) throw error
        }
      }
      await wait('time')
    } catch (error) {
      const code = codeOf(error)
      if (endsSavedTip(code)) {
        await ctx.runMutation(internal.savedTips.endOne, {
          tipId,
          reason: code!,
        })
        return
      }
      await wait(code ?? 'error')
      if (code === null) await report(ctx, error, false)
    }
  },
})

/**
 * The Tab's grant refusals (`TabError` 53 to 57) as the server's own: what
 * the reservation would have refused had it known the Tab's limits.
 */
const TAB_REFUSALS: Record<number, PracticeErrorData> = {
  53: {
    code: 'PRACTICE_NOT_READY',
    message: 'The practice treasury is not ready.',
  },
  54: {
    code: 'PRACTICE_BUSY',
    message: "Today's practice money is given out. Come back tomorrow.",
  },
  55: {
    code: 'PRACTICE_CAP_REACHED',
    message: 'You have had all the practice money there is for now.',
  },
  57: {
    code: 'PRACTICE_NOT_READY',
    message: 'The practice treasury is not ready.',
  },
}

/** The names of the Tab's grant refusals (`TabError`). */
const TAB_ERROR_NAMES: Record<number, string> = {
  49: 'GrantAccountInUse',
  53: 'GrantLimitsUnset',
  54: 'GrantDailyCapReached',
  55: 'GrantReaderCapReached',
  56: 'GrantKeyCapExceeded',
  57: 'InvalidGrantLimits',
}

/** The Tab's contract error code in a refused simulation or transaction, or null. */
function tabRefusal(error: unknown): number | null {
  const code = codeOf(error)
  if (code !== 'SPONSOR_SIMULATION_FAILED' && code !== 'SPONSOR_TX_FAILED') {
    return null
  }
  const text = error instanceof Error ? error.message : String(error)
  const m = /Error\(Contract, #(\d+)\)/.exec(text)
  return m ? Number(m[1]) : null
}

/** How long a warm-up holds its process: two asked in the same moment still
 * overlap, so they need two. Short, because every Node action shares one
 * number of places and anyone can ask for this one. */
const WARM_HOLD_MS = 40

/** The most a process's first warm-up takes, its first work included; and,
 * inside it, the most its read of the node takes (that request is aborted
 * then). */
const WARM_FIRST_MS = 950
const WARM_FIRST_READ_MS = 900

/**
 * A process's first work, so the first gift in it does not wait for it: one
 * plain query and one read of the node, through the same two clients a gift
 * uses. Their first use is what costs, not their answers, which are not
 * looked at. Reads only: nothing is written, scheduled or signed. Never
 * throws, and never waits past WARM_FIRST_MS.
 */
async function firstWork(ctx: ActionCtx): Promise<void> {
  const start = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((end) => {
    timer = setTimeout(end, WARM_FIRST_MS, false)
  })
  const reads = Promise.allSettled([
    ctx.runQuery(api.xlmPrice.getCachedXlmPrice, {}),
    (async () =>
      rpcServer(readChainEnv().rpcUrl, WARM_FIRST_READ_MS).getHealth())(),
  ]).then((ends) => ends.every((end) => end.status === 'fulfilled'))
  const ok = await Promise.race([reads, late])
  clearTimeout(timer)
  noteStage('warm_first_work', undefined, { ok, ms: Date.now() - start })
}

/**
 * Starts server processes ahead of a first tip: the page asks for two at
 * once on a sign that a signed-out reader is about to tip, so the gift ask
 * and the account's deploy can each find one started. It is in this module,
 * beside `grantFirst` (which imports the deploy's code), so it runs from the
 * same code as both. No arguments, and nothing written. The first call in a
 * process also does that process's first work (`firstWork`), once; every
 * other call only holds. It answers its process's mark: while no process
 * exists, both calls can wait for the same starting one and run in it one
 * after the other. The page then sees one mark twice, and asks for two once
 * more.
 */
export const warm = action({
  args: {},
  handler: async (ctx): Promise<{ process: string }> => {
    freshProcess()
    const held = new Promise((resolve) => setTimeout(resolve, WARM_HOLD_MS))
    if (takeFirstWork()) await firstWork(ctx)
    await held
    return { process: processMark() }
  },
})

/**
 * The first practice money, with this device's key capped at the gift. The
 * device key is taken only from a session the reader's passkey made in the
 * last ten minutes (`practiceStore.reserve`), and never while the Tab's
 * settlement is off.
 */
export const grantFirst = action({
  args: {
    gate: firstGate,
    devicePublicKey: v.string(),
    extractable: v.optional(v.boolean()),
    /**
     * The first tip's fields, as the page would send them to
     * `tabs.prepareTip` with this request id. Nothing is written for the
     * tip before the grant is sent and indexed. Taken as any value, so a
     * bad one never refuses the gift: it is dropped (`parseTipFields`).
     */
    tip: v.optional(v.any()),
    /** The reader who pressed: another caller is refused with nothing
     * written (`lib/forAccount.ts`). */
    forAccount: forAccountArg,
  },
  handler: async (ctx, args): Promise<GrantResult> => {
    noteStage('grant_entered', freshProcess())
    // The caller, its session and the first-ask mark, asked at once. The
    // mark is asked only with a key the checks below pass, so an ask they
    // refuse never takes it; a signed-out caller is never marked.
    const passphrase = chainPassphrase()
    const mark =
      passphrase !== null &&
      args.extractable === false &&
      validDeviceKey(args.devicePublicKey)
        ? ctx.runMutation(internal.practiceStore.markFirstAsk, {
            passphrase,
            now: Date.now(),
            forAccount: args.forAccount,
          })
        : null
    mark?.catch(() => {})
    let caller: [Id<'users'>, Id<'authSessions'> | null]
    try {
      const identity = await requireCaller(ctx)
      requireForAccount(identity.userId, args.forAccount)
      noteStage('grant_user_known')
      caller = [identity.userId, identity.sessionId]
      requireProtectedKey(args.extractable)
    } catch (error) {
      // A refused caller answers once its mark has: no mutation of this
      // ask outlives its answer (for a signed-out caller the mark reads
      // nothing and answers `no`).
      await mark?.catch(() => {})
      if (error instanceof ConvexError && error.data?.code === 'SIGN_IN_AGAIN')
        throw new ConvexError({
          code: 'SIGN_IN_AGAIN',
          message: 'Sign in again with your passkey.',
        })
      throw error
    }
    const [userId, sessionId] = caller
    noteStage('grant_key_checked')
    noteStage('grant_asked')
    // Waited for last, after the tip's prepare, whatever the answer: the
    // mark, which a refusal or a replay can be ready before, and the calls
    // the grant stopped.
    const stopped: Promise<unknown>[] = mark ? [mark.catch(() => {})] : []
    const tip = parseTipFields(args.tip)
    try {
      let granted: GrantResult
      try {
        granted = await grant(
          ctx,
          userId,
          {
            kind: 'session',
            gate: args.gate,
            requestId:
              tip && validRequestId(tip.requestId) ? tip.requestId : undefined,
            devicePublicKey: args.devicePublicKey,
            sessionId,
            // A mark that failed only means no early reads.
            firstAsk: mark
              ? mark.catch((): FirstAsk => 'no')
              : Promise.resolve<FirstAsk>('no'),
          },
          stopped
        )
      } catch (error) {
        // Refused for good: the first tip held for this press can never be
        // backed, so it fails now. An answer that says "wait", or none,
        // leaves it to the gift.
        const code = codeOf(error)
        if (tip && code !== null && !GIFT_WAIT_CODES.has(code)) {
          await ctx
            .runQuery(internal.firstTips.holdOf, {
              userId,
              requestId: tip.requestId,
            })
            .then(
              (held) =>
                held &&
                ctx.runMutation(internal.firstTips.failHold, {
                  holdId: held.holdId,
                  failure: code,
                })
            )
            // Its own check ends it within its life.
            .catch(() => {})
        }
        throw error
      }
      if (!tip) return granted
      // Never race a signing device with a second prepare. If the page
      // did not sign, it can still prepare normally after releasing.
      const held = await ctx.runQuery(internal.firstTips.holdOf, {
        userId,
        requestId: tip.requestId,
      })
      if (held) {
        if (held.status === 'unsigned') return granted
        const answer: AcceptAnswer =
          held.status === 'failed'
            ? { status: 'failed', failure: held.failure ?? 'HOLD_FAILED' }
            : await acceptHold(ctx, { holdId: held.holdId }).catch(
                (): AcceptAnswer => ({ status: 'waiting', why: 'error' })
              )
        // Follow the original receipt through firstTips.state. A receipt
        // that closed after acceptance cannot promise a reader no charge,
        // nor can a receipt that this database may only lack.
        if (
          answer.status === 'none' ||
          (answer.status === 'failed' &&
            (held.endIsUntold || answer.failure === 'TAB_NOT_ACCEPTED'))
        )
          return { ...granted, hold: 'waiting' }
        return { ...granted, hold: answer.status }
      }
      if (!granted.ready || granted.keyId === null) return granted
      try {
        const prepared = await ctx.runMutation(
          internal.practiceStore.prepareFirstTip,
          { ...tip, userId, keyId: granted.keyId }
        )
        if ('accepted' in prepared) return { ...granted, accepted: prepared }
        noteStage('grant_tip_prepared')
        return { ...granted, prepared }
      } catch (error) {
        const code = tip.pressId === undefined ? null : codeOf(error)
        if (code === null) return granted
        const tipRevision =
          error instanceof ConvexError ? error.data?.tipRevision : undefined
        return {
          ...granted,
          tipRefused: {
            code,
            ...(typeof tipRevision === 'string' ? { tipRevision } : {}),
          },
        }
      }
    } finally {
      await endStopped(stopped)
    }
  },
})

/**
 * Practice money again. The balance's refillFor binds this press to the
 * newest live granted key. Older callers retain their daily limit and
 * may present a new key with the original passkey consent.
 */
export const grantDaily = action({
  args: {
    refillFor: v.optional(v.string()),
    devicePublicKey: v.optional(v.string()),
    extractable: v.optional(v.boolean()),
    /** As in `grantFirst`. */
    forAccount: forAccountArg,
  },
  handler: async (ctx, args): Promise<GrantResult> => {
    const { userId, sessionId } = await requireCaller(ctx)
    requireForAccount(userId, args.forAccount)
    if (args.devicePublicKey !== undefined)
      requireProtectedKey(args.extractable)
    return grant(ctx, userId, {
      kind: 'gift',
      refillFor: args.refillFor,
      ...(args.devicePublicKey
        ? { devicePublicKey: args.devicePublicKey }
        : {}),
      sessionId,
    })
  },
})

/**
 * A new granted key for the unspent gift, with no money: the device key the
 * browser presents, for the signed-in reader's own passkey account. With
 * `renewal`, it renews this browser's granted key that ends within a day,
 * or ended at most `PRACTICE_KEY_DAYS` ago, and does not count as a new
 * phone: the previous device key signs
 * `renewalMessage` (`lib/balance/renewal.ts`) over the new key and a fresh
 * `practiceStore.renewalChallenge`.
 */
export const grantKey = action({
  args: {
    devicePublicKey: v.string(),
    extractable: v.optional(v.boolean()),
    renewal: v.optional(
      v.object({
        replaces: v.number(),
        nonce: v.string(),
        signature: v.string(),
      })
    ),
    /**
     * Only a renewal: with it, a request that is not a proven renewal of a
     * renewable key (none, already replaced, not due, or ended more than
     * `PRACTICE_KEY_DAYS` ago) is refused with `PRACTICE_NOT_RENEWABLE`,
     * and never registers a key as a new phone. The quiet renewal sends it.
     */
    renewOnly: v.optional(v.boolean()),
    /** As in `grantFirst`. */
    forAccount: forAccountArg,
  },
  handler: async (ctx, args): Promise<GrantResult> => {
    const { userId, sessionId } = await requireCaller(ctx)
    // A page opened before the rule has no words for the code of a wrong
    // account at this press: it shows its own sentence for a pause, and stops.
    requireForAccount(userId, args.forAccount, 'PRACTICE_PAUSED')
    requireProtectedKey(args.extractable)
    return grant(ctx, userId, {
      kind: 'key',
      devicePublicKey: args.devicePublicKey,
      ...(args.renewal ? { renewal: args.renewal } : {}),
      ...(args.renewOnly ? { renewOnly: true } : {}),
      sessionId,
    })
  },
})

/** A pending grant with no hash after this long was never signed. */
export const NO_HASH_AFTER_MS = 10 * 60_000

/**
 * Closes open grants from the network's answer: SUCCESS finishes it; FAILED
 * fails it; not found fails it only once the node's latest ledger closed
 * after the grant's upper time bound. A grant with no hash was never signed
 * (the hash is stored before the send) and fails after `NO_HASH_AFTER_MS`.
 * It runs while grants are off too, so no grant stays open. Each run also
 * logs `PRACTICE_GRANT_NOT_INDEXED` while a sent grant's event has not been
 * indexed after `practiceStore.INDEX_WAIT_MS`.
 */
export const reconcile = internalAction({
  args: {},
  handler: async (ctx): Promise<{ checked: number }> => {
    let rpcUrl: string
    try {
      rpcUrl = readChainEnv().rpcUrl
    } catch {
      return { checked: 0 }
    }
    const now = Date.now()
    // A sent grant the indexer never saw, after `INDEX_WAIT_MS`.
    const alerts = await ctx.runQuery(internal.practiceStore.alertState, {
      now,
    })
    if (alerts.unindexed > 0) {
      console.error(
        JSON.stringify({
          code: 'PRACTICE_GRANT_NOT_INDEXED',
          txHashes: alerts.unindexedHashes,
        })
      )
    }
    const open = await ctx.runQuery(internal.practiceStore.openGrants, {
      now,
      olderThanMs: 30_000,
    })
    if (open.length === 0) return { checked: 0 }
    const server = rpcServer(rpcUrl)
    for (const p of open) {
      if (!p.txHash) {
        if (now - p.updatedAt >= NO_HASH_AFTER_MS) {
          // Not forced: a hash written since the read above means the send
          // signed it meanwhile, and `fail` then leaves it to the next run.
          await ctx.runMutation(internal.practiceStore.fail, {
            grantId: p.grantId,
            error: 'PRACTICE_NOT_SIGNED',
            now: Date.now(),
          })
        }
        continue
      }
      let r: Awaited<ReturnType<typeof lookupSent>>
      try {
        r = await lookupSent(server, p.txHash)
      } catch {
        continue
      }
      if (r.status === 'SUCCESS') {
        await ctx.runMutation(internal.practiceStore.finish, {
          grantId: p.grantId,
          txHash: p.txHash,
          // `grant_session` lands only on an unused account: its key is 0.
          // A new key's id is in the index (`SessionGranted`).
          ...(p.kind === 'session' ? { keyId: 0 } : {}),
          now: Date.now(),
        })
      } else if (
        r.status === 'FAILED' ||
        (r.status === 'NOT_FOUND' && knownNotLanded(r, p))
      ) {
        await ctx.runMutation(internal.practiceStore.fail, {
          grantId: p.grantId,
          error:
            r.status === 'FAILED' ? 'SPONSOR_TX_FAILED' : 'PRACTICE_NOT_LANDED',
          force: true,
          txHash: p.txHash,
          now: Date.now(),
        })
      }
    }
    return { checked: open.length }
  },
})
