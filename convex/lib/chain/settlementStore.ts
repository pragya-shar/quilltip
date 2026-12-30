/**
 * Database side of the tab settler (docs/architecture/v2/03-tab-contract.md,
 * section 3.8). `convex/tabSettlement.ts` exposes these as internal functions;
 * `runSettlementCycle` in `settler.ts` drives them.
 */
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { readChainEnv, type ChainEnv } from './env'
import type {
  OpenSettlement,
  PreparedSubmission,
  SelectionResult,
  SettleCandidate,
  SettlementFinish,
} from './settler'
import {
  EXPIRING_LEDGERS,
  MAX_PARK_RETURNS,
  PARK_RETRY_MS,
  PARK_RETURNS_PER_RUN,
  SETTLEMENT_CONFIRMED,
  SETTLE_EXPIRY_MARGIN_SECONDS,
  holdsAccount,
  settledContract,
} from './settler'
import { contractCursor } from './indexerStore'
import { SKIP_REASONS } from './tabEventHandlers'
import {
  applyPairPayment,
  applyPairSettlement,
  closeUnpaidPair,
  contractOfSettlement,
  pairOutstanding,
  refreshSettleQueue,
  rejectPair,
  settlementVoucher,
  sweepExpiredPairs,
  type ClosedSoFar,
  tabAccountForReader,
  tabKey,
  tabVoucher,
} from './tabLedger'
import { extraBalanceContracts } from './tokens'

/** Rows read from each selection source per run. */
export const SELECTION_SCAN = 300
/** Look-ups one selection spends to count waiting tips, for all its pairs. */
export const WAITING_LOOKUPS = 500

type Chain = Pick<ChainEnv, 'network' | 'chainEpoch'> & {
  tabContractId: string
}

/**
 * How many tips of a pair are not paid. They are paid in their order, so it
 * looks for the newest paid one: back from the newest tip in steps that
 * double, then between the two it found. A pair with one waiting tip takes
 * one look-up, and no pair more than 15. When `budget` ends it answers with
 * the most there can be, so a batch is then smaller and never larger.
 */
export async function countWaitingTips(
  ctx: QueryCtx,
  v: Doc<'tabVouchers'>,
  budget: { left: number }
): Promise<number> {
  const amount = BigInt(v.paidOnChain)
  if (amount === BigInt(0)) return v.seq
  let paid = 0
  for (let open = v.seq, step = 1; open - paid > 1; ) {
    if (budget.left-- <= 0) break
    const seq = paid > 0 ? (open + paid) >> 1 : Math.max(1, open - step)
    step *= 2
    const receipt = await ctx.db
      .query('tabReceipts')
      .withIndex('by_pair_seq', (q) =>
        q
          .eq('tabAccountId', v.tabAccountId)
          .eq('keyId', v.keyId)
          .eq('writerAddress', v.writerAddress)
          .eq('seq', seq)
      )
      .first()
    if (receipt && BigInt(receipt.cumulativeAfter) <= amount) paid = seq
    else open = seq
  }
  return v.seq - paid
}

function candidateOf(
  v: Doc<'tabVouchers'>,
  account: Doc<'tabAccounts'> | null,
  publicKey: string | undefined,
  waitingTips: number
): SettleCandidate {
  return {
    voucherId: v._id,
    chainEpoch: v.chainEpoch,
    voucher: settlementVoucher(v, publicKey),
    paidOnChain: v.paidOnChain,
    unsettledAmount: pairOutstanding(v).toString(),
    waitingTips,
    allTips: v.seq,
    oldestUnsettledAt: v.oldestUnsettledAt ?? null,
    accountStatus: account?.status ?? null,
    settleBy: v.settleBy ?? 0,
    ...(account?.withdrawUnlockLedger
      ? { unlockLedger: account.withdrawUnlockLedger }
      : {}),
    ...(v.parked ? { parked: true } : {}),
  }
}

