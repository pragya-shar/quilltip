/**
 * The fee sponsor's network steps, with the RPC server and the sponsor key
 * passed in (`convex/sponsor.ts` wires them; tests drive them with a fake
 * server). Every step applies the checks in `./policy`. This module never
 * reads the environment and never logs the key.
 */
import {
  Address,
  BASE_FEE,
  Keypair,
  type Account,
  Operation,
  TransactionBuilder,
  rpc,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { FeeOverMaximum, assembleEnvelope } from '../../../lib/stellar/envelope'
import { requireProtectedKey } from '../chain/keyProtection'
import {
  addressCredentials,
  fundingMode,
  checkDeployPayload,
  checkRecordedAuthFor,
  checkResourceFee,
  checkSignedMatchesPrepared,
  DEPLOY_RESOURCE_FEE_CAP,
  feeCap,
  NotQueued,
  refuse,
  SIGNATURE_EXPIRY_LEDGERS,
  sponsoredCallArgs,
  type SponsorConfig,
  type BalanceCallSpec,
  type CoreCallSpec,
  type SponsoredCallSpec,
} from './policy'

/** The RPC calls the sponsor uses: a real `rpc.Server` or a test fake. */
export type SponsorServer = Pick<
  rpc.Server,
  | 'getAccount'
  | 'getAccountEntry'
  | 'getLedgerEntries'
  | 'simulateTransaction'
  | 'sendTransaction'
  | 'getTransaction'
>

export type SponsorDeps = {
  server: SponsorServer
  passphrase: string
  sponsor: Keypair
  cfg: SponsorConfig
  /** How long to wait for a sent transaction's result (default 45 s). */
  confirmTimeoutMs?: number
  /** Polling interval while waiting (default `confirmPollMs`). */
  pollMs?: number
  /**
   * Once aborted, the run stops waiting: a send still open, or a
   * confirmation not in yet after one last read, ends as `SPONSOR_PENDING`,
   * as when the wait runs out. The record keeps the hash, so the network
   * still decides the outcome. Nothing is signed by a caller after it stops
   * (`SendHooks.beforeSign`).
   */
  stop?: AbortSignal
}

/**
 * `p`, or null once `stop` is aborted first. What `p` does goes on; only the
 * wait for it ends.
 */
function untilStopped<T>(p: Promise<T>, stop?: AbortSignal): Promise<T | null> {
  if (!stop) return p
  if (stop.aborted) {
    p.catch(() => {})
    return Promise.resolve(null)
  }
  return new Promise((resolve, reject) => {
    const onStop = () => resolve(null)
    stop.addEventListener('abort', onStop, { once: true })
    p.then(
      (value) => {
        stop.removeEventListener('abort', onStop)
        resolve(value)
      },
      (error) => {
        stop.removeEventListener('abort', onStop)
        reject(error)
      }
    )
  })
}

/** Waits `ms`, or less when `stop` is aborted meanwhile. */
export function pause(ms: number, stop?: AbortSignal): Promise<void> {
  return untilStopped(new Promise<void>((r) => setTimeout(r, ms)), stop).then(
    () => {}
  )
}

/**
 * The node's reads for a run inside a request: once the request has
 * stopped waiting, none starts, and the wait for one under way ends
 * (`SPONSOR_LATE`), so a refusal that ends the request is answered at
 * once. Not the reads of a transaction's result: the one last look after
 * the stop records a transaction that landed. Every method runs on the
 * server itself, so its inner calls (`this._getTransaction`) are never
 * stopped by this wrapper.
 */
export function stoppable(server: rpc.Server, stop: AbortSignal): rpc.Server {
  return new Proxy(server, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver)
      if (typeof value !== 'function') return value
      if (key === 'getTransaction') return value.bind(target)
      const late = () => refuse('SPONSOR_LATE', 'Not read: the request ended.')
      return async (...a: unknown[]) => {
        if (stop.aborted) late()
        const read = untilStopped(
          Promise.resolve(
            (value as (...b: unknown[]) => unknown).apply(target, a)
          ),
          stop
        )
        const got = await read
        if (got === null && stop.aborted) late()
        return got
      }
    },
  })
}

