/**
 * The tab settler (docs/architecture/v2/03-tab-contract.md, sections 3.2 and
 * 3.8; 05-flows-and-admin.md, section 5.7).
 *
 * `runSettlementCycle` is the whole run with its dependencies injected: the
 * Convex ledger, the chain, and a `SettlementSubmitter`. The Convex action
 * (`convex/tabSettler.ts`) wires the real ones after the network guard; tests
 * and the local-network suite wire their own.
 *
 * Safety rules:
 * - **Single flight.** A run holds the `settler` lease. At most one settlement
 *   is open per settler account; a run that finds one open resolves it first
 *   and submits nothing new while it is pending.
 * - **No lost settlement.** The signed envelope and its hash are recorded
 *   before it is sent. A run that crashes after sending finds the record and
 *   looks the transaction up.
 * - **No double settlement.** A pair in an open settlement is never selected
 *   again, and the contract skips a voucher that is already paid (`STALE`).
 * - **One bad voucher cannot sink a batch.** Pre-checks verify every
 *   signature with the shared encoder; simulation failures are bisected down
 *   to the failing voucher, which is marked `REJECTED` for review.
 * - **One contract per cycle.** A run settles `TAB_CONTRACT_ID` first and
 *   reports that cycle. Each other listed balance contract then gets a short
 *   cycle of its own, under the same lease and from the same account. A
 *   transaction is always for one contract, and a fault of one of these
 *   cycles is logged and changes nothing else.
 */
import type { WithdrawalRun } from './withdrawalWorker'
import { StrKey, xdr, Address } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { decodeContractEventXdr } from './events'
import { hexToBytes, isHexOfLength } from './ids'
import { toStoredValue } from './indexerStore'
import { DAY_LEDGERS, type AcceptedVoucher } from './tabLedger'
import { networkIdOf, verifyEd25519, voucherPayloadBytes } from './voucher'

export const MAX_SETTLE_BATCH = 32
/** Final state of a settlement record (not a tip status). */
export const SETTLEMENT_CONFIRMED = 'CONFIRMED' as const
/**
 * Due for the fallback run when the oldest unsettled receipt is older than
 * this (3.8, rule 1): twice the delay of the run an acceptance schedules, so
 * the fallback settles only what that run left.
 */
export const DUE_AGE_MS = 30_000
/** Due when the unsettled amount reaches this (3.8, rule 2). */
export const DUE_AMOUNT = BigInt(50_000_000)

/**
 * The two due thresholds (3.8, rules 1 and 2). The defaults are the
 * constants above; a deployment sets `TAB_SETTLE_DUE_AGE_MS` and
 * `TAB_SETTLE_DUE_AMOUNT` (base units) to change them. Zero makes every
 * unsettled pair due by that rule. A null amount turns the amount rule off.
 */
export type DueRule = { ageMs: number; amount: bigint | null }

export const DEFAULT_DUE_RULE: DueRule = {
  ageMs: DUE_AGE_MS,
  amount: DUE_AMOUNT,
}

/**
 * The rule while settlement is held: neither age nor amount makes a pair
 * due. Closing tabs and keys near the end of their window still settle,
 * because waiting there can cost a writer the tip.
 */
export const HOLD_DUE_RULE: DueRule = {
  ageMs: Number.POSITIVE_INFINITY,
  amount: null,
}

/**
 * The due rule from the environment. A value that is not a decimal integer
 * is ignored, so a typo never stops settlement: the default applies.
 */
export function dueRuleFromEnv(
  env: Record<string, string | undefined> = process.env
): DueRule {
  const age = env.TAB_SETTLE_DUE_AGE_MS?.trim()
  const amount = env.TAB_SETTLE_DUE_AMOUNT?.trim()
  return {
    ageMs:
      age && /^[0-9]{1,15}$/.test(age) ? Number(age) : DEFAULT_DUE_RULE.ageMs,
    amount:
      amount && /^[0-9]{1,30}$/.test(amount)
        ? BigInt(amount)
        : DEFAULT_DUE_RULE.amount,
  }
}
/** Due, and settled first after closing tabs, this close to the window end. */
export const EXPIRING_LEDGERS = 2 * DAY_LEDGERS
/** Settler lag alerts (3.7): the oldest unsettled receipt is this old. */
export const LAG_ALERT_MS = [5 * 60 * 1000, 60 * 60 * 1000] as const
/**
 * A parked pair (`tabVouchers.parked`) is put back in the queue by the
 * fallback run no sooner than this after it was parked, or parked again.
 */
export const PARK_RETRY_MS = 60 * 60 * 1000
/** How often a parked pair is put back; after that it stays parked. */
export const MAX_PARK_RETURNS = 6
/** Parked pairs one fallback run puts back at most. */
export const PARK_RETURNS_PER_RUN = 8
/** The interval of the fallback run, for the held lag notice below. */
export const FALLBACK_STEP_MS = 60 * 1000
const HOUR_MS = 60 * 60 * 1000

/**
 * Whether a run logs the lag alert. Normally every run that sees the lag
 * does. While settlement is held the lag is expected and every fallback run
 * sees it, so only the run in which the lag passes an alert threshold or a
 * whole hour logs: about once an hour, not sixty times. It rests on the
 * fallback's interval, so a run that comes early or late can repeat or miss
 * one notice.
 */