/**
 * Selectable pairs from three bounded sources: pairs of closing tabs, the
 * soonest window ends (`by_contract_settle_by`) and the oldest unsettled
 * receipts (`by_contract_age`). Each source holds one contract's rows of the
 * current epoch, so no other contract's pairs count against its limit. Only
 * `ready` pairs are returned; parked, in-flight and terminal pairs are in
 * other queues, so they cannot crowd the sources out. A pair past its window
 * can stay `ready` when no sweep may close it (`uncoveredPairs`): it can take
 * a place among the oldest receipts, never among the soonest window ends.
 */
export async function selectSettlementCandidates(
  ctx: QueryCtx,
  chain: Chain,
  at: { ledger: number; now: number }
): Promise<SelectionResult> {
  const rows = new Map<string, Doc<'tabVouchers'>>()
  const closing = await ctx.db
    .query('tabAccounts')
    .withIndex('by_contract_status', (q) =>
      q
        .eq('tabContractId', chain.tabContractId)
        .eq('chainEpoch', chain.chainEpoch)
        .eq('status', 'CLOSING')
    )
    .take(100)
  for (const account of closing) {
    const pairs = await ctx.db
      .query('tabVouchers')
      .withIndex('by_pair', (q) => q.eq('tabAccountId', account._id))
      .take(100)
    for (const v of pairs) rows.set(v._id, v)
  }
  for (const v of await ctx.db
    .query('tabVouchers')
    .withIndex('by_contract_settle_by', (q) =>
      q
        .eq('tabContractId', chain.tabContractId)
        .eq('chainEpoch', chain.chainEpoch)
        .eq('settleQueue', 'ready')
        .gte('settleBy', at.ledger)
    )
    .take(SELECTION_SCAN)) {
    rows.set(v._id, v)
  }
  for (const v of await ctx.db
    .query('tabVouchers')
    .withIndex('by_contract_age', (q) =>
      q
        .eq('tabContractId', chain.tabContractId)
        .eq('chainEpoch', chain.chainEpoch)
        .eq('settleQueue', 'ready')
    )
    .take(SELECTION_SCAN)) {
    rows.set(v._id, v)
  }

  // `rows` holds the pairs about as a batch takes them, so these come first.
  const budget = { left: WAITING_LOOKUPS }
  const candidates: SettleCandidate[] = []
  let oldestUnsettledAt: number | null = null
  let expiringCount = 0
  let expiringAmount = BigInt(0)
  for (const v of rows.values()) {
    if (
      v.settleQueue !== 'ready' ||
      v.state !== 'ACTIVE' ||
      v.chainEpoch !== chain.chainEpoch ||
      v.tabContractId !== chain.tabContractId ||
      v.settleBy === undefined ||
      v.settleBy < at.ledger
    ) {
      continue
    }
    const owed = pairOutstanding(v)
    if (owed === BigInt(0)) continue
    const account = await ctx.db.get(v.tabAccountId)
    const key = await tabKey(ctx, v.tabAccountId, v.keyId)
    const tips = await countWaitingTips(ctx, v, budget)
    candidates.push(candidateOf(v, account, key?.publicKey, tips))
    if (
      v.oldestUnsettledAt !== undefined &&
      (oldestUnsettledAt === null || v.oldestUnsettledAt < oldestUnsettledAt)
    ) {
      oldestUnsettledAt = v.oldestUnsettledAt
    }
    if (v.settleBy - at.ledger <= EXPIRING_LEDGERS) {
      expiringCount++
      expiringAmount += owed
    }
  }
  return {
    candidates,
    oldestUnsettledAt,
    expiring: { count: expiringCount, amount: expiringAmount.toString() },
  }
}

export async function everyOpenSettlement(
  ctx: QueryCtx
): Promise<OpenSettlement[]> {
  const out: OpenSettlement[] = []
  for (const status of ['PREPARED', 'SUBMITTED'] as const) {
    const rows = await ctx.db
      .query('tabSettlements')
      .withIndex('by_status', (q) => q.eq('status', status))
      .take(10)
    for (const row of rows) {
      out.push({
        settlementId: row._id,
        tabContractId: await contractOfSettlement(ctx, row),
        status,
        reference: row.reference ?? null,
        txHash: row.txHash ?? null,
        envelopeXdr: row.envelopeXdr ?? null,
        maxTime: row.maxTime ?? 0,
        attempts: row.attempts ?? 0,
        ...(row.holdEndedAt === undefined
          ? {}
          : { holdEndedAt: row.holdEndedAt }),
      })
    }
  }
  return out
}