/**
 * One server whose reads (`reads`) and whose send and confirmation reads
 * (`sends`) can have different bounds.
 */
export function sendsOn(reads: rpc.Server, sends: rpc.Server): SponsorServer {
  type S = rpc.Server
  return {
    getAccount: (...a: Parameters<S['getAccount']>) => reads.getAccount(...a),
    getAccountEntry: (...a: Parameters<S['getAccountEntry']>) =>
      reads.getAccountEntry(...a),
    getLedgerEntries: (...a: Parameters<S['getLedgerEntries']>) =>
      reads.getLedgerEntries(...a),
    simulateTransaction: (...a: Parameters<S['simulateTransaction']>) =>
      reads.simulateTransaction(...a),
    sendTransaction: (...a: Parameters<S['sendTransaction']>) =>
      sends.sendTransaction(...a),
    getTransaction: (...a: Parameters<S['getTransaction']>) =>
      sends.getTransaction(...a),
  }
}

/**
 * Callbacks for the record keeping:
 * - `reserveSignature` commits the final transaction identity before the
 *   signing key is used. A missing acknowledgement stops the run. A
 *   committed reservation can only be reconciled, never signed again.
 * - `onSigned` runs once the envelope is signed and BEFORE it is handed to the
 *   node, with its hash, fee and upper time bound (seconds). From then on the
 *   transaction may land, so its record must say so first. If it throws,
 *   nothing was sent.
 * - `onFee` reports the fee charged once the result is known (success or
 *   failure).
 * - `signAfter`: the caller's own checks, run beside the simulation. Awaited
 *   once the call is simulated within its cap: if it rejects, nothing was
 *   signed or sent.
 * - `beforeSign` runs after both, and before anything is signed. If it
 *   throws, nothing was signed or sent. It may wait, so the source's sequence
 *   number is read again after it.
 * - `onStage` is told each step as it ends, for timing only.
 */
export type SendStage =
  | 'simulated'
  /** The source's sequence number read again, right before the signature. */
  | 'sequence_read'
  | 'signed'
  | 'submitted'
  | 'confirmed'
export type SendHooks = {
  onStage?: (stage: SendStage) => void
  signAfter?: Promise<unknown>
  beforeSign?: () => Promise<void>
  reserveSignature?: (
    hash: string,
    envelopeFee: string,
    maxTime: number
  ) => Promise<void>
  onSigned?: (
    hash: string,
    envelopeFee: string,
    maxTime: number
  ) => Promise<void> | void
  onFee?: (fee: string) => void
}

/** The expiry suggested to the signer: well inside `SIGNATURE_EXPIRY_LEDGERS`. */
export const SUGGESTED_EXPIRY_LEDGERS = 100
/** Seconds a sent transaction can still land: its upper time bound. */
export const SUBMIT_TIME_BOUND_S = 120
/**
 * How long to wait between two reads of a sent transaction. A ledger closes
 * about every 5 s, so nearly every result comes in the first 10 s: those reads
 * are close together, later ones far apart. Over the whole wait this makes
 * fewer reads than one every 500 ms.
 */
export function confirmPollMs(waitedMs: number): number {
  return waitedMs < 10_000 ? 250 : 1_000
}
const CONFIRM_TIMEOUT_MS = 45_000

/** Refuses below the floor. This module never logs. */
export async function checkFloor(d: SponsorDeps): Promise<bigint> {
  let balance: bigint
  try {
    const entry = await d.server.getAccountEntry(d.sponsor.publicKey())
    balance = BigInt(String((entry as unknown as { balance: unknown }).balance))
  } catch {
    refuse('SPONSOR_UNAVAILABLE', 'The fee sponsor account cannot be read.')
  }
  if (balance < d.cfg.minBalanceStroops) {
    // The figures are detail for operators; the client sees a fixed sentence.
    refuse(
      'SPONSOR_LOW_BALANCE',
      `Balance ${balance} stroops is below the floor ${d.cfg.minBalanceStroops}.`
    )
  }
  return balance
}