export function logsLag(lagMs: number, held: boolean): boolean {
  if (!held) return true
  const before = lagMs - FALLBACK_STEP_MS
  return (
    LAG_ALERT_MS.some((x) => lagMs > x && before <= x) ||
    Math.floor(lagMs / HOUR_MS) > Math.floor(before / HOUR_MS)
  )
}
/** Settler account balance alert (3.8). */
export const BALANCE_ALERT_STROOPS = BigInt(500_000_000)
/** Seconds between building a settlement and its upper time bound. */
export const SETTLE_TX_WINDOW_SECONDS = 300
/** A transaction not found this long after its upper bound never landed. */
export const SETTLE_EXPIRY_MARGIN_SECONDS = 30
/** Sweep calls per run; each closes up to its limit per queue. */
export const MAX_SWEEP_CALLS = 5
/** Upper bound on simulations in one run (bisection of 32 vouchers). */
export const MAX_SIMULATIONS = 80

/**
 * Limits of the cycle of a listed contract beside `TAB_CONTRACT_ID`, counted
 * from the start of the run. Settlement and Withdraw share one Stellar
 * account, so these bound what that cycle can take from both: it settles
 * only if it starts in time, starts no simulation and no settlement after
 * the second limit, and looks nothing up after the third.
 */
export const EXTRA_START_MS = 20_000
export const EXTRA_SETTLE_MS = 30_000
export const EXTRA_POLL_MS = 35_000
/** Time limit of each RPC call such a cycle makes. */
export const EXTRA_CALL_MS = 5_000
/**
 * Its settlement's time window, in place of `SETTLE_TX_WINDOW_SECONDS`: one
 * that never lands holds the account for the shortest time.
 */
export const EXTRA_TX_WINDOW_SECONDS = 60
export const EXTRA_POLLS = 3
export const EXTRA_SIMULATIONS = 12
/** Pairs of a failing batch it takes apart; the rest wait for the next run. */
export const EXTRA_BISECTED = 4

/** The limits of the cycle of `TAB_CONTRACT_ID`. */
const OWN_LIMITS = {
  windowSeconds: SETTLE_TX_WINDOW_SECONDS,
  polls: 6,
  simulations: MAX_SIMULATIONS,
  bisected: MAX_SETTLE_BATCH,
}

// ---------------------------------------------------------------------------
// Types

export type SettleCandidate = {
  voucherId: string
  chainEpoch: string
  voucher: AcceptedVoucher
  paidOnChain: string
  /** `cumulative − paidOnChain`. */
  unsettledAmount: string
  oldestUnsettledAt: number | null
  accountStatus: 'OPEN' | 'CLOSING' | 'CLOSED' | null
  /** Last ledger the contract settles this pair (`valid_until + SETTLE_GRACE`). */
  settleBy: number
  /** The pair was parked before: it takes a place only after every other pair. */
  parked?: boolean
}

export type DueReason = 'closing' | 'expiring' | 'age' | 'amount'

/** A voucher as `Tab.settle` takes it. */
export type SettleVoucher = {
  reader: string
  writer: string
  keyId: number
  cumulative: bigint
  receiptsRoot: Uint8Array
  signature: Uint8Array
}

export type SimulationOutcome =
  | { ok: true }
  | { ok: false; kind: 'contract' | 'transient'; message: string }

export type PreparedSubmission = {
  /** Stable for this envelope: the transaction hash for `localKey`. */
  reference: string
  txHash: string | null
  envelopeXdr: string | null
}

export type SendOutcome =
  | { status: 'sent' }
  | { status: 'rejected'; message: string }
  | { status: 'transient'; message: string }

export type LookupOutcome =
  | { status: 'pending' | 'not_found' }
  | { status: 'failed'; txHash: string; ledger: number | null }
  | {
      status: 'success'
      txHash: string
      ledger: number
      /** Base64 `ContractEvent` XDR, one list per operation. */
      contractEventsXdr: string[][]
    }

/**
 * Submits `Tab.settle` for the settler role. `localKey` signs with
 * `TAB_SETTLER_SECRET`; a hosted relayer implements the same contract with
 * its own reference (for example a job id) and its own account.
 */
export interface SettlementSubmitter {
  readonly kind: 'localKey' | 'relayer'
  /** The address that holds the `settler` role (the `settler` argument). */
  readonly settlerAddress: string
  simulate(vouchers: SettleVoucher[]): Promise<SimulationOutcome>
  /** Builds and signs; sends nothing. */
  prepare(
    vouchers: SettleVoucher[],
    maxTime: number
  ): Promise<PreparedSubmission>
  /** Sends a prepared submission. Safe to repeat with the same one. */
  send(prepared: PreparedSubmission): Promise<SendOutcome>
  lookup(prepared: PreparedSubmission): Promise<LookupOutcome>
  /** The settler account's native balance in stroops, if known. */
  balance(): Promise<bigint | null>
}

export type SettlementOutcome =
  | {
      kind: 'settled'
      reader: string
      writer: string
      keyId: number
      cumulative: string
      paidAfter: string
      gross: string
      fee: string
    }
  | {
      kind: 'skipped'
      reader: string
      writer: string
      keyId: number
      cumulative: string
      reason: number
    }

