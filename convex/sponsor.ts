'use node'
/**
 * The fee sponsor: the transaction source and fee payer for calls that a
 * passkey account (a contract address, which cannot be a source) authorizes
 * with its own signature. It is never a signer on a reader's account.
 *
 * - `prepare` (signed in): one balance call on the Tab for the caller's own
 *   passkey account, built from typed arguments, simulated and checked;
 *   returns the entries the passkey signs as a `PreparedBalanceCall`
 *   (`lib/balance/signer.ts`).
 * - `submit` (signed in): the signed entries must be the prepared ones; it
 *   re-simulates with the real signatures, checks the fee cap on the
 *   envelope it signs, records the hash, signs as source and sends.
 * - `prepareArticleRegistration` and `submitArticleRegistration` (signed
 *   in): the same pair for `Core.register_article` of the caller's own
 *   published article, with the caller's deployed passkey account as author
 *   and no shares, built only from the server's anchor
 *   (`sponsorStore.reserveRegistration`). The interface for the page is
 *   `TurnOnTipsServer` (`lib/passkey/turnOnTips.ts`).
 * - `deployAccount` (internal): a passkey account's birth through the
 *   allowlisted deployer and WASM; called after a verified registration.
 * - `reconcile` (internal, cron): closes requests from the network's answer.
 * - `checkReadiness` (internal, cron): the readiness check below.
 *
 * Order of checks: sign-in; `sponsorConfig` (testnet guard, `SPONSOR_ENABLED`,
 * contracts, account code, verifier, public address); the arguments; the
 * per-user and global limits; readiness (the first point where the secret is
 * read); then signing.
 *
 * Readiness fails closed: the secret parses and derives `SPONSOR_PUBLIC_KEY`
 * (the sponsor is also the deployer of passkey accounts); the account holds
 * more than the floor;
 * the allowlisted account code exists on the network; and a transaction
 * signed by the sponsor simulates the Tab's `config`, whose token must be
 * `TOKEN_CONTRACT_ID`. Entries refuse (`SPONSOR_NOT_READY`) unless the latest
 * check for the current settings and key passed within `READINESS_TTL_MS`.
 * One caller at a time runs a stale check (a lease); others wait for it.
 * A new account's deploy is simulated too: over its fee cap, or refused, is
 * a warning that stops the offer of practice money (`FIRST_TIP_STOPS`), not
 * the calls of readers who have an account.
 *
 * What a public caller can see: a code and a fixed sentence per code
 * (`lib/sponsor/clientError.ts`). The public entries log codes only; the
 * detail of an error goes to a scheduled internal function
 * (`sponsorStore.logDetail`), because a development deployment returns a
 * function's log lines to its caller.
 */