type Union<T> = { type: string; value: T }

/**
 * The WASM hash of a deployed contract, from its instance entry, or null when
 * it has none (not deployed). Used to refuse a reader whose account is not
 * the allowlisted passkey account code: an unknown `__check_auth` could burn
 * fees up to the cap on every call.
 */
export async function contractWasmHash(
  server: SponsorServer,
  contractId: string
): Promise<string | null> {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      // SDK 17: enum members are values, not factories.
      durability: xdr.ContractDataDurability.persistent,
    } as never)
  )
  const res = await server.getLedgerEntries(key)
  const data = res.entries[0]?.val as unknown as
    | Union<{ val: Union<{ executable: Union<{ toXDR(): Uint8Array }> }> }>
    | undefined
  const instance = data?.value?.val
  if (!instance || instance.type !== 'scvContractInstance') return null
  const exe = instance.value.executable
  if (exe.type !== 'contractExecutableWasm') return null
  return Buffer.from(exe.value.toXDR()).toString('hex')
}

async function checkReaderAccount(d: SponsorDeps, reader: string) {
  // Fails closed: with no allowlisted code, no reader is sponsored.
  if (!d.cfg.accountWasmHash) {
    refuse('SPONSOR_CONFIG_INVALID', 'SPONSOR_ACCOUNT_WASM_HASH is not set.')
  }
  let hash: string | null
  try {
    hash = await contractWasmHash(d.server, reader)
  } catch {
    refuse('SPONSOR_UNAVAILABLE', 'The account cannot be read right now.')
  }
  if (hash !== d.cfg.accountWasmHash) {
    refuse(
      'SPONSOR_READER_NOT_ALLOWED',
      'Only a Quilltip passkey account is sponsored.'
    )
  }
}

async function buildTx(
  d: SponsorDeps,
  op: xdr.Operation,
  maxTime: number,
  account?: Account
): Promise<Transaction> {
  const source = account ?? (await d.server.getAccount(d.sponsor.publicKey()))
  return new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: d.passphrase,
  })
    .addOperation(op)
    .setTimebounds(0, maxTime)
    .build()
}

async function simulate(d: SponsorDeps, tx: Transaction) {
  const sim = await d.server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim)) {
    refuse('SPONSOR_SIMULATION_FAILED', sim.error.slice(0, 500))
  }
  return sim as rpc.Api.SimulateTransactionSuccessResponse
}

export type Confirmed = { hash: string; ledger: number; fee: string }
/**
 * With the call's return value, its place in the ledger and each
 * operation's events, from the answer that confirmed it. The last two are
 * absent when the answer lacks them.
 */
type ConfirmedCall = Confirmed & {
  returnValue: xdr.ScVal | null
  applicationOrder?: number
  operationEvents?: xdr.ContractEvent[][]
}

function feeCharged(got: { resultXdr: unknown }): string {
  const raw = (got.resultXdr as { feeCharged: unknown }).feeCharged
  return String(typeof raw === 'function' ? (raw as () => unknown)() : raw)
}

/**
 * Assembles, checks the fee of the envelope that will be signed against the
 * cap, signs as source, records the hash, sends, then waits. A transaction
 * whose send outcome is unknown, or that is not confirmed in time, is
 * `SPONSOR_PENDING`: never failed, because it can still land until its time
 * bound. `SPONSOR_SEND_REFUSED` means the node did not take it
 * (`NotQueued` when that was for its sequence number or `TRY_AGAIN_LATER`).
 *
 * `rebuild` gives the same call with a sequence number and a time bound read
 * now. It is used after `hooks.beforeSign`: another transaction of the same
 * source can land during that wait. The simulation holds no sequence number,
 * so it still fits.
 */