export type OpenSettlement = {
  settlementId: string
  /** The balance contract it settles on; the run's own where it is absent. */
  tabContractId?: string | null
  status: 'PREPARED' | 'SUBMITTED'
  reference: string | null
  txHash: string | null
  envelopeXdr: string | null
  maxTime: number
  attempts: number
}

export type SettlementFinish =
  | {
      status: typeof SETTLEMENT_CONFIRMED
      txHash: string
      ledger: number
      outcomes: SettlementOutcome[]
    }
  | { status: 'FAILED' | 'EXPIRED'; reason: string; txHash?: string }

export type SelectionResult = {
  candidates: SettleCandidate[]
  /** Oldest unsettled receipt among selectable pairs (ms), for the lag alert. */
  oldestUnsettledAt: number | null
  /** Pairs within `EXPIRING_LEDGERS` of their window end, with their value. */
  expiring: { count: number; amount: string }
}

/** The Convex side of a run. */
export type SettlementLedger = {
  acquireLease(holder: string): Promise<boolean>
  releaseLease(holder: string): Promise<void>
  openSettlements(): Promise<OpenSettlement[]>
  sweepExpired(ledger: number): Promise<{ closed: number; more: boolean }>
  /** Puts parked pairs whose time has come back in the queue; how many. */
  returnParked(now: number): Promise<number>
  select(args: { ledger: number; now: number }): Promise<SelectionResult>
  reject(items: Array<{ voucherId: string; reason: string }>): Promise<void>
  begin(args: {
    voucherIds: string[]
    cumulatives: string[]
    submitter: string
    maxTime: number
  }): Promise<string>
  recordPrepared(
    settlementId: string,
    prepared: PreparedSubmission
  ): Promise<void>
  noteAttempt(settlementId: string, error: string): Promise<void>
  finish(settlementId: string, result: SettlementFinish): Promise<void>
  /** The end of a run that did not fail, for settler freshness (#647). */
  recordRun(at: number): Promise<void>
}

export type SettlerDeps = {
  holder: string
  passphrase: string
  tabContractId: string
  ledger: SettlementLedger
  latestLedger(): Promise<{
    sequence: number
    closeTime: number
    healthy?: boolean
  }>
  submitter: SettlementSubmitter
  withdrawal?: WithdrawalRun
  now(): number
  log(code: string, details: Record<string, unknown>): void
  /** Waits between lookups of a just-sent transaction. */
  sleep(ms: number): Promise<void>
  /** Lookups after sending before the run leaves the result to the next run. */
  pollAttempts?: number
  /** The due thresholds; `DEFAULT_DUE_RULE` when omitted. */
  due?: DueRule
  /** The fallback run, not held: it puts parked pairs back when due. */
  returnParked?: boolean
  /**
   * The other balance contracts `BALANCE_CONTRACTS` lists, each settled after
   * `tabContractId`. Absent without that setting; empty when it lists none or
   * is not valid.
   */
  extras?: ContractCycle[]
}

/**
 * What the cycle of one balance contract works with. A contract beside
 * `TAB_CONTRACT_ID` gets no more than this: no lease, no record of the run,
 * no balance alert and no withdrawal.
 */
export type ContractCycle = {
  tabContractId: string
  ledger: Omit<SettlementLedger, 'acquireLease' | 'releaseLease' | 'recordRun'>
  submitter: Omit<SettlementSubmitter, 'balance'>
  latestLedger: SettlerDeps['latestLedger']
}

type CycleDeps = ContractCycle &
  Pick<
    SettlerDeps,
    'passphrase' | 'now' | 'log' | 'sleep' | 'due' | 'returnParked'
  >

type CycleLimits = {
  windowSeconds: number
  polls: number
  simulations: number
  /** Pairs of a failing batch that one run takes apart. */
  bisected: number
  /** Absent for `TAB_CONTRACT_ID`: its cycle has no time limit. */
  time?: { startedAt: number; settleMs: number; pollMs: number }
}

export type CycleResult = {
  status:
    | 'busy'
    | 'idle'
    | 'pending'
    | 'confirmed'
    | 'failed'
    | 'expired'
    | 'nothing_due'
  settlementId?: string
  submitted: number
  rejected: number
  resumed: number
  swept: number
  /** Due pairs this run did not reach: more than one batch was due. */
  remainingDue: number
  /** Pairs a settlement confirmed in this run paid (in full or in part). */
  settled: number
  /** The cycles of the other listed contracts; absent when there is none. */
  extras?: ExtraResult[]
}

/**
 * `waiting`: the shared account was taken, or the run's time was up, so its
 * pairs wait for the next run. `error`: the cycle threw, and the log has why.
 */
export type ExtraResult = Omit<CycleResult, 'status' | 'extras'> & {
  tabContractId: string
  status: CycleResult['status'] | 'waiting' | 'error'
}

// ---------------------------------------------------------------------------
// Freshness (#647)

/**
 * Age of the last run that did not fail at which `/ops/chain` warns: five
 * missed runs of the fallback cron, which runs every minute
 * (`SETTLE_CRON_MINUTES`), and the first lag alert (`LAG_ALERT_MS`).
 */
export const SETTLER_STALE_WARN_MS = 5 * 60 * 1000
/**
 * Age at which it alerts: one day. A closing account's unlock comes
 * `WITHDRAW_DELAY` (about 3 days) after `withdraw_start`; after it, the
 * reader can withdraw what the settler has not settled.
 */