/**
 * Whether a fallback run has something to do now: an open settlement, a pair in
 * the queue of any balance contract, a parked pair whose time has come, or a
 * withdrawal. It asks no due rule, so it says yes to every pair a run would
 * look at. Parked pairs past their window it does not see: the fallback run
 * (`tabSettlement.fallbackRun`) closes those.
 */
export async function settlementWaits(
  ctx: QueryCtx,
  now: number
): Promise<boolean> {
  if (process.env.SETTLEMENT_ENABLED?.trim() !== 'true') return false
  const { chainEpoch, tabContractId } = readChainEnv()
  if (!tabContractId) return false
  const ready = await ctx.db
    .query('tabVouchers')
    .withIndex('by_queue_age', (q) => q.eq('settleQueue', 'ready'))
    .first()
  if (ready) return true
  for (const status of ['PREPARED', 'SUBMITTED'] as const) {
    const open = await ctx.db
      .query('tabSettlements')
      .withIndex('by_status', (q) => q.eq('status', status))
      .first()
    if (open) return true
  }
  for (const state of ['queued', 'prepared'] as const) {
    const withdrawal = await ctx.db
      .query('tabWithdrawals')
      .withIndex('by_state_updated', (q) => q.eq('state', state))
      .first()
    if (withdrawal) return true
  }
  for (const id of [tabContractId, ...extraBalanceContracts().contracts]) {
    const parked = await ctx.db
      .query('tabVouchers')
      .withIndex('by_contract_parked_retry', (q) =>
        q
          .eq('tabContractId', id)
          .eq('chainEpoch', chainEpoch)
          .gt('parked.retryAt', 0)
          .lte('parked.retryAt', now)
      )
      .first()
    if (parked) return true
  }
  return false
}

/** No ledger is this early: for work that knows no ledger close time. */
const NO_LEDGER = { closeTime: 0 }

/**
 * The open settlements that keep a withdrawal from sending: those of
 * `TAB_CONTRACT_ID`, and one of another contract until its hold has ended.
 * A withdrawal reads no ledger here, so the end is what a run recorded.
 */
export async function openSettlements(
  ctx: QueryCtx
): Promise<OpenSettlement[]> {
  const { tabContractId } = readChainEnv()
  return (await everyOpenSettlement(ctx)).filter(
    (open) =>
      !open.tabContractId ||
      open.tabContractId === tabContractId ||
      holdsAccount(open, NO_LEDGER)
  )
}

/**
 * Records that an open settlement no longer holds other work, with the
 * ledger close time that proves it. It stays on the row when the result is
 * found later.
 */
export async function endSettlementHold(
  ctx: MutationCtx,
  settlementId: Id<'tabSettlements'>,
  closeTime: number,
  now: number
): Promise<void> {
  const row = await ctx.db.get(settlementId)
  if (
    !row ||
    (row.status !== 'PREPARED' && row.status !== 'SUBMITTED') ||
    row.holdEndedAt !== undefined ||
    closeTime <= (row.maxTime ?? 0) + SETTLE_EXPIRY_MARGIN_SECONDS
  ) {
    return
  }
  await ctx.db.patch(settlementId, { holdEndedAt: closeTime, updatedAt: now })
}

/** Rows one `clearSettlementHolds` call reads. */
const HOLD_CLEAR_PAGE = 500

/** One page of `tabSettlements`: counts the rows with `holdEndedAt`, and
 * removes it with `apply`. */
export async function clearSettlementHolds(
  ctx: MutationCtx,
  args: { apply: boolean; cursor: string | null }
) {
  const page = await ctx.db
    .query('tabSettlements')
    .paginate({ numItems: HOLD_CLEAR_PAGE, cursor: args.cursor })
  const rows = page.page.filter((row) => row.holdEndedAt !== undefined)
  if (args.apply) {
    for (const row of rows) {
      await ctx.db.patch(row._id, { holdEndedAt: undefined })
    }
  }
  return {
    apply: args.apply,
    read: page.page.length,
    withField: rows.length,
    isDone: page.isDone,
    continueCursor: page.continueCursor,
  }
}