import { fundingAppliedOf } from './lib/chain/fundingApplied'
import { createBackendRpcClient, withinMs } from './lib/chain/rpc'
import { FUNDING_CHECK, heldForReview } from './lib/sponsor/fundingQueue'
import {
  claimed,
  reviewPlan,
  reviewResult,
} from './lib/sponsor/fundingCheckArgs'
import { asAdd, type Add } from './lib/sponsor/fundingStore'
import { readAdd } from './lib/sponsor/fundingRun'
import { getAuthUserId } from './lib/liveSession'
import {
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  BASE_FEE,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { createHash, randomBytes } from 'node:crypto'
import { ConvexError, v, type Infer } from 'convex/values'
import { internal } from './_generated/api'
import { action, internalAction, type ActionCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { readChainEnv, requireChainV2Enabled } from './lib/chain/env'
import { requireProtectedKey } from './lib/chain/keyProtection'
import { savedTipsEnabled } from './lib/chain/savedTip'
import { calmFee } from './lib/feeWait'
import { noteStage } from './lib/firstTipStages'
import {
  ARTICLE_STORE_CODES,
  codeOf,
  errorDetail,
  toClientError,
  writeDetail,
  type SponsorErrorData,
} from './lib/sponsor/clientError'
import { deployPayload, newAccountSalt } from './lib/passkey/account'
import type { PreparedBalanceCall } from '../lib/balance/signer'
import {
  DEPLOY_RESOURCE_FEE_CAP,
  NotQueued,
  READINESS_TTL_MS,
  SponsorRefusal,
  checkSpec,
  commitStroops,
  refuse,
  sponsorConfig,
  sponsorSecret,
  type BalanceCallSpec,
  type CoreCallSpec,
  type SponsorConfig,
  type SponsoredCall,
} from './lib/sponsor/policy'
import {
  SUGGESTED_EXPIRY_LEDGERS,
  knownNotLanded,
  lookupSent,
  probeFee,
  runDeploy,
  runPrepare,
  runSubmit,
  sendsOn,
  stoppable,
  storedSponsoredKey,
  type SendHooks,
  type SponsorDeps,
} from './lib/sponsor/run'

/** Codes whose own sentences were written for the client (store refusals). */
const STORE_CODES = new Set([
  'NOT_SIGNED_IN',
  'SPONSOR_BUDGET_REACHED',
  'SPONSOR_RATE_LIMITED',
  'SPONSOR_EXPIRED',
  'SPONSOR_UNKNOWN_REQUEST',
  'SPONSOR_BAD_STATE',
  'SPONSOR_READER_NOT_PASSKEY',
  ...ARTICLE_STORE_CODES,
])

/**
 * The one way a public entry reports an error: the code alone in its own
 * log line, the detail to the scheduled operator log, and a code with a
 * fixed sentence to the caller.
 */
async function report(
  ctx: ActionCtx,
  error: unknown,
  signed: boolean
): Promise<ConvexError<SponsorErrorData>> {
  const client = toClientError(error, signed)
  const code = codeOf(error)
  if (!code || !STORE_CODES.has(code)) {
    const { detail } = errorDetail(error)
    console.error(`[sponsor] ${client.data.code}`)
    try {
      await ctx.scheduler.runAfter(0, internal.sponsorStore.logDetail, {
        source: 'sponsor',
        code: code ?? 'unclassified',
        detail,
      })
    } catch {
      // The caller's answer does not depend on the operator log.
    }
  }
  return client
}

async function requireUser(ctx: ActionCtx): Promise<Id<'users'>> {
  const userId = await getAuthUserId(ctx)
  if (!userId) {
    throw new ConvexError({ code: 'NOT_SIGNED_IN', message: 'Sign in first.' })
  }
  return userId
}

type Settings = { cfg: SponsorConfig; passphrase: string; rpcUrl: string }

/** The guarded settings, without the secret. Throws raw; callers report. */
function settings(): Settings {
  try {
    const cfg = sponsorConfig()
    const chain = readChainEnv()
    return { cfg, passphrase: chain.passphrase, rpcUrl: chain.rpcUrl }
  } catch (error) {
    if (error instanceof SponsorRefusal || error instanceof ConvexError)
      throw error
    throw new SponsorRefusal('SPONSOR_CONFIG_INVALID', String(error))
  }
}

/** `timeoutMs` bounds each request; without it a request has no bound. */
function server(rpcUrl: string, timeoutMs?: number): rpc.Server {
  return new rpc.Server(rpcUrl, {
    allowHttp: rpcUrl.startsWith('http://'),
    ...(timeoutMs ? { timeout: timeoutMs } : {}),
  })
}

/** Reads the key for signing, after the settings, limits and readiness passed. */
function deps(s: Settings): SponsorDeps {
  return {
    cfg: s.cfg,
    passphrase: s.passphrase,
    server: server(s.rpcUrl),
    sponsor: Keypair.fromSecret(sponsorSecret()),
  }
}

// ----- Readiness -----

type Readiness = {
  ready: boolean
  failed: string[]
  warnings: string[]
  fingerprint: string
  /** What the sponsor can pay above its floor, if read: with saved first
   * tips on only (`lib/savedShare.ts`). */
  spendable?: string
}

/** The public address the configured secret derives, or null when it does not parse. */
function derivedPublicKey(): string | null {
  const raw = process.env.SPONSOR_SECRET?.trim() ?? ''
  return StrKey.isValidEd25519SecretSeed(raw)
    ? Keypair.fromSecret(raw).publicKey()
    : null
}

/**
 * A hash of the settings and of the key the secret derives (its public
 * address). No digest of the secret itself is stored anywhere.
 */
function fingerprint(s: Settings, derived: string | null): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        tab: s.cfg.tabContractId,
        token: s.cfg.tokenContractId,
        wasm: s.cfg.accountWasmHash,
        verifier: s.cfg.accountVerifier,
        publicKey: s.cfg.publicKey,
        floor: s.cfg.minBalanceStroops.toString(),
        rpc: s.rpcUrl,
        key: derived ?? 'invalid',
      })
    )
    .digest('hex')
}

/** Any valid P-256 public key (the curve's base point), for the probe only. */
const PROBE_PUBLIC_KEY =
  '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296' +
  '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'

/** The creation of an account nobody has, to learn what one costs now. */
function probeDeploy(s: Settings) {
  const payload = deployPayload(
    {
      // As long as the longest credential ids in common use: the fee grows
      // with the id's length.
      credentialId: randomBytes(64).toString('base64url'),
      publicKeyRaw: PROBE_PUBLIC_KEY,
      salt: newAccountSalt(),
      deployer: s.cfg.publicKey,
    },
    {
      wasmHash: s.cfg.accountWasmHash ?? '',
      verifier: s.cfg.accountVerifier ?? '',
      passphrase: s.passphrase,
      deployer: s.cfg.publicKey,
    }
  )
  return Operation.invokeHostFunction({
    func: xdr.HostFunction.fromXDR(payload.func, 'base64'),
    auth: payload.auth.map((a) =>
      xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64')
    ),
  })
}

/**
 * The readiness check itself. Records causes by name only; never the
 * secret, anything derived from it, or an RPC answer. The one amount is what
 * the sponsor can pay above its floor, with saved first tips on.
 */