async function signSendConfirm(
  d: SponsorDeps,
  tx: Transaction,
  sim: rpc.Api.SimulateTransactionSuccessResponse,
  resourceCap: bigint,
  hooks: SendHooks,
  rebuild?: () => Promise<Transaction>,
  confirmUnknownSend = false
): Promise<ConfirmedCall> {
  const overCap = (fee: bigint | string): never =>
    refuse(
      'SPONSOR_FEE_OVER_CAP',
      `The envelope fee ${fee} is over the cap ${resourceCap + BigInt(BASE_FEE)}.`
    )
  // The envelope's fee is what is paid: inclusion fee plus the resource fee
  // from the simulation's transaction data, which a wrong or hostile RPC
  // could set apart from `minResourceFee`. Checked on every envelope built.
  const assemble = (from: Transaction) => {
    let built: Transaction
    try {
      built = assembleEnvelope(from, sim)
    } catch (error) {
      if (error instanceof FeeOverMaximum) return overCap(error.fee)
      throw error
    }
    if (BigInt(built.fee) > resourceCap + BigInt(BASE_FEE)) overCap(built.fee)
    return built
  }
  let prepared = assemble(tx)
  hooks.onStage?.('simulated')
  await hooks.signAfter
  if (hooks.beforeSign) {
    await hooks.beforeSign()
    if (rebuild) {
      prepared = assemble(await rebuild())
      hooks.onStage?.('sequence_read')
    }
  }
  // The transaction hash excludes the envelope signatures. Reserve exactly
  // the transaction we will sign, after the final sequence and fee checks.
  const hash = Buffer.from(prepared.hash()).toString('hex')
  const maxTime = Number(prepared.timeBounds?.maxTime ?? 0)
  await hooks.reserveSignature?.(hash, prepared.fee, maxTime)
  prepared.sign(d.sponsor)
  await hooks.onSigned?.(hash, prepared.fee, maxTime)
  hooks.onStage?.('signed')
  let sent: Awaited<ReturnType<SponsorServer['sendTransaction']>> | null
  try {
    sent = await untilStopped(d.server.sendTransaction(prepared), d.stop)
    if (sent === null) {
      // Stopped while the send was open: its outcome is unknown.
      refuse('SPONSOR_PENDING', `Send outcome unknown: ${hash}`)
    }
  } catch {
    // The node may have taken it before the error: the outcome is unknown,
    // and the record (pending, with the hash) waits for the network. With
    // `confirmUnknownSend` this run waits for it too, as for a send the
    // node took.
    if (!confirmUnknownSend) {
      refuse('SPONSOR_PENDING', `Send outcome unknown: ${hash}`)
    }
    sent = null
  }
  // Only these two answers say the node did not take the transaction.
  if (sent?.status === 'ERROR' || sent?.status === 'TRY_AGAIN_LATER') {
    const why = `The network refused it (${sent.status}).`
    if (
      sent.status === 'TRY_AGAIN_LATER' ||
      sent.errorResult?.result.type === 'txBadSeq'
    ) {
      throw new NotQueued('SPONSOR_SEND_REFUSED', why)
    }
    refuse('SPONSOR_SEND_REFUSED', why)
  }
  if (sent) hooks.onStage?.('submitted')
  const sentAt = Date.now()
  const deadline = sentAt + (d.confirmTimeoutMs ?? CONFIRM_TIMEOUT_MS)
  while (Date.now() < deadline) {
    // Stopped: this read is the last one.
    const last = d.stop?.aborted === true
    let got: Awaited<ReturnType<SponsorServer['getTransaction']>> | null = null
    try {
      got = await d.server.getTransaction(hash)
    } catch {
      // A read error says nothing about the transaction: keep waiting.
    }
    if (got && (got.status === 'SUCCESS' || got.status === 'FAILED')) {
      const fee = feeCharged(got)
      hooks.onFee?.(fee)
      if (got.status === 'FAILED') {
        refuse('SPONSOR_TX_FAILED', `The transaction failed: ${hash}`)
      }
      hooks.onStage?.('confirmed')
      return {
        hash,
        ledger: got.ledger,
        fee,
        returnValue: got.returnValue ?? null,
        ...(typeof got.applicationOrder === 'number'
          ? { applicationOrder: got.applicationOrder }
          : {}),
        ...(got.events?.contractEventsXdr?.length
          ? { operationEvents: got.events.contractEventsXdr }
          : {}),
      }
    }
    if (last) break
    await pause(d.pollMs ?? confirmPollMs(Date.now() - sentAt), d.stop)
  }
  refuse('SPONSOR_PENDING', `Not confirmed yet: ${hash}`)
}