/**
 * Creates the settlement record and takes its pairs out of the ready queue.
 * Refuses a pair that changed state or joined another settlement since
 * selection, so two runs can never submit one pair, and a pair of another
 * balance contract, which `chain.tabContractId` can never pay. Refuses too
 * while the contract has a settlement open, or one of another contract holds
 * the account.
 */
export async function beginSettlement(
  ctx: MutationCtx,
  chain: Chain,
  args: {
    voucherIds: Id<'tabVouchers'>[]
    cumulatives: string[]
    submitter: string
    maxTime: number
    /** The run's ledger. Without it, every open settlement holds. */
    closeTime?: number
    now: number
  }
): Promise<Id<'tabSettlements'>> {
  if (args.voucherIds.length !== args.cumulatives.length) {
    throw new Error('One cumulative amount per voucher is required')
  }
  const latest = { closeTime: args.closeTime ?? 0 }
  for (const open of await everyOpenSettlement(ctx)) {
    if (
      !open.tabContractId ||
      open.tabContractId === chain.tabContractId ||
      holdsAccount(open, latest)
    ) {
      throw new Error('A settlement is already open')
    }
  }
  for (const id of args.voucherIds) {
    const v = await ctx.db.get(id)
    if (
      !v ||
      v.state !== 'ACTIVE' ||
      v.settleQueue !== 'ready' ||
      v.settlementId
    ) {
      throw new Error(`Voucher ${id} is no longer ready`)
    }
    if (v.tabContractId !== chain.tabContractId) {
      throw new Error(`Voucher ${id} is of another balance contract`)
    }
  }
  const settlementId = await ctx.db.insert('tabSettlements', {
    network: chain.network,
    chainEpoch: chain.chainEpoch,
    tabContractId: chain.tabContractId,
    submitter: args.submitter,
    maxTime: args.maxTime,
    voucherIds: args.voucherIds,
    cumulatives: args.cumulatives,
    gross: '0',
    fee: '0',
    status: 'PREPARED',
    attempts: 0,
    createdAt: args.now,
    updatedAt: args.now,
  })
  for (const id of args.voucherIds) {
    await ctx.db.patch(id, {
      settlementId,
      settleQueue: 'inflight',
      updatedAt: args.now,
    })
  }
  return settlementId
}

/**
 * Records the signed envelope before it is sent. Refuses one that does not
 * settle on the contract the settlement names; the run then stops, and the
 * next one releases the pairs. A submitter that returns no envelope, or one
 * of its own format, is taken at its word.
 */
export async function recordSettlementPrepared(
  ctx: MutationCtx,
  settlementId: Id<'tabSettlements'>,
  prepared: PreparedSubmission,
  now: number
): Promise<void> {
  const row = await ctx.db.get(settlementId)
  if (!row || row.status !== 'PREPARED') {
    throw new Error('Settlement is not awaiting submission')
  }
  const named = settledContract(prepared.envelopeXdr)
  if (named !== undefined && named !== (await contractOfSettlement(ctx, row))) {
    throw new Error('The envelope does not settle on this balance contract')
  }
  await ctx.db.patch(settlementId, {
    status: 'SUBMITTED',
    reference: prepared.reference,
    ...(prepared.txHash ? { txHash: prepared.txHash } : {}),
    ...(prepared.envelopeXdr ? { envelopeXdr: prepared.envelopeXdr } : {}),
    updatedAt: now,
  })
}

export async function noteSettlementAttempt(
  ctx: MutationCtx,
  settlementId: Id<'tabSettlements'>,
  error: string,
  now: number
): Promise<void> {
  const row = await ctx.db.get(settlementId)
  if (!row) return
  await ctx.db.patch(settlementId, {
    attempts: (row.attempts ?? 0) + 1,
    lastError: error.slice(0, 500),
    updatedAt: now,
  })
}