async function checkSigner(
  s: Settings,
  derived: string | null
): Promise<Readiness & { lastCall?: true }> {
  const failed: string[] = []
  const warnings: string[] = []
  const fp = fingerprint(s, derived)
  if (derived === null) {
    return {
      ready: false,
      failed: ['secret_invalid'],
      warnings,
      fingerprint: fp,
    }
  }
  if (derived !== s.cfg.publicKey) {
    return {
      ready: false,
      failed: ['secret_mismatch'],
      warnings,
      fingerprint: fp,
    }
  }
  const key = Keypair.fromSecret(sponsorSecret())
  const net = server(s.rpcUrl)
  let spendable: string | undefined
  try {
    const entry = await net.getAccountEntry(s.cfg.publicKey)
    const above =
      BigInt(String((entry as unknown as { balance: unknown }).balance)) -
      s.cfg.minBalanceStroops
    if (above < BigInt(0)) failed.push('below_floor')
    if (savedTipsEnabled())
      spendable = (above > BigInt(0) ? above : BigInt(0)).toString()
  } catch {
    failed.push('account_unreadable')
  }
  try {
    const code = await net.getLedgerEntries(
      xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({
          hash: Buffer.from(s.cfg.accountWasmHash ?? '', 'hex'),
        } as never)
      )
    )
    if (code.entries.length === 0) failed.push('account_code_absent')
  } catch {
    failed.push('account_code_unreadable')
  }
  try {
    // A real transaction signed by the sponsor, simulated and never sent:
    // the account loads, the key signs, the Tab answers with its token.
    const account = await net.getAccount(s.cfg.publicKey)
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: s.passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: s.cfg.tabContractId,
          function: 'config',
          args: [],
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
      const config = retval
        ? (scValToNative(retval) as { token?: unknown } | null)
        : null
      if (!config || typeof config.token !== 'string')
        failed.push('config_unreadable')
      else if (config.token !== s.cfg.tokenContractId)
        failed.push('token_mismatch')
    }
  } catch {
    failed.push('simulation_failed')
  }
  if (failed.length === 0) {
    const fee = await probeFee(
      net,
      s.passphrase,
      key,
      probeDeploy(s),
      DEPLOY_RESOURCE_FEE_CAP,
      calmFee(DEPLOY_RESOURCE_FEE_CAP)
    )
    if (fee === 'over_cap') warnings.push('deploy_fee_over_cap')
    if (fee === 'near_cap') warnings.push('deploy_fee_near_cap')
    if (fee === 'not_simulated') warnings.push('deploy_not_simulated')
  }
  return {
    ready: failed.length === 0,
    failed,
    warnings,
    fingerprint: fp,
    lastCall: true,
    ...(spendable !== undefined ? { spendable } : {}),
  }
}

/**
 * Runs and records the check. What it found goes to the operator's log: in
 * the check's own lines when the schedule or an operator runs it (`timed`),
 * else through `logDetail`, for a reader's call must not return it.
 */
async function runCheck(
  ctx: ActionCtx,
  s: Settings,
  derived: string | null,
  timed = false
): Promise<Readiness> {
  const { lastCall, ...found } = await checkSigner(s, derived)
  const warnings = await ctx.runMutation(
    internal.sponsorStore.recordReadiness,
    { service: 'sponsor', ...found, lastCall }
  )
  const r = { ...found, warnings }
  if (!r.ready || warnings.length > 0) {
    const line = {
      source: 'sponsor',
      code: r.ready ? 'SPONSOR_READY_WITH_WARNINGS' : 'SPONSOR_NOT_READY',
      detail: [...r.failed, ...warnings].join(', '),
    }
    if (timed) writeDetail(line)
    else await ctx.scheduler.runAfter(0, internal.sponsorStore.logDetail, line)
  }
  return r
}

const WAIT_STEP_MS = 250
const WAIT_LIMIT_MS = 10_000

/**
 * Refuses unless the latest check for these settings and key passed
 * recently. When the record is missing, stale or for other settings, one
 * caller takes the lease and runs the check; the others wait for its result.
 */