export const SETTLER_STALE_ALERT_MS = 24 * 60 * 60 * 1000

export type SettlerFreshness = {
  /** `unknown`: no run recorded since this field was added. */
  level: 'ok' | 'warning' | 'alert' | 'unknown'
  lastOkAt: number | null
  ageMs: number | null
}

export function settlerFreshness(
  lastOkAt: number | null | undefined,
  now: number
): SettlerFreshness {
  if (lastOkAt === null || lastOkAt === undefined) {
    return { level: 'unknown', lastOkAt: null, ageMs: null }
  }
  const ageMs = Math.max(0, now - lastOkAt)
  const level =
    ageMs >= SETTLER_STALE_ALERT_MS
      ? 'alert'
      : ageMs >= SETTLER_STALE_WARN_MS
        ? 'warning'
        : 'ok'
  return { level, lastOkAt, ageMs }
}

// ---------------------------------------------------------------------------
// Due rules and ordering (3.8)

export function dueReasons(
  c: SettleCandidate,
  at: { ledger: number; now: number },
  rule: DueRule = DEFAULT_DUE_RULE
): DueReason[] {
  const reasons: DueReason[] = []
  if (c.accountStatus === 'CLOSING' || c.accountStatus === 'CLOSED') {
    reasons.push('closing')
  }
  if (c.settleBy - at.ledger <= EXPIRING_LEDGERS) reasons.push('expiring')
  // Zero means "due at once", even in the millisecond of acceptance.
  if (
    c.oldestUnsettledAt !== null &&
    (rule.ageMs === 0 || at.now - c.oldestUnsettledAt > rule.ageMs)
  ) {
    reasons.push('age')
  }
  if (rule.amount !== null && BigInt(c.unsettledAmount) >= rule.amount) {
    reasons.push('amount')
  }
  return reasons
}

/**
 * Due pairs in batch order: closing accounts first, then the soonest window
 * end, then the oldest unsettled receipt. A pair that was parked before
 * comes after every pair that was not, so it never takes the place of one.
 */
export function orderDue(
  candidates: SettleCandidate[],
  at: { ledger: number; now: number },
  rule: DueRule = DEFAULT_DUE_RULE
): SettleCandidate[] {
  const due = candidates
    .map((c) => ({ c, reasons: dueReasons(c, at, rule) }))
    .filter((x) => x.reasons.length > 0)
  const rank = (r: DueReason[]) => (r.includes('closing') ? 0 : 1)
  due.sort((a, b) => {
    const byParked = Number(a.c.parked === true) - Number(b.c.parked === true)
    if (byParked !== 0) return byParked
    const byClosing = rank(a.reasons) - rank(b.reasons)
    if (byClosing !== 0) return byClosing
    if (a.c.settleBy !== b.c.settleBy) return a.c.settleBy - b.c.settleBy
    const ageA = a.c.oldestUnsettledAt ?? Number.MAX_SAFE_INTEGER
    const ageB = b.c.oldestUnsettledAt ?? Number.MAX_SAFE_INTEGER
    if (ageA !== ageB) return ageA - ageB
    return a.c.voucherId < b.c.voucherId ? -1 : 1
  })
  return due.map((x) => x.c)
}

// ---------------------------------------------------------------------------
// Pre-checks (3.2, abort conditions)

/**
 * Rebuilds the payload with the shared encoder and verifies the session
 * signature, as `settle` will. Returns a rejection reason, or null.
 */
export function precheck(
  c: SettleCandidate,
  chain: { passphrase: string; tabContractId: string }
): string | null {
  const v = c.voucher
  if (v.tabContractId !== chain.tabContractId) return 'tab_contract'
  if (!isHexOfLength(v.publicKey, 32)) return 'public_key'
  if (!isHexOfLength(v.receiptsRoot, 32) || !isHexOfLength(v.signature, 64)) {
    return 'encoding'
  }
  if (
    !(
      StrKey.isValidEd25519PublicKey(v.reader) ||
      StrKey.isValidContract(v.reader)
    ) ||
    !(
      StrKey.isValidEd25519PublicKey(v.writer) ||
      StrKey.isValidContract(v.writer)
    )
  ) {
    return 'address'
  }
  let cumulative: bigint
  try {
    cumulative = BigInt(v.cumulative)
  } catch {
    return 'encoding'
  }
  if (cumulative <= BigInt(c.paidOnChain)) return 'stale'
  try {
    const payload = voucherPayloadBytes({
      tab: v.tabContractId,
      networkId: networkIdOf(chain.passphrase),
      reader: v.reader,
      writer: v.writer,
      keyId: v.keyId,
      publicKey: hexToBytes(v.publicKey),
      cumulative,
      receiptsRoot: hexToBytes(v.receiptsRoot),
    })
    return verifyEd25519(v.publicKey, payload, v.signature) ? null : 'signature'
  } catch {
    return 'encoding'
  }
}

export function toSettleVoucher(c: SettleCandidate): SettleVoucher {
  return {
    reader: c.voucher.reader,
    writer: c.voucher.writer,
    keyId: c.voucher.keyId,
    cumulative: BigInt(c.voucher.cumulative),
    receiptsRoot: hexToBytes(c.voucher.receiptsRoot),
    signature: hexToBytes(c.voucher.signature),
  }
}