/**
 * Parks a pair that a confirmed settlement neither paid nor skipped for a
 * reason this step handles. Sent again at once it would be skipped again, in
 * every run, ahead of pairs that can settle. Parked, it takes no place in a
 * batch. Its money is not changed: the receipts stay accepted and the
 * reader's reservation stays.
 *
 * The cause may pass, or be a fault in reading the transaction, so a parked
 * pair gets a slow, bounded way back (`returnParkedPairs`): no sooner than
 * `PARK_RETRY_MS` after it was parked, at most `MAX_PARK_RETURNS` times,
 * and always after every pair that was never parked. The reader's deposit
 * returns it as well. After the last return it stays parked; if nothing
 * changes before the key's settle window ends, its receipts become `UNPAID`
 * like any pair's. The count is on the row, so it survives any restart.
 */
async function parkUnsettled(
  ctx: MutationCtx,
  voucher: Doc<'tabVouchers'>,
  reason: 'NOT_ACCEPTED' | 'UNKNOWN',
  now: number
): Promise<void> {
  const returns = voucher.parked?.returns ?? 0
  await ctx.db.patch(voucher._id, {
    settlementId: undefined,
    parked: {
      since: voucher.parked?.since ?? now,
      returns,
      retryAt: returns < MAX_PARK_RETURNS ? now + PARK_RETRY_MS : null,
      reason,
    },
  })
  await refreshSettleQueue(ctx, voucher._id, now, { block: true })
  console.error(
    JSON.stringify({
      code: 'TAB_SETTLER_PAIR_PARKED',
      voucherId: voucher._id,
      reason,
      returns,
    })
  )
}

/**
 * Puts back in the queue the parked pairs of one contract whose time has
 * come: at most `PARK_RETURNS_PER_RUN` a call, each counted on its row. No
 * row of another contract is read or changed. Called by the fallback run
 * only. Returns how many it put back.
 */
export async function returnParkedPairs(
  ctx: MutationCtx,
  chain: Chain,
  now: number
): Promise<number> {
  const rows = await ctx.db
    .query('tabVouchers')
    .withIndex('by_contract_parked_retry', (q) =>
      q
        .eq('tabContractId', chain.tabContractId)
        .eq('chainEpoch', chain.chainEpoch)
        .gt('parked.retryAt', 0)
        .lte('parked.retryAt', now)
    )
    .take(PARK_RETURNS_PER_RUN)
  let returned = 0
  for (const v of rows) {
    const parked = v.parked!
    const waiting =
      v.settleQueue === 'blocked' &&
      v.state === 'ACTIVE' &&
      parked.returns < MAX_PARK_RETURNS
    await ctx.db.patch(v._id, {
      parked: {
        ...parked,
        retryAt: null,
        returns: waiting ? parked.returns + 1 : parked.returns,
      },
      updatedAt: now,
    })
    if (!waiting) continue
    await refreshSettleQueue(ctx, v._id, now, { unblock: true })
    returned++
  }
  return returned
}

/** Rows one `parkedPairs` read looks at. */
export const PARKED_SCAN = 200

/**
 * The pairs parked now: how many (of at most `PARKED_SCAN` read), when the
 * oldest was parked, and how many have used every return. Of every contract,
 * or of `tabContractId` alone.
 */
export async function parkedPairs(
  ctx: QueryCtx,
  chain: Pick<ChainEnv, 'chainEpoch'>,
  tabContractId?: string
): Promise<{
  count: number
  oldestSince: number | null
  exhausted: number
  more: boolean
}> {
  const pairs = ctx.db.query('tabVouchers')
  // A named contract's own blocked pairs: no other contract's take a place.
  const rows = await (
    tabContractId === undefined
      ? pairs.withIndex('by_parked_since', (q) => q.gt('parked.since', 0))
      : pairs.withIndex('by_contract_age', (q) =>
          q
            .eq('tabContractId', tabContractId)
            .eq('chainEpoch', chain.chainEpoch)
            .eq('settleQueue', 'blocked')
        )
  ).take(PARKED_SCAN)
  const parked = rows
    .filter(
      (v) =>
        v.settleQueue === 'blocked' &&
        v.state === 'ACTIVE' &&
        v.chainEpoch === chain.chainEpoch &&
        v.parked !== undefined
    )
    .sort((a, b) => a.parked!.since - b.parked!.since)
  return {
    count: parked.length,
    oldestSince: parked[0]?.parked!.since ?? null,
    exhausted: parked.filter((v) => v.parked!.returns >= MAX_PARK_RETURNS)
      .length,
    more: rows.length === PARKED_SCAN,
  }
}