async function requireReady(
  ctx: ActionCtx,
  s: Settings,
  opts: { noWait?: boolean } = {}
): Promise<void> {
  const derived = derivedPublicKey()
  const fp = fingerprint(s, derived)
  let seen = 0
  const current = async () => {
    const row = await ctx.runQuery(internal.sponsorStore.readiness, {
      service: 'sponsor',
    })
    seen = row?.checkedAt ?? 0
    return row &&
      row.fingerprint === fp &&
      Date.now() - row.checkedAt < READINESS_TTL_MS
      ? row
      : null
  }
  let row = await current()
  if (!row && opts.noWait) {
    // No check and no wait here: a later attempt runs it (the cron keeps
    // the check current, so this is rare).
    refuse('SPONSOR_NOT_READY', 'The fee sponsor is not ready.')
  }
  if (!row) {
    if (
      await ctx.runMutation(internal.sponsorStore.leaseReadinessCheck, {
        service: 'sponsor',
        seen,
      })
    ) {
      const r = await runCheck(ctx, s, derived)
      if (!r.ready) refuse('SPONSOR_NOT_READY', 'The fee sponsor is not ready.')
      return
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
  if (!row?.ready) refuse('SPONSOR_NOT_READY', 'The fee sponsor is not ready.')
}

/** Runs the readiness check (cron, and on demand from the dashboard). */
export const checkReadiness = internalAction({
  args: {},
  handler: async (ctx): Promise<Readiness | null> => {
    let s: Settings
    try {
      s = settings()
    } catch {
      await ctx.runMutation(internal.sponsorStore.recordReadiness, {
        service: 'sponsor',
        ready: false,
        failed: ['config'],
        warnings: [],
        fingerprint: '',
      })
      return null
    }
    return runCheck(ctx, s, derivedPublicKey(), true)
  },
})

// ----- Calls -----

const keyArg = v.union(
  v.null(),
  v.object({
    publicKey: v.string(),
    validUntil: v.number(),
    spendLimit: v.string(),
    extractable: v.boolean(),
  })
)
const callArg = v.union(
  v.literal('open_session'),
  v.literal('deposit'),
  v.literal('register_key'),
  v.literal('revoke_key')
)

function stroops(s: string): bigint {
  if (!/^(0|[1-9][0-9]{0,30})$/.test(s)) {
    refuse('SPONSOR_INVALID', 'Invalid amount.')
  }
  return BigInt(s)
}

type CallArgs = {
  call: SponsoredCall
  amount: string
  key: { publicKey: string; validUntil: number; spendLimit: string } | null
  keyId: number | null
}

function specFor(
  cfg: SponsorConfig,
  reader: string,
  a: CallArgs
): BalanceCallSpec {
  return {
    call: a.call,
    tabContractId: cfg.tabContractId,
    tokenContractId: cfg.tokenContractId,
    reader,
    amount: stroops(a.amount),
    key: a.key ? { ...a.key, spendLimit: stroops(a.key.spendLimit) } : null,
    keyId: a.keyId,
  }
}

/**
 * Closes a request after an error, when its outcome is known:
 * - the node refused the envelope: failed, nothing was sent;
 * - the network answered FAILED: failed with the fee charged;
 * - nothing was signed yet: failed, nothing was sent.
 * A signed envelope that may have reached the node stays pending for the
 * reconciler.
 */
async function closeAfterError(
  ctx: ActionCtx,
  requestId: string,
  error: unknown,
  signed: boolean,
  fee: string | undefined
): Promise<void> {
  const code = codeOf(error)
  if (code === 'SPONSOR_SEND_REFUSED') {
    await ctx.runMutation(internal.sponsorStore.fail, {
      requestId,
      error: code,
      force: true,
      now: Date.now(),
    })
  } else if (code === 'SPONSOR_TX_FAILED') {
    await ctx.runMutation(internal.sponsorStore.fail, {
      requestId,
      error: code,
      force: true,
      ...(fee ? { feeStroops: fee } : {}),
      now: Date.now(),
    })
  } else if (!signed) {
    await ctx.runMutation(internal.sponsorStore.fail, {
      requestId,
      error: code ?? 'SPONSOR_FAILED',
      now: Date.now(),
    })
  }
}

/** Hooks that store the hash before the send and keep the fee charged. */
function hooksFor(ctx: ActionCtx, requestId: () => string | null) {
  const state: { signed: boolean; fee?: string } = { signed: false }
  const hooks: SendHooks = {
    reserveSignature: async (hash, envelopeFee, maxTime) => {
      await ctx.runMutation(internal.sponsorStore.markSigned, {
        requestId: requestId()!,
        txHash: hash,
        envelopeFee,
        maxTime,
        now: Date.now(),
      })
      state.signed = true
    },
    onFee: (f) => {
      state.fee = f
    },
  }
  return { state, hooks }
}

/** Prepares one sponsored balance call for the caller's own passkey account. */
export const prepare = action({
  args: {
    call: callArg,
    amount: v.string(),
    key: keyArg,
    keyId: v.union(v.null(), v.number()),
  },
  handler: async (ctx, args): Promise<PreparedBalanceCall> => {
    const userId = await requireUser(ctx)
    if (args.key) requireProtectedKey(args.key.extractable)
    let requestId: string | null = null
    try {
      const s = settings()
      // The arguments before any limit slot or the secret.
      checkSpec(specFor(s.cfg, s.cfg.tabContractId, args))
      const now = Date.now()
      const reserved = await ctx.runMutation(internal.sponsorStore.reserve, {
        userId,
        call: args.call,
        amount: args.amount,
        key: args.key,
        keyId: args.keyId,
        passphrase: s.passphrase,
        dailyBudgetStroops: s.cfg.dailyBudgetStroops.toString(),
        now,
      })
      requestId = reserved.requestId
      await requireReady(ctx, s)
      const d = deps(s)
      const spec = specFor(s.cfg, reserved.reader, args)
      const p = await runPrepare(
        d,
        {
          ...spec,
          key:
            args.key && spec.key
              ? { ...spec.key, extractable: args.key.extractable }
              : null,
        },
        now
      )
      await ctx.runMutation(internal.sponsorStore.recordPrepared, {
        requestId,
        entries: p.entries,
        maxExpiration: p.maxExpiration,
        commitStroops: commitStroops(spec.call).toString(),
        dailyBudgetStroops: s.cfg.dailyBudgetStroops.toString(),
        now: Date.now(),
      })
      return {
        requestId,
        call: spec.call,
        contractId: s.cfg.tabContractId,
        amount: spec.amount.toString(),
        key: storedSponsoredKey(args.key),
        clock: { sequence: p.latestLedger, closedAt: Math.floor(now / 1000) },
        fee: { stroops: p.feeStroops.toString(), paidBy: 'quilltip' },
        maxTime: p.maxTime,
        payload: {
          kind: 'auth',
          entries: p.entries.map((b64) => ({
            b64,
            contexts: p.contexts,
            expiration: p.latestLedger + SUGGESTED_EXPIRY_LEDGERS,
          })),
        },
      }
    } catch (error) {
      if (requestId)
        await closeAfterError(ctx, requestId, error, false, undefined)
      throw await report(ctx, error, false)
    }
  },
})

/** Submits a prepared call with the passkey's signed entries. */
export const submit = action({
  args: { requestId: v.string(), signedEntries: v.array(v.string()) },
  handler: async (ctx, args): Promise<{ txHash: string; ledger: number }> => {
    const userId = await requireUser(ctx)
    let claimed = false
    const { state, hooks } = hooksFor(ctx, () => args.requestId)
    try {
      const s = settings()
      const row = await ctx.runMutation(internal.sponsorStore.claim, {
        requestId: args.requestId,
        userId,
        kind: 'balance',
      })
      claimed = true
      await requireReady(ctx, s)
      const d = deps(s)
      const spec = specFor(s.cfg, row.reader, row as CallArgs)
      const result = await runSubmit(
        d,
        spec,
        row.entries,
        args.signedEntries,
        row.maxExpiration,
        hooks
      )
      await ctx.runMutation(internal.sponsorStore.finish, {
        requestId: args.requestId,
        txHash: result.hash,
        feeStroops: result.fee,
        now: Date.now(),
      })
      // Index the deposit and the key now rather than at the next minute.
      await ctx.scheduler.runAfter(0, internal.chain.indexer.pollEvents, {})
      return { txHash: result.hash, ledger: result.ledger }
    } catch (error) {
      if (claimed)
        await closeAfterError(
          ctx,
          args.requestId,
          error,
          state.signed,
          state.fee
        )
      throw await report(ctx, error, state.signed)
    }
  },
})

// ----- An article's registration -----

const HEX32 = /^[0-9a-f]{64}$/

/** What the page receives to sign: `PreparedRegistration` in `lib/passkey/turnOnTips.ts`. */
export type PreparedArticleRegistration = {
  requestId: string
  articleId: string
  contentVersion: number
  articleRef: string
  contentHash: string
  arweaveId: string | null
  clock: { sequence: number; closedAt: number }
  maxTime: number
  entry: { b64: string; contexts: number; expiration: number }
}

/**
 * Prepares `Core.register_article` for the caller's own published article,
 * authored by the caller's deployed passkey account, with no shares. The
 * page's version, hash and Arweave id only detect a change
 * (`ARTICLE_CHANGED`); the call is built from the server's anchor. Already
 * registered to this account: `{ alreadyOn: true }`.
 */
export const prepareArticleRegistration = action({
  args: {
    articleId: v.id('articles'),
    contentVersion: v.number(),
    contentHash: v.string(),
    arweaveId: v.union(v.null(), v.string()),
  },
  handler: async (
    ctx,
    args
  ): Promise<PreparedArticleRegistration | { alreadyOn: true }> => {
    const userId = await requireUser(ctx)
    let requestId: string | null = null
    try {
      const s = settings()
      if (
        !Number.isInteger(args.contentVersion) ||
        args.contentVersion < 1 ||
        !HEX32.test(args.contentHash) ||
        (args.arweaveId !== null && !HEX32.test(args.arweaveId))
      ) {
        refuse('SPONSOR_INVALID', 'Invalid article version.')
      }
      const now = Date.now()
      const reserved = await ctx.runMutation(
        internal.sponsorStore.reserveRegistration,
        {
          userId,
          articleId: args.articleId,
          contentVersion: args.contentVersion,
          contentHash: args.contentHash,
          arweaveId: args.arweaveId,
          dailyBudgetStroops: s.cfg.dailyBudgetStroops.toString(),
          now,
        }
      )
      if (reserved.alreadyOn) return { alreadyOn: true }
      requestId = reserved.requestId
      await requireReady(ctx, s)
      const spec: CoreCallSpec = {
        call: 'register_article',
        coreContractId: reserved.coreContractId,
        reader: reserved.reader,
        articleRef: reserved.articleRef,
        contentHash: reserved.contentHash,
        arweaveId: reserved.arweaveId,
      }
      const p = await runPrepare(deps(s), spec, now)
      await ctx.runMutation(internal.sponsorStore.recordPrepared, {
        requestId,
        entries: p.entries,
        maxExpiration: p.maxExpiration,
        commitStroops: commitStroops(spec.call).toString(),
        dailyBudgetStroops: s.cfg.dailyBudgetStroops.toString(),
        now: Date.now(),
      })
      return {
        requestId,
        articleId: args.articleId,
        contentVersion: args.contentVersion,
        articleRef: spec.articleRef,
        contentHash: spec.contentHash,
        arweaveId: spec.arweaveId,
        clock: { sequence: p.latestLedger, closedAt: Math.floor(now / 1000) },
        maxTime: p.maxTime,
        entry: {
          b64: p.entries[0]!,
          contexts: p.contexts,
          expiration: p.latestLedger + SUGGESTED_EXPIRY_LEDGERS,
        },
      }
    } catch (error) {
      if (requestId)
        await closeAfterError(ctx, requestId, error, false, undefined)
      throw await report(ctx, error, false)
    }
  },
})

/**
 * Submits a prepared registration with the passkey's signed entry. The
 * article's submission receives the hash before the send
 * (`sponsorStore.markSigned`); the indexer confirms the registration.
 */
export const submitArticleRegistration = action({
  args: { requestId: v.string(), signedEntry: v.string() },
  handler: async (ctx, args): Promise<{ txHash: string; ledger: number }> => {
    const userId = await requireUser(ctx)
    let claimed = false
    const { state, hooks } = hooksFor(ctx, () => args.requestId)
    try {
      const s = settings()
      const row = await ctx.runMutation(internal.sponsorStore.claim, {
        requestId: args.requestId,
        userId,
        kind: 'register_article',
      })
      claimed = true
      const a = row.article!
      // The call is rebuilt from the request; Core must still be that one.
      if (requireChainV2Enabled().coreContractId !== a.coreContractId) {
        refuse(
          'SPONSOR_CONFIG_INVALID',
          'CORE_CONTRACT_ID changed since the request was prepared.'
        )
      }
      await requireReady(ctx, s)
      const spec: CoreCallSpec = {
        call: 'register_article',
        coreContractId: a.coreContractId,
        reader: row.reader,
        articleRef: a.articleRef,
        contentHash: a.contentHash,
        arweaveId: a.arweaveId,
      }
      const result = await runSubmit(
        deps(s),
        spec,
        row.entries,
        [args.signedEntry],
        row.maxExpiration,
        hooks
      )
      await ctx.runMutation(internal.sponsorStore.finish, {
        requestId: args.requestId,
        txHash: result.hash,
        feeStroops: result.fee,
        now: Date.now(),
      })
      // Confirm the registration now rather than at the next minute.
      await ctx.scheduler.runAfter(0, internal.chain.indexer.pollEvents, {})
      return { txHash: result.hash, ledger: result.ledger }
    } catch (error) {
      if (claimed)
        await closeAfterError(
          ctx,
          args.requestId,
          error,
          state.signed,
          state.fee
        )
      throw await report(ctx, error, state.signed)
    }
  },
})

/** A new account's creation, as `deployAccount` takes it. */
type AccountDeploy = {
  func: string
  auth: string[]
  contractId: string
  signerKey: string
}

/**
 * Deploys a passkey account from a `{ func, auth }` payload. Internal: the
 * caller has verified the passkey registration behind it and passes that
 * passkey's key (`signerKey`, hex: public key, then credential id); the
 * account must be born with it as its only signer. The same commitment,
 * record and pending path as a balance call.
 */
export const deployAccount = internalAction({
  args: {
    func: v.string(),
    auth: v.array(v.string()),
    contractId: v.string(),
    signerKey: v.string(),
  },
  handler: (ctx, args): Promise<{ txHash: string; ledger: number }> =>
    sponsorAccountDeploy(ctx, args),
})

/**
 * A deploy run by a reader's request that waits for it
 * (`practice.grantFirst`), bounded so it cannot hold that request: each
 * read, the confirmation's included, has `readTimeoutMs`, and the send
 * `sendTimeoutMs`; a readiness check
 * that is not current is not run or waited for here (`SPONSOR_NOT_READY`);
 * no reservation starts at or after `signBy` or once `stop` is aborted
 * (`SPONSOR_LATE`). A reservation that commits still gets its one send,
 * even if the wait ended during the write. Once aborted the send and the
 * confirmation are not waited for (`SPONSOR_PENDING`, with the hash
 * recorded). Each of these is a failure a later attempt retries.
 */
export type AskBounds = {
  readTimeoutMs: number
  sendTimeoutMs: number
  signBy: number
  stop: AbortSignal
  /** Told the account's address once the deploy is signed and its record
   * says so (`deploySent`), so the request's gift waits for no read. */
  onSigned?: (contractId: string) => void
}

/**
 * `deployAccount` for an action that already runs in this runtime
 * (`passkeyDeploy.deploy`): the same steps with no second action to start.
 */
export async function sponsorAccountDeploy(
  ctx: ActionCtx,
  args: AccountDeploy,
  ask?: AskBounds
): Promise<{ txHash: string; ledger: number }> {
  let requestId: string | null = null
  const { state, hooks } = hooksFor(ctx, () => requestId)
  try {
    const s = settings()
    requestId = (
      await ctx.runMutation(internal.sponsorStore.reserveDeploy, {
        reader: args.contractId,
        commitStroops: commitStroops('deploy').toString(),
        dailyBudgetStroops: s.cfg.dailyBudgetStroops.toString(),
        now: Date.now(),
      })
    ).requestId
    await requireReady(ctx, s, { noWait: ask !== undefined })
    const d = deps(s)
    const reads = ask
      ? stoppable(server(s.rpcUrl, ask.readTimeoutMs), ask.stop)
      : null
    const result = await runDeploy(
      ask && reads
        ? {
            ...d,
            server: {
              ...sendsOn(reads, server(s.rpcUrl, ask.sendTimeoutMs)),
              // The confirmation's reads too: a stopped wait ends within one.
              getTransaction: (hash: string) => reads.getTransaction(hash),
            },
            stop: ask.stop,
          }
        : d,
      args,
      {
        ...hooks,
        onStage: (stage) => noteStage(`deploy_${stage}`),
        ...(ask
          ? {
              beforeSign: async () => {
                if (ask.stop.aborted || Date.now() >= ask.signBy) {
                  refuse('SPONSOR_LATE', 'Not signed: the request ended.')
                }
              },
              onSigned: () => ask.onSigned?.(args.contractId),
            }
          : {}),
      }
    )
    await ctx.runMutation(internal.sponsorStore.finish, {
      requestId,
      txHash: result.hash,
      feeStroops: result.fee,
      now: Date.now(),
    })
    return { txHash: result.hash, ledger: result.ledger }
  } catch (error) {
    if (requestId)
      await closeAfterError(ctx, requestId, error, state.signed, state.fee)
    const answer = await report(ctx, error, state.signed)
    // Kept as it is: the attempt sends again (`lib/passkey/deploy.ts`).
    throw error instanceof NotQueued ? error : answer
  }
}

/**
 * Closes open requests from the network's answer: SUCCESS books the fee
 * charged; FAILED closes with it; not found closes as failed only when the
 * node's history covers the whole window the transaction could have landed
 * in (it starts at or before the signing time and ends after the upper time
 * bound). Rows left in `submitting` past their lifetime had nothing signed
 * and close as failed. It runs while the sponsor is off too.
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
    const open = await ctx.runQuery(internal.sponsorStore.openRows, {
      now,
      olderThanMs: 30_000,
    })
    for (const requestId of open.abandoned) {
      await ctx.runMutation(internal.sponsorStore.fail, {
        requestId,
        error: 'SPONSOR_ABANDONED',
        now: Date.now(),
      })
    }
    if (open.pending.length === 0) return { checked: open.abandoned.length }
    const net = server(rpcUrl)
    for (const p of open.pending) {
      if (!p.txHash) continue
      let r: Awaited<ReturnType<typeof lookupSent>>
      try {
        r = await lookupSent(net, p.txHash)
      } catch {
        continue
      }
      if (r.status === 'SUCCESS') {
        await ctx.runMutation(internal.sponsorStore.finish, {
          requestId: p.requestId,
          txHash: p.txHash,
          feeStroops: r.fee,
          now: Date.now(),
        })
      } else if (r.status === 'FAILED') {
        await ctx.runMutation(internal.sponsorStore.fail, {
          requestId: p.requestId,
          error: 'SPONSOR_TX_FAILED',
          feeStroops: r.fee,
          force: true,
          now: Date.now(),
        })
      } else if (r.status === 'NOT_FOUND' && knownNotLanded(r, p)) {
        await ctx.runMutation(internal.sponsorStore.fail, {
          requestId: p.requestId,
          error: 'SPONSOR_NOT_LANDED',
          force: true,
          now: Date.now(),
        })
      }
    }
    return { checked: open.pending.length + open.abandoned.length }
  },
})

// The operator and scheduled checks have the same read budget and use
// only the server's testnet endpoint. No signer is loaded here.
async function fundingRead(
  row: Add,
  deadline: number,
  window: Parameters<typeof readAdd>[1]['window'],
  review?: { checkRetention: boolean }
) {
  const { rpcTimeout, reads } = FUNDING_CHECK
  let left = reads
  const bounded = <T>(call: () => Promise<T>) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0 || left-- <= 0) throw new Error('Funding check ended')
    return withinMs(call(), Math.min(rpcTimeout, remaining), 'funding')
  }
  const chain = readChainEnv()
  if (
    chain.network !== row.funding.network ||
    chain.chainEpoch !== row.funding.chainEpoch
  )
    return null
  const net = server(chain.rpcUrl, rpcTimeout)
  // Do not even ask for evidence before confirming this endpoint.
  if ((await bounded(() => net.getNetwork()))?.passphrase !== chain.passphrase)
    return null
  const events = createBackendRpcClient()
  const lostRange = (range: { oldestLedger: number; latestLedger: number }) =>
    Number.isSafeInteger(range.oldestLedger) &&
    Number.isSafeInteger(range.latestLedger) &&
    range.latestLedger >= range.oldestLedger &&
    range.oldestLedger > row.funding.firstLedger
  let historyLost = false
  let eventDigest: string | null = null
  const evidence = await withinMs(
    readAdd(row, {
      events: {
        getEvents: async (params) => {
          const page = await bounded(() => events.getEvents(params))
          historyLost = lostRange(page)
          // A contradiction keeps only the event IDs and transaction
          // hashes. Bind the preview to the observed contents as well.
          if (review && page.events.length && page.events.length <= 2) {
            const observations = page.events.map((e) => [
              e.id,
              e.txHash,
              e.ledger,
              e.contractId,
              e.topic,
              e.value,
            ])
            eventDigest = createHash('sha256')
              .update(JSON.stringify(observations))
              .digest('hex')
          }
          return page
        },
      },
      server: {
        getTransaction: (hash) => bounded(() => net.getTransaction(hash)),
      },
      decode: fundingAppliedOf,
      window,
    }),
    Math.max(0, deadline - Date.now()),
    'funding'
  )
  // Some nodes refuse an old start ledger outright. A timeout alone
  // cannot prove lost history. Ask the same node for its retained range.
  const kind = evidence.execution.kind
  if (
    review?.checkRetention &&
    (kind === 'unavailable' ||
      (!row.fundingOpen && evidence.fee.kind === 'unknown'))
  ) {
    const health = await bounded(() => events.getHealth())
    historyLost = health.status === 'healthy' && lostRange(health)
  }
  return { evidence, historyLost, eventDigest }
}

// Omit approve for a read-only preview. On approval re-read both the
// network and the local effects. Never accept evidence from the operator.
export const reviewFunding = internalAction({
  args: { requestId: v.string(), approve: v.optional(reviewPlan) },
  returns: reviewResult,
  handler: async (
    ctx,
    { requestId, approve }
  ): Promise<Infer<typeof reviewResult>> => {
    const store = internal.sponsorStore
    const unproven = { status: 'unproven' } as const
    let applying = false
    if (approve && requestId !== approve.requestId) return { status: 'changed' }
    try {
      const input = await ctx.runQuery(store.fundingReviewInput, { requestId })
      if (!input) return approve ? { status: 'changed' } : unproven
      const deadline = Date.now() + FUNDING_CHECK.duration
      let observed = null
      if (input.row) {
        const row = asAdd(input.row)
        // Force a fresh read even with a stored candidate. The mutation
        // compares the original record again, including the park reason.
        observed = await fundingRead(
          {
            ...row,
            fundingParked: undefined,
            funding: { ...row.funding, execution: undefined },
          },
          deadline,
          async () => input.deposits,
          { checkRetention: !row.fundingParked }
        )
        if (!observed || Date.now() >= deadline) return unproven
      }
      const args = {
        requestId,
        version: input.version,
        evidence: observed?.evidence ?? null,
        historyLost: observed?.historyLost ?? false,
        eventDigest: observed?.eventDigest ?? null,
      }
      if (!approve) {
        const plan = await ctx.runQuery(store.previewFundingReview, args)
        if (!plan)
          return input.row &&
            !input.row.fundingParked &&
            !heldForReview(input.row)
            ? { status: 'checking' }
            : unproven
        return plan.decision === 'acknowledged'
          ? { status: 'unproven', plan }
          : { status: 'preview', plan }
      }
      applying = true
      const applied = await ctx.runMutation(store.applyFundingReview, {
        ...args,
        approve,
      })
      return { status: applied ? 'applied' : 'changed' }
    } catch {
      // A lost reply may follow a committed write. Inspect the same request.
      return applying ? { status: 'check-history' } : unproven
    }
  },
})

// A cancelled or killed action leaves only the two-minute claim. Even a
// late RPC answer cannot submit evidence once the claim's read time ends.
export const checkFunding = internalAction({
  args: { id: v.id('sponsoredCalls') },
  handler: async (ctx, { id }): Promise<void> => {
    const row = await ctx.runMutation(internal.sponsorStore.claimFunding, {
      id,
    })
    if (!row) return
    const key = claimed(row)
    const deadline = key.next - FUNDING_CHECK.claim + FUNDING_CHECK.duration
    let evidence: Awaited<ReturnType<typeof readAdd>> | null = null
    try {
      const observed = await fundingRead(row, deadline, () =>
        ctx.runQuery(internal.sponsorStore.checkFundingWindow, { key })
      )
      if (!observed) return
      evidence = observed.evidence
    } catch {
      // Keep the request and its full fee reservation. Retry at the same
      // interval as a valid answer that could not decide either outcome.
    }
    await ctx.runMutation(internal.sponsorStore.finishFunding, {
      key,
      evidence,
    })
  },
})