/**
 * The `Voucher` struct as an `ScVal::Map` with keys in ascending order.
 * `settle` ignores the acceptance, so both acceptance fields are `None`.
 */
export function voucherScVal(v: SettleVoucher): xdr.ScVal {
  const i128 = (value: bigint) => {
    const u = BigInt.asUintN(128, value)
    return xdr.ScVal.scvI128(
      new xdr.Int128Parts({
        hi: xdr.Int64.fromString(BigInt.asIntN(64, u >> BigInt(64)).toString()),
        lo: xdr.Uint64.fromString(
          (u & ((BigInt(1) << BigInt(64)) - BigInt(1))).toString()
        ),
      })
    )
  }
  const entries: Array<[string, xdr.ScVal]> = [
    ['acceptance_signature', xdr.ScVal.scvVoid()],
    ['acceptor', xdr.ScVal.scvVoid()],
    ['cumulative', i128(v.cumulative)],
    ['key_id', xdr.ScVal.scvU32(v.keyId)],
    ['reader', new Address(v.reader).toScVal()],
    ['receipts_root', xdr.ScVal.scvBytes(Buffer.from(v.receiptsRoot))],
    ['signature', xdr.ScVal.scvBytes(Buffer.from(v.signature))],
    ['writer', new Address(v.writer).toScVal()],
  ]
  return xdr.ScVal.scvMap(
    entries.map(
      ([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })
    )
  )
}

/** Arguments of `Tab.settle(settler, vouchers)`. */
export function settleArgs(
  settler: string,
  vouchers: SettleVoucher[]
): xdr.ScVal[] {
  return [
    new Address(settler).toScVal(),
    xdr.ScVal.scvVec(vouchers.map(voucherScVal)),
  ]
}

/**
 * The contract a transaction settles on: that of its one operation, when the
 * operation calls `settle`; null for any other transaction. Undefined for
 * what is not an envelope at all.
 */
export function settledContract(
  envelopeXdr: string | null
): string | null | undefined {
  if (!envelopeXdr) return undefined
  let envelope: xdr.TransactionEnvelope
  try {
    envelope = xdr.TransactionEnvelope.fromXdr(envelopeXdr, 'base64')
  } catch {
    return undefined
  }
  if (envelope.type !== 'envelopeTypeTx') return null
  const { operations } = envelope.v1.tx
  const body = operations[0]?.body
  if (operations.length !== 1 || body?.type !== 'invokeHostFunction')
    return null
  const call = body.invokeHostFunctionOp.hostFunction
  if (
    call.type !== 'hostFunctionTypeInvokeContract' ||
    call.invokeContract.functionName.toString() !== 'settle'
  ) {
    return null
  }
  return Address.fromScAddress(call.invokeContract.contractAddress).toString()
}

// ---------------------------------------------------------------------------
// Simulation and bisection

export class TransientSettlementError extends Error {}

/**
 * A single voucher failed simulation for a reason no voucher can cause on its
 * own (a missing settler role, a wrong contract, a host or network limit).
 * Nothing is rejected: rejecting would close every due pair.
 */
export class SystemicSettlementError extends TransientSettlementError {}

/**
 * Failures that one voucher causes by itself, so rejecting it for review is
 * right: an invalid signature (the host's ed25519 check traps), a missing
 * reader account (`AccountMissing`, 47) and arithmetic overflow (`Overflow`, 43).
 */