// ---------------------------------------------------------------------------
// Pairs past their window

/** Rows one count of `uncoveredPairs` looks at in each queue. */
export const UNCOVERED_SCAN = 200

type Coverage = {
  /** The position proves this ledger and those before it, from `since` on. */
  through: number
  /** When the position was first stored (ms): a payment of a receipt accepted
   * from then on is in a ledger that the read covers. */
  since: number
}

/**
 * What the position of a contract beside `TAB_CONTRACT_ID` proves, or null:
 * the first read is not through, or the read stopped behind retention.
 */
async function coverageOf(
  ctx: QueryCtx,
  chain: Chain
): Promise<Coverage | null> {
  const position = await contractCursor(ctx, chain)
  if (
    !position ||
    position.lastLedger === 0 ||
    position.status === 'BEHIND_RETENTION'
  ) {
    return null
  }
  return { through: position.lastLedger, since: position._creationTime }
}

/**
 * The pairs of a contract beside `TAB_CONTRACT_ID` whose window ended and
 * that no sweep closes: the contract's position does not prove that every
 * payment since their oldest unsettled receipt was read. They wait for an
 * operator (runbook, "A second balance contract"). A pair that only waits for
 * the position to pass its window is not counted.
 */
async function uncoveredPairs(
  ctx: QueryCtx,
  chain: Chain,
  ledger: number,
  coverage: Coverage | null
): Promise<number> {
  const ended = coverage ? Math.min(ledger, coverage.through) : ledger
  let count = 0
  for (const queue of ['ready', 'blocked'] as const) {
    const rows = await ctx.db
      .query('tabVouchers')
      .withIndex('by_contract_settle_by', (q) =>
        q
          .eq('tabContractId', chain.tabContractId)
          .eq('chainEpoch', chain.chainEpoch)
          .eq('settleQueue', queue)
          .lt('settleBy', ended)
      )
      .filter((q) =>
        coverage ? q.lt(q.field('oldestUnsettledAt'), coverage.since) : true
      )
      .take(UNCOVERED_SCAN)
    count += rows.length
  }
  return count
}

/**
 * `uncoveredPairs` for operators, up to the ledger that the indexer last saw
 * in its read of any contract: one without a position has pairs to count too.
 */
export async function readUncoveredPairs(
  ctx: QueryCtx,
  chain: Chain
): Promise<number> {
  const own = await contractCursor(ctx, chain)
  const main = await ctx.db
    .query('chainCursor')
    .withIndex('by_network', (q) => q.eq('network', chain.network))
    .first()
  const seen = [own, main].flatMap((position) =>
    position?.chainEpoch === chain.chainEpoch ? [position.latestLedger] : []
  )
  return uncoveredPairs(
    ctx,
    chain,
    Math.max(0, ...seen),
    await coverageOf(ctx, chain)
  )
}

/**
 * Each contract and epoch that a pair is of, without the contracts in `but`.
 * It reads one row for each, however many pairs there are.
 */
async function pairGroups(
  ctx: QueryCtx,
  but: ReadonlySet<string>
): Promise<Array<{ tabContractId: string; chainEpoch: string }>> {
  const groups: Array<{ tabContractId: string; chainEpoch: string }> = []
  const pairs = () => ctx.db.query('tabVouchers')
  let row: Doc<'tabVouchers'> | null = await pairs()
    .withIndex('by_contract_settle_by')
    .first()
  while (row) {
    const { tabContractId, chainEpoch } = row
    row = null
    if (!but.has(tabContractId)) {
      groups.push({ tabContractId, chainEpoch })
      row = await pairs()
        .withIndex('by_contract_settle_by', (q) =>
          q.eq('tabContractId', tabContractId).gt('chainEpoch', chainEpoch)
        )
        .first()
    }
    row ??= await pairs()
      .withIndex('by_contract_settle_by', (q) =>
        q.gt('tabContractId', tabContractId)
      )
      .first()
  }
  return groups
}