/**
 * What the network says now about a sent transaction (for reconciliation).
 * `NOT_FOUND` carries the node's history window (close times of its oldest
 * and latest ledgers, in seconds), which decides whether "not found" means
 * anything.
 */
export async function lookupSent(
  server: SponsorServer,
  hash: string
): Promise<
  | { status: 'SUCCESS' | 'FAILED'; fee: string; ledger: number }
  | {
      status: 'NOT_FOUND'
      latestLedgerCloseTime: number
      oldestLedgerCloseTime: number
    }
> {
  const got = await server.getTransaction(hash)
  if (got.status === 'SUCCESS' || got.status === 'FAILED') {
    return { status: got.status, fee: feeCharged(got), ledger: got.ledger }
  }
  const n = got as {
    latestLedgerCloseTime?: unknown
    oldestLedgerCloseTime?: unknown
  }
  return {
    status: 'NOT_FOUND',
    latestLedgerCloseTime: Number(n.latestLedgerCloseTime ?? 0),
    // Unknown history start: treat as starting now, so nothing is concluded.
    oldestLedgerCloseTime: Number(
      n.oldestLedgerCloseTime ?? Number.MAX_SAFE_INTEGER
    ),
  }
}

/**
 * True only when the node's history covers the whole time the transaction
 * could have landed: it starts at or before the signing time and ends after
 * the upper time bound. A node that lags, or whose history starts later,
 * proves nothing.
 */
export function knownNotLanded(
  node: { latestLedgerCloseTime: number; oldestLedgerCloseTime: number },
  tx: { maxTime: number; signedAt: number }
): boolean {
  return (
    tx.maxTime > 0 &&
    tx.signedAt > 0 &&
    node.latestLedgerCloseTime > tx.maxTime &&
    node.oldestLedgerCloseTime <= tx.signedAt
  )
}

export type PreparedEntries = {
  entries: string[]
  contexts: number
  latestLedger: number
  maxExpiration: number
  feeStroops: bigint
  maxTime: number
}

export type SponsoredPrepareSpec =
  | CoreCallSpec
  | (Omit<BalanceCallSpec, 'key'> & {
      key:
        | (NonNullable<BalanceCallSpec['key']> & { extractable: boolean })
        | null
    })

/** Keep the declaration out of stored requests and the prepared response. */
export function storedSponsoredKey(
  key: {
    publicKey: string
    validUntil: number
    spendLimit: string
    extractable: boolean
  } | null
) {
  if (!key) return null
  const { publicKey, validUntil, spendLimit } = key
  return { publicKey, validUntil, spendLimit }
}

function requireFundingRoute(spec: SponsoredCallSpec) {
  if (spec.call === 'register_article' || spec.amount <= BigInt(0)) return
  if (fundingMode() !== (spec.funding ? 'checked' : 'legacy'))
    refuse('SPONSOR_UNAVAILABLE', 'This funding route is unavailable.')
}

/**
 * Simulates a sponsored call (a balance call or an article's registration)
 * in recording mode and checks the auth it asks for.
 */
