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
 * - **No settlement at any price.** Nothing is signed over
 *   `SETTLE_FEE_PER_PAIR` for each pair, or `SETTLE_FEE_LAST` for one pair
 *   that cannot wait. A pair over its limit stays in the queue.
 * - **One contract per cycle.** A run settles `TAB_CONTRACT_ID` first and
 *   reports that cycle. Each other listed balance contract then gets a short
 *   cycle of its own, under the same lease and from the same account. A
 *   transaction is always for one contract, and a fault of one of these
 *   cycles is logged and changes nothing else.
 * - **One envelope per account.** While an envelope of one contract may still
 *   land, no other contract sends and no withdrawal does. That hold ends when
 *   the ledger has passed the envelope's time, whatever a lookup answers
 *   (`holdsAccount`). Each contract's cycle looks up only its own.
 */
import type { WithdrawalRun } from './withdrawalWorker'
import { StrKey, xdr, Address } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { decodeContractEventXdr } from './events'
import { hexToBytes, isHexOfLength } from './ids'
import { toStoredValue } from './indexerStore'
import { DAY_LEDGERS, type AcceptedVoucher } from './tabLedger'
import { withinMs } from './rpc'
import { networkIdOf, verifyEd25519, voucherPayloadBytes } from './voucher'

export const MAX_SETTLE_BATCH = 32
/**
 * Waiting tips one batch pays at most, over all its pairs. The index and the
 * settler's own record each mark every one of them in one Convex mutation,
 * which can read 16 MiB. With the largest rows the app can store, a batch at
 * both limits reads about 13.4 (`scripts/chain/waiting-tips.test.ts`). A pair
 * that is over it alone still goes, alone (`MAX_WAITING_TIPS` keeps a pair
 * at it).
 */
export const MAX_SETTLE_TIPS = 60
/**
 * Tips of one batch's pairs at most, the paid ones too. The same mutations
 * read each of them twice, about 4 KB together: 32 pairs that had 128 tips
 * each would pass 16 MiB with one waiting tip in each pair.
 */
export const MAX_SETTLE_HISTORY = 500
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
 * The most a settlement may cost for each pair in it, in stroops of the whole
 * envelope: 0.7 XLM, about twice the dearest pair (a writer with nothing left
 * to withdraw) while Stellar's stored data is at its target size. Above that
 * size the network raises its price for new entries steeply. A pair over the
 * limit waits in the queue: its tips stay accepted, and each run asks the
 * price again.
 */
export const SETTLE_FEE_PER_PAIR = BigInt(7_000_000)
/**
 * The limit for one pair that cannot wait, settled on its own: 100 XLM. Its
 * balance is closing or its key is near the end of its window, so waiting
 * can cost the writer the tip (`cannotWait`). Over this limit nothing is
 * sent and the run says so (`TAB_SETTLER_TIP_AT_RISK`).
 */
export const SETTLE_FEE_LAST = BigInt(1_000_000_000)

/**
 * Limits of the cycle of a contract beside `TAB_CONTRACT_ID`, counted from
 * the start of the run. Settlement and Withdraw share one Stellar account, so
 * these bound what that cycle can take from both: it settles only if it
 * starts before the first limit; it begins no settlement, and no RPC request
 * that builds, checks or sends one, at or after the second; and it reads no
 * ledger and looks nothing up at or after the third (`extraRequest`).
 */