/**
 * Closes pairs whose settle window ended before `ledger`, as `UNPAID`. The
 * settler's sweep and the operator's are this one.
 *
 * Without `extra` it closes the pairs of every contract and epoch, but for
 * the contracts that have a position of their own to be judged by: those that
 * are listed, and those with a stored position, so that one stays apart after
 * it leaves the list. The position of `TAB_CONTRACT_ID` says nothing of their
 * last ledgers.
 *
 * With `extra` it closes that contract's pairs of this epoch. `ledger` is
 * then only an upper bound: the contract's position decides, and only for
 * pairs whose payments it covers; the others are counted in `uncovered`.
 */
export async function sweepEndedPairs(
  ctx: MutationCtx,
  args: {
    /** A contract beside `TAB_CONTRACT_ID` (`namedExtraContract`). */
    extra: string | null
    ledger: number
    limit: number
    now: number
    /** What this mutation closed already, for another contract. */
    done?: ClosedSoFar
  }
): Promise<{ closed: number; more: boolean; uncovered?: number }> {
  const { extra, ledger, limit, now, done = { pairs: 0, tips: 0 } } = args
  const chain = readChainEnv()
  const { chainEpoch } = chain
  if (extra) {
    const own = { ...chain, tabContractId: extra }
    const coverage = await coverageOf(ctx, own)
    const swept = coverage
      ? await sweepExpiredPairs(ctx, {
          ledger: Math.min(ledger, coverage.through),
          limit,
          now,
          done,
          of: {
            tabContractId: extra,
            chainEpoch,
            acceptedFrom: coverage.since,
          },
        })
      : { closed: 0, more: false }
    const uncovered = await uncoveredPairs(ctx, own, ledger, coverage)
    return { ...swept, uncovered }
  }
  // One small row for each contract and epoch that was ever followed.
  const positions = await ctx.db.query('tabContractCursors').collect()
  const apart = new Set([
    ...extraBalanceContracts().contracts,
    ...positions.map((p) => p.tabContractId),
  ])
  if (chain.tabContractId) apart.delete(chain.tabContractId)
  const groups = apart.size ? await pairGroups(ctx, apart) : [undefined]
  const before = done.pairs
  let more = false
  for (const of of groups) {
    ;({ more } = await sweepExpiredPairs(ctx, { ledger, limit, now, of, done }))
    if (more) break
  }
  return { closed: done.pairs - before, more }
}

async function release(
  ctx: MutationCtx,
  settlement: Doc<'tabSettlements'>,
  now: number
): Promise<void> {
  for (const id of settlement.voucherIds) {
    const v = await ctx.db.get(id)
    if (!v || v.settlementId !== settlement._id) continue
    await ctx.db.patch(id, { settlementId: undefined, updatedAt: now })
    await refreshSettleQueue(ctx, id, now)
  }
}

/**
 * Applies a settlement's result and releases its pairs. A `CONFIRMED` result
 * applies each `TabSettled` and `VoucherSkipped` outcome to its pair; the
 * indexer applies the same events again idempotently and debits the balance.
 */