export function isVoucherFailure(message: string): boolean {
  return (
    /Error\(Crypto, /.test(message) ||
    /Error\(Contract, #(43|47)\)/.test(message)
  )
}

/**
 * Splits a failing batch until each failure is isolated. Returns the vouchers
 * that simulate together and the ones that fail on their own.
 */
export async function bisect<T>(
  items: T[],
  simulate: (items: T[]) => Promise<SimulationOutcome>,
  budget = { left: MAX_SIMULATIONS }
): Promise<{ good: T[]; rejected: Array<{ item: T; message: string }> }> {
  if (items.length === 0) return { good: [], rejected: [] }
  if (budget.left <= 0) {
    throw new TransientSettlementError('Simulation budget exhausted')
  }
  budget.left--
  const r = await simulate(items)
  if (r.ok) return { good: items, rejected: [] }
  if (r.kind === 'transient') throw new TransientSettlementError(r.message)
  if (items.length === 1) {
    if (!isVoucherFailure(r.message)) {
      throw new SystemicSettlementError(r.message)
    }
    return { good: [], rejected: [{ item: items[0]!, message: r.message }] }
  }
  const mid = Math.ceil(items.length / 2)
  const left = await bisect(items.slice(0, mid), simulate, budget)
  const right = await bisect(items.slice(mid), simulate, budget)
  return {
    good: [...left.good, ...right.good],
    rejected: [...left.rejected, ...right.rejected],
  }
}

/**
 * Bisects, then confirms that the remaining vouchers simulate together. A
 * failing batch longer than `limits.bisected` is cut to that many first.
 */
export async function settleableSet<T>(
  items: T[],
  simulate: (items: T[]) => Promise<SimulationOutcome>,
  limits: Pick<CycleLimits, 'simulations' | 'bisected'> = OWN_LIMITS
): Promise<{ good: T[]; rejected: Array<{ item: T; message: string }> }> {
  const budget = { left: limits.simulations }
  let current = items
  if (items.length > limits.bisected) {
    budget.left--
    const whole = await simulate(items)
    if (whole.ok) return { good: items, rejected: [] }
    if (whole.kind === 'transient') {
      throw new TransientSettlementError(whole.message)
    }
    current = items.slice(0, limits.bisected)
  }
  const rejected: Array<{ item: T; message: string }> = []
  for (;;) {
    const r = await bisect(current, simulate, budget)
    rejected.push(...r.rejected)
    if (r.rejected.length === 0 || r.good.length === 0) {
      return { good: r.good, rejected }
    }
    // Halves that passed apart may still fail together: check the union.
    current = r.good
  }
}

// ---------------------------------------------------------------------------
// Transaction results

/** `TabSettled` and `VoucherSkipped` events of `tabContractId` in a result. */
export function parseSettlementEvents(
  contractEventsXdr: string[][],
  tabContractId: string
): SettlementOutcome[] {
  const out: SettlementOutcome[] = []
  for (const b64 of contractEventsXdr.flat()) {
    let e
    try {
      e = decodeContractEventXdr(b64)
    } catch {
      continue
    }
    if (e.contractId !== tabContractId) continue
    const topics = toStoredValue(e.topics) as unknown[]
    const d = toStoredValue(e.data) as Record<string, unknown>
    if (e.name === 'tab_settled') {
      out.push({
        kind: 'settled',
        reader: String(topics[1]),
        writer: String(topics[2]),
        keyId: Number(d.key_id),
        cumulative: String(d.cumulative),
        paidAfter: String(d.paid_after),
        gross: String(d.gross),
        fee: String(d.fee),
      })
    } else if (e.name === 'voucher_skipped') {
      out.push({
        kind: 'skipped',
        reader: String(topics[1]),
        writer: String(topics[2]),
        keyId: Number(d.key_id),
        cumulative: String(d.cumulative),
        reason: Number(d.reason),
      })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// The run

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}

/** A cycle with a time limit met it: its pairs wait for the next run. */
class OutOfTimeError extends Error {}

const emptyResult = (): CycleResult => ({
  status: 'idle',
  submitted: 0,
  rejected: 0,
  resumed: 0,
  swept: 0,
  remainingDue: 0,
  settled: 0,
})

async function resolveOpen(
  deps: Pick<ContractCycle, 'ledger' | 'submitter' | 'tabContractId'>,
  open: OpenSettlement,
  latest: { sequence: number; closeTime: number },
  resend = true,
  tally?: { settled: number }
): Promise<'pending' | 'confirmed' | 'failed' | 'expired'> {
  if (!open.reference) {
    // Crashed before the signed envelope was recorded: nothing was sent.
    await deps.ledger.finish(open.settlementId, {
      status: 'FAILED',
      reason: 'not_sent',
    })
    return 'failed'
  }
  const prepared: PreparedSubmission = {
    reference: open.reference,
    txHash: open.txHash,
    envelopeXdr: open.envelopeXdr,
  }
  let found: LookupOutcome
  try {
    found = await deps.submitter.lookup(prepared)
  } catch (error) {
    await deps.ledger.noteAttempt(open.settlementId, errorText(error))
    return 'pending'
  }
  if (found.status === 'success') {
    // By the contract the settlement names, which need not be the run's own.
    const tabContractId = open.tabContractId ?? deps.tabContractId
    const outcomes = parseSettlementEvents(
      found.contractEventsXdr,
      tabContractId
    )
    await deps.ledger.finish(open.settlementId, {
      status: SETTLEMENT_CONFIRMED,
      txHash: found.txHash,
      ledger: found.ledger,
      outcomes,
    })
    // A transaction confirms even when every voucher in it was skipped.
    if (tally && tabContractId === deps.tabContractId) {
      tally.settled += outcomes.filter((o) => o.kind === 'settled').length
    }
    return 'confirmed'
  }
  if (found.status === 'failed') {
    await deps.ledger.finish(open.settlementId, {
      status: 'FAILED',
      reason: 'transaction_failed',
      txHash: found.txHash,
    })
    return 'failed'
  }
  if (found.status === 'not_found') {
    if (latest.closeTime > open.maxTime + SETTLE_EXPIRY_MARGIN_SECONDS) {
      // The time bound has passed on chain: it can never be included.
      await deps.ledger.finish(open.settlementId, {
        status: 'EXPIRED',
        reason: 'not_included',
        ...(open.txHash ? { txHash: open.txHash } : {}),
      })
      return 'expired'
    }
    if (!resend) return 'pending'
    // Recorded but maybe never sent (a crash or a send error): send again.
    const sent = await deps.submitter.send(prepared).catch((error) => ({
      status: 'transient' as const,
      message: errorText(error),
    }))
    if (sent.status !== 'sent') {
      await deps.ledger.noteAttempt(open.settlementId, sent.message)
    }
  }
  return 'pending'
}

/** A run that ends without an error and not `failed` records its end time. */
async function recordOk(deps: SettlerDeps, result: CycleResult): Promise<void> {
  if (result.status !== 'failed') await deps.ledger.recordRun(deps.now())
}

/**
 * One settler run (3.8, submission steps): the cycle of `tabContractId`,
 * then one of each contract in `extras`. The result, the record of the run
 * (`recordRun`) and an error are those of the first cycle alone. A run that
 * finds the lease held does nothing and records nothing.
 */
export async function runSettlementCycle(
  deps: SettlerDeps
): Promise<CycleResult> {
  const startedAt = deps.now()
  const contracts = deps.extras ?? []
  const extras: ExtraResult[] = []
  if (!(await deps.ledger.acquireLease(deps.holder))) {
    return { ...emptyResult(), status: 'busy' }
  }
  let result: CycleResult | undefined
  try {
    result = await settleOnce(deps)
    if (contracts.length) await recordOk(deps, result)
  } finally {
    // After the first cycle, whatever became of it. Nothing here throws.
    const taken = result?.status === 'pending'
    for (const contract of contracts) {
      extras.push(await settleExtra(deps, contract, { startedAt, taken }))
    }
    await deps.ledger.releaseLease(deps.holder)
  }
  if (contracts.length) return { ...result, extras }
  await recordOk(deps, result)
  return result
}

/** The cycle of `TAB_CONTRACT_ID`, with the account's other work. */
async function settleOnce(deps: SettlerDeps): Promise<CycleResult> {
  const result = emptyResult()
  try {
    const latest = await deps.latestLedger()
    const now = deps.now()

    // 1. Resolve the open settlement first (single flight per account).
    for (const open of await deps.ledger.openSettlements()) {
      result.resumed++
      const state = await resolveOpen(deps, open, latest, true, result)
      if (state === 'pending') {
        if (
          deps.extras &&
          open.tabContractId &&
          open.tabContractId !== deps.tabContractId
        ) {
          deps.log('TAB_SETTLER_WAITING', {
            tabContractId: open.tabContractId,
            settlementId: open.settlementId,
            maxTime: open.maxTime,
          })
        }
        return { ...result, status: 'pending', settlementId: open.settlementId }
      }
    }

    // An unresolved withdrawal owns the same source sequence as settlement.
    if (await deps.withdrawal?.recover(latest)) {
      return { ...result, status: 'pending' }
    }

    await tidyQueue(deps, latest, now, result)

    // 3. Alerts.
    const balance = await deps.submitter.balance().catch(() => null)
    if (balance !== null && balance < BALANCE_ALERT_STROOPS) {
      deps.log('TAB_SETTLER_BALANCE_LOW', {
        settler: deps.submitter.settlerAddress,
        balance: balance.toString(),
      })
    }
    const settled = await settleDuePairs(deps, latest, now, result, {
      ...OWN_LIMITS,
      ...(deps.pollAttempts !== undefined ? { polls: deps.pollAttempts } : {}),
    })
    if (settled.status !== 'nothing_due') return settled
    const pending = await deps.withdrawal?.dispatch(latest, balance)
    return pending ? { ...settled, status: 'pending' } : settled
  } catch (error) {
    deps.log('TAB_SETTLER_RUN_FAILED', { message: errorText(error) })
    throw error
  }
}

/**
 * The cycle of a contract beside `TAB_CONTRACT_ID`. It never throws. While
 * the account is taken (`run.taken`, or any settlement still open) or the
 * run is already long, it only reads its queue, so its lag alerts go on.
 * Its due rule is the run's without the amount, which is in the base units
 * of `TAB_CONTRACT_ID`'s token.
 */
async function settleExtra(
  deps: SettlerDeps,
  contract: ContractCycle,
  run: { startedAt: number; taken: boolean }
): Promise<ExtraResult> {
  const { tabContractId } = contract
  const cycle: CycleDeps = {
    ...contract,
    passphrase: deps.passphrase,
    now: deps.now,
    sleep: deps.sleep,
    log: (code, details) => deps.log(code, { tabContractId, ...details }),
    due: { ...(deps.due ?? DEFAULT_DUE_RULE), amount: null },
    returnParked: deps.returnParked,
  }
  const result = emptyResult()
  try {
    const latest = await cycle.latestLedger()
    const now = cycle.now()
    if (
      run.taken ||
      now - run.startedAt >= EXTRA_START_MS ||
      (await cycle.ledger.openSettlements()).length
    ) {
      await readQueue(cycle, latest, now)
      return { ...result, tabContractId, status: 'waiting' }
    }
    await tidyQueue(cycle, latest, now, result)
    const settled = await settleDuePairs(cycle, latest, now, result, {
      windowSeconds: EXTRA_TX_WINDOW_SECONDS,
      polls: EXTRA_POLLS,
      simulations: EXTRA_SIMULATIONS,
      bisected: EXTRA_BISECTED,
      time: {
        startedAt: run.startedAt,
        settleMs: EXTRA_SETTLE_MS,
        pollMs: EXTRA_POLL_MS,
      },
    })
    return { ...settled, tabContractId }
  } catch (error) {
    if (error instanceof OutOfTimeError) {
      return { ...result, tabContractId, status: 'waiting' }
    }
    cycle.log('TAB_SETTLER_RUN_FAILED', { message: errorText(error) })
    return { ...result, tabContractId, status: 'error' }
  }
}

async function tidyQueue(
  deps: CycleDeps,
  latest: { sequence: number },
  now: number,
  result: CycleResult
): Promise<void> {
  // 2. Pairs whose window ended can never settle.
  for (let i = 0; i < MAX_SWEEP_CALLS; i++) {
    const swept = await deps.ledger.sweepExpired(latest.sequence)
    result.swept += swept.closed
    if (!swept.more) break
  }

  // A parked pair gets a slow, bounded way back: the fallback run only.
  if (deps.returnParked) await deps.ledger.returnParked(now)
}

/** The selectable pairs, with the alerts on how long they have waited. */
async function readQueue(
  deps: CycleDeps,
  latest: { sequence: number },
  now: number
): Promise<SelectionResult> {
  const selection = await deps.ledger.select({ ledger: latest.sequence, now })
  if (selection.oldestUnsettledAt !== null) {
    const lag = now - selection.oldestUnsettledAt
    const held = deps.due !== undefined && !Number.isFinite(deps.due.ageMs)
    for (const threshold of [...LAG_ALERT_MS].reverse()) {
      if (lag > threshold) {
        if (logsLag(lag, held)) {
          deps.log('TAB_SETTLER_LAG', { lagMs: lag, thresholdMs: threshold })
        }
        break
      }
    }
  }
  if (selection.expiring.count > 0) {
    deps.log('TAB_SETTLER_KEY_EXPIRING', selection.expiring)
  }
  return selection
}

/**
 * Steps 3 to 7 on one contract: reads the queue, then settles one batch.
 * `nothing_due` when no pair was left to send.
 */
async function settleDuePairs(
  deps: CycleDeps,
  latest: { sequence: number },
  now: number,
  result: CycleResult,
  limits: CycleLimits
): Promise<CycleResult> {
  const { time } = limits
  const inTime = () => {
    if (time && deps.now() - time.startedAt >= time.settleMs) {
      throw new OutOfTimeError()
    }
  }
  const selection = await readQueue(deps, latest, now)

  // 4. Due pairs, pre-checked with the shared encoder.
  const ordered = orderDue(
    selection.candidates,
    { ledger: latest.sequence, now },
    deps.due
  )
  const rejections: Array<{ voucherId: string; reason: string }> = []
  const checked: SettleCandidate[] = []
  let reached = 0
  for (const c of ordered) {
    if (checked.length >= MAX_SETTLE_BATCH) break
    reached++
    const reason = precheck(c, deps)
    if (reason === 'stale') continue
    if (reason)
      rejections.push({
        voucherId: c.voucherId,
        reason: `precheck:${reason}`,
      })
    else checked.push(c)
  }
  result.remainingDue = ordered.length - reached

  // 5. Simulate, bisecting on failure. A failure no single voucher explains
  // stops the run without rejecting anything.
  let simulated: Awaited<ReturnType<typeof settleableSet<SettleCandidate>>>
  try {
    simulated = await settleableSet(
      checked,
      async (items) => {
        inTime()
        return deps.submitter.simulate(items.map(toSettleVoucher))
      },
      limits
    )
  } catch (error) {
    if (error instanceof SystemicSettlementError) {
      deps.log('TAB_SETTLER_SIMULATION_FAILED', {
        message: errorText(error),
        vouchers: checked.length,
      })
      return { ...result, status: 'failed' }
    }
    throw error
  }
  const { good, rejected } = simulated
  for (const r of rejected) {
    rejections.push({
      voucherId: r.item.voucherId,
      reason: `simulation:${r.message}`.slice(0, 500),
    })
  }
  if (rejections.length) {
    await deps.ledger.reject(rejections)
    deps.log('TAB_SETTLER_REJECTED', {
      count: rejections.length,
      voucherIds: rejections.map((r) => r.voucherId),
    })
    result.rejected = rejections.length
  }
  if (good.length === 0) return { ...result, status: 'nothing_due' }

  // 6. Record, sign, record the envelope, then send.
  inTime()
  const maxTime = Math.floor(now / 1000) + limits.windowSeconds
  const settlementId = await deps.ledger.begin({
    voucherIds: good.map((c) => c.voucherId),
    cumulatives: good.map((c) => c.voucher.cumulative),
    submitter: deps.submitter.kind,
    maxTime,
  })
  result.settlementId = settlementId
  result.submitted = good.length
  const prepared = await deps.submitter.prepare(
    good.map(toSettleVoucher),
    maxTime
  )
  await deps.ledger.recordPrepared(settlementId, prepared)
  const sent = await deps.submitter.send(prepared)
  if (sent.status === 'rejected') {
    await deps.ledger.finish(settlementId, {
      status: 'FAILED',
      reason: sent.message,
    })
    return { ...result, status: 'failed' }
  }
  if (sent.status === 'transient') {
    await deps.ledger.noteAttempt(settlementId, sent.message)
    return { ...result, status: 'pending' }
  }

  // 7. Poll briefly; a later run resumes from the record otherwise.
  for (let i = 0; i < limits.polls; i++) {
    const wait = i === 0 ? 2_000 : 5_000
    if (time && deps.now() + wait - time.startedAt > time.pollMs) break
    await deps.sleep(wait)
    const state = await resolveOpen(
      deps,
      {
        settlementId,
        status: 'SUBMITTED',
        reference: prepared.reference,
        txHash: prepared.txHash,
        envelopeXdr: prepared.envelopeXdr,
        maxTime,
        attempts: 0,
      },
      await deps.latestLedger(),
      false,
      result
    )
    if (state !== 'pending') return { ...result, status: state }
  }
  return { ...result, status: 'pending' }
}