export const EXTRA_START_MS = 20_000
export const EXTRA_SETTLE_MS = 30_000
export const EXTRA_POLL_MS = 35_000
/** Time limit of each RPC request such a cycle makes. */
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
  /** The tips that amount is of. Never fewer than there are. */
  waitingTips: number
  /** Every tip of the pair, the paid ones too. */
  allTips: number
  oldestUnsettledAt: number | null
  accountStatus: 'OPEN' | 'CLOSING' | 'CLOSED' | null
  /** Last ledger the contract settles this pair (`valid_until + SETTLE_GRACE`). */
  settleBy: number
  /** While the balance is closing: the reader can take it out from here on. */
  unlockLedger?: number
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
  /** `fee`: what the whole envelope would cost, in stroops. */
  | { ok: true; fee: bigint }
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
  /**
   * Builds and signs; sends nothing. Signs nothing that costs more than
   * `maxFee`: it throws `FeeCeiling`, as the price can rise after `simulate`.
   */
  prepare(
    vouchers: SettleVoucher[],
    maxTime: number,
    maxFee: bigint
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
  /** Set once its hold on other work has ended (`tabSettlements`). */
  holdEndedAt?: number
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
  /**
   * `uncovered`, of a contract with its own position only: pairs past their
   * window that stay open, because the position does not prove every ledger
   * since their oldest receipt was read.
   */
  sweepExpired(
    ledger: number
  ): Promise<{ closed: number; more: boolean; uncovered?: number }>
  /** Puts parked pairs whose time has come back in the queue; how many. */
  returnParked(now: number): Promise<number>
  select(args: { ledger: number; now: number }): Promise<SelectionResult>
  reject(items: Array<{ voucherId: string; reason: string }>): Promise<void>
  begin(args: {
    voucherIds: string[]
    cumulatives: string[]
    submitter: string
    maxTime: number
    /** Of the run's ledger: what decides whether another contract holds it. */
    closeTime: number
  }): Promise<string>
  recordPrepared(
    settlementId: string,
    prepared: PreparedSubmission
  ): Promise<void>
  noteAttempt(settlementId: string, error: string): Promise<void>
  /** Records the ledger close time that ended a settlement's hold on others. */
  endHold(settlementId: string, closeTime: number): Promise<void>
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
  /**
   * The cycle of a contract that is not listed, or no longer: the run uses it
   * only to follow an open settlement of that contract to its end.
   */
  recover?(tabContractId: string): ContractCycle
  /** What the cycles of one run share; the run starts it. */
  run?: RunState
}

/** What the cycles of one run share (`newRun`). */
export type RunState = {
  /** The start of the run (ms): the limits of its later cycles count from it. */
  startedAt: number
  /**
   * The highest source sequence of an envelope that this run saw included,
   * sent by it or by an earlier one (`noteIncluded`).
   */
  included: bigint | null
  /** The last ledger that the cycle of `TAB_CONTRACT_ID` read. */
  latest: { sequence: number; closeTime: number } | null
  /** The account's balance as that cycle read it, in stroops, if known. */
  balance: bigint | null
  /** A withdrawal's envelope holds the account. */
  withdrawing: boolean
  /** Contracts beside `TAB_CONTRACT_ID` with an open settlement. */
  open: Set<string>
}

export const newRun = (startedAt = 0): RunState => ({
  startedAt,
  included: null,
  latest: null,
  balance: null,
  withdrawing: false,
  open: new Set(),
})

/**
 * What the cycle of one balance contract works with. A contract beside
 * `TAB_CONTRACT_ID` gets no more than this: no lease, no record of the run,
 * no balance alert and no withdrawal. Each RPC request it makes goes through
 * `extraRequest`.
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
  > & { run: RunState }

type CycleLimits = {
  windowSeconds: number
  polls: number
  simulations: number
  /** Pairs of a failing batch that one run takes apart. */
  bisected: number
  /** Absent for `TAB_CONTRACT_ID`: its cycle has no time limit. */
  time?: { settleMs: number; pollMs: number }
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
  /** Due pairs left in the queue for their price; absent when there is none. */
  held?: { reason: 'fee_ceiling'; count: number }
  /** The cycles of the other contracts; absent when there is none. */
  extras?: ExtraResult[]
}

/**
 * `waiting`: the shared account was taken, the run's time was up, or the
 * account read was behind, so its pairs wait for the next run. `error`: the
 * cycle threw, and the log has why.
 */
export type ExtraResult = Omit<CycleResult, 'status' | 'extras'> & {
  tabContractId: string
  status: CycleResult['status'] | 'waiting' | 'error'
}

// ---------------------------------------------------------------------------
// Freshness (#647)

/**
 * Age of the last run that did not fail at which `/ops/chain` warns: two
 * missed fallback runs while nothing waits (`SETTLE_IDLE_MINUTES`), and half
 * of another.
 */
export const SETTLER_STALE_WARN_MS = 25 * 60 * 1000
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
 * The transaction of an envelope; null for an envelope of another kind.
 * Undefined for what is not an envelope at all.
 */