export async function finishSettlement(
  ctx: MutationCtx,
  settlementId: Id<'tabSettlements'>,
  result: SettlementFinish,
  now: number
): Promise<void> {
  const settlement = await ctx.db.get(settlementId)
  if (!settlement) return
  if (settlement.status !== 'PREPARED' && settlement.status !== 'SUBMITTED') {
    return
  }
  if (result.status !== 'CONFIRMED') {
    await ctx.db.patch(settlementId, {
      status: result.status,
      lastError: result.reason,
      ...(result.txHash ? { txHash: result.txHash } : {}),
      updatedAt: now,
    })
    await release(ctx, settlement, now)
    return
  }

  let gross = BigInt(0)
  let fee = BigInt(0)
  let settled = 0
  let skipped = 0
  /** Pairs of this settlement that an outcome named. */
  const answered = new Set<string>()
  const tabContractId = await contractOfSettlement(ctx, settlement)
  for (const o of result.outcomes) {
    const account = tabContractId
      ? await tabAccountForReader(ctx, {
          readerAddress: o.reader,
          tabContractId,
          chainEpoch: settlement.chainEpoch,
        })
      : null
    const voucher = account
      ? await tabVoucher(ctx, account._id, o.keyId, o.writer)
      : null
    if (voucher) answered.add(voucher._id)
    if (o.kind === 'settled') {
      settled++
      gross += BigInt(o.gross)
      fee += BigInt(o.fee)
      if (voucher) {
        // A short payment parks the pair (`applyPairSettlement`). It leaves
        // this settlement first, as after a `SHORTFALL` skip, so the
        // release below does not put it back in the ready queue.
        if (
          BigInt(o.paidAfter) < BigInt(o.cumulative) &&
          voucher.settlementId === settlementId
        ) {
          await ctx.db.patch(voucher._id, { settlementId: undefined })
        }
        await applyPairSettlement(ctx, {
          voucherId: voucher._id,
          paidAfter: BigInt(o.paidAfter),
          cumulative: BigInt(o.cumulative),
          sourceLedger: result.ledger,
          now,
        })
        // Paid in full after a return: it is no longer parked.
        if (voucher.parked && BigInt(o.paidAfter) >= BigInt(o.cumulative)) {
          await ctx.db.patch(voucher._id, { parked: undefined })
        }
      }
      continue
    }
    skipped++
    if (!voucher) continue
    const reason =
      SKIP_REASONS[o.reason as keyof typeof SKIP_REASONS] ??
      ('UNKNOWN' as const)
    await ctx.db.patch(voucher._id, { lastSkipReason: reason, updatedAt: now })
    if (reason === 'SHORTFALL') {
      await applyPairPayment(ctx, voucher._id, {
        shortfallUpTo: BigInt(o.cumulative),
        now,
      })
      await ctx.db.patch(voucher._id, { settlementId: undefined })
      await refreshSettleQueue(ctx, voucher._id, now, { block: true })
    } else if (reason === 'KEY_EXPIRED' || reason === 'KEY_UNKNOWN') {
      await closeUnpaidPair(ctx, voucher._id, now)
    } else if (reason === 'STALE') {
      // The contract holds `Paid >= cumulative` (for example after the
      // writer's `settle_own`); the indexed `TabSettled` adds the rest.
      await applyPairSettlement(ctx, {
        voucherId: voucher._id,
        paidAfter: BigInt(o.cumulative),
        cumulative: BigInt(o.cumulative),
        // The writer's payment happened at or before this transaction.
        sourceLedger: result.ledger,
        now,
      })
    } else {
      // A skip this step does not handle (`NOT_ACCEPTED`, or a reason code
      // it does not know).
      await parkUnsettled(ctx, voucher, reason, now)
    }
  }
  // A pair the transaction carried and no outcome named.
  for (const id of settlement.voucherIds) {
    if (answered.has(id)) continue
    const voucher = await ctx.db.get(id)
    if (!voucher || voucher.settlementId !== settlementId) continue
    await ctx.db.patch(id, { lastSkipReason: 'UNKNOWN', updatedAt: now })
    await parkUnsettled(ctx, voucher, 'UNKNOWN', now)
  }
  await ctx.db.patch(settlementId, {
    status: SETTLEMENT_CONFIRMED,
    txHash: result.txHash,
    ledger: result.ledger,
    gross: gross.toString(),
    fee: fee.toString(),
    settled,
    skipped,
    updatedAt: now,
  })
  await release(ctx, settlement, now)
}

export async function rejectVouchers(
  ctx: MutationCtx,
  items: Array<{ voucherId: Id<'tabVouchers'>; reason: string }>,
  now: number
): Promise<number> {
  let rejected = 0
  for (const item of items) {
    if (await rejectPair(ctx, item.voucherId, item.reason, now)) rejected++
  }
  return rejected
}