export async function runPrepare(
  d: SponsorDeps,
  spec: SponsoredPrepareSpec,
  now: number
): Promise<PreparedEntries> {
  if ('key' in spec && spec.key) requireProtectedKey(spec.key.extractable)
  requireFundingRoute(spec)
  const built = sponsoredCallArgs(spec)
  await checkFloor(d)
  await checkReaderAccount(d, spec.reader)
  const maxTime = Math.floor(now / 1000) + 300
  const sim = await simulate(
    d,
    await buildTx(d, Operation.invokeContractFunction(built), maxTime)
  )
  const maxExpiration =
    'funding' in spec && spec.funding
      ? spec.funding.lastValid
      : sim.latestLedger + SIGNATURE_EXPIRY_LEDGERS
  if (
    'funding' in spec &&
    spec.funding &&
    (maxExpiration <= sim.latestLedger ||
      maxExpiration > sim.latestLedger + SIGNATURE_EXPIRY_LEDGERS)
  )
    refuse('SPONSOR_INVALID', 'Funding review is outside its ledger window.')
  const auth = sim.result?.auth ?? []
  const { contexts } = checkRecordedAuthFor(auth, spec)
  const resourceFee = BigInt(sim.minResourceFee)
  checkResourceFee(spec.call, resourceFee)
  return {
    entries: auth.map((e) => e.toXDR('base64')),
    contexts,
    latestLedger: sim.latestLedger,
    maxExpiration,
    feeStroops: resourceFee + BigInt(BASE_FEE),
    maxTime,
  }
}

export type FeeProbe = 'within' | 'near_cap' | 'over_cap' | 'not_simulated'

/**
 * Whether one operation's simulated fee fits its cap now, by the same two
 * comparisons a send makes (the simulation's fee and the assembled
 * envelope's). For readiness: nothing is signed or sent, and it never
 * throws. A fee that no transaction can carry is over every cap.
 * `not_simulated` when the network refused the call or gave no answer.
 * `near_cap`, only when `calm` is given: the fee fits, and is above `calm`.
 */
export async function probeFee(
  server: SponsorServer,
  passphrase: string,
  source: Keypair,
  op: xdr.Operation,
  resourceCap: bigint,
  calm?: bigint
): Promise<FeeProbe> {
  const d = { server, passphrase, sponsor: source } as SponsorDeps
  try {
    const tx = await buildTx(
      d,
      op,
      Math.floor(Date.now() / 1000) + SUBMIT_TIME_BOUND_S
    )
    const sim = await simulate(d, tx)
    const envelopeFee = BigInt(assembleEnvelope(tx, sim).fee)
    const over = (limit: bigint) =>
      BigInt(sim.minResourceFee) > limit ||
      envelopeFee > limit + BigInt(BASE_FEE)
    if (over(resourceCap)) return 'over_cap'
    return calm !== undefined && over(calm) ? 'near_cap' : 'within'
  } catch (error) {
    return error instanceof FeeOverMaximum ? 'over_cap' : 'not_simulated'
  }
}

/** Submits the prepared call with the signed entries, as source and fee payer. */
export async function runSubmit(
  d: SponsorDeps,
  spec: SponsoredCallSpec,
  prepared: string[],
  signedEntries: string[],
  maxExpiration: number,
  hooks: SendHooks = {}
): Promise<Confirmed> {
  requireFundingRoute(spec)
  const funding = spec.call === 'register_article' ? undefined : spec.funding
  const signed = checkSignedMatchesPrepared(
    prepared,
    signedEntries,
    funding ? Math.min(maxExpiration, funding.lastValid) : maxExpiration
  )
  const built = sponsoredCallArgs(spec)
  if (spec.call !== 'register_article' && funding) {
    checkRecordedAuthFor(signed, spec)
    if (
      !hooks.reserveSignature ||
      spec.tabContractId !== d.cfg.tabContractId ||
      spec.tokenContractId !== d.cfg.tokenContractId
    )
      refuse('SPONSOR_INVALID', 'Funding requires a matching reservation.')
    await checkReaderAccount(d, spec.reader)
  }
  await checkFloor(d)
  const tx = await buildTx(
    d,
    Operation.invokeContractFunction({ ...built, auth: signed }),
    Math.floor(Date.now() / 1000) + SUBMIT_TIME_BOUND_S
  )
  const sim = await simulate(d, tx)
  if (
    funding &&
    (sim.latestLedger >=
      Number(addressCredentials(signed[0]!)?.signatureExpirationLedger) ||
      funding.lastValid > sim.latestLedger + SIGNATURE_EXPIRY_LEDGERS)
  )
    refuse(
      'SPONSOR_INVALID',
      'Funding authorization is outside its ledger window.'
    )
  checkResourceFee(spec.call, BigInt(sim.minResourceFee))
  return signSendConfirm(d, tx, sim, feeCap(spec.call), hooks)
}