function transactionOf(
  envelopeXdr: string | null | undefined
): xdr.Transaction | null | undefined {
  if (!envelopeXdr) return undefined
  let envelope: xdr.TransactionEnvelope
  try {
    envelope = xdr.TransactionEnvelope.fromXdr(envelopeXdr, 'base64')
  } catch {
    return undefined
  }
  return envelope.type === 'envelopeTypeTx' ? envelope.v1.tx : null
}

/**
 * Notes that the network included an envelope of the settler account, a
 * settlement or a withdrawal, paid or failed: its sequence is used. The run
 * then signs no envelope of a contract beside `TAB_CONTRACT_ID` at or below
 * it (`extraRpc`). One with an older sequence changes nothing.
 */
export function noteIncluded(
  run: RunState,
  envelopeXdr: string | null | undefined
): void {
  const sequence = transactionOf(envelopeXdr)?.seqNum
  if (sequence === undefined) return
  if (run.included === null || sequence > run.included) run.included = sequence
}

/**
 * The contract a transaction settles on: that of its one operation, when the
 * operation calls `settle`; null for any other transaction. Undefined for
 * what is not an envelope at all.
 */
export function settledContract(
  envelopeXdr: string | null
): string | null | undefined {
  const tx = transactionOf(envelopeXdr)
  if (!tx) return tx
  const { operations } = tx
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

/** The envelope would cost more than its limit, so nothing was signed. */
export class FeeCeiling extends Error {
  constructor(readonly fee: bigint) {
    super('fee_ceiling')
  }
}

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

/** A pair that waits for a lower price, with what it would cost on its own. */
export type HeldPair<T> = { item: T; fee: bigint }

export type SettleableSet<T> = {
  /** Together within `SETTLE_FEE_PER_PAIR` for each of them. */
  good: T[]
  held: HeldPair<T>[]
  rejected: Array<{ item: T; message: string }>
}

/**
 * Splits a failing batch until each failure is isolated, and a batch over the
 * fee limit until each pair that is over it alone is known. Returns the
 * vouchers that simulate together, the ones that wait for a lower price, and
 * the ones that fail on their own.
 */
export async function bisect<T>(
  items: T[],
  simulate: (items: T[]) => Promise<SimulationOutcome>,
  budget = { left: MAX_SIMULATIONS }
): Promise<SettleableSet<T>> {
  if (items.length === 0) return { good: [], held: [], rejected: [] }
  if (budget.left <= 0) {
    throw new TransientSettlementError('Simulation budget exhausted')
  }
  budget.left--
  const r = await simulate(items)
  if (r.ok) {
    if (r.fee <= SETTLE_FEE_PER_PAIR * BigInt(items.length)) {
      return { good: items, held: [], rejected: [] }
    }
    if (items.length === 1) {
      return {
        good: [],
        held: [{ item: items[0]!, fee: r.fee }],
        rejected: [],
      }
    }
  } else {
    if (r.kind === 'transient') throw new TransientSettlementError(r.message)
    if (items.length === 1) {
      if (!isVoucherFailure(r.message)) {
        throw new SystemicSettlementError(r.message)
      }
      return {
        good: [],
        held: [],
        rejected: [{ item: items[0]!, message: r.message }],
      }
    }
  }
  const mid = Math.ceil(items.length / 2)
  const left = await bisect(items.slice(0, mid), simulate, budget)
  const right = await bisect(items.slice(mid), simulate, budget)
  return {
    good: [...left.good, ...right.good],
    held: [...left.held, ...right.held],
    rejected: [...left.rejected, ...right.rejected],
  }
}

/**
 * Bisects, then confirms that the remaining vouchers simulate together. A
 * batch that fails or costs too much is cut first to `bisected` vouchers, or
 * to the fewer that `budget` can take apart one by one; the others are in
 * `rest`, and nothing is known of them.
 */
export async function settleableSet<T>(
  items: T[],
  simulate: (items: T[]) => Promise<SimulationOutcome>,
  bisected = MAX_SETTLE_BATCH,
  budget = { left: MAX_SIMULATIONS }
): Promise<SettleableSet<T> & { rest: T[] }> {
  const most = Math.min(bisected, Math.floor((budget.left - 1) / 2))
  let current = items
  if (items.length > most) {
    budget.left--
    const whole = await simulate(items)
    if (whole.ok) {
      if (whole.fee <= SETTLE_FEE_PER_PAIR * BigInt(items.length)) {
        return { good: items, held: [], rejected: [], rest: [] }
      }
    } else if (whole.kind === 'transient') {
      throw new TransientSettlementError(whole.message)
    }
    current = items.slice(0, most)
  }
  const rest = items.slice(current.length)
  const held: HeldPair<T>[] = []
  const rejected: SettleableSet<T>['rejected'] = []
  for (;;) {
    const r = await bisect(current, simulate, budget)
    held.push(...r.held)
    rejected.push(...r.rejected)
    if (r.rejected.length === 0 || r.good.length === 0) {
      return { good: r.good, held, rejected, rest }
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

/** The settler account's balance, with the alert that it is low. */
export async function readBalance(
  deps: Pick<SettlerDeps, 'submitter' | 'log'>
): Promise<bigint | null> {
  const balance = await deps.submitter.balance().catch(() => null)
  if (balance !== null && balance < BALANCE_ALERT_STROOPS) {
    deps.log('TAB_SETTLER_BALANCE_LOW', {
      settler: deps.submitter.settlerAddress,
      balance: balance.toString(),
    })
  }
  return balance
}

export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}

/**
 * A cycle beside `TAB_CONTRACT_ID` stops here: its time is up, or the account
 * read is behind (`behind`). Nothing was sent; its pairs wait for the next
 * run. A submitter passes it on as it is.
 */
export class CycleWait extends Error {
  constructor(
    message: string,
    readonly behind?: { sequence: string; included: string }
  ) {
    super(message)
  }
}

/**
 * The one way an RPC request of a cycle beside `TAB_CONTRACT_ID` starts. It
 * reads the clock just before the request, refuses it at or after `limitMs`
 * of the run, and waits `EXTRA_CALL_MS` for its answer at most.
 */
export function extraRequest(run: RunState, now: () => number) {
  return async <V>(
    name: string,
    limitMs: number,
    request: () => Promise<V>
  ): Promise<V> => {
    if (now() - run.startedAt >= limitMs) {
      throw new CycleWait(`No time left for ${name}`)
    }
    return withinMs(request(), EXTRA_CALL_MS, name)
  }
}

/** The ledger is past the envelope's time: it can never be included. */
const pastItsTime = (
  open: Pick<OpenSettlement, 'maxTime'>,
  latest: { closeTime: number }
) => latest.closeTime > open.maxTime + SETTLE_EXPIRY_MARGIN_SECONDS

/**
 * Whether an open settlement keeps other contracts and withdrawals from
 * sending: its envelope was recorded, so it may have been sent, and the
 * ledger is not past its time. Decided from the row and a ledger's close
 * time alone, so no failing lookup can hold the account for longer.
 */
export const holdsAccount = (
  open: Pick<OpenSettlement, 'reference' | 'maxTime' | 'holdEndedAt'>,
  latest: { closeTime: number }
): boolean =>
  open.reference !== null &&
  open.holdEndedAt === undefined &&
  !pastItsTime(open, latest)

const emptyResult = (): CycleResult => ({
  status: 'idle',
  submitted: 0,
  rejected: 0,
  resumed: 0,
  swept: 0,
  remainingDue: 0,
  settled: 0,
})

/** Looks for the result of an open settlement of the cycle's own contract. */
async function resolveOpen(
  deps: Pick<ContractCycle, 'ledger' | 'submitter' | 'tabContractId'>,
  run: RunState,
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
    if (!(error instanceof CycleWait)) {
      await deps.ledger.noteAttempt(open.settlementId, errorText(error))
    }
    return 'pending'
  }
  if (found.status === 'success' || found.status === 'failed') {
    noteIncluded(run, open.envelopeXdr)
  }
  if (found.status === 'success') {
    const outcomes = parseSettlementEvents(
      found.contractEventsXdr,
      deps.tabContractId
    )
    await deps.ledger.finish(open.settlementId, {
      status: SETTLEMENT_CONFIRMED,
      txHash: found.txHash,
      ledger: found.ledger,
      outcomes,
    })
    // A transaction confirms even when every voucher in it was skipped.
    if (tally) {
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
    if (pastItsTime(open, latest)) {
      await deps.ledger.finish(open.settlementId, {
        status: 'EXPIRED',
        reason: 'not_included',
        ...(open.txHash ? { txHash: open.txHash } : {}),
      })
      return 'expired'
    }
    if (!resend) return 'pending'
    // Recorded but maybe never sent (a crash or a send error): send again.
    const sent = await deps.submitter
      .send(prepared)
      .catch((error) =>
        error instanceof CycleWait
          ? null
          : { status: 'transient' as const, message: errorText(error) }
      )
    if (sent && sent.status !== 'sent') {
      await deps.ledger.noteAttempt(open.settlementId, sent.message)
    }
  }
  return 'pending'
}

/** A run that ends without an error and not `failed` records its end time. */
async function recordOk(deps: SettlerDeps, result: CycleResult): Promise<void> {
  if (result.status === 'failed') return
  // This is only an operator heartbeat. Losing it must not hide a confirmed
  // payment from the index or prevent another batch from being scheduled.
  const at = deps.now()
  try {
    await deps.ledger.recordRun(at)
  } catch {
    deps.log('TAB_SETTLER_STATUS_NOT_RECORDED', {})
  }
}

/**
 * One settler run (3.8, submission steps): the cycle of `tabContractId`,
 * then one of each contract in `extras`. The result, the record of the run
 * (`recordRun`) and an error are those of the first cycle alone. A run that
 * finds the lease held does nothing and records nothing.
 *
 * An open settlement of a contract that is not listed gets a cycle too, which
 * only looks for its result (`recover`).
 */
export async function runSettlementCycle(
  deps: SettlerDeps
): Promise<CycleResult> {
  const run = Object.assign(deps.run ?? newRun(), newRun(deps.now()))
  const listed = deps.extras ?? []
  const extras: ExtraResult[] = []
  if (!(await deps.ledger.acquireLease(deps.holder))) {
    return { ...emptyResult(), status: 'busy' }
  }
  /** Known once the first cycle has read the open settlements. */
  const left = () =>
    deps.recover
      ? [...run.open].filter(
          (id) => !listed.some((c) => c.tabContractId === id)
        )
      : []
  let result: CycleResult
  try {
    result = await settleOnce(deps, run)
    // A following run can take the lease immediately after release. Record
    // the primary cycle while its claim to this lease can still be checked.
    await recordOk(deps, result)
  } finally {
    // After the first cycle, whatever became of it. Nothing here throws.
    for (const contract of listed) {
      extras.push(await settleExtra(deps, contract, run))
    }
    for (const tabContractId of left()) {
      const contract = deps.recover!(tabContractId)
      extras.push(await settleExtra(deps, contract, run, false))
    }
    await deps.ledger.releaseLease(deps.holder)
  }
  if (listed.length || left().length) return { ...result, extras }
  return result
}

/** The cycle of `TAB_CONTRACT_ID`, with the account's other work. */
async function settleOnce(
  deps: SettlerDeps,
  run: RunState
): Promise<CycleResult> {
  const result = emptyResult()
  try {
    const latest = await deps.latestLedger()
    run.latest = latest
    const now = deps.now()

    // 1. Resolve the open settlement first (single flight per account).
    const others: OpenSettlement[] = []
    for (const open of await deps.ledger.openSettlements()) {
      if (open.tabContractId && open.tabContractId !== deps.tabContractId) {
        others.push(open)
        run.open.add(open.tabContractId)
        continue
      }
      result.resumed++
      const state = await resolveOpen(deps, run, open, latest, true, result)
      if (state === 'pending') {
        return { ...result, status: 'pending', settlementId: open.settlementId }
      }
    }
    // One of another contract only holds the account. Its result is for the
    // cycle of its own contract: no request is made for it here.
    for (const open of others) {
      if (holdsAccount(open, latest)) {
        deps.log('TAB_SETTLER_WAITING', {
          tabContractId: open.tabContractId,
          settlementId: open.settlementId,
          maxTime: open.maxTime,
        })
        return { ...result, status: 'pending', settlementId: open.settlementId }
      }
      // Withdraw decides from the row alone, so the row gets the proof.
      if (open.reference && open.holdEndedAt === undefined) {
        await deps.ledger.endHold(open.settlementId, latest.closeTime)
      }
    }

    // An unresolved withdrawal owns the same source sequence as settlement.
    if (await deps.withdrawal?.recover(latest)) {
      run.withdrawing = true
      return { ...result, status: 'pending' }
    }

    const cycle: CycleDeps = { ...deps, run }
    await tidyQueue(cycle, latest, now, result)

    // 3. Alerts.
    const balance = await readBalance(deps)
    run.balance = balance
    const settled = await settleDuePairs(cycle, latest, now, result, {
      ...OWN_LIMITS,
      ...(deps.pollAttempts !== undefined ? { polls: deps.pollAttempts } : {}),
    })
    if (settled.status !== 'nothing_due') return settled
    const pending = await deps.withdrawal?.dispatch(latest, balance)
    if (!pending) return settled
    run.withdrawing = true
    return { ...settled, status: 'pending' }
  } catch (error) {
    deps.log('TAB_SETTLER_RUN_FAILED', { message: errorText(error) })
    throw error
  }
}

/**
 * The cycle of a contract beside `TAB_CONTRACT_ID`. It never throws. It looks
 * for the result of its own open settlement first, and sends nothing new
 * while that one has none. While the account is taken, or the run is already
 * long, it only reads its queue, so its lag alerts go on. Its due rule is the
 * run's without the amount, which is in the base units of
 * `TAB_CONTRACT_ID`'s token. For a contract that is not listed it ends after
 * the first step.
 */
async function settleExtra(
  deps: SettlerDeps,
  contract: ContractCycle,
  run: RunState,
  listed = true
): Promise<ExtraResult> {
  const { tabContractId } = contract
  const cycle: CycleDeps = {
    ...contract,
    run,
    passphrase: deps.passphrase,
    now: deps.now,
    sleep: deps.sleep,
    log: (code, details) => deps.log(code, { tabContractId, ...details }),
    due: { ...(deps.due ?? DEFAULT_DUE_RULE), amount: null },
    returnParked: deps.returnParked,
  }
  const result = emptyResult()
  try {
    const latest = await cycle.latestLedger().catch((error) => {
      // Too late for a request: the run's own reading still dates the queue.
      if (error instanceof CycleWait && run.latest) return run.latest
      throw error
    })
    let taken = run.withdrawing
    let status: ExtraResult['status'] = 'waiting'
    for (const open of await cycle.ledger.openSettlements()) {
      if (open.tabContractId !== tabContractId) {
        taken ||= holdsAccount(open, latest)
        continue
      }
      result.resumed++
      status = await resolveOpen(cycle, run, open, latest, true, result)
      if (status !== 'pending') continue
      taken = true
      result.settlementId = open.settlementId
    }
    if (!listed) return { ...result, tabContractId, status }
    const now = cycle.now()
    if (taken || now - run.startedAt >= EXTRA_START_MS) {
      await readQueue(cycle, latest, now)
      return { ...result, tabContractId, status }
    }
    await tidyQueue(cycle, latest, now, result)
    const settled = await settleDuePairs(cycle, latest, now, result, {
      windowSeconds: EXTRA_TX_WINDOW_SECONDS,
      polls: EXTRA_POLLS,
      simulations: EXTRA_SIMULATIONS,
      bisected: EXTRA_BISECTED,
      time: { settleMs: EXTRA_SETTLE_MS, pollMs: EXTRA_POLL_MS },
    })
    return { ...settled, tabContractId }
  } catch (error) {
    if (error instanceof CycleWait) {
      if (error.behind) cycle.log('TAB_SETTLER_ACCOUNT_BEHIND', error.behind)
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
  let uncovered = 0
  for (let i = 0; i < MAX_SWEEP_CALLS; i++) {
    const swept = await deps.ledger.sweepExpired(latest.sequence)
    result.swept += swept.closed
    uncovered = swept.uncovered ?? 0
    if (!swept.more) break
  }
  if (uncovered) deps.log('TAB_SETTLER_PAIRS_UNCOVERED', { count: uncovered })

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

/** The most the run pays for one pair that cannot wait: never so much that
 * the account falls under its alert balance and stops paying for the rest. */
function lastLimit(balance: bigint | null): bigint {
  if (balance === null) return SETTLE_FEE_LAST
  const spare = balance - BALANCE_ALERT_STROOPS
  return spare < SETTLE_FEE_LAST ? spare : SETTLE_FEE_LAST
}

/**
 * Says which due pairs stay in the queue for their price. Nothing of them is
 * changed: the next run asks the price again. One of them that cannot wait
 * is over the last limit too, so the writer can lose the tip if the price
 * stays: that has a line of its own.
 */
function reportHeld(
  deps: CycleDeps,
  held: HeldPair<SettleCandidate>[],
  cannotWait: (c: SettleCandidate) => boolean,
  result: CycleResult
): void {
  if (held.length === 0) return
  const reason = 'fee_ceiling' as const
  const line = (pairs: HeldPair<SettleCandidate>[], limit: bigint) => {
    const fees = pairs.map((h) => h.fee)
    return {
      reason,
      count: pairs.length,
      voucherIds: pairs.map((h) => h.item.voucherId),
      lowestFee: fees.reduce((a, b) => (b < a ? b : a)).toString(),
      limit: limit.toString(),
    }
  }
  result.held = { reason, count: (result.held?.count ?? 0) + held.length }
  deps.log('TAB_SETTLER_FEE_CEILING', line(held, SETTLE_FEE_PER_PAIR))
  const atRisk = held.filter((h) => cannotWait(h.item))
  const deadline = ({ item }: HeldPair<SettleCandidate>) =>
    Math.min(item.settleBy, item.unlockLedger ?? item.settleBy)
  if (atRisk.length === 0) return
  deps.log('TAB_SETTLER_TIP_AT_RISK', {
    ...line(atRisk, lastLimit(deps.run.balance)),
    amount: atRisk
      .reduce((sum, h) => sum + BigInt(h.item.unsettledAmount), BigInt(0))
      .toString(),
    deadlineLedger: Math.min(...atRisk.map(deadline)),
  })
}

/**
 * Steps 3 to 7 on one contract: reads the queue, then settles one batch.
 * `nothing_due` when no pair was left to send.
 */
async function settleDuePairs(
  deps: CycleDeps,
  latest: { sequence: number; closeTime: number },
  now: number,
  result: CycleResult,
  limits: CycleLimits
): Promise<CycleResult> {
  const { time } = limits
  const { run } = deps
  const selection = await readQueue(deps, latest, now)

  const at = { ledger: latest.sequence, now }
  const ordered = orderDue(selection.candidates, at, deps.due)
  // Due while settlement is held too: waiting can cost the writer the tip.
  const cannotWait = (c: SettleCandidate) =>
    dueReasons(c, at, HOLD_DUE_RULE).length > 0
  const payable = (h: HeldPair<SettleCandidate>) =>
    h.fee <= lastLimit(run.balance) && cannotWait(h.item)

  const rejections: Array<{ voucherId: string; reason: string }> = []
  const held: HeldPair<SettleCandidate>[] = []
  const budget = { left: limits.simulations }
  let checked: SettleCandidate[] = []
  let good: SettleCandidate[]
  let reached = 0
  /** Whether a pair still has a place in the batch. The first always has. */
  const fits = (next: SettleCandidate) =>
    checked.length === 0 ||
    (checked.length < MAX_SETTLE_BATCH &&
      checked.reduce((sum, c) => sum + c.waitingTips, next.waitingTips) <=
        MAX_SETTLE_TIPS &&
      checked.reduce((sum, c) => sum + c.allTips, next.allTips) <=
        MAX_SETTLE_HISTORY)
  let again: boolean
  do {
    // 4. Due pairs, pre-checked with the shared encoder.
    while (reached < ordered.length && fits(ordered[reached]!)) {
      const c = ordered[reached++]!
      const reason = precheck(c, deps)
      if (reason === 'stale') continue
      if (reason)
        rejections.push({
          voucherId: c.voucherId,
          reason: `precheck:${reason}`,
        })
      else checked.push(c)
    }

    // 5. Simulate, bisecting on failure and on a price over the limit. A
    // failure no single voucher explains stops the run without rejecting
    // anything.
    let simulated: Awaited<ReturnType<typeof settleableSet<SettleCandidate>>>
    try {
      simulated = await settleableSet(
        checked,
        (items) => deps.submitter.simulate(items.map(toSettleVoucher)),
        limits.bisected,
        budget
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
    good = simulated.good
    held.push(...simulated.held)
    for (const r of simulated.rejected) {
      rejections.push({
        voucherId: r.item.voucherId,
        reason: `simulation:${r.message}`.slice(0, 500),
      })
    }
    // A batch that waits for its price as a whole does not make the pairs
    // behind it wait.
    checked = simulated.rest
    again =
      good.length === 0 &&
      simulated.held.length > 0 &&
      !held.some(payable) &&
      (checked.length > 0 || reached < ordered.length) &&
      budget.left > 2
  } while (again)
  result.remainingDue = checked.length + ordered.length - reached
  if (rejections.length) {
    await deps.ledger.reject(rejections)
    deps.log('TAB_SETTLER_REJECTED', {
      count: rejections.length,
      voucherIds: rejections.map((r) => r.voucherId),
    })
    result.rejected = rejections.length
  }
  reportHeld(
    deps,
    held.filter((h) => !payable(h)),
    cannotWait,
    result
  )
  // A dear pair that cannot wait goes first and alone; the next run, at once,
  // takes the others.
  const last = held.filter(payable)
  let maxFee = SETTLE_FEE_PER_PAIR * BigInt(good.length)
  if (last.length > 0) {
    result.remainingDue += good.length + last.length - 1
    good = [last[0]!.item]
    maxFee = lastLimit(run.balance)
  }
  if (good.length === 0) return { ...result, status: 'nothing_due' }

  // 6. Record, sign, record the envelope, then send.
  if (time && deps.now() - run.startedAt >= time.settleMs) {
    throw new CycleWait('No time left for a settlement')
  }
  const maxTime = Math.floor(now / 1000) + limits.windowSeconds
  const settlementId = await deps.ledger.begin({
    voucherIds: good.map((c) => c.voucherId),
    cumulatives: good.map((c) => c.voucher.cumulative),
    submitter: deps.submitter.kind,
    maxTime,
    closeTime: latest.closeTime,
  })
  result.settlementId = settlementId
  let prepared: PreparedSubmission
  let sent: SendOutcome
  try {
    prepared = await deps.submitter.prepare(
      good.map(toSettleVoucher),
      maxTime,
      maxFee
    )
    await deps.ledger.recordPrepared(settlementId, prepared)
    sent = await deps.submitter.send(prepared)
  } catch (error) {
    // The send never started, so the pairs go back to the queue at once.
    if (error instanceof CycleWait) {
      await deps.ledger.finish(settlementId, {
        status: 'FAILED',
        reason: 'not_sent',
      })
    }
    // The price rose after the simulation: nothing was signed, and they wait.
    if (error instanceof FeeCeiling) {
      await deps.ledger.finish(settlementId, {
        status: 'FAILED',
        reason: error.message,
      })
      const { fee } = error
      reportHeld(
        deps,
        good.map((item) => ({ item, fee })),
        (c) => last.length > 0 && cannotWait(c),
        result
      )
      return { ...result, status: 'nothing_due' }
    }
    throw error
  }
  result.submitted = good.length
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
    if (time && deps.now() + wait - run.startedAt >= time.pollMs) break
    await deps.sleep(wait)
    const latest = await deps.latestLedger().catch((error) => {
      if (error instanceof CycleWait) return null
      throw error
    })
    if (!latest) break
    const state = await resolveOpen(
      deps,
      run,
      {
        settlementId,
        status: 'SUBMITTED',
        reference: prepared.reference,
        txHash: prepared.txHash,
        envelopeXdr: prepared.envelopeXdr,
        maxTime,
        attempts: 0,
      },
      latest,
      false,
      result
    )
    if (state !== 'pending') return { ...result, status: state }
  }
  return { ...result, status: 'pending' }
}