/**
 * Deploys a passkey account from a `{ func, auth }` payload, after the
 * allowlist checks. `signerKey` is the verified passkey key the account must
 * be born with (hex: public key, then credential id).
 */
export async function runDeploy(
  d: SponsorDeps,
  payload: {
    func: string
    auth: string[]
    contractId: string
    signerKey: string
  },
  hooks: SendHooks = {}
): Promise<Confirmed> {
  if (!d.cfg.accountWasmHash || !d.cfg.accountVerifier) {
    refuse('SPONSOR_DEPLOY_DISABLED', 'Account creation is not configured.')
  }
  const { func, auth } = checkDeployPayload({
    func: payload.func,
    auth: payload.auth,
    wasmHash: d.cfg.accountWasmHash,
    // The sponsor is the deployer: only it can create at the address.
    deployer: d.cfg.publicKey,
    verifier: d.cfg.accountVerifier,
    signerKey: payload.signerKey,
    expectedContractId: payload.contractId,
    passphrase: d.passphrase,
  })
  // The sequence number is read beside the floor: a refusal at the floor
  // still comes before anything is simulated.
  const building = buildTx(
    d,
    Operation.invokeHostFunction({ func, auth }),
    Math.floor(Date.now() / 1000) + SUBMIT_TIME_BOUND_S
  )
  building.catch(() => {})
  await checkFloor(d)
  const tx = await building
  const sim = await simulate(d, tx)
  checkResourceFee('deploy', BigInt(sim.minResourceFee))
  return signSendConfirm(d, tx, sim, DEPLOY_RESOURCE_FEE_CAP, hooks)
}

/**
 * Builds, simulates, signs and sends one operation whose source is `source`
 * (an account that authorizes its own part, such as the practice treasury),
 * and waits for the result, with the same envelope fee check and the same
 * pending rule as the sponsor. No policy of its own: callers check first.
 * `account` is the source's account when the caller has read it already; after
 * `hooks.beforeSign` it is read again. With `confirmUnknownSend`, a send
 * whose answer is unknown (an error or a timeout, not a refusal) is still
 * followed to its result, until the confirmation deadline.
 */
export async function sendAsSource(
  server: SponsorServer,
  passphrase: string,
  source: Keypair,
  op: xdr.Operation,
  maxResourceFee: bigint,
  hooks: SendHooks = {},
  account?: Account,
  opts: { confirmUnknownSend?: boolean } = {}
): Promise<ConfirmedCall> {
  const d = { server, passphrase, sponsor: source } as SponsorDeps
  const build = (read?: Account) =>
    buildTx(d, op, Math.floor(Date.now() / 1000) + SUBMIT_TIME_BOUND_S, read)
  const tx = await build(account)
  const sim = await simulate(d, tx)
  if (BigInt(sim.minResourceFee) > maxResourceFee) {
    refuse(
      'SPONSOR_FEE_OVER_CAP',
      `The fee ${sim.minResourceFee} is over the cap ${maxResourceFee}.`
    )
  }
  return signSendConfirm(
    d,
    tx,
    sim,
    maxResourceFee,
    hooks,
    () => build(),
    opts.confirmUnknownSend === true
  )
}
