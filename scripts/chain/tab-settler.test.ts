/// <reference types="vite/client" />
/**
 * Tab settler (#465): due rules and ordering, the settler lease, pre-checks,
 * bisection, per-voucher outcomes, crash and RPC-failure recovery, window
 * expiry, starvation, and the guard. The chain is a fake Tab that applies the
 * contract's `settle` rules (03-tab-contract.md, section 3.2) and returns the
 * same `TabSettled` and `VoucherSkipped` events.
 */
import { testReader } from './fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Buffer } from 'buffer'
import {
  Account,
  Address,
  Keypair,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { ActionCtx, MutationCtx } from '../../convex/_generated/server'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import {
  BALANCE_ALERT_STROOPS,
  DEFAULT_DUE_RULE,
  DUE_AGE_MS,
  DUE_AMOUNT,
  EXPIRING_LEDGERS,
  FALLBACK_STEP_MS,
  FeeCeiling,
  HOLD_DUE_RULE,
  LAG_ALERT_MS,
  MAX_PARK_RETURNS,
  MAX_SETTLE_BATCH,
  PARK_RETRY_MS,
  dueReasons,
  dueRuleFromEnv,
  logsLag,
  orderDue,
  runSettlementCycle,
  SETTLE_FEE_LAST,
  SETTLE_FEE_PER_PAIR,
  SETTLER_STALE_ALERT_MS,
  SETTLER_STALE_WARN_MS,
  settlerFreshness,
  type LookupOutcome,
  type PreparedSubmission,
  type SettleCandidate,
  type SettleVoucher,
  type SettlementSubmitter,
  type SettlerDeps,
} from '../../convex/lib/chain/settler'
import {
  DAY_LEDGERS,
  SETTLE_GRACE_LEDGERS,
  netOf,
} from '../../convex/lib/chain/tabLedger'
import {
  networkIdOf,
  receiptLeafHex,
  receiptsRootHex,
  voucherPayloadBytes,
  type StoredReceipt,
} from '../../convex/lib/chain/voucher'
import { bytesToHex, hexToBytes } from '../../convex/lib/chain/ids'
import {
  convexSettlementLedger,
  runDueRule,
  settleDue,
  settlerConfig,
} from '../../convex/tabSettler'
import {
  DEFAULT_SETTLE_AFTER_MS,
  MAX_DRAIN_RUNS,
  MAX_SETTLE_FOLLOW_UPS,
  QUIET_MS,
  QUIET_SETTLE_AFTER_MS,
  SETTLE_CRON_MINUTES,
  SETTLE_IDLE_MINUTES,
  nextRun,
  settleAfterAcceptMs,
} from '../../convex/lib/chain/settleSchedule'
import { WITHDRAW_DELAY_LEDGERS } from '../../convex/lib/chain/tipAlerts'
import crons from '../../convex/crons'
import { createBackendRpcClient } from '../../convex/lib/chain/rpc'
import {
  SETTLE_INCLUSION_FEE,
  localKeySubmitter,
} from '../../convex/lib/chain/settlementSubmitter'
import { activityItemOf } from '../../lib/payments/views'
import { signEd25519 } from '../../lib/stellar/v2/tab/encoding'
import shared from '../../contracts/shared/test-vectors.json'
import { rpcEventId } from './coreEvents'
import { fakeRpcFetch } from './fixtures'

const modules = import.meta.glob('../../convex/**/*.ts')

// The settler action's two outside parts, kept as they are unless a test
// replaces them: the tests of the action itself run it against the fake Tab.
vi.mock('../../convex/lib/chain/settlementSubmitter', { spy: true })
vi.mock('../../convex/lib/chain/rpc', { spy: true })

/** `t.run` with the app's typed database context. */
function run<R>(
  t: { run: (fn: never) => Promise<unknown> },
  fn: (ctx: MutationCtx) => Promise<R>
): Promise<R> {
  return t.run(fn as never) as Promise<R>
}

const EPOCH = 'testnet-settle'
const PASSPHRASE = 'Test SDF Network ; September 2015'
const TAB = shared.tab_contract
const CORE = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOLZM'
const TOKEN = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
const SESSION_SEED = hexToBytes(shared.keys.session.seed)
const SESSION_PUBLIC = shared.keys.session.public_key
const LEDGER = 7_000_000
const T0 = Date.UTC(2026, 11, 2, 12, 0, 0)
const XLM = BigInt(10_000_000)
const SETTLER = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(61))
const fee = (x: bigint) => (x * BigInt(250)) / BigInt(10_000)

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  for (const [k, v] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    NETWORK_PASSPHRASE: PASSPHRASE,
    CHAIN_V2_ENABLED: 'true',
    CHAIN_EPOCH: EPOCH,
    TAB_CONTRACT_ID: TAB,
    TOKEN_CONTRACT_ID: TOKEN,
    SETTLEMENT_ENABLED: 'true',
  })) {
    vi.stubEnv(k, v)
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type T = ReturnType<typeof convexTest>

// ---------------------------------------------------------------------------
// Ledger fixtures: accounts, keys, receipts and signed vouchers.

type PairOptions = {
  reader?: string
  writer?: string
  keyId?: number
  amounts?: bigint[]
  /** Age of the oldest receipt. */
  ageMs?: number
  /** Ledgers from LEDGER to the window end. */
  windowLedgers?: number
  accountStatus?: 'OPEN' | 'CLOSING' | 'CLOSED'
  queue?: 'ready' | 'blocked'
  /** A voucher whose signature does not verify. */
  badSignature?: boolean
}

type Pair = {
  voucherId: Id<'tabVouchers'>
  accountId: Id<'tabAccounts'>
  reader: string
  writer: string
  keyId: number
  cumulative: bigint
}

const newAddress = () => Keypair.random().publicKey()

async function userIn(ctx: MutationCtx, address: string, now: number) {
  const existing = await ctx.db
    .query('users')
    .withIndex('by_stellar_address', (q) => q.eq('stellarAddress', address))
    .first()
  if (existing) return existing._id
  return ctx.db.insert('users', {
    username: `u${address.slice(1, 9).toLowerCase()}`,
    email: `${address.slice(1, 9).toLowerCase()}@example.test`,
    stellarAddress: address,
    stellarAddressVerifiedAt: now,
    stellarAddressVerifiedNetwork: PASSPHRASE,
    createdAt: now,
    updatedAt: now,
  })
}

/** The pure part of a seeded pair: addresses, receipts and the signed voucher. */
function pairData(o: PairOptions) {
  const now = Date.now()
  const reader = o.reader ?? newAddress()
  const writer = o.writer ?? newAddress()
  const keyId = o.keyId ?? 0
  const amounts = o.amounts ?? [XLM]
  const settleBy = LEDGER + (o.windowLedgers ?? 20 * DAY_LEDGERS)
  const acceptedAt = now - (o.ageMs ?? 60_000)

  let cumulative = BigInt(0)
  const receipts: StoredReceipt[] = amounts.map((amount, i) => {
    cumulative += amount
    return {
      amount: amount.toString(),
      articleId: 'aa'.repeat(32),
      clientRef: bytesToHex(crypto.getRandomValues(new Uint8Array(16))),
      contentHash: 'bb'.repeat(32),
      cumulativeAfter: cumulative.toString(),
      highlightId: null,
      seq: i + 1,
    }
  })
  const leafHashes = receipts.map(receiptLeafHex)
  const receiptsRoot = receiptsRootHex(leafHashes)
  const payload = voucherPayloadBytes({
    tab: TAB,
    networkId: networkIdOf(PASSPHRASE),
    reader,
    writer,
    keyId,
    publicKey: hexToBytes(SESSION_PUBLIC),
    cumulative: o.badSignature ? cumulative + BigInt(1) : cumulative,
    receiptsRoot: hexToBytes(receiptsRoot),
  })
  const signature = bytesToHex(signEd25519(SESSION_SEED, payload))

  return {
    now,
    reader,
    writer,
    keyId,
    settleBy,
    acceptedAt,
    cumulative,
    receipts,
    leafHashes,
    receiptsRoot,
    signature,
  }
}

type PairData = ReturnType<typeof pairData>

/** Writes one seeded pair in the caller's transaction. */
async function writePair(ctx: MutationCtx, d: PairData, o: PairOptions) {
  const {
    now,
    reader,
    writer,
    keyId,
    settleBy,
    acceptedAt,
    cumulative,
    receipts,
    leafHashes,
    receiptsRoot,
    signature,
  } = d
  const readerId = await userIn(ctx, reader, now)
  const writerId = await userIn(ctx, writer, now)
  const db = ctx.db
  let account = (
    await db
      .query('tabAccounts')
      .withIndex('by_reader', (q) => q.eq('readerAddress', reader))
      .collect()
  )[0]
  if (!account) {
    const id = await db.insert('tabAccounts', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      userId: readerId,
      readerAddress: reader,
      tabContractId: TAB,
      status: o.accountStatus ?? 'OPEN',
      confirmedBalance: (BigInt(1_000) * XLM).toString(),
      outstanding: '0',
      acceptedToday: '0',
      acceptedDay: '2026-12-02',
      settledSinceBalance: [],
      pendingKeys: [],
      createdAt: now,
      updatedAt: now,
    })
    account = (await db.get(id))!
  }
  await db.patch(account._id, {
    outstanding: (BigInt(account.outstanding) + cumulative).toString(),
  })
  const key = await db
    .query('tabSessionKeys')
    .withIndex('by_account_key', (q) =>
      q.eq('tabAccountId', account!._id).eq('keyId', keyId)
    )
    .first()
  if (!key) {
    await db.insert('tabSessionKeys', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabAccountId: account._id,
      keyId,
      publicKey: SESSION_PUBLIC,
      validUntilLedger: settleBy - SETTLE_GRACE_LEDGERS,
      spendLimit: (BigInt(1_000) * XLM).toString(),
      spentOnChain: '0',
      acceptedTotal: cumulative.toString(),
      revoked: false,
      extractable: false,
      createdAt: now,
      updatedAt: now,
    })
  }
  const articleId = await db.insert('articles', {
    slug: `a-${receipts[0]!.clientRef}`,
    title: 'A',
    content: { type: 'doc', content: [] },
    published: true,
    authorId: writerId,
    authorUsername: 'w',
    createdAt: now,
    updatedAt: now,
  })
  for (const r of receipts) {
    const tipRowId = await db.insert('tips', {
      articleId,
      tipperId: readerId,
      authorId: writerId,
      articleTitle: 'A',
      articleSlug: 'a',
      amountUsd: 0.1,
      amountCents: 10,
      status: 'ACCEPTED',
      contractVersion: 'v2',
      channel: 'tab',
      clientRef: r.clientRef,
      grossBaseUnits: r.amount,
      createdAt: acceptedAt,
      updatedAt: acceptedAt,
    })
    await db.insert('tabReceipts', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabAccountId: account._id,
      keyId,
      writerAddress: writer,
      authorId: writerId,
      articleId,
      articleKey: r.articleId,
      seq: r.seq,
      amount: r.amount,
      cumulativeAfter: r.cumulativeAfter,
      clientRef: r.clientRef,
      contentHash: r.contentHash,
      leafHash: receiptLeafHex(r),
      tipRowId,
      status: 'ACCEPTED',
      receiptsRoot,
      voucherSignature: signature,
      acceptorPublicKey: 'cc'.repeat(32),
      acceptanceSignature: 'dd'.repeat(64),
      acceptedAt,
      createdAt: acceptedAt,
      updatedAt: acceptedAt,
    })
  }
  const voucherId = await db.insert('tabVouchers', {
    network: 'TESTNET',
    chainEpoch: EPOCH,
    tabAccountId: account._id,
    tabContractId: TAB,
    tokenContractId: TOKEN,
    readerAddress: reader,
    keyId,
    writerAddress: writer,
    authorId: writerId,
    cumulative: cumulative.toString(),
    receiptsRoot,
    leafHashes,
    signature,
    acceptance: { acceptor: 'cc'.repeat(32), signature: 'dd'.repeat(64) },
    seq: receipts.length,
    paidOnChain: '0',
    unsettled: true,
    oldestUnsettledAt: acceptedAt,
    settleBy,
    settleQueue: o.queue ?? 'ready',
    state: 'ACTIVE',
    earnedNet: '0',
    pendingNet: '0',
    acceptedAt,
    updatedAt: now,
  })
  return { voucherId, accountId: account._id }
}

async function seedPair(t: T, o: PairOptions = {}): Promise<Pair> {
  const d = pairData(o)
  const ids = await run(t, (ctx) => writePair(ctx, d, o))
  return {
    ...ids,
    reader: d.reader,
    writer: d.writer,
    keyId: d.keyId,
    cumulative: d.cumulative,
  }
}

/** Seeds `count` pairs with the same options, many per transaction. */
async function seedPairs(t: T, count: number, o: PairOptions = {}) {
  const BATCH = 100
  for (let done = 0; done < count; done += BATCH) {
    const batch = Array.from({ length: Math.min(BATCH, count - done) }, () =>
      pairData(o)
    )
    await run(t, async (ctx) => {
      for (const d of batch) await writePair(ctx, d, o)
    })
  }
}

// ---------------------------------------------------------------------------
// A fake Tab: the contract's settle rules and events.

type Applied = { name: string; topics: xdr.ScVal[]; data: xdr.ScVal }

function eventXdr(e: Applied): string {
  return new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: new xdr.ContractId(StrKey.decodeContract(TAB)),
    type: xdr.ContractEventType['contract'],
    body: xdr.ContractEventBody.v0(
      new xdr.ContractEventV0({ topics: e.topics, data: e.data })
    ),
  }).toXdr('base64')
}

const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })
const u32 = (n: number) => nativeToScVal(n, { type: 'u32' })

function mapOf(entries: Array<[string, xdr.ScVal]>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    [...entries]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(
        ([key, val]) =>
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })
      )
  )
}

class FakeTab {
  ledger = LEDGER
  closeTime = Math.floor(T0 / 1000)
  paid = new Map<string, bigint>()
  balance = new Map<string, bigint>()
  expiredKeys = new Set<string>()
  poisoned = new Set<string>()
  /** Writers whose vouchers are skipped with a reason nothing handles (5). */
  notAccepted = new Set<string>()
  /** `reader|writer` pairs skipped with that same reason. */
  notAcceptedPairs = new Set<string>()
  /** Writers whose vouchers the transaction answers with no event at all. */
  silent = new Set<string>()
  txs = new Map<
    string,
    { vouchers: SettleVoucher[]; included: boolean; events: Applied[] }
  >()
  calls = { simulate: 0, prepare: 0, send: 0, lookup: 0 }
  /** Lookups answer `pending` while this is above 0. */
  pendingLookups = 0
  lookupThrows = 0
  sendTransient = 0
  prepareThrows = false
  simulateTransient = 0
  /** Every simulation fails with this contract error (a batch-wide cause). */
  simulateSystemic: string | null = null
  /** A sent transaction is included only after this many more lookups. */
  includeAfter = 0
  /** What a writer's voucher adds to the fee, in stroops. */
  costs = new Map<string, bigint>()
  /** The network's price rises by this between `simulate` and `prepare`. */
  rise = BigInt(0)
  stroops = BigInt(1_000_000) * XLM
  txSeq = 0

  /** The whole envelope: 20,000, and for each voucher its own cost. */
  fee(vouchers: SettleVoucher[]) {
    return vouchers.reduce(
      (sum, v) => sum + (this.costs.get(v.writer) ?? BigInt(5_000)),
      BigInt(20_000)
    )
  }

  pairKey(v: SettleVoucher) {
    return `${v.reader}|${v.keyId}|${v.writer}`
  }

  apply(vouchers: SettleVoucher[]): Applied[] {
    const events: Applied[] = []
    for (const v of vouchers) {
      const topics = (name: string) => [
        xdr.ScVal.scvSymbol(name),
        new Address(v.reader).toScVal(),
        new Address(v.writer).toScVal(),
      ]
      const skip = (reason: number) =>
        events.push({
          name: 'voucher_skipped',
          topics: topics('voucher_skipped'),
          data: mapOf([
            ['key_id', u32(v.keyId)],
            ['cumulative', i128(v.cumulative)],
            ['reason', u32(reason)],
          ]),
        })
      if (this.silent.has(v.writer)) continue
      if (
        this.notAccepted.has(v.writer) ||
        this.notAcceptedPairs.has(`${v.reader}|${v.writer}`)
      ) {
        skip(5)
        continue
      }
      if (this.expiredKeys.has(`${v.reader}|${v.keyId}`)) {
        skip(2)
        continue
      }
      const paid = this.paid.get(this.pairKey(v)) ?? BigInt(0)
      if (v.cumulative <= paid) {
        skip(3)
        continue
      }
      const balance = this.balance.get(v.reader) ?? BigInt(1_000) * XLM
      const delta = v.cumulative - paid
      const gross = delta < balance ? delta : balance
      if (gross === BigInt(0)) {
        skip(4)
        continue
      }
      const paidAfter = paid + gross
      this.paid.set(this.pairKey(v), paidAfter)
      this.balance.set(v.reader, balance - gross)
      events.push({
        name: 'tab_settled',
        topics: topics('tab_settled'),
        data: mapOf([
          ['key_id', u32(v.keyId)],
          ['cumulative', i128(v.cumulative)],
          ['paid_after', i128(paidAfter)],
          ['gross', i128(gross)],
          ['fee', i128(fee(paidAfter) - fee(paid))],
          ['receipts_root', xdr.ScVal.scvBytes(Buffer.from(v.receiptsRoot))],
          ['by_writer', xdr.ScVal.scvBool(false)],
        ]),
      })
    }
    return events
  }

  /** The events of all included transactions in `getEvents` form. */
  rpcEvents(): RawRpcEvent[] {
    const out: RawRpcEvent[] = []
    let tx = 0
    for (const [hash, record] of this.txs) {
      tx++
      if (!record.included) continue
      record.events.forEach((e, i) =>
        out.push({
          type: 'contract',
          ledger: this.ledger,
          ledgerClosedAt: new Date(T0).toISOString(),
          contractId: TAB,
          id: rpcEventId(this.ledger, tx, 0, i),
          txHash: hash,
          topic: e.topics.map((x) => x.toXdr('base64')),
          value: e.data.toXdr('base64'),
          inSuccessfulContractCall: true,
        })
      )
    }
    return out
  }

  submitter(): SettlementSubmitter {
    return {
      kind: 'localKey',
      settlerAddress: SETTLER.publicKey(),
      simulate: async (vouchers) => {
        this.calls.simulate++
        if (this.simulateTransient > 0) {
          this.simulateTransient--
          return { ok: false, kind: 'transient', message: 'RPC 503' }
        }
        if (this.simulateSystemic) {
          return { ok: false, kind: 'contract', message: this.simulateSystemic }
        }
        if (vouchers.some((v) => this.poisoned.has(v.writer))) {
          return {
            ok: false,
            kind: 'contract',
            message: 'HostError: Error(Crypto, InvalidInput)',
          }
        }
        return { ok: true, fee: this.fee(vouchers) }
      },
      prepare: async (vouchers, _, maxFee): Promise<PreparedSubmission> => {
        this.calls.prepare++
        if (this.prepareThrows) throw new Error('process stopped')
        const fee = this.fee(vouchers) + this.rise
        if (fee > maxFee) throw new FeeCeiling(fee)
        const hash = (++this.txSeq).toString(16).padStart(64, '0')
        this.txs.set(hash, { vouchers, included: false, events: [] })
        return { reference: hash, txHash: hash, envelopeXdr: `env-${hash}` }
      },
      send: async (prepared) => {
        this.calls.send++
        if (this.sendTransient > 0) {
          this.sendTransient--
          return { status: 'transient', message: 'TRY_AGAIN_LATER' }
        }
        const record = this.txs.get(prepared.reference)!
        if (!record.included) {
          record.included = true
          record.events = this.apply(record.vouchers)
        }
        return { status: 'sent' }
      },
      lookup: async (prepared): Promise<LookupOutcome> => {
        this.calls.lookup++
        if (this.lookupThrows > 0) {
          this.lookupThrows--
          throw new Error('RPC getTransaction returned HTTP 503')
        }
        if (this.pendingLookups > 0) {
          this.pendingLookups--
          return { status: 'pending' }
        }
        const record = this.txs.get(prepared.reference)
        if (!record || !record.included) return { status: 'not_found' }
        return {
          status: 'success',
          txHash: prepared.reference,
          ledger: this.ledger,
          contractEventsXdr: [record.events.map(eventXdr)],
        }
      },
      balance: async () => this.stroops,
    }
  }
}

function ledgerOf(t: T) {
  return convexSettlementLedger({
    runQuery: (ref: unknown, args: unknown) =>
      (t.query as (r: unknown, a: unknown) => Promise<unknown>)(ref, args),
    runMutation: (ref: unknown, args: unknown) =>
      (t.mutation as (r: unknown, a: unknown) => Promise<unknown>)(ref, args),
  } as unknown as ActionCtx)
}

/** Sets the indexer cursor to `ledger` (inserting it if needed). */
async function indexedThrough(t: T, ledger: number) {
  await run(t, async (ctx) => {
    const cursor = await ctx.db.query('chainCursor').first()
    const fields = {
      network: 'TESTNET' as const,
      chainEpoch: EPOCH,
      lastLedger: ledger,
      lastLedgerCloseTime: Math.floor(Date.now() / 1000),
      latestLedger: ledger,
      oldestLedger: ledger - 100_000,
      lagLedgers: 0,
      status: 'OK' as const,
      updatedAt: Date.now(),
    }
    if (cursor) await ctx.db.patch(cursor._id, fields)
    else await ctx.db.insert('chainCursor', fields)
  })
}

function depsFor(
  t: T,
  fake: FakeTab,
  over: Partial<SettlerDeps> = {}
): SettlerDeps & { logs: Array<Record<string, unknown>> } {
  const logs: Array<Record<string, unknown>> = []
  return {
    holder: `holder-${Math.random().toString(36).slice(2)}`,
    passphrase: PASSPHRASE,
    tabContractId: TAB,
    ledger: ledgerOf(t),
    latestLedger: async () => {
      // A caught-up indexer: its cursor has processed the latest ledger.
      if (!over.latestLedger) await indexedThrough(t, fake.ledger)
      return { sequence: fake.ledger, closeTime: fake.closeTime }
    },
    submitter: fake.submitter(),
    now: () => Date.now(),
    log: (code, details) => logs.push({ code, ...details }),
    sleep: async () => {},
    pollAttempts: 2,
    logs,
    ...over,
  }
}

async function voucher(t: T, id: Id<'tabVouchers'>) {
  return run(t, async (ctx) => (await ctx.db.get(id))!)
}
async function receipts(t: T, pair: Pair) {
  return run(t, async (ctx) =>
    (
      await ctx.db
        .query('tabReceipts')
        .withIndex('by_pair_seq', (q) =>
          q
            .eq('tabAccountId', pair.accountId)
            .eq('keyId', pair.keyId)
            .eq('writerAddress', pair.writer)
        )
        .collect()
    ).map((r) => r.status)
  )
}
async function settlements(t: T) {
  return run(t, async (ctx) => ctx.db.query('tabSettlements').collect())
}

const OLD = DUE_AGE_MS + 60_000

// ---------------------------------------------------------------------------

describe('due rules and ordering', () => {
  const base = (o: Partial<SettleCandidate>): SettleCandidate => ({
    voucherId: 'v',
    chainEpoch: EPOCH,
    voucher: {} as SettleCandidate['voucher'],
    paidOnChain: '0',
    unsettledAmount: '1000000',
    waitingTips: 1,
    allTips: 1,
    oldestUnsettledAt: T0 - 10_000,
    accountStatus: 'OPEN',
    settleBy: LEDGER + 20 * DAY_LEDGERS,
    ...o,
  })
  const at = { ledger: LEDGER, now: T0 }

  it('applies the four due rules of section 3.8', () => {
    expect(dueReasons(base({}), at)).toEqual([])
    expect(dueReasons(base({ accountStatus: 'CLOSING' }), at)).toEqual([
      'closing',
    ])
    expect(
      dueReasons(base({ settleBy: LEDGER + EXPIRING_LEDGERS }), at)
    ).toEqual(['expiring'])
    expect(dueReasons(base({ oldestUnsettledAt: T0 - OLD }), at)).toEqual([
      'age',
    ])
    expect(dueReasons(base({ unsettledAmount: '50000000' }), at)).toEqual([
      'amount',
    ])
    expect(dueReasons(base({ unsettledAmount: '49999999' }), at)).toEqual([])
  })

  it('orders closing tabs first, then the soonest window end, then age', () => {
    const order = orderDue(
      [
        base({ voucherId: 'old', oldestUnsettledAt: T0 - OLD - 1000 }),
        base({
          voucherId: 'big',
          unsettledAmount: '60000000',
          settleBy: LEDGER + 10 * DAY_LEDGERS,
        }),
        base({ voucherId: 'young' }),
        base({ voucherId: 'expiring', settleBy: LEDGER + DAY_LEDGERS }),
        base({
          voucherId: 'closing',
          accountStatus: 'CLOSING',
          settleBy: LEDGER + 25 * DAY_LEDGERS,
        }),
        base({ voucherId: 'older', oldestUnsettledAt: T0 - OLD - 5000 }),
      ],
      at
    )
    expect(order.map((c) => c.voucherId)).toEqual([
      'closing',
      'expiring',
      'big',
      'older',
      'old',
    ])
  })

  it('reads the due thresholds from the environment, with the defaults otherwise', () => {
    expect(dueRuleFromEnv({})).toEqual(DEFAULT_DUE_RULE)
    expect(DEFAULT_DUE_RULE).toEqual({ ageMs: DUE_AGE_MS, amount: DUE_AMOUNT })
    expect(
      dueRuleFromEnv({
        TAB_SETTLE_DUE_AGE_MS: '30000',
        TAB_SETTLE_DUE_AMOUNT: '1000000',
      })
    ).toEqual({ ageMs: 30_000, amount: BigInt(1_000_000) })
    // A malformed value never stops settlement: the default applies.
    expect(
      dueRuleFromEnv({
        TAB_SETTLE_DUE_AGE_MS: '30s',
        TAB_SETTLE_DUE_AMOUNT: '-1',
      })
    ).toEqual(DEFAULT_DUE_RULE)
  })

  it('applies a configured due rule: age 0 makes every pair due at once', () => {
    const young = base({ oldestUnsettledAt: T0 })
    expect(dueReasons(young, at)).toEqual([])
    expect(dueReasons(young, at, { ageMs: 0, amount: DUE_AMOUNT })).toEqual([
      'age',
    ])
    expect(
      dueReasons(base({ oldestUnsettledAt: T0 - 30_001 }), at, {
        ageMs: 30_000,
        amount: DUE_AMOUNT,
      })
    ).toEqual(['age'])
    expect(
      dueReasons(base({ oldestUnsettledAt: T0 - 30_000 }), at, {
        ageMs: 30_000,
        amount: DUE_AMOUNT,
      })
    ).toEqual([])
    expect(
      dueReasons(base({ unsettledAmount: '1000000' }), at, {
        ageMs: DUE_AGE_MS,
        amount: BigInt(1_000_000),
      })
    ).toEqual(['amount'])
    expect(
      orderDue([young], at, { ageMs: 0, amount: DUE_AMOUNT }).map(
        (c) => c.voucherId
      )
    ).toEqual(['v'])
  })

  it('settles every ready pair in a run an acceptance requested', () => {
    expect(runDueRule(false, {})).toEqual(DEFAULT_DUE_RULE)
    expect(runDueRule(true, {})).toEqual({ ...DEFAULT_DUE_RULE, ageMs: 0 })
    expect(runDueRule(false, { TAB_SETTLE_DUE_AGE_MS: '45000' }).ageMs).toBe(
      45_000
    )
  })

  it('submits due pairs in that order, at most 32 per settlement', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const young = await seedPair(t, { ageMs: 10_000 })
    const closing = await seedPair(t, { accountStatus: 'CLOSING' })
    const expiring = await seedPair(t, { windowLedgers: DAY_LEDGERS })
    const aged = await Promise.all(
      Array.from({ length: 35 }, () => seedPair(t, { ageMs: OLD }))
    )
    const r = await runSettlementCycle(depsFor(t, fake))
    expect(r).toMatchObject({
      status: 'confirmed',
      submitted: MAX_SETTLE_BATCH,
    })
    const [tx] = [...fake.txs.values()]
    expect(tx!.vouchers.slice(0, 2).map((v) => v.writer)).toEqual([
      closing.writer,
      expiring.writer,
    ])
    expect(tx!.vouchers.map((v) => v.writer)).not.toContain(young.writer)
    expect((await voucher(t, young.voucherId)).settleQueue).toBe('ready')
    // The next run settles the remaining aged pairs.
    const next = await runSettlementCycle(depsFor(t, fake))
    expect(next).toMatchObject({ status: 'confirmed', submitted: 5 })
    for (const p of aged) {
      expect(await voucher(t, p.voucherId)).toMatchObject({
        paidOnChain: p.cumulative.toString(),
        settleQueue: 'done',
        unsettled: false,
      })
    }
  })

  /** Runs until nothing is due: the number of tips of each pair, by run. */
  async function batches(t: T, tips: Map<string, number>) {
    const fake = new FakeTab()
    const seen: number[][] = []
    for (;;) {
      const r = await runSettlementCycle(depsFor(t, fake))
      if (r.status === 'nothing_due') return seen
      expect(r.status).toBe('confirmed')
      const tx = [...fake.txs.values()].at(-1)!
      seen.push(tx.vouchers.map((v) => tips.get(v.writer)!))
      expect(r.remainingDue).toBe(tips.size - seen.flat().length)
    }
  }
  /** Pairs with these numbers of tips; the first has the soonest window end. */
  async function pairsOf(t: T, counts: number[]) {
    const tips = new Map<string, number>()
    for (const [i, count] of counts.entries()) {
      const p = await seedPair(t, {
        amounts: Array.from({ length: count }, () => BigInt(100_000)),
        ageMs: OLD,
        windowLedgers: 10 * DAY_LEDGERS + i,
      })
      tips.set(p.writer, count)
    }
    return tips
  }

  it('a settlement pays at most 60 tips, and the next run takes the rest', async () => {
    const t = convexTest(schema, modules)
    const tips = await pairsOf(t, Array(32).fill(2))
    expect(await batches(t, tips)).toEqual([Array(30).fill(2), [2, 2]])
  })

  it('a pair goes alone when it alone is over the limit, and no pair is passed over', async () => {
    const t = convexTest(schema, modules)
    const tips = await pairsOf(t, [70, 40, 20, 5, 1, 40, 14, 1])
    expect(await batches(t, tips)).toEqual([
      [70],
      [40, 20],
      [5, 1, 40, 14],
      [1],
    ])
  })

  it('tips that are paid already take no place in a settlement', async () => {
    const t = convexTest(schema, modules)
    const tips = await pairsOf(t, [120, ...Array(31).fill(1)])
    await run(t, async ({ db }) => {
      const v = (await db.query('tabVouchers').collect()).find(
        (row) => row.seq === 120
      )!
      await db.patch(v._id, { paidOnChain: String(100_000 * 91) })
    })
    const fake = new FakeTab()
    expect(await runSettlementCycle(depsFor(t, fake))).toMatchObject({
      submitted: 32,
      remainingDue: 0,
    })
    expect(tips.size).toBe(32)
  })

  it('the choice among 600 pairs with long histories stays inside the limits', async () => {
    const t = convexTest({ schema, modules, transactionLimits: true })
    // One half has the soonest window ends, the other the oldest tips.
    await seedPairs(t, 300, { ageMs: OLD, windowLedgers: 5 * DAY_LEDGERS })
    await seedPairs(t, 300, { ageMs: 2 * OLD })
    await run(t, async ({ db }) => {
      for (const v of await db.query('tabVouchers').collect())
        await db.patch(v._id, { seq: 200, paidOnChain: '1' })
    })
    const { candidates } = await t.query(
      internal.tabSettlement.selectCandidates,
      { ledger: LEDGER, now: T0 }
    )
    expect(candidates).toHaveLength(600)
    // Counted or not, no pair has more waiting tips than it is taken for.
    expect(new Set(candidates.map((c) => c.waitingTips))).toEqual(
      new Set([200])
    )
  })

  it('a settlement holds pairs of at most 500 tips, the paid ones too', async () => {
    const t = convexTest(schema, modules)
    const tips = await pairsOf(t, [250, 200, 50, 1, 250])
    await run(t, async ({ db }) => {
      for (const v of await db.query('tabVouchers').collect()) {
        const paidOnChain = String(100_000 * (v.seq - 1))
        await db.patch(v._id, { paidOnChain })
      }
    })
    expect(await batches(t, tips)).toEqual([
      [250, 200, 50],
      [1, 250],
    ])
  })
})

describe('settlement', () => {
  it('settles, applies the outcome, and the indexed events agree to the stroop', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const reader = newAddress()
    const a = await seedPair(t, {
      reader,
      amounts: [XLM, BigInt(39)],
      ageMs: OLD,
    })
    const b = await seedPair(t, {
      reader,
      amounts: [BigInt(3) * XLM],
      ageMs: OLD,
    })
    const r = await runSettlementCycle(depsFor(t, fake))
    expect(r.status).toBe('confirmed')
    const [s] = await settlements(t)
    expect(s).toMatchObject({
      status: 'CONFIRMED',
      settled: 2,
      skipped: 0,
      gross: (a.cumulative + b.cumulative).toString(),
      fee: (fee(a.cumulative) + fee(b.cumulative)).toString(),
    })
    for (const p of [a, b]) {
      expect(await voucher(t, p.voucherId)).toMatchObject({
        paidOnChain: p.cumulative.toString(),
        earnedNet: netOf(p.cumulative).toString(),
        pendingNet: '0',
        settleQueue: 'done',
      })
      expect((await receipts(t, p)).every((x) => x === 'SETTLED')).toBe(true)
    }
    const account = await run(t, async (ctx) => ctx.db.get(a.accountId))
    expect(account!.outstanding).toBe('0')

    // The indexer applies the same events: balance debited once, nothing else moves.
    const before = await voucher(t, a.voucherId)
    await t.mutation(internal.chain.indexer.ingestBackfill, {
      inChainOrder: true,
      events: fake.rpcEvents(),
    })
    const after = await run(t, async (ctx) => ctx.db.get(a.accountId))
    expect(after!.confirmedBalance).toBe(
      (BigInt(1_000) * XLM - a.cumulative - b.cumulative).toString()
    )
    expect(after!.outstanding).toBe('0')
    expect(await voucher(t, a.voucherId)).toMatchObject({
      paidOnChain: before.paidOnChain,
      earnedNet: before.earnedNet,
    })
  })

  it('takes the settler lease: of two concurrent runs, one settles', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    await seedPair(t, { ageMs: OLD })
    await seedPair(t, { ageMs: OLD })
    const [x, y] = await Promise.all([
      runSettlementCycle(depsFor(t, fake)),
      runSettlementCycle(depsFor(t, fake)),
    ])
    expect([x.status, y.status].sort()).toEqual(['busy', 'confirmed'])
    expect(fake.calls.prepare).toBe(1)
    expect(await settlements(t)).toHaveLength(1)
    // The lease is released after the run.
    expect((await runSettlementCycle(depsFor(t, fake))).status).toBe(
      'nothing_due'
    )
  })

  it('rejects a voucher whose signature fails the pre-check, and settles the rest', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const bad = await seedPair(t, { ageMs: OLD, badSignature: true })
    const good = await seedPair(t, { ageMs: OLD })
    const deps = depsFor(t, fake)
    const r = await runSettlementCycle(deps)
    expect(r).toMatchObject({ status: 'confirmed', submitted: 1, rejected: 1 })
    expect(await voucher(t, bad.voucherId)).toMatchObject({
      state: 'REJECTED',
      rejectedReason: 'precheck:signature',
      settleQueue: 'done',
      pendingNet: '0',
    })
    expect(await receipts(t, bad)).toEqual(['REJECTED'])
    expect((await voucher(t, good.voucherId)).paidOnChain).toBe(
      good.cumulative.toString()
    )
    expect(deps.logs.map((l) => l.code)).toContain('TAB_SETTLER_REJECTED')
    const account = await run(t, async (ctx) => ctx.db.get(bad.accountId))
    expect(account!.outstanding).toBe('0')
  })

  it('bisects a failing simulation down to the one bad voucher', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pairs = await Promise.all(
      Array.from({ length: 8 }, () => seedPair(t, { ageMs: OLD }))
    )
    fake.poisoned.add(pairs[5]!.writer)
    const r = await runSettlementCycle(depsFor(t, fake))
    expect(r).toMatchObject({ status: 'confirmed', submitted: 7, rejected: 1 })
    // 8 → 4+4 → 2+2 → 1+1, then the union of the good ones once more.
    expect(fake.calls.simulate).toBe(8)
    expect(await voucher(t, pairs[5]!.voucherId)).toMatchObject({
      state: 'REJECTED',
      rejectedReason: expect.stringContaining('simulation:'),
    })
    for (const [i, p] of pairs.entries()) {
      if (i === 5) continue
      expect((await voucher(t, p.voucherId)).paidOnChain).toBe(
        p.cumulative.toString()
      )
    }
  })

  it('rejects nothing when every voucher fails for a reason no voucher explains', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pairs = await Promise.all(
      Array.from({ length: 4 }, () => seedPair(t, { ageMs: OLD }))
    )
    // For example the settler role was revoked: every simulation traps alike.
    fake.simulateSystemic = 'HostError: Error(Contract, #2000)'
    const deps = depsFor(t, fake)
    const r = await runSettlementCycle(deps)
    expect(r).toMatchObject({ status: 'failed', submitted: 0, rejected: 0 })
    expect(deps.logs).toContainEqual(
      expect.objectContaining({ code: 'TAB_SETTLER_SIMULATION_FAILED' })
    )
    for (const p of pairs) {
      expect(await voucher(t, p.voucherId)).toMatchObject({
        state: 'ACTIVE',
        settleQueue: 'ready',
      })
    }
    expect(fake.calls.send).toBe(0)
    // Once the cause is fixed, the same pairs settle.
    fake.simulateSystemic = null
    const again = await runSettlementCycle(depsFor(t, fake))
    expect(again).toMatchObject({ status: 'confirmed', submitted: 4 })
  })

  it('applies partial outcomes: a short payment parks the pair until a deposit, KEY_EXPIRED is UNPAID, STALE counts as paid', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const short = await seedPair(t, { ageMs: OLD, amounts: [XLM, XLM] })
    const expired = await seedPair(t, { ageMs: OLD })
    const stale = await seedPair(t, { ageMs: OLD })
    const fine = await seedPair(t, { ageMs: OLD })
    fake.balance.set(short.reader, BigInt(15_000_000))
    fake.expiredKeys.add(`${expired.reader}|0`)
    fake.paid.set(`${stale.reader}|0|${stale.writer}`, stale.cumulative)
    const r = await runSettlementCycle(depsFor(t, fake))
    expect(r.status).toBe('confirmed')
    const [s] = await settlements(t)
    expect(s).toMatchObject({ settled: 2, skipped: 2 })

    // Paid 1.5 XLM of 2: receipt 1 settled, receipt 2 short. The balance
    // is used up, so the pair waits for a deposit at once (#616).
    expect(await voucher(t, short.voucherId)).toMatchObject({
      paidOnChain: '15000000',
      settleQueue: 'blocked',
      unsettled: true,
    })
    expect(await receipts(t, short)).toEqual(['SETTLED', 'SHORTFALL'])
    expect(await voucher(t, expired.voucherId)).toMatchObject({
      state: 'UNPAID',
      lastSkipReason: 'KEY_EXPIRED',
      settleQueue: 'done',
    })
    expect(await receipts(t, expired)).toEqual(['UNPAID'])
    // Paid on chain by another path (settle_own): at least the cumulative.
    expect(await voucher(t, stale.voucherId)).toMatchObject({
      lastSkipReason: 'STALE',
      paidOnChain: stale.cumulative.toString(),
      settleQueue: 'done',
    })
    expect(await receipts(t, stale)).toEqual(['SETTLED'])
    expect((await voucher(t, fine.voucherId)).settleQueue).toBe('done')

    // Next runs: nothing is due, and no transaction is spent on a skip.
    expect((await runSettlementCycle(depsFor(t, fake))).status).toBe(
      'nothing_due'
    )
    expect((await voucher(t, short.voucherId)).lastSkipReason).toBeUndefined()
    expect(await settlements(t)).toHaveLength(1)
    // A deposit returns it to the queue, and the rest settles.
    fake.balance.set(short.reader, XLM)
    await t.mutation(internal.chain.indexer.ingestBackfill, {
      inChainOrder: true,
      events: [
        {
          type: 'contract',
          ledger: LEDGER + 10,
          ledgerClosedAt: new Date(T0).toISOString(),
          contractId: TAB,
          id: rpcEventId(LEDGER + 10, 1, 0, 0),
          txHash: 'ee'.repeat(32),
          topic: [
            xdr.ScVal.scvSymbol('deposited').toXdr('base64'),
            new Address(short.reader).toScVal().toXdr('base64'),
          ],
          value: mapOf([
            ['amount', i128(XLM)],
            ['balance_after', i128(XLM)],
          ]).toXdr('base64'),
          inSuccessfulContractCall: true,
        },
      ],
    })
    expect((await voucher(t, short.voucherId)).settleQueue).toBe('ready')
    expect((await runSettlementCycle(depsFor(t, fake))).status).toBe(
      'confirmed'
    )
    expect(await receipts(t, short)).toEqual(['SETTLED', 'SETTLED'])
  })
})

describe('recovery', () => {
  it('resumes after a crash between sending and recording the result: no lost and no double settlement', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const p = await seedPair(t, { ageMs: OLD })
    fake.pendingLookups = 10
    const first = await runSettlementCycle(depsFor(t, fake))
    expect(first.status).toBe('pending')
    expect(await voucher(t, p.voucherId)).toMatchObject({
      settleQueue: 'inflight',
      paidOnChain: '0',
    })
    // The pair is not selected again while its settlement is open.
    fake.pendingLookups = 1
    const second = await runSettlementCycle(depsFor(t, fake))
    expect(second.status).toBe('pending')
    expect(fake.calls.prepare).toBe(1)
    const third = await runSettlementCycle(depsFor(t, fake))
    expect(third).toMatchObject({ status: 'nothing_due', resumed: 1 })
    expect(fake.calls.prepare).toBe(1)
    expect((await settlements(t))[0]).toMatchObject({ status: 'CONFIRMED' })
    expect(await voucher(t, p.voucherId)).toMatchObject({
      paidOnChain: p.cumulative.toString(),
      settleQueue: 'done',
    })
  })

  it('re-sends the recorded envelope when the send did not go through', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const p = await seedPair(t, { ageMs: OLD })
    fake.sendTransient = 1
    expect((await runSettlementCycle(depsFor(t, fake))).status).toBe('pending')
    expect((await settlements(t))[0]).toMatchObject({
      status: 'SUBMITTED',
      attempts: 1,
      lastError: 'TRY_AGAIN_LATER',
    })
    // Next run: not found, still inside its time bounds, so the same envelope is sent.
    expect((await runSettlementCycle(depsFor(t, fake))).status).toBe('pending')
    expect(fake.calls.prepare).toBe(1)
    expect(fake.calls.send).toBe(2)
    expect((await runSettlementCycle(depsFor(t, fake))).resumed).toBe(1)
    expect((await voucher(t, p.voucherId)).paidOnChain).toBe(
      p.cumulative.toString()
    )
    expect(fake.txs.size).toBe(1)
  })

  it('fails a settlement that crashed before its envelope was recorded, and settles again', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const p = await seedPair(t, { ageMs: OLD })
    fake.prepareThrows = true
    await expect(runSettlementCycle(depsFor(t, fake))).rejects.toThrow(
      'process stopped'
    )
    expect((await settlements(t))[0]!.status).toBe('PREPARED')
    fake.prepareThrows = false
    const r = await runSettlementCycle(depsFor(t, fake))
    expect(r).toMatchObject({ status: 'confirmed', resumed: 1 })
    const rows = await settlements(t)
    expect(rows.map((s) => [s.status, s.lastError ?? null])).toEqual([
      ['FAILED', 'not_sent'],
      ['CONFIRMED', null],
    ])
    expect((await voucher(t, p.voucherId)).paidOnChain).toBe(
      p.cumulative.toString()
    )
    expect([...fake.txs.values()].filter((x) => x.included)).toHaveLength(1)
  })

  it('expires a recorded transaction that never landed, then settles the pair again', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const p = await seedPair(t, { ageMs: OLD })
    fake.sendTransient = 1
    await runSettlementCycle(depsFor(t, fake))
    // Its time bound passes on chain without inclusion.
    fake.closeTime += 400
    fake.ledger += 80
    const r = await runSettlementCycle(depsFor(t, fake))
    expect(r).toMatchObject({ status: 'confirmed', resumed: 1 })
    expect((await settlements(t)).map((s) => s.status)).toEqual([
      'EXPIRED',
      'CONFIRMED',
    ])
    expect((await voucher(t, p.voucherId)).paidOnChain).toBe(
      p.cumulative.toString()
    )
  })

  it('retries after RPC failures in lookup and simulation', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const p = await seedPair(t, { ageMs: OLD })
    fake.simulateTransient = 1
    const deps = depsFor(t, fake)
    await expect(runSettlementCycle(deps)).rejects.toThrow('RPC 503')
    expect(deps.logs.map((l) => l.code)).toContain('TAB_SETTLER_RUN_FAILED')
    expect(await settlements(t)).toHaveLength(0)
    expect((await voucher(t, p.voucherId)).settleQueue).toBe('ready')

    // Both lookups after sending fail; the next run finds the result.
    fake.lookupThrows = 2
    expect((await runSettlementCycle(depsFor(t, fake))).status).toBe('pending')
    expect((await settlements(t))[0]!.attempts).toBe(2)
    expect((await runSettlementCycle(depsFor(t, fake))).resumed).toBe(1)
    expect((await voucher(t, p.voucherId)).paidOnChain).toBe(
      p.cumulative.toString()
    )
  })
})

describe('key windows and starvation', () => {
  it('moves pairs past their window to UNPAID, also for open tabs, and alerts before the end', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const gone = await seedPair(t, { windowLedgers: -1 })
    const soon = await seedPair(t, {
      windowLedgers: DAY_LEDGERS,
      amounts: [BigInt(2) * XLM],
    })
    const deps = depsFor(t, fake)
    const r = await runSettlementCycle(deps)
    expect(r).toMatchObject({ swept: 1, status: 'confirmed', submitted: 1 })
    expect(await voucher(t, gone.voucherId)).toMatchObject({
      state: 'UNPAID',
      settleQueue: 'done',
      pendingNet: '0',
    })
    expect(await receipts(t, gone)).toEqual(['UNPAID'])
    const account = await run(t, async (ctx) => ctx.db.get(gone.accountId))
    expect(account).toMatchObject({ status: 'OPEN', outstanding: '0' })
    expect(deps.logs).toContainEqual({
      code: 'TAB_SETTLER_KEY_EXPIRING',
      count: 1,
      amount: (BigInt(2) * XLM).toString(),
    })
    expect((await voucher(t, soon.voucherId)).paidOnChain).toBe(
      (BigInt(2) * XLM).toString()
    )
  })

  it('closes nothing as UNPAID until the indexer has passed the window end', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const gone = await seedPair(t, { windowLedgers: -1 })
    // The chain is past the window, but the indexer is behind it: a settlement
    // in the window's last ledgers may not be applied yet.
    await indexedThrough(t, LEDGER - 10)
    const lagging = depsFor(t, fake, {
      latestLedger: async () => ({
        sequence: fake.ledger,
        closeTime: fake.closeTime,
      }),
    })
    expect(await runSettlementCycle(lagging)).toMatchObject({ swept: 0 })
    expect((await voucher(t, gone.voucherId)).state).toBe('ACTIVE')
    await indexedThrough(t, fake.ledger)
    expect(await runSettlementCycle(lagging)).toMatchObject({ swept: 1 })
    expect((await voucher(t, gone.voucherId)).state).toBe('UNPAID')
  })

  it('a revoked key shortens the window', async () => {
    const t = convexTest(schema, modules)
    const p = await seedPair(t)
    await t.mutation(internal.chain.indexer.ingestBackfill, {
      inChainOrder: true,
      events: [
        {
          type: 'contract',
          ledger: LEDGER,
          ledgerClosedAt: new Date(T0).toISOString(),
          contractId: TAB,
          id: rpcEventId(LEDGER, 1, 0, 0),
          txHash: 'ef'.repeat(32),
          topic: [
            xdr.ScVal.scvSymbol('key_revoked').toXdr('base64'),
            new Address(p.reader).toScVal().toXdr('base64'),
          ],
          value: mapOf([
            ['key_id', u32(0)],
            ['valid_until', u32(LEDGER)],
          ]).toXdr('base64'),
          inSuccessfulContractCall: true,
        },
      ],
    })
    expect((await voucher(t, p.voucherId)).settleBy).toBe(
      LEDGER + SETTLE_GRACE_LEDGERS
    )
  })

  // It seeds 570 pairs, above SELECTION_SCAN and SWEEP_LIMIT, so the work
  // cannot shrink without changing what it proves. Batched seeding keeps it
  // under a second on CI; a heavily loaded machine needs more than 5 s.
  it('pairs that cannot settle do not starve due pairs', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    // 320 parked (SHORTFALL) pairs with the oldest receipts and soonest windows,
    // and 250 expired pairs: more than one selection scan and one sweep call.
    await seedPairs(t, 320, {
      queue: 'blocked',
      ageMs: OLD * 2,
      windowLedgers: 3 * DAY_LEDGERS,
    })
    await seedPairs(t, 250, { ageMs: OLD * 2, windowLedgers: -5 })
    const due = await seedPair(t, {
      ageMs: OLD,
      windowLedgers: 25 * DAY_LEDGERS,
    })
    let r = await runSettlementCycle(depsFor(t, fake))
    // The first run sweeps up to the sweep limit; any run settles the due pair.
    for (let i = 0; i < 3 && r.status !== 'confirmed'; i++) {
      r = await runSettlementCycle(depsFor(t, fake))
    }
    expect(r.status).toBe('confirmed')
    expect((await voucher(t, due.voucherId)).paidOnChain).toBe(
      due.cumulative.toString()
    )
    const unpaid = await run(
      t,
      async (ctx) =>
        (await ctx.db.query('tabVouchers').collect()).filter(
          (v) => v.state === 'UNPAID'
        ).length
    )
    expect(unpaid).toBe(250)
    // 571 seeded pairs: allow more than the default 5 s on a loaded machine.
  }, 30_000)
})

describe('settlement soon after acceptance, by default', () => {
  const OFF = { TAB_SETTLE_AFTER_ACCEPT_MS: 'off' }
  /** Old enough for the fallback run's rule, young for nothing else. */
  const DUE = DUE_AGE_MS + 10_000

  async function scheduledRuns(t: T) {
    return run(t, async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.name.includes('tabSettler')
      )
    )
  }

  it('waits 15 seconds by default, and only off holds it', () => {
    expect(DEFAULT_SETTLE_AFTER_MS).toBe(15_000)
    expect(settleAfterAcceptMs({})).toBe(15_000)
    expect(settleAfterAcceptMs({ TAB_SETTLE_AFTER_ACCEPT_MS: '20000' })).toBe(
      20_000
    )
    // A value that is not a delay in range never slows settlement.
    for (const raw of ['50', '700000', 'abc', '15s', '-1', '']) {
      expect(settleAfterAcceptMs({ TAB_SETTLE_AFTER_ACCEPT_MS: raw })).toBe(
        15_000
      )
    }
    for (const raw of ['off', ' off ', 'OFF', 'Off']) {
      expect(settleAfterAcceptMs({ TAB_SETTLE_AFTER_ACCEPT_MS: raw })).toBe(
        null
      )
    }
  })

  it('makes a pair due for the fallback run at 30 seconds of age', () => {
    expect(DUE_AGE_MS).toBe(30_000)
    expect(runDueRule(false, {})).toEqual({ ageMs: 30_000, amount: DUE_AMOUNT })
    expect(runDueRule(true, {})).toEqual({ ageMs: 0, amount: DUE_AMOUNT })
  })

  it('runs the fallback every minute while anything waits, else every 10', () => {
    // The minute's look starts it: `idle-look.test.ts` has each kind of work.
    expect(crons.crons['start due jobs']!.schedule).toEqual({
      type: 'interval',
      minutes: SETTLE_CRON_MINUTES,
    })
    expect(crons.crons['settle due tab vouchers']!.schedule).toEqual({
      type: 'interval',
      minutes: 10,
    })
  })

  it('holds the age and amount rules while off, and still settles closing tabs and ending keys', async () => {
    for (const requested of [true, false]) {
      expect(runDueRule(requested, OFF)).toEqual(HOLD_DUE_RULE)
      // The thresholds a deployment set do not undo the hold.
      expect(
        runDueRule(requested, {
          ...OFF,
          TAB_SETTLE_DUE_AGE_MS: '0',
          TAB_SETTLE_DUE_AMOUNT: '0',
        })
      ).toEqual(HOLD_DUE_RULE)
    }
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const aged = await seedPair(t, { ageMs: 24 * 60 * 60 * 1000 })
    const large = await seedPair(t, { amounts: [BigInt(600) * XLM] })
    const closing = await seedPair(t, { accountStatus: 'CLOSING' })
    const ending = await seedPair(t, { windowLedgers: DAY_LEDGERS })
    for (const requested of [true, false]) {
      await runSettlementCycle(
        depsFor(t, fake, { due: runDueRule(requested, OFF) })
      )
    }
    const settled = [...fake.txs.values()].flatMap((tx) =>
      tx.vouchers.map((v) => v.writer)
    )
    expect(settled.sort()).toEqual([closing.writer, ending.writer].sort())
    for (const held of [aged, large]) {
      expect(await voucher(t, held.voucherId)).toMatchObject({
        paidOnChain: '0',
        settleQueue: 'ready',
        unsettled: true,
      })
    }
    // The hold ends with the setting: the next fallback run settles both.
    const after = await runSettlementCycle(
      depsFor(t, fake, { due: runDueRule(false, {}) })
    )
    expect(after).toMatchObject({ status: 'confirmed', submitted: 2 })
  })

  it('settles nothing twice when a requested run and the fallback run meet', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pair = await seedPair(t, { ageMs: DUE })
    const [x, y] = await Promise.all([
      runSettlementCycle(depsFor(t, fake, { due: runDueRule(true, {}) })),
      runSettlementCycle(depsFor(t, fake, { due: runDueRule(false, {}) })),
    ])
    expect([x.status, y.status].sort()).toEqual(['busy', 'confirmed'])
    // The fallback a minute later finds the pair settled.
    const later = await runSettlementCycle(
      depsFor(t, fake, { due: runDueRule(false, {}) })
    )
    expect(later.status).toBe('nothing_due')
    expect(fake.calls).toMatchObject({ prepare: 1, send: 1 })
    expect(fake.balance.get(pair.reader)).toBe(
      BigInt(1_000) * XLM - pair.cumulative
    )
    expect(await settlements(t)).toHaveLength(1)
  })

  it('sends nothing new for a pair whose settlement is still open when the fallback runs', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pair = await seedPair(t, { ageMs: DUE })
    // The requested run sends, and its result is not known when it ends.
    fake.pendingLookups = 2
    const requested = await runSettlementCycle(
      depsFor(t, fake, { due: runDueRule(true, {}) })
    )
    expect(requested.status).toBe('pending')
    expect((await voucher(t, pair.voucherId)).settleQueue).not.toBe('ready')
    const fallback = await runSettlementCycle(
      depsFor(t, fake, { due: runDueRule(false, {}) })
    )
    expect(fallback).toMatchObject({ resumed: 1, submitted: 0 })
    expect(fake.calls).toMatchObject({ prepare: 1, send: 1 })
    expect(fake.balance.get(pair.reader)).toBe(
      BigInt(1_000) * XLM - pair.cumulative
    )
    expect(await voucher(t, pair.voucherId)).toMatchObject({
      paidOnChain: pair.cumulative.toString(),
      settleQueue: 'done',
    })
    expect((await settlements(t)).map((s) => s.status)).toEqual(['CONFIRMED'])
  })

  it('starts the next run at once when a confirmed run left pairs due', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    await seedPairs(t, 40, { ageMs: DUE })
    const runs: Array<[string, number, number]> = []
    let requested = false
    let followUp = 0
    for (;;) {
      const r = await runSettlementCycle(
        depsFor(t, fake, { due: runDueRule(requested, {}) })
      )
      runs.push([r.status, r.submitted, r.remainingDue])
      if (nextRun(r, { requested, followUp }) !== 'drain') break
      requested = true
      followUp++
    }
    expect(runs).toEqual([
      ['confirmed', MAX_SETTLE_BATCH, 8],
      ['confirmed', 8, 0],
    ])
    expect(fake.calls.send).toBe(2)
  })

  it('schedules a drain run with no delay, and none while held or disabled', async () => {
    const t = convexTest(schema, modules)
    expect(
      await t.mutation(internal.tabSettlement.requestDrain, { followUp: 1 })
    ).toBe(true)
    const [drain, ...rest] = await scheduledRuns(t)
    expect(rest).toEqual([])
    expect(drain!.args[0]).toEqual({ requested: true, followUp: 1 })
    expect(drain!.scheduledTime).toBeLessThanOrEqual(Date.now())
    // It takes no request lease: an acceptance still schedules its own run.
    const lease = await run(t, async (ctx) =>
      ctx.db.query('chainLeases').collect()
    )
    expect(lease).toEqual([])

    expect(
      await t.mutation(internal.tabSettlement.requestDrain, {
        followUp: MAX_DRAIN_RUNS + 1,
      })
    ).toBe(false)
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', 'off')
    expect(
      await t.mutation(internal.tabSettlement.requestDrain, { followUp: 1 })
    ).toBe(false)
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '')
    vi.stubEnv('SETTLEMENT_ENABLED', '')
    expect(
      await t.mutation(internal.tabSettlement.requestDrain, { followUp: 1 })
    ).toBe(false)
    expect(await scheduledRuns(t)).toHaveLength(1)
  })

  it('bounds a chain of runs: a drain stops at its cap and a busy run at its own', () => {
    const left = {
      status: 'confirmed' as const,
      submitted: MAX_SETTLE_BATCH,
      rejected: 0,
      resumed: 0,
      swept: 0,
      remainingDue: 5,
      settled: MAX_SETTLE_BATCH,
    }
    // A run that always leaves pairs due starts at most MAX_DRAIN_RUNS more.
    let followUp = 0
    while (nextRun(left, { requested: true, followUp }) === 'drain') followUp++
    expect(followUp).toBe(MAX_DRAIN_RUNS)
    expect(MAX_DRAIN_RUNS).toBe(20)
    // A confirmed run that paid no pair starts and continues no chain.
    for (const followUp of [0, 1, MAX_DRAIN_RUNS - 1]) {
      expect(
        nextRun({ ...left, settled: 0 }, { requested: true, followUp })
      ).toBe(null)
      expect(
        nextRun({ ...left, settled: 0 }, { requested: false, followUp })
      ).toBe(null)
    }
    expect(
      nextRun({ ...left, settled: 1 }, { requested: false, followUp: 0 })
    ).toBe('drain')
    expect(
      nextRun({ ...left, remainingDue: 0 }, { requested: true, followUp: 0 })
    ).toBe(null)
    // Only a confirmed run drains: a failed or pending one never starts
    // another at once.
    for (const status of [
      'failed',
      'expired',
      'nothing_due',
      'idle',
    ] as const) {
      expect(
        nextRun({ ...left, status }, { requested: true, followUp: 0 })
      ).toBe(null)
    }
    // A requested run that met another run asks again later, a few times.
    for (const status of ['busy', 'pending'] as const) {
      const r = { ...left, status }
      expect(nextRun(r, { requested: true, followUp: 0 })).toBe('follow-up')
      expect(
        nextRun(r, { requested: true, followUp: MAX_SETTLE_FOLLOW_UPS })
      ).toBe(null)
      expect(nextRun(r, { requested: false, followUp: 0 })).toBe(null)
    }
  })

  it('never settles in a drain run while another run is in flight', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    await seedPairs(t, 3, { ageMs: DUE })
    expect(
      await t.mutation(internal.tabSettlement.acquireSettlerLease, {
        holder: 'a run in flight',
      })
    ).toBe(true)
    const drain = await runSettlementCycle(
      depsFor(t, fake, { due: runDueRule(true, {}) })
    )
    expect(drain).toMatchObject({ status: 'busy', submitted: 0 })
    expect(fake.calls).toMatchObject({ simulate: 0, prepare: 0, send: 0 })
    // A busy drain run does not drain again; it asks once more, later.
    expect(nextRun(drain, { requested: true, followUp: 3 })).toBe('follow-up')
    expect(nextRun(drain, { requested: true, followUp: 6 })).toBe(null)
  })

  it('leaves the pairs of a failed run due for the next run', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pairs = [
      await seedPair(t, { ageMs: DUE }),
      await seedPair(t, { ageMs: DUE }),
    ]
    fake.simulateSystemic = 'HostError: Error(Contract, #1)'
    const failed = await runSettlementCycle(
      depsFor(t, fake, { due: runDueRule(true, {}) })
    )
    expect(failed).toMatchObject({ status: 'failed', submitted: 0 })
    expect(nextRun(failed, { requested: true, followUp: 0 })).toBe(null)
    for (const p of pairs) {
      expect(await voucher(t, p.voucherId)).toMatchObject({
        paidOnChain: '0',
        settleQueue: 'ready',
        state: 'ACTIVE',
      })
    }
    // A run that throws (the network, the process) leaves them as well.
    fake.simulateSystemic = null
    fake.prepareThrows = true
    await expect(
      runSettlementCycle(depsFor(t, fake, { due: runDueRule(true, {}) }))
    ).rejects.toThrow('process stopped')
    fake.prepareThrows = false
    // The fallback run: the unrecorded settlement fails, the pairs are freed.
    await runSettlementCycle(depsFor(t, fake, { due: runDueRule(false, {}) }))
    const next = await runSettlementCycle(
      depsFor(t, fake, { due: runDueRule(false, {}) })
    )
    expect(next.status).not.toBe('failed')
    for (const p of pairs) {
      expect(await voucher(t, p.voucherId)).toMatchObject({
        paidOnChain: p.cumulative.toString(),
        settleQueue: 'done',
      })
      expect(fake.balance.get(p.reader)).toBe(
        BigInt(1_000) * XLM - p.cumulative
      )
    }
  })

  it('sends and simulates nothing in a fallback run with nothing due', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    await seedPair(t, { ageMs: 10_000 })
    const r = await runSettlementCycle(
      depsFor(t, fake, { due: runDueRule(false, {}) })
    )
    expect(r).toMatchObject({
      status: 'nothing_due',
      submitted: 0,
      remainingDue: 0,
    })
    expect(fake.calls).toEqual({ simulate: 0, prepare: 0, send: 0, lookup: 0 })
  })

  it('alerts when the oldest unsettled tip is 5 minutes old, and again at 1 hour', async () => {
    expect([...LAG_ALERT_MS]).toEqual([5 * 60_000, 60 * 60_000])
    for (const [ageMs, thresholdMs] of [
      [4 * 60_000, null],
      [6 * 60_000, 5 * 60_000],
      [61 * 60_000, 60 * 60_000],
    ] as const) {
      const t = convexTest(schema, modules)
      await seedPair(t, { ageMs })
      const deps = depsFor(t, new FakeTab(), { due: HOLD_DUE_RULE })
      await runSettlementCycle(deps)
      const lag = deps.logs.filter((l) => l.code === 'TAB_SETTLER_LAG')
      expect(lag.map((l) => l.thresholdMs)).toEqual(
        thresholdMs === null ? [] : [thresholdMs]
      )
    }
  })

  // ---- The action itself, against the fake Tab ----

  /** Runs the real `settleDue` action with the fake Tab behind it. */
  function wireAction(fake: FakeTab) {
    vi.stubEnv('TAB_SETTLER_SECRET', SETTLER.secret())
    vi.mocked(localKeySubmitter).mockImplementation(() => fake.submitter())
    vi.mocked(createBackendRpcClient).mockImplementation(
      () =>
        ({
          getHealth: async () => ({
            latestLedger: fake.ledger,
            latestLedgerCloseTime: fake.closeTime,
          }),
        }) as never
    )
  }
  afterEach(() => {
    vi.mocked(localKeySubmitter).mockReset()
    vi.mocked(createBackendRpcClient).mockReset()
  })

  /** Calls the action and moves the fake clock until it has ended. */
  async function settleDueNow(t: T, args: { requested?: boolean } = {}) {
    let ended = false
    const call = t.action(internal.tabSettler.settleDue, args)
    call.then(
      () => (ended = true),
      () => (ended = true)
    )
    while (!ended) await vi.advanceTimersByTimeAsync(1_000)
    return call
  }

  /** Moves the fake clock until no scheduled settler run is waiting or running. */
  async function untilChainEnds(t: T) {
    for (let i = 0; i < 2_000; i++) {
      const open = (await scheduledRuns(t)).filter(
        (f) => f.state.kind === 'pending' || f.state.kind === 'inProgress'
      )
      if (open.length === 0) return
      await vi.advanceTimersByTimeAsync(1_000)
    }
    throw new Error('the chain of settler runs did not end')
  }

  async function readyCount(t: T) {
    return run(
      t,
      async (ctx) =>
        (await ctx.db.query('tabVouchers').collect()).filter(
          (v) => v.settleQueue === 'ready'
        ).length
    )
  }

  it('the action stops a chain after 20 drains: 21 runs, 672 vouchers, then nothing', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    wireAction(fake)
    // More than 21 batches are due at once.
    const PAIRS = 21 * MAX_SETTLE_BATCH + 28
    await seedPairs(t, PAIRS, { ageMs: DUE })
    const first = await settleDueNow(t)
    expect(first).toMatchObject({
      status: 'confirmed',
      submitted: MAX_SETTLE_BATCH,
      settled: MAX_SETTLE_BATCH,
    })
    expect((first as { remainingDue: number }).remainingDue).toBeGreaterThan(0)
    await untilChainEnds(t)

    const jobs = await scheduledRuns(t)
    // Each run handed the next its own count plus one: 1 to 20, no more.
    expect(jobs.map((j) => j.args[0])).toEqual(
      Array.from({ length: MAX_DRAIN_RUNS }, (_, i) => ({
        requested: true,
        followUp: i + 1,
      }))
    )
    expect(new Set(jobs.map((j) => j.state.kind))).toEqual(new Set(['success']))
    expect(fake.calls.send).toBe(MAX_DRAIN_RUNS + 1)
    expect(await readyCount(t)).toBe(
      PAIRS - (MAX_DRAIN_RUNS + 1) * MAX_SETTLE_BATCH
    )
    // Nothing is waiting: the chain is over until the next fallback run.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await scheduledRuns(t)).toHaveLength(MAX_DRAIN_RUNS)

    // The next fallback run starts a new chain and settles the rest.
    const next = await settleDueNow(t)
    expect(next).toMatchObject({
      status: 'confirmed',
      submitted: 28,
      remainingDue: 0,
    })
    await untilChainEnds(t)
    expect(await scheduledRuns(t)).toHaveLength(MAX_DRAIN_RUNS)
    expect(await readyCount(t)).toBe(0)
  }, 180_000)

  it('the action asks again after a busy run with its count plus one, five times at most', async () => {
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '1000')
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    wireAction(fake)
    await seedPairs(t, 2, { ageMs: DUE })
    // Another run holds the settler lease and never ends.
    await t.mutation(internal.tabSettlement.acquireSettlerLease, {
      holder: 'a run that stopped',
    })
    expect(await settleDueNow(t, { requested: true })).toMatchObject({
      status: 'busy',
    })
    // Six seconds: every follow-up has run, and the lease (8 minutes) holds.
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(1_000)
    await untilChainEnds(t)
    const jobs = await scheduledRuns(t)
    expect(jobs.map((j) => j.args[0])).toEqual(
      Array.from({ length: MAX_SETTLE_FOLLOW_UPS }, (_, i) => ({
        requested: true,
        followUp: i + 1,
      }))
    )
    expect(fake.calls.send).toBe(0)
  }, 60_000)

  it('a run that confirms and pays nothing starts no chain, and parks what it cannot pay', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    wireAction(fake)
    // 33 pairs the contract skips for a reason nothing handles, oldest
    // first, and 7 pairs that can settle behind them.
    const stuck = []
    for (let i = 0; i < 33; i++) {
      stuck.push(await seedPair(t, { ageMs: DUE + 60_000 }))
    }
    for (const p of stuck) fake.notAccepted.add(p.writer)
    const good = []
    for (let i = 0; i < 7; i++) good.push(await seedPair(t, { ageMs: DUE }))

    const first = await settleDueNow(t)
    expect(first).toMatchObject({
      status: 'confirmed',
      submitted: MAX_SETTLE_BATCH,
      settled: 0,
      remainingDue: 8,
    })
    await untilChainEnds(t)
    // One transaction, and no run scheduled after it.
    expect(await scheduledRuns(t)).toEqual([])
    expect(fake.calls.send).toBe(1)
    // The 32 it carried are parked: out of the queue, their money untouched.
    for (const p of stuck.slice(0, MAX_SETTLE_BATCH)) {
      expect(await voucher(t, p.voucherId)).toMatchObject({
        settleQueue: 'blocked',
        lastSkipReason: 'NOT_ACCEPTED',
        state: 'ACTIVE',
        paidOnChain: '0',
        unsettled: true,
      })
      expect(await receipts(t, p)).toEqual(['ACCEPTED'])
    }
    expect((await voucher(t, stuck[32]!.voucherId)).settleQueue).toBe('ready')

    // The next fallback run reaches the pairs that can settle.
    const second = await settleDueNow(t)
    expect(second).toMatchObject({
      status: 'confirmed',
      submitted: 8,
      settled: 7,
    })
    await untilChainEnds(t)
    for (const p of good) {
      expect(await voucher(t, p.voucherId)).toMatchObject({
        paidOnChain: p.cumulative.toString(),
        settleQueue: 'done',
      })
    }
    expect((await voucher(t, stuck[32]!.voucherId)).settleQueue).toBe('blocked')
    // Nothing is sent again for the parked pairs.
    expect(await settleDueNow(t)).toMatchObject({ status: 'nothing_due' })
    expect(fake.calls.send).toBe(2)
    expect(await scheduledRuns(t)).toEqual([])
  }, 60_000)

  // ---- After a payment, the index is asked to read ----

  /** The runs of the index that the settler asked for. */
  const indexAsks = (t: T) =>
    run(t, async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.name === 'chain/indexer:pollEvents'
      )
    )

  /** Lets the read that was asked for start and end; it needs no minute. */
  async function readAsked(t: T) {
    await vi.advanceTimersByTimeAsync(10)
    await t.finishInProgressScheduledFunctions()
    expect((await indexAsks(t)).map((f) => f.state.kind)).toEqual(['success'])
  }

  /** The fake Tab's own events, as the index reads them from RPC. */
  function wireIndex(fake: FakeTab) {
    vi.stubEnv('CORE_CONTRACT_ID', CORE)
    vi.stubEnv('INDEXER_START_LEDGER', String(LEDGER - 1_000))
    const window = () => ({
      latestLedger: fake.ledger,
      latestLedgerCloseTime: fake.closeTime,
      oldestLedger: LEDGER - 50_000,
      oldestLedgerCloseTime: 0,
    })
    vi.mocked(createBackendRpcClient).mockImplementation(
      () =>
        ({
          getHealth: async () => ({ status: 'healthy', ...window() }),
          simulateTransaction: async () => ({
            retvalXdr: u32(250).toXdr('base64'),
          }),
          getEvents: async (params: { pagination?: { cursor?: string } }) => ({
            events: fake
              .rpcEvents()
              .filter((e) => e.id > (params.pagination?.cursor ?? '')),
            cursor: rpcEventId(fake.ledger, 0xfffff, 0xfff, 4294967295),
            ...window(),
          }),
        }) as never
    )
  }

  /**
   * A pair whose tip is joined to its receipt as an acceptance joins them: the
   * writer's screen says a tip arrived only where the whole record agrees.
   */
  async function seedAccepted(t: T): Promise<Pair> {
    const pair = await seedPair(t, { ageMs: DUE })
    await run(t, async (ctx) => {
      for (const r of await ctx.db.query('tabReceipts').collect()) {
        await ctx.db.patch(r.tipRowId as Id<'tips'>, {
          tabReceiptId: r._id,
          tabPrepare: {
            tabAccountId: r.tabAccountId,
            keyId: r.keyId,
            seq: r.seq,
            cumulativeBefore: (
              BigInt(r.cumulativeAfter) - BigInt(r.amount)
            ).toString(),
            contentHash: r.contentHash,
          },
          chainArticleKey: r.articleKey,
          chainEpoch: r.chainEpoch,
          stellarNetwork: r.network,
          expectedTipperAddress: pair.reader,
          expectedAuthorAddress: r.writerAddress,
          tokenContractId: TOKEN,
        })
      }
    })
    return pair
  }

  /** What the writer reads: the state of each tip, and the two figures. */
  async function asWriter(t: T, pair: Pair) {
    const userId = await run(t, (ctx) => userIn(ctx, pair.writer, Date.now()))
    const writer = testReader(t, userId)
    const { page } = await writer.query(api.activity.mine, {
      role: 'writer',
      paginationOpts: { numItems: 20, cursor: null },
    })
    const money = (await writer.query(api.earnings.mine, {}))!
    return {
      tips: page.map((entry) => activityItemOf(entry, Date.now()).status),
      onItsWay: money.oldestPendingAt !== null,
      available: money.availableCents > 0,
    }
  }

  it('asks the index to read once after a run that paid, however many pairs', async () => {
    for (const pairs of [1, 3]) {
      const t = convexTest(schema, modules)
      wireAction(new FakeTab())
      await seedPairs(t, pairs, { ageMs: DUE })
      expect(await settleDueNow(t)).toMatchObject({
        status: 'confirmed',
        settled: pairs,
      })
      const asks = await indexAsks(t)
      expect(asks.map((f) => f.args)).toEqual([[{}]])
      expect(asks[0]!.scheduledTime).toBeLessThanOrEqual(Date.now())
      // The next run has nothing to pay, and nothing to say.
      expect(await settleDueNow(t)).toMatchObject({ status: 'nothing_due' })
      expect(await indexAsks(t)).toHaveLength(1)
    }
  })

  it('does not ask before the payment is proven, and asks in the run that proves it', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    wireAction(fake)
    await seedPair(t, { ageMs: DUE })
    fake.pendingLookups = 1_000
    expect(await settleDueNow(t)).toMatchObject({
      status: 'pending',
      submitted: 1,
      settled: 0,
    })
    expect(fake.calls.send).toBe(1)
    expect(await indexAsks(t)).toEqual([])

    // The next run proves that payment, makes another, and asks once.
    fake.pendingLookups = 0
    await seedPair(t, { ageMs: DUE })
    expect(await settleDueNow(t)).toMatchObject({
      status: 'confirmed',
      resumed: 1,
      settled: 2,
    })
    expect(fake.calls.send).toBe(2)
    expect(await indexAsks(t)).toHaveLength(1)
  })

  it('asks for a proven payment also when the run leaves one of its own open', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    wireAction(fake)
    await seedPair(t, { ageMs: DUE })
    fake.pendingLookups = 1_000
    await settleDueNow(t)
    fake.pendingLookups = 0
    await seedPair(t, { ageMs: DUE })
    const submitter = fake.submitter()
    let lookups = 0
    vi.mocked(localKeySubmitter).mockImplementation(() => ({
      ...submitter,
      lookup: async (prepared) =>
        lookups++ === 0 ? submitter.lookup(prepared) : { status: 'pending' },
    }))
    expect(await settleDueNow(t)).toMatchObject({
      status: 'pending',
      settled: 1,
    })
    expect(await indexAsks(t)).toHaveLength(1)
  })

  it('does not ask after a run that failed, or that paid nobody', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    wireAction(fake)
    expect(await settleDueNow(t)).toMatchObject({ status: 'nothing_due' })
    const pair = await seedPair(t, { ageMs: DUE })
    fake.simulateSystemic = 'HostError: Error(Contract, #1)'
    expect(await settleDueNow(t)).toMatchObject({ status: 'failed' })
    fake.simulateSystemic = null
    // Included, with its one voucher skipped.
    fake.notAccepted.add(pair.writer)
    expect(await settleDueNow(t)).toMatchObject({
      status: 'confirmed',
      settled: 0,
    })
    expect(await indexAsks(t)).toEqual([])
  })

  it('asks in each run of a chain, and the chain goes on', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    wireAction(fake)
    await seedPairs(t, MAX_SETTLE_BATCH + 8, { ageMs: DUE })
    expect(await settleDueNow(t)).toMatchObject({
      settled: MAX_SETTLE_BATCH,
      remainingDue: 8,
    })
    await untilChainEnds(t)
    expect(await scheduledRuns(t)).toHaveLength(1)
    expect(fake.calls.send).toBe(2)
    expect(await readyCount(t)).toBe(0)
    expect(await indexAsks(t)).toHaveLength(2)
  }, 30_000)

  it('still asks the index and drains the next batch if the status write fails', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    wireAction(fake)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await seedPairs(t, MAX_SETTLE_BATCH + 1, { ageMs: DUE })
    const { _handler } = settleDue as unknown as {
      _handler: (ctx: unknown, args: object) => Promise<object>
    }
    let failed = 0
    const result = t
      .action(async (ctx) => {
        const runMutation = async (
          ref: Parameters<ActionCtx['runMutation']>[0],
          args: Record<string, unknown>
        ) => {
          if (
            getFunctionName(ref) ===
            getFunctionName(internal.tabSettlement.recordSettlerRun)
          ) {
            failed++
            throw new Error('private status failure details')
          }
          return ctx.runMutation(ref, args)
        }
        return _handler({ ...ctx, runMutation }, {})
      })
      .catch(() => null)
    for (let i = 0; i < 60; i++) await vi.advanceTimersByTimeAsync(1_000)
    expect(failed).toBe(1)
    expect(await result).toMatchObject({
      status: 'confirmed',
      settled: MAX_SETTLE_BATCH,
      remainingDue: 1,
    })
    await untilChainEnds(t)
    expect(await indexAsks(t)).toHaveLength(2)
    expect(await scheduledRuns(t)).toHaveLength(1)
    expect(await readyCount(t)).toBe(0)
    expect(fake.calls.send).toBe(2)
    const output = errors.mock.calls.flat().map(String).join('\n')
    expect(output).toContain('TAB_SETTLER_STATUS_NOT_RECORDED')
    expect(output).not.toContain('private status failure details')
  }, 30_000)

  it('asks only once the run has let go of its lease, and does not need the answer', async () => {
    const t = convexTest(schema, modules)
    wireAction(new FakeTab())
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {})
    await seedPairs(t, MAX_SETTLE_BATCH + 8, { ageMs: DUE })
    const free: boolean[] = []
    const { _handler } = settleDue as unknown as {
      _handler: (ctx: unknown, args: object) => Promise<object>
    }
    const run = t.action((ctx) => {
      const runAfter = async () => {
        const lease = { holder: 'another run' }
        const { acquireSettlerLease, releaseSettlerLease } =
          internal.tabSettlement
        free.push(await ctx.runMutation(acquireSettlerLease, lease))
        await ctx.runMutation(releaseSettlerLease, lease)
        throw new Error('no room for another job')
      }
      return _handler({ ...ctx, scheduler: { ...ctx.scheduler, runAfter } }, {})
    })
    for (let i = 0; i < 60; i++) await vi.advanceTimersByTimeAsync(1_000)
    expect(await run).toMatchObject({
      status: 'confirmed',
      settled: MAX_SETTLE_BATCH,
      remainingDue: 8,
    })
    expect(free).toEqual([true])
    expect(logs.mock.calls.flat().map(String).join('\n')).toContain(
      'TAB_SETTLER_INDEX_NOT_ASKED'
    )
    // The run behind it was still asked for.
    expect((await scheduledRuns(t)).map((f) => f.args[0])).toEqual([
      { requested: true, followUp: 1 },
    ])
  }, 30_000)

  it('the writer’s tip says it arrived once that read has ended', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    wireAction(fake)
    wireIndex(fake)
    const pair = await seedAccepted(t)
    expect(await asWriter(t, pair)).toEqual({
      tips: ['sent'],
      onItsWay: true,
      available: false,
    })
    const ended = await settleDueNow(t)
    expect(ended).toMatchObject({ status: 'confirmed', settled: 1 })
    // The settler's own record is not the proof the screen waits for.
    expect((await asWriter(t, pair)).tips).toEqual(['sent'])
    await readAsked(t)
    expect(await asWriter(t, pair)).toEqual({
      tips: ['on-chain'],
      onItsWay: false,
      available: true,
    })
  })

  it('changes nothing where the index read the payment before the settler proved it', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    wireAction(fake)
    wireIndex(fake)
    const pair = await seedAccepted(t)
    fake.pendingLookups = 1_000
    expect(await settleDueNow(t)).toMatchObject({ status: 'pending' })
    await t.action(internal.chain.indexer.pollEvents, {})
    const read = await asWriter(t, pair)
    expect(read).toEqual({
      tips: ['on-chain'],
      onItsWay: false,
      available: true,
    })
    const money = async () => {
      const { earnedNet, paidOnChain, pendingNet } = await voucher(
        t,
        pair.voucherId
      )
      return { earnedNet, paidOnChain, pendingNet }
    }
    const before = await money()

    fake.pendingLookups = 0
    await settleDueNow(t)
    await readAsked(t)
    expect(await asWriter(t, pair)).toEqual(read)
    expect(await money()).toEqual(before)
    expect(fake.calls.send).toBe(1)
  })

  it('parks a pair that a confirmed transaction did not answer for', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const quiet = await seedPair(t, { ageMs: DUE })
    const paid = await seedPair(t, { ageMs: DUE })
    fake.silent.add(quiet.writer)
    const r = await runSettlementCycle(
      depsFor(t, fake, { due: runDueRule(false, {}) })
    )
    expect(r).toMatchObject({ status: 'confirmed', submitted: 2, settled: 1 })
    expect(await voucher(t, quiet.voucherId)).toMatchObject({
      settleQueue: 'blocked',
      lastSkipReason: 'UNKNOWN',
      state: 'ACTIVE',
      paidOnChain: '0',
    })
    expect(await voucher(t, paid.voucherId)).toMatchObject({
      settleQueue: 'done',
      paidOnChain: paid.cumulative.toString(),
    })
    const again = await runSettlementCycle(
      depsFor(t, fake, { due: runDueRule(false, {}) })
    )
    expect(again.status).toBe('nothing_due')
    expect(fake.calls.send).toBe(1)
  })

  it('while held, logs the lag about once an hour, not in every fallback run', async () => {
    expect(FALLBACK_STEP_MS).toBe(SETTLE_CRON_MINUTES * 60_000)
    // Not held: every run that sees the lag says so.
    expect(logsLag(6 * 60_000, false)).toBe(true)
    expect(logsLag(7 * 60_000, false)).toBe(true)
    // Held: the run in which the lag passes 5 minutes, 1 hour, 2 hours...
    const minutes = (n: number) => n * 60_000 + 1
    const logged = []
    for (let m = 1; m <= 6 * 60; m++)
      if (logsLag(minutes(m), true)) logged.push(m)
    expect(logged).toEqual([5, 60, 120, 180, 240, 300, 360])

    // The same through the run: three hours held, one fallback run a minute.
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    await seedPair(t, { ageMs: 1 })
    const deps = depsFor(t, fake, {
      due: runDueRule(false, { TAB_SETTLE_AFTER_ACCEPT_MS: 'off' }),
    })
    for (let m = 1; m <= 180; m++) {
      vi.advanceTimersByTime(FALLBACK_STEP_MS)
      await runSettlementCycle(deps)
    }
    const lag = deps.logs.filter((l) => l.code === 'TAB_SETTLER_LAG')
    expect(lag.map((l) => l.thresholdMs)).toEqual([
      5 * 60_000,
      60 * 60_000,
      60 * 60_000,
      60 * 60_000,
    ])
    expect(fake.calls.send).toBe(0)
  }, 60_000)

  // ---- Parked pairs: a slow, bounded way back ----

  /** One fallback run, built from nothing each time: no state but the rows. */
  const fallbackRun = (t: T, fake: FakeTab) =>
    runSettlementCycle(
      depsFor(t, fake, { due: runDueRule(false, {}), returnParked: true })
    )
  const MINUTE = 60_000

  it('pays a parked pair that would now settle an hour later, with no deposit', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pair = await seedPair(t, { ageMs: DUE })
    fake.notAccepted.add(pair.writer)
    expect(await fallbackRun(t, fake)).toMatchObject({
      status: 'confirmed',
      settled: 0,
    })
    const row = await voucher(t, pair.voucherId)
    expect(row).toMatchObject({
      settleQueue: 'blocked',
      parked: { returns: 0, reason: 'NOT_ACCEPTED' },
    })
    // Parked when its settlement ended, a moment after the run began.
    const since = row.parked!.since
    expect(since - Date.now()).toBeGreaterThanOrEqual(0)
    expect(since - Date.now()).toBeLessThan(MINUTE)
    expect(row.parked!.retryAt).toBe(since + PARK_RETRY_MS)
    // The cause passes. Until a full hour has gone, every fallback run
    // leaves it parked.
    fake.notAccepted.clear()
    for (let m = 1; m <= 60; m++) {
      vi.advanceTimersByTime(MINUTE)
      expect((await fallbackRun(t, fake)).status).toBe('nothing_due')
    }
    expect(fake.calls.send).toBe(1)
    // The first fallback run a full hour after it was parked takes it back,
    // and it is paid: within an hour and a minute, with no deposit.
    vi.advanceTimersByTime(MINUTE)
    expect(await fallbackRun(t, fake)).toMatchObject({
      status: 'confirmed',
      submitted: 1,
      settled: 1,
    })
    const paid = await voucher(t, pair.voucherId)
    expect(paid).toMatchObject({
      paidOnChain: pair.cumulative.toString(),
      settleQueue: 'done',
    })
    expect(paid.parked).toBeUndefined()
    expect(await receipts(t, pair)).toEqual(['SETTLED'])
  }, 60_000)

  it('a pair that keeps being skipped costs six more places an hour apart, then stays parked', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const stuck = await seedPair(t, { ageMs: DUE })
    fake.notAccepted.add(stuck.writer)
    await fallbackRun(t, fake)
    const sentAtMinute: number[] = []
    for (let m = 1; m <= 10 * 60; m++) {
      vi.advanceTimersByTime(MINUTE)
      const before = fake.calls.send
      await fallbackRun(t, fake)
      if (fake.calls.send > before) sentAtMinute.push(m)
      // The count is on the row: each run above was built from nothing.
      if (m === 190) {
        expect((await voucher(t, stuck.voucherId)).parked).toMatchObject({
          returns: 3,
        })
      }
    }
    // Each return comes with the first fallback run a full hour after the
    // pair was parked again: an hour and a minute apart, six times.
    expect(sentAtMinute).toEqual([61, 122, 183, 244, 305, 366])
    expect(MAX_PARK_RETURNS).toBe(6)
    expect(await voucher(t, stuck.voucherId)).toMatchObject({
      settleQueue: 'blocked',
      state: 'ACTIVE',
      paidOnChain: '0',
      parked: { returns: MAX_PARK_RETURNS, retryAt: null },
    })
    expect(await receipts(t, stuck)).toEqual(['ACCEPTED'])
    expect(fake.calls.send).toBe(1 + MAX_PARK_RETURNS)
  }, 180_000)

  it('a returned pair comes last in its batch and never takes a good pair’s place', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const stuck = await seedPair(t, { ageMs: 24 * 60 * MINUTE })
    fake.notAccepted.add(stuck.writer)
    await fallbackRun(t, fake)
    vi.advanceTimersByTime(PARK_RETRY_MS + MINUTE)
    // Five good pairs are due with it: they go first, though it is far older.
    const few = []
    for (let i = 0; i < 5; i++) few.push(await seedPair(t, { ageMs: DUE }))
    await fallbackRun(t, fake)
    const second = [...fake.txs.values()][1]!.vouchers.map((v) => v.writer)
    expect(second).toHaveLength(6)
    expect(second[5]).toBe(stuck.writer)
    expect(second.slice(0, 5).sort()).toEqual(few.map((p) => p.writer).sort())

    // A full batch of good pairs: the returned pair takes no place in it.
    vi.advanceTimersByTime(PARK_RETRY_MS + MINUTE)
    await seedPairs(t, MAX_SETTLE_BATCH, { ageMs: DUE })
    const full = await fallbackRun(t, fake)
    expect(full).toMatchObject({
      submitted: MAX_SETTLE_BATCH,
      settled: MAX_SETTLE_BATCH,
      remainingDue: 1,
    })
    const third = [...fake.txs.values()][2]!.vouchers.map((v) => v.writer)
    expect(third).not.toContain(stuck.writer)
    // It goes with the next run, alone.
    await fallbackRun(t, fake)
    expect([...fake.txs.values()][3]!.vouchers.map((v) => v.writer)).toEqual([
      stuck.writer,
    ])
  }, 60_000)

  it('leaves a pair parked for a short payment to the reader’s deposit', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const short = await seedPair(t, { ageMs: DUE })
    fake.balance.set(short.reader, BigInt(0))
    await fallbackRun(t, fake)
    const row = await voucher(t, short.voucherId)
    expect(row).toMatchObject({
      settleQueue: 'blocked',
      lastSkipReason: 'SHORTFALL',
    })
    expect(row.parked).toBeUndefined()
    // The balance is there again, but no deposit was indexed: nothing returns it.
    fake.balance.delete(short.reader)
    for (let h = 1; h <= 3; h++) {
      vi.advanceTimersByTime(PARK_RETRY_MS + MINUTE)
      expect((await fallbackRun(t, fake)).status).toBe('nothing_due')
    }
    expect(fake.calls.send).toBe(1)
    expect((await voucher(t, short.voucherId)).settleQueue).toBe('blocked')
  })

  it('only the fallback run puts a parked pair back, and not while settlement is held', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    wireAction(fake)
    const pair = await seedPair(t, { ageMs: DUE })
    fake.notAccepted.add(pair.writer)
    await settleDueNow(t)
    fake.notAccepted.clear()
    await vi.advanceTimersByTimeAsync(PARK_RETRY_MS + MINUTE)
    const returnsNow = async () =>
      (await voucher(t, pair.voucherId)).parked?.returns
    // A run that an acceptance asked for does not.
    await settleDueNow(t, { requested: true })
    expect(await returnsNow()).toBe(0)
    // The fallback run does not while settlement is held.
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', 'off')
    await settleDueNow(t)
    expect(await returnsNow()).toBe(0)
    expect(fake.calls.send).toBe(1)
    // The hold ends: the fallback run takes it back and it is paid.
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '')
    expect(await settleDueNow(t)).toMatchObject({
      status: 'confirmed',
      settled: 1,
    })
    expect((await voucher(t, pair.voucherId)).settleQueue).toBe('done')
  }, 60_000)

  it('shows parked pairs in the settlement health reads, apart from short ones', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const writer = newAddress()
    const early = await seedPair(t, { writer, ageMs: DUE })
    const short = await seedPair(t, { writer, ageMs: DUE })
    // One pair of this writer is parked, the other is short.
    fake.balance.set(short.reader, BigInt(0))
    fake.notAcceptedPairs.add(`${early.reader}|${writer}`)
    await fallbackRun(t, fake)
    const firstParkedAt = (await voucher(t, early.voucherId)).parked!.since
    expect((await voucher(t, short.voucherId)).lastSkipReason).toBe('SHORTFALL')

    expect(await t.query(internal.tabSettlement.parkedPairs, {})).toEqual({
      count: 1,
      oldestSince: firstParkedAt,
      exhausted: 0,
      more: false,
    })
    const writerId = await run(t, async (ctx) =>
      userIn(ctx, writer, Date.now())
    )
    const earnings = await testReader(t, writerId).query(
      api.tabActivity.getMyTabEarnings,
      {}
    )
    expect(earnings).toMatchObject({
      parkedPairs: 1,
      oldestParkedAt: firstParkedAt,
      shortfallPairs: 1,
    })
    // Each figure is the pending part of its own pairs, never the other's.
    expect(earnings!.parkedNet).toBe(
      (await voucher(t, early.voucherId)).pendingNet
    )
    expect(earnings!.shortfallNet).toBe(
      (await voucher(t, short.voucherId)).pendingNet
    )
    // The writer can still fetch the voucher of the parked pair. The short
    // one names its reader only once it has waited for more than a day.
    const own = await testReader(t, writerId).query(
      api.tabs.getLatestVouchersForWriter,
      {}
    )
    expect(own!.vouchers.map((v) => v.reader)).toEqual([early.reader])
    await run(t, (ctx) =>
      ctx.db.patch(short.voucherId, {
        oldestUnsettledAt: Date.now() - 25 * 60 * 60 * 1000,
      })
    )
    const later = await testReader(t, writerId).query(
      api.tabs.getLatestVouchersForWriter,
      {}
    )
    expect(later!.vouchers.map((v) => v.reader).sort()).toEqual(
      [early.reader, short.reader].sort()
    )
  })

  describe('the fee for a day of 10,000 tips', () => {
    // Fees of one settlement in stroops at 1, 8 and 32 vouchers, measured on
    // testnet for pairs that settled before. A pair's first settlement
    // writes new contract entries and costs more; that is not in this figure.
    const MEASURED: Array<[number, number]> = [
      [1, 14_082],
      [8, 59_733],
      [32, 188_626],
    ]
    const feeOf = (n: number): number => {
      for (let i = 1; i < MEASURED.length; i++) {
        const [n0, f0] = MEASURED[i - 1]!
        const [n1, f1] = MEASURED[i]!
        if (n <= n1) return f0 + ((n - n0) * (f1 - f0)) / (n1 - n0)
      }
      throw new Error('over the batch limit')
    }
    const DAY = 24 * 60 * 60 * 1000
    const TIPS = 10_000
    const WINDOW = settleAfterAcceptMs({})!

    /**
     * A day of tips at the given times, every one on a different pair, so no
     * two share a voucher: the most vouchers these times can give. The first
     * tip of a window schedules the run, sooner after a quiet minute; the run
     * and its drains settle what waits, in batches of at most 32.
     */
    function dayOf(arrivals: number[]) {
      let stroops = 0
      let transactions = 0
      let waiting = 0
      let runAt: number | null = null
      let lastRunAt = -Infinity
      const settle = () => {
        while (waiting > 0) {
          const batch = Math.min(waiting, MAX_SETTLE_BATCH)
          stroops += feeOf(batch)
          transactions++
          waiting -= batch
        }
        lastRunAt = runAt ?? lastRunAt
        runAt = null
      }
      for (const at of [...arrivals].sort((a, b) => a - b)) {
        if (runAt !== null && at >= runAt) settle()
        runAt ??=
          at + (at - lastRunAt >= QUIET_MS ? QUIET_SETTLE_AFTER_MS : WINDOW)
        waiting++
      }
      settle()
      return { transactions, xlm: stroops / 10_000_000 }
    }

    it('is about 9.3 XLM when the tips come at random times', () => {
      // A fixed generator, so the figure does not move between runs.
      let seed = 0x2f6e2b1
      const random = () => {
        seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff
        return (seed + 1) / 0x80000001
      }
      const day = dayOf(Array.from({ length: TIPS }, () => random() * DAY))
      expect(day.transactions).toBe(3_664)
      expect(day.xlm).toBeGreaterThan(9.2)
      expect(day.xlm).toBeLessThan(9.4)
    })

    it('is at most about 10.9 XLM whatever the timing', () => {
      // The costliest day: as many windows as a day holds, each opened by
      // one tip just after the last window closed, and the tips left over
      // joining a window one each. A tip that joins a window adds less than
      // 6,522 stroops, and less still from the ninth; a 33rd costs a new
      // settlement, but only after 24 tips that each added about 5,370. So
      // no window is worth filling: the day costs most when every
      // settlement is as small as it can be.
      const windows = Math.floor(DAY / (WINDOW + 1))
      const opens = Array.from({ length: windows }, (_, i) => i * (WINDOW + 1))
      const joins = opens
        .slice(0, TIPS - windows)
        .map((at) => at + WINDOW - 1_000)
      const worst = dayOf([...opens, ...joins])
      expect(opens.length + joins.length).toBe(TIPS)
      expect(worst.transactions).toBe(windows)
      expect(worst.xlm).toBeGreaterThan(10.8)
      expect(worst.xlm).toBeLessThan(10.9)
      // Other shapes of the same day cost less: evenly spaced tips, and
      // the same tips packed 33 to a window (a full batch and one more).
      const even = dayOf(
        Array.from({ length: TIPS }, (_, i) => (i * DAY) / TIPS)
      )
      expect(even.xlm).toBeGreaterThan(10.2)
      expect(even.xlm).toBeLessThan(worst.xlm)
      const packed = dayOf(
        Array.from(
          { length: TIPS },
          (_, i) => Math.floor(i / 33) * (WINDOW + 1) + (i % 33)
        )
      )
      expect(packed.xlm).toBeLessThan(even.xlm)
    })
  })
})

describe('the price of a settlement', () => {
  const LIMIT = SETTLE_FEE_PER_PAIR
  /** The fake envelope's own part, beside its vouchers. */
  const BASE = BigInt(20_000)
  const ONE = BigInt(1)

  const paidOf = async (t: T, pair: Pair) =>
    (await voucher(t, pair.voucherId)).paidOnChain
  const sentWriters = (fake: FakeTab) =>
    [...fake.txs.values()].map((tx) => tx.vouchers.map((v) => v.writer))
  const codes = (deps: { logs: Array<Record<string, unknown>> }) =>
    deps.logs.map((l) => l.code)
  /** The submitter that signs, on a network that asks `resourceFee`. */
  const signerAsked = (resourceFee: bigint) => {
    const simulation = {
      id: 'fixture',
      latestLedger: LEDGER,
      _parsed: true,
      events: [],
      transactionData: new SorobanDataBuilder().setResourceFee(resourceFee),
      minResourceFee: resourceFee.toString(),
      result: { auth: [], retval: xdr.ScVal.scvVoid() },
    } as unknown as rpc.Api.SimulateTransactionSuccessResponse
    return localKeySubmitter({
      keypair: SETTLER,
      passphrase: PASSPHRASE,
      tabContractId: TAB,
      server: {
        getAccount: async (id: string) => new Account(id, '1'),
        simulateTransaction: async () => simulation,
        prepareTransaction: async (tx: Transaction) =>
          rpc.assembleTransaction(tx, simulation).build(),
      } as unknown as rpc.Server,
      rpcClient: {} as never,
    })
  }
  /** The fake Tab at its own prices, asked through that submitter: the fake
   * itself names any fee, also one that no transaction can carry. */
  const askedByTheSigner = (fake: FakeTab): SettlementSubmitter => ({
    ...fake.submitter(),
    simulate: (vouchers) =>
      signerAsked(fake.fee(vouchers) - BigInt(SETTLE_INCLUSION_FEE)).simulate(
        vouchers
      ),
  })

  it('holds a pair over the limit, and settles it once when the price falls', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pair = await seedPair(t, { ageMs: OLD })
    const before = await voucher(t, pair.voucherId)
    fake.costs.set(pair.writer, LIMIT - BASE + ONE)
    for (let i = 0; i < 3; i++) {
      const deps = depsFor(t, fake)
      const r = await runSettlementCycle(deps)
      // `nothing_due`, so the run still sends withdrawals and starts no chain.
      expect(r).toMatchObject({
        status: 'nothing_due',
        submitted: 0,
        rejected: 0,
        remainingDue: 0,
        held: { reason: 'fee_ceiling', count: 1 },
      })
      expect(nextRun(r, { requested: true, followUp: 0 })).toBeNull()
      expect(deps.logs).toEqual([
        {
          code: 'TAB_SETTLER_FEE_CEILING',
          reason: 'fee_ceiling',
          count: 1,
          voucherIds: [pair.voucherId],
          lowestFee: (LIMIT + ONE).toString(),
          limit: LIMIT.toString(),
        },
      ])
    }
    // The tip is as it was: accepted, in the queue, in no settlement.
    expect(fake.calls).toMatchObject({ simulate: 3, prepare: 0, send: 0 })
    expect(await settlements(t)).toEqual([])
    expect(await voucher(t, pair.voucherId)).toEqual(before)
    expect(await receipts(t, pair)).toEqual(['ACCEPTED'])

    fake.costs.set(pair.writer, LIMIT - BASE)
    const r = await runSettlementCycle(depsFor(t, fake))
    expect(r).toMatchObject({ status: 'confirmed', submitted: 1 })
    expect(r.held).toBeUndefined()
    expect(await paidOf(t, pair)).toBe(pair.cumulative.toString())
    const after = await runSettlementCycle(depsFor(t, fake))
    expect(after).toMatchObject({ status: 'nothing_due', submitted: 0 })
    expect(fake.calls.send).toBe(1)
  })

  it('settles the other pairs of a batch, and holds only the dear ones', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pairs: Pair[] = []
    for (let i = 0; i < 8; i++) pairs.push(await seedPair(t, { ageMs: OLD }))
    const dear = [pairs[2]!, pairs[7]!]
    for (const p of dear) fake.costs.set(p.writer, LIMIT * BigInt(20))
    const deps = depsFor(t, fake)
    const r = await runSettlementCycle(deps)
    expect(r).toMatchObject({
      status: 'confirmed',
      submitted: 6,
      settled: 6,
      rejected: 0,
      remainingDue: 0,
      held: { reason: 'fee_ceiling', count: 2 },
    })
    // Held pairs are not work left over: they start no chain of runs.
    expect(nextRun(r, { requested: true, followUp: 0 })).toBeNull()
    expect(codes(deps)).toEqual(['TAB_SETTLER_FEE_CEILING'])
    for (const p of pairs) {
      const held = dear.includes(p)
      expect(await voucher(t, p.voucherId)).toMatchObject({
        paidOnChain: held ? '0' : p.cumulative.toString(),
        settleQueue: held ? 'ready' : 'done',
      })
    }
  })

  it('takes a batch apart that no transaction could pay for, and settles its cheap pair', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const dear: Pair[] = []
    for (let i = 0; i < 5; i++) dear.push(await seedPair(t, { ageMs: OLD }))
    const cheap = await seedPair(t, { ageMs: OLD })
    // 106.8 XLM each: five of them are over 429.5 XLM, three are not.
    for (const p of dear) fake.costs.set(p.writer, BigInt(1_068_000_000))
    const deps = depsFor(t, fake, { submitter: askedByTheSigner(fake) })
    expect(await runSettlementCycle(deps)).toMatchObject({
      status: 'confirmed',
      submitted: 1,
      rejected: 0,
      held: { reason: 'fee_ceiling', count: 5 },
    })
    expect(codes(deps)).toEqual(['TAB_SETTLER_FEE_CEILING'])
    expect(await paidOf(t, cheap)).toBe(cheap.cumulative.toString())
    for (const p of dear)
      expect(await voucher(t, p.voucherId)).toMatchObject({
        state: 'ACTIVE',
        settleQueue: 'ready',
        paidOnChain: '0',
      })
  })

  it('takes such a batch apart for the pairs that cannot wait, and pays them first', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const closing = await seedPair(t, { accountStatus: 'CLOSING' })
    const ending = await seedPair(t, { windowLedgers: DAY_LEDGERS })
    const waiting: Pair[] = []
    for (let i = 0; i < 3; i++) waiting.push(await seedPair(t, { ageMs: OLD }))
    const cheap = await seedPair(t, { ageMs: OLD })
    // Within the last limit each, and together over 429.5 XLM.
    for (const p of [closing, ending, ...waiting])
      fake.costs.set(p.writer, BigInt(900_000_000))
    for (let i = 0; i < 3; i++)
      expect(
        await runSettlementCycle(
          depsFor(t, fake, { submitter: askedByTheSigner(fake) })
        )
      ).toMatchObject({ status: 'confirmed', submitted: 1 })
    expect(sentWriters(fake)).toEqual([
      [closing.writer],
      [ending.writer],
      [cheap.writer],
    ])
  })

  it('holds one pair that no transaction could pay for, with its true fee', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pair = await seedPair(t, { accountStatus: 'CLOSING' })
    fake.costs.set(pair.writer, BigInt(4_605_604_483) - BASE)
    const deps = depsFor(t, fake, { submitter: askedByTheSigner(fake) })
    expect(await runSettlementCycle(deps)).toMatchObject({
      status: 'nothing_due',
      held: { reason: 'fee_ceiling', count: 1 },
    })
    expect(deps.logs.map((l) => [l.code, l.lowestFee])).toEqual([
      ['TAB_SETTLER_FEE_CEILING', '4605604483'],
      ['TAB_SETTLER_TIP_AT_RISK', '4605604483'],
    ])
    expect(fake.calls).toMatchObject({ prepare: 0, send: 0 })
  })

  it('counts the limit for each pair, so a full batch at the limit goes as one', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const writer = newAddress()
    fake.costs.set(writer, LIMIT - BASE)
    await seedPairs(t, MAX_SETTLE_BATCH, { writer, ageMs: OLD })
    const r = await runSettlementCycle(depsFor(t, fake))
    expect(r).toMatchObject({
      status: 'confirmed',
      submitted: MAX_SETTLE_BATCH,
    })
    expect(fake.calls).toMatchObject({ simulate: 1, send: 1 })
  })

  it('a whole batch of dear pairs does not keep the pairs behind it waiting', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const writer = newAddress()
    fake.costs.set(writer, LIMIT * BigInt(20))
    await seedPairs(t, MAX_SETTLE_BATCH, { writer, ageMs: 2 * OLD })
    const behind = await seedPair(t, { ageMs: OLD })
    const r = await runSettlementCycle(depsFor(t, fake))
    expect(r).toMatchObject({
      status: 'confirmed',
      submitted: 1,
      held: { count: MAX_SETTLE_BATCH },
    })
    expect(await paidOf(t, behind)).toBe(behind.cumulative.toString())
  })

  it('stays inside its simulations however many pairs are dear', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const writer = newAddress()
    fake.costs.set(writer, LIMIT * BigInt(20))
    await seedPairs(t, 3 * MAX_SETTLE_BATCH, { writer, ageMs: OLD })
    const r = await runSettlementCycle(depsFor(t, fake))
    // 63 take the first batch apart, and 16 the first eight of the second.
    expect(fake.calls).toMatchObject({ simulate: 79, prepare: 0 })
    expect(r).toMatchObject({
      status: 'nothing_due',
      remainingDue: 56,
      held: { count: 40 },
    })
    expect(nextRun(r, { requested: true, followUp: 0 })).toBeNull()
  })

  it('reaches every cheap pair behind the dear ones, a few in each run', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const writer = newAddress()
    const dearer = newAddress()
    fake.costs.set(writer, LIMIT * BigInt(20))
    // Enough to hold a whole batch of cheap ones with it.
    fake.costs.set(dearer, LIMIT * BigInt(40))
    await seedPairs(t, MAX_SETTLE_BATCH, { writer, ageMs: 3 * OLD })
    await seedPairs(t, 1, { writer: dearer, ageMs: 2 * OLD })
    await seedPairs(t, MAX_SETTLE_BATCH - 1, { ageMs: OLD })
    const submitted: number[] = []
    for (let followUp = 0; ; followUp++) {
      const r = await runSettlementCycle(depsFor(t, fake))
      submitted.push(r.submitted)
      if (nextRun(r, { requested: false, followUp }) !== 'drain') break
    }
    expect(submitted.reduce((a, b) => a + b, 0)).toBe(MAX_SETTLE_BATCH - 1)
    const sent = sentWriters(fake).flat()
    expect(sent).not.toContain(writer)
    expect(sent).not.toContain(dearer)
  })

  it.each([
    ['a closing balance', { accountStatus: 'CLOSING' }],
    ['a key near the end of its window', { windowLedgers: EXPIRING_LEDGERS }],
  ] as const)(
    'settles %s up to the last limit, alone and first',
    async (_name, waitsNot) => {
      const t = convexTest(schema, modules)
      const fake = new FakeTab()
      const other = await seedPair(t, { ageMs: 2 * OLD })
      const dear = await seedPair(t, { ageMs: 2 * OLD })
      const pair = await seedPair(t, waitsNot)
      const second = await seedPair(t, waitsNot)
      fake.costs.set(dear.writer, SETTLE_FEE_LAST - BASE)
      for (const p of [pair, second]) {
        fake.costs.set(p.writer, SETTLE_FEE_LAST - BASE)
      }
      const first = await runSettlementCycle(depsFor(t, fake))
      expect(first).toMatchObject({
        status: 'confirmed',
        submitted: 1,
        // The second such pair and the cheap one: the next run starts at once.
        remainingDue: 2,
        held: { count: 1 },
      })
      expect(nextRun(first, { requested: false, followUp: 0 })).toBe('drain')
      const next = await runSettlementCycle(depsFor(t, fake))
      expect(next).toMatchObject({ submitted: 1, remainingDue: 1 })
      const third = await runSettlementCycle(depsFor(t, fake))
      expect(third).toMatchObject({ submitted: 1, remainingDue: 0 })
      const sent = sentWriters(fake)
      expect(sent.slice(0, 2).flat().sort()).toEqual(
        [pair.writer, second.writer].sort()
      )
      expect(sent.slice(2)).toEqual([[other.writer]])
      // The pair that can wait does, at the same price.
      expect(await paidOf(t, dear)).toBe('0')
    }
  )

  it('says so when a tip that cannot wait is over the last limit, and loses nothing yet', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const closing = await seedPair(t, { accountStatus: 'CLOSING' })
    const ending = await seedPair(t, { windowLedgers: DAY_LEDGERS })
    const other = await seedPair(t, { ageMs: OLD })
    await run(t, (ctx) =>
      ctx.db.patch(closing.accountId, { withdrawUnlockLedger: LEDGER + 100 })
    )
    fake.costs.set(closing.writer, SETTLE_FEE_LAST - BASE + ONE)
    fake.costs.set(ending.writer, SETTLE_FEE_LAST * BigInt(2))
    // As dear, but it can wait: it is no part of the line below.
    const waiting = await seedPair(t, { ageMs: OLD })
    fake.costs.set(waiting.writer, SETTLE_FEE_LAST)
    const deps = depsFor(t, fake)
    const r = await runSettlementCycle(deps)
    // The others go on.
    expect(r).toMatchObject({
      status: 'confirmed',
      submitted: 1,
      held: { count: 3 },
    })
    expect(await paidOf(t, other)).toBe(other.cumulative.toString())
    const line = deps.logs.find((l) => l.code === 'TAB_SETTLER_TIP_AT_RISK')
    expect(line).toEqual({
      code: 'TAB_SETTLER_TIP_AT_RISK',
      reason: 'fee_ceiling',
      count: 2,
      voucherIds: expect.arrayContaining([closing.voucherId, ending.voucherId]),
      lowestFee: (SETTLE_FEE_LAST + ONE).toString(),
      limit: SETTLE_FEE_LAST.toString(),
      amount: (closing.cumulative + ending.cumulative).toString(),
      // From there the reader can take the closing balance out.
      deadlineLedger: LEDGER + 100,
    })
    for (const p of [closing, ending]) {
      expect(await voucher(t, p.voucherId)).toMatchObject({
        state: 'ACTIVE',
        settleQueue: 'ready',
        paidOnChain: '0',
      })
    }
    // It is said again by every run, until the price falls.
    fake.costs.delete(closing.writer)
    const again = depsFor(t, fake)
    expect(await runSettlementCycle(again)).toMatchObject({ submitted: 1 })
    expect(again.logs).toContainEqual(
      expect.objectContaining({
        code: 'TAB_SETTLER_TIP_AT_RISK',
        voucherIds: [ending.voucherId],
        deadlineLedger: LEDGER + DAY_LEDGERS,
      })
    )
    fake.costs.clear()
    const settled = depsFor(t, fake)
    expect(await runSettlementCycle(settled)).toMatchObject({ submitted: 2 })
    expect(codes(settled)).not.toContain('TAB_SETTLER_TIP_AT_RISK')
  })

  /** The health answer an operator's hourly check reads. */
  const needsPerson = async (t: T) =>
    (await t.query(api.chain.config.getChainConfig, { health: true }))
      .needsAttention
  /** The ledger and the clock go on together; one fallback run each time. */
  async function runAfter(t: T, fake: FakeTab, minutes: number) {
    vi.advanceTimersByTime(minutes * 60_000)
    fake.ledger += minutes * 12
    fake.closeTime += minutes * 60
    const deps = depsFor(t, fake, { returnParked: true })
    await runSettlementCycle(deps)
    return codes(deps)
  }

  it('a tip at risk reaches the health answer, until it is paid', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pair = await seedPair(t, { accountStatus: 'CLOSING' })
    await run(t, (ctx) =>
      ctx.db.patch(pair.accountId, {
        withdrawUnlockLedger: LEDGER + WITHDRAW_DELAY_LEDGERS,
      })
    )
    fake.costs.set(pair.writer, SETTLE_FEE_LAST * BigInt(2))
    // The settler says so at once; the answer gives it 15 minutes.
    expect(await runAfter(t, fake, 0)).toContain('TAB_SETTLER_TIP_AT_RISK')
    expect(await needsPerson(t)).toBe(false)
    expect(await runAfter(t, fake, 15)).toContain('TAB_SETTLER_TIP_AT_RISK')
    expect(await needsPerson(t)).toBe(true)
    fake.costs.clear()
    await runAfter(t, fake, 1)
    expect(await paidOf(t, pair)).toBe(pair.cumulative.toString())
    expect(await needsPerson(t)).toBe(false)
  })

  it('a pair set aside reaches the health answer, until it is paid', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pair = await seedPair(t, { ageMs: OLD })
    fake.notAccepted.add(pair.writer)
    await runAfter(t, fake, 0)
    expect(await voucher(t, pair.voucherId)).toMatchObject({
      settleQueue: 'blocked',
    })
    expect(await needsPerson(t)).toBe(true)
    // Tried again and skipped again.
    await runAfter(t, fake, 61)
    expect(await needsPerson(t)).toBe(true)
    fake.notAccepted.clear()
    await runAfter(t, fake, 61)
    expect(await paidOf(t, pair)).toBe(pair.cumulative.toString())
    expect(await needsPerson(t)).toBe(false)
  })

  it('a pair that can wait is never called a tip at risk', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pair = await seedPair(t, {
      ageMs: OLD,
      windowLedgers: EXPIRING_LEDGERS + 1,
    })
    fake.costs.set(pair.writer, SETTLE_FEE_LAST * BigInt(2))
    const deps = depsFor(t, fake)
    await runSettlementCycle(deps)
    expect(codes(deps)).toEqual(['TAB_SETTLER_FEE_CEILING'])
  })

  it('never spends the account below its alert balance on one dear pair', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const closing = await seedPair(t, { accountStatus: 'CLOSING' })
    const other = await seedPair(t, { ageMs: OLD })
    const cost = LIMIT * BigInt(20)
    fake.costs.set(closing.writer, cost)
    fake.stroops = BALANCE_ALERT_STROOPS + cost + BASE - ONE
    const deps = depsFor(t, fake)
    // Sent, it would fail for want of balance, first in every run.
    expect(await runSettlementCycle(deps)).toMatchObject({ submitted: 1 })
    expect(await paidOf(t, other)).toBe(other.cumulative.toString())
    expect(await paidOf(t, closing)).toBe('0')
    expect(deps.logs).toContainEqual(
      expect.objectContaining({
        code: 'TAB_SETTLER_TIP_AT_RISK',
        limit: (cost + BASE - ONE).toString(),
      })
    )
    fake.stroops += ONE
    expect(await runSettlementCycle(depsFor(t, fake))).toMatchObject({
      submitted: 1,
    })
    expect(await paidOf(t, closing)).toBe(closing.cumulative.toString())
  })

  it('signs nothing when the price rises after the simulation, and tries again', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pair = await seedPair(t, { ageMs: OLD })
    fake.rise = LIMIT
    const deps = depsFor(t, fake)
    const r = await runSettlementCycle(deps)
    expect(r).toMatchObject({
      status: 'nothing_due',
      submitted: 0,
      held: { reason: 'fee_ceiling', count: 1 },
    })
    expect(codes(deps)).toEqual(['TAB_SETTLER_FEE_CEILING'])
    expect(fake.calls).toMatchObject({ prepare: 1, send: 0 })
    // The record says why, and holds neither the pair nor the account.
    expect(await settlements(t)).toEqual([
      expect.objectContaining({ status: 'FAILED', lastError: 'fee_ceiling' }),
    ])
    expect(await voucher(t, pair.voucherId)).toMatchObject({
      settleQueue: 'ready',
      state: 'ACTIVE',
    })
    fake.rise = BigInt(0)
    expect(await runSettlementCycle(depsFor(t, fake))).toMatchObject({
      status: 'confirmed',
      submitted: 1,
    })
    expect(fake.calls.send).toBe(1)
  })

  it('a price that rises past the last limit is said too', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const closing = await seedPair(t, { accountStatus: 'CLOSING' })
    fake.costs.set(closing.writer, LIMIT)
    fake.rise = SETTLE_FEE_LAST
    const deps = depsFor(t, fake)
    await runSettlementCycle(deps)
    expect(codes(deps)).toEqual([
      'TAB_SETTLER_FEE_CEILING',
      'TAB_SETTLER_TIP_AT_RISK',
    ])
    expect(fake.calls.send).toBe(0)
  })

  it('still sends withdrawals while every due pair waits', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pair = await seedPair(t, { ageMs: OLD })
    fake.costs.set(pair.writer, LIMIT * BigInt(20))
    const dispatch = vi.fn(async () => false)
    await runSettlementCycle(
      depsFor(t, fake, {
        withdrawal: { recover: async () => false, dispatch },
      })
    )
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it('rejects a bad voucher beside a dear one, and settles the rest', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const pairs: Pair[] = []
    for (let i = 0; i < 4; i++) pairs.push(await seedPair(t, { ageMs: OLD }))
    fake.poisoned.add(pairs[0]!.writer)
    fake.costs.set(pairs[1]!.writer, LIMIT * BigInt(20))
    expect(await runSettlementCycle(depsFor(t, fake))).toMatchObject({
      status: 'confirmed',
      submitted: 2,
      rejected: 1,
      held: { count: 1 },
    })
    expect((await voucher(t, pairs[0]!.voucherId)).state).toBe('REJECTED')
    expect((await voucher(t, pairs[1]!.voucherId)).state).toBe('ACTIVE')
  })

  it('the settler key signs no envelope over the limit it is given', async () => {
    const RESOURCE = BigInt(4_321_000)
    const WHOLE = RESOURCE + BigInt(SETTLE_INCLUSION_FEE)
    const signed = vi.spyOn(Keypair.prototype, 'sign')
    const submitter = signerAsked(RESOURCE)
    // What a run compares is the fee of the envelope it would sign.
    expect(await submitter.simulate([])).toEqual({ ok: true, fee: WHOLE })
    await expect(
      submitter.prepare([], T0 / 1000 + 300, WHOLE - ONE)
    ).rejects.toMatchObject({ message: 'fee_ceiling', fee: WHOLE })
    expect(signed).not.toHaveBeenCalled()
    const { envelopeXdr } = await submitter.prepare([], T0 / 1000 + 300, WHOLE)
    expect(signed).toHaveBeenCalledTimes(1)
    const sent = TransactionBuilder.fromXDR(envelopeXdr!, PASSPHRASE)
    expect(sent.fee).toBe(WHOLE.toString())
  })
})

describe('guard and configuration', () => {
  it('does nothing unless SETTLEMENT_ENABLED and TAB_CONTRACT_ID are set, and never reads the key first', async () => {
    const t = convexTest(schema, modules)
    vi.stubEnv('TAB_SETTLER_SECRET', 'not-a-secret')
    vi.stubEnv('SETTLEMENT_ENABLED', '')
    expect(await t.action(internal.tabSettler.settleDue, {})).toEqual({
      status: 'disabled',
      reason: 'SETTLEMENT_ENABLED is not true',
    })
    vi.stubEnv('SETTLEMENT_ENABLED', 'true')
    vi.stubEnv('TAB_CONTRACT_ID', '')
    expect(await t.action(internal.tabSettler.settleDue, {})).toMatchObject({
      status: 'disabled',
    })
    vi.stubEnv('TAB_CONTRACT_ID', TAB)
    await expect(t.action(internal.tabSettler.settleDue, {})).rejects.toThrow(
      /TAB_SETTLER_SECRET/
    )
  })

  it('refuses a mainnet configuration before reading the settler key', async () => {
    const t = convexTest(schema, modules)
    vi.stubEnv('TAB_SETTLER_SECRET', 'not-a-secret')
    vi.stubEnv('STELLAR_NETWORK', 'PUBLIC')
    const error = await t
      .action(internal.tabSettler.settleDue, {})
      .catch((e) => e)
    expect(String(error)).not.toMatch(/TAB_SETTLER_SECRET/)
    expect(String(error)).toMatch(/network|TESTNET|mainnet|PUBLIC/i)
    vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
    vi.stubEnv(
      'NETWORK_PASSPHRASE',
      'Public Global Stellar Network ; September 2015'
    )
    expect(() => settlerConfig()).toThrow()
  })

  it('stores the Tab acceptor keys from the config refresh', async () => {
    const t = convexTest(schema, modules)
    vi.stubEnv(
      'CORE_CONTRACT_ID',
      'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOLZM'
    )
    const keys = [shared.keys.acceptor.public_key, 'ab'.repeat(32)]
    const fetch = fakeRpcFetch((method, params) => {
      if (method !== 'simulateTransaction') throw new Error(method)
      // The invoked function name is the only symbol of this length in the envelope.
      const bytes = Buffer.from(
        (params as { transaction: string }).transaction,
        'base64'
      )
      const fn = [
        'get_role_member_count',
        'get_role_member',
        'config',
        'paused',
        'fee_bps',
        'min_tip',
        'threshold',
      ].find((name) => bytes.includes(Buffer.from(name)))
      const retval =
        fn === 'get_role_member_count'
          ? u32(1)
          : fn === 'get_role_member'
            ? new Address(SETTLER.publicKey()).toScVal()
            : fn === 'config'
              ? mapOf([
                  [
                    'acceptor_keys',
                    xdr.ScVal.scvVec(
                      keys.map((k) => xdr.ScVal.scvBytes(Buffer.from(k, 'hex')))
                    ),
                  ],
                  ['max_balance', i128(BigInt(10_000) * XLM)],
                  ['min_deposit', i128(XLM)],
                  ['token', new Address(TOKEN).toScVal()],
                  ['treasury', new Address(SETTLER.publicKey()).toScVal()],
                ])
              : fn === 'paused'
                ? xdr.ScVal.scvBool(false)
                : fn === 'fee_bps'
                  ? u32(250)
                  : i128(BigInt(1_000_000))
      return {
        latestLedger: LEDGER,
        results: [{ xdr: retval.toXdr('base64') }],
      }
    })
    vi.stubGlobal('fetch', fetch)
    vi.stubEnv('TAB_ACCEPTOR_SECRET', shared.keys.acceptor.seed)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.action(internal.chain.config.refreshChainConfig, {})
    const config = await run(t, async (ctx) =>
      ctx.db.query('chainConfig').first()
    )
    expect(config!.lastError ?? null).toBe(null)
    expect(config!.tabAcceptorKeys).toEqual(keys)
    expect(config!.tabSettlers).toEqual([SETTLER.publicKey()])
    expect(errors.mock.calls.flat().join('')).not.toContain(
      'TAB_ACCEPTOR_MISMATCH'
    )
    // A deployment whose acceptor key the Tab does not list is reported.
    vi.stubEnv('TAB_ACCEPTOR_SECRET', 'ef'.repeat(32))
    await t.action(internal.chain.config.refreshChainConfig, {})
    expect(errors.mock.calls.flat().join('')).toContain('TAB_ACCEPTOR_MISMATCH')
  })
})

describe('settler freshness (#647)', () => {
  const MIN = 60_000
  const lastOkAt = (t: T) =>
    run(t, async (ctx) => {
      const lease = await ctx.db
        .query('chainLeases')
        .withIndex('by_name', (q) => q.eq('name', 'settler'))
        .unique()
      return lease?.lastOkAt ?? null
    })

  it('warns at 25 minutes and alerts at 24 hours, both well inside the 3-day withdrawal delay', () => {
    expect(SETTLER_STALE_WARN_MS).toBe(25 * MIN)
    // Two missed idle runs of the fallback, and half of another.
    expect(SETTLER_STALE_WARN_MS).toBe(2.5 * SETTLE_IDLE_MINUTES * MIN)
    expect(SETTLER_STALE_ALERT_MS).toBe(24 * 60 * MIN)
    // WITHDRAW_DELAY: 51,840 ledgers of about 5 s.
    expect(SETTLER_STALE_ALERT_MS).toBeLessThan(51_840 * 5_000 - 24 * 60 * MIN)
    expect(settlerFreshness(undefined, T0)).toEqual({
      level: 'unknown',
      lastOkAt: null,
      ageMs: null,
    })
    const level = (ageMs: number) => settlerFreshness(T0 - ageMs, T0).level
    expect(level(0)).toBe('ok')
    expect(level(25 * MIN - 1)).toBe('ok')
    expect(level(25 * MIN)).toBe('warning')
    expect(level(24 * 60 * MIN - 1)).toBe('warning')
    expect(level(24 * 60 * MIN)).toBe('alert')
    // A clock behind the record reads as fresh, not negative.
    expect(settlerFreshness(T0 + MIN, T0)).toMatchObject({
      level: 'ok',
      ageMs: 0,
    })
  })

  it.each(['TAB_CONTRACT_ID', 'CHAIN_EPOCH'] as const)(
    'does not inherit a successful run when %s changes, even before a new run or after a new lease',
    async (field) => {
      const t = convexTest(schema, modules)
      const fake = new FakeTab()
      const fresh = () =>
        t.query(internal.chain.settlerStatus.readSettlerFreshness, {})
      const previous = depsFor(t, fake)
      expect((await runSettlementCycle(previous)).status).toBe('nothing_due')
      expect(await fresh()).toMatchObject({ level: 'ok', lastOkAt: T0 })
      vi.advanceTimersByTime(MIN)
      vi.stubEnv(field, field === 'CHAIN_EPOCH' ? EPOCH + '-next' : TOKEN)
      const missing = { level: 'warning', lastOkAt: null, ageMs: null }
      expect(await fresh()).toMatchObject(missing)
      const next = depsFor(t, fake)
      expect(await next.ledger.acquireLease('next')).toBe(true)
      expect(await fresh()).toMatchObject(missing)
      await previous.ledger.recordRun(Date.now())
      await t.mutation(internal.tabSettlement.recordSettlerRun, {
        at: Date.now(),
      })
      expect(await fresh()).toMatchObject(missing)
      await next.ledger.releaseLease('next')
      await next.ledger.recordRun(Date.now())
      expect(await fresh()).toMatchObject({ level: 'ok', lastOkAt: T0 + MIN })
      vi.advanceTimersByTime(MIN)
      await previous.ledger.recordRun(Date.now())
      expect(await fresh()).toMatchObject({ level: 'ok', lastOkAt: T0 + MIN })
    }
  )

  it('refuses an old worker after lease handover and ignores a later legacy timestamp', async () => {
    const t = convexTest(schema, modules)
    const first = ledgerOf(t),
      next = ledgerOf(t)
    const fresh = () =>
      t.query(internal.chain.settlerStatus.readSettlerFreshness, {})
    await first.acquireLease('first')
    await first.releaseLease('first')
    await next.acquireLease('next')
    await first.recordRun(T0)
    expect(await fresh()).toMatchObject({ level: 'warning', lastOkAt: null })
    await next.releaseLease('next')
    await next.recordRun(T0)
    vi.advanceTimersByTime(MIN)
    await t.mutation(internal.tabSettlement.recordSettlerRun, {
      at: Date.now(),
    })
    expect(await fresh()).toMatchObject({ lastOkAt: T0, ageMs: MIN })
  })

  it('leaves a successful lease compatible with a release without status rows', async () => {
    const t = convexTest(schema, modules)
    expect((await runSettlementCycle(depsFor(t, new FakeTab()))).status).toBe(
      'nothing_due'
    )
    await run(t, async ({ db }) => {
      const lease = await db
        .query('chainLeases')
        .withIndex('by_name', (q) => q.eq('name', 'settler'))
        .unique()
      expect(lease?.lastOkAt).toBe(T0)
      expect(Object.keys(lease!).sort()).toEqual([
        '_creationTime',
        '_id',
        'chainEpoch',
        'expiresAt',
        'holder',
        'lastOkAt',
        'name',
        'network',
      ])
      const saved = await db.query('settlerRunStatus').collect()
      expect(saved).toHaveLength(1)
      expect(saved[0]).toMatchObject({
        leaseId: lease!._id,
        at: T0,
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabContractId: TAB,
      })
    })
  })

  it.each(['changed time', 'new lease', 'missing', 'duplicate'] as const)(
    'does not report an unrelated status after rollback: %s',
    async (reason) => {
      const t = convexTest(schema, modules)
      const fresh = () =>
        t.query(internal.chain.settlerStatus.readSettlerFreshness, {})
      await runSettlementCycle(depsFor(t, new FakeTab()))
      expect(await fresh()).toMatchObject({ level: 'ok', lastOkAt: T0 })
      vi.advanceTimersByTime(MIN)
      await run(t, async ({ db }) => {
        const lease = await db
          .query('chainLeases')
          .withIndex('by_name', (q) => q.eq('name', 'settler'))
          .unique()
        if (reason === 'changed time')
          return db.patch(lease!._id, { lastOkAt: Date.now() })
        if (reason === 'new lease') {
          await db.delete(lease!._id)
          await db.insert('chainLeases', {
            name: 'settler',
            network: 'TESTNET',
            chainEpoch: EPOCH,
            holder: 'legacy',
            expiresAt: 0,
            lastOkAt: T0,
          })
          return
        }
        const row = await db.query('settlerRunStatus').unique()
        expect(row).toBeTruthy()
        if (reason === 'missing') await db.delete(row!._id)
        else
          await db.insert('settlerRunStatus', {
            leaseId: lease!._id,
            at: T0,
            network: 'TESTNET',
            chainEpoch: EPOCH,
            tabContractId: TAB,
          })
      })
      expect(await fresh()).toMatchObject({ level: 'warning', lastOkAt: null })
      vi.advanceTimersByTime(20 * MIN)
      await runSettlementCycle(depsFor(t, new FakeTab()))
      expect(
        await run(t, async ({ db }) => db.query('settlerRunStatus').collect())
      ).toHaveLength(1)
      expect(await fresh()).toMatchObject({ level: 'ok', lastOkAt: Date.now() })
    }
  )

  it.each([2, 3])(
    'idle sweeps repair one of %i ambiguous markers and release the lease',
    async (count) => {
      const t = convexTest(schema, modules)
      const fresh = () =>
        t.query(internal.chain.settlerStatus.readSettlerFreshness, {})
      const scope = {
        network: 'TESTNET' as const,
        chainEpoch: EPOCH,
        tabContractId: TAB,
      }
      const idle = () =>
        t.mutation(internal.tabSettlement.fallbackRun, {
          ledger: LEDGER,
          scope,
        })
      expect((await idle()).status).toBe('nothing_due')
      await run(t, async ({ db }) => {
        const row = await db.query('settlerRunStatus').unique()
        for (let i = 1; i < count; i++)
          await db.insert('settlerRunStatus', {
            leaseId: row!.leaseId,
            at: T0,
            ...scope,
          })
      })
      for (let left = count - 1; left >= 1; left--) {
        expect(await fresh()).toMatchObject({
          level: 'warning',
          lastOkAt: null,
        })
        vi.advanceTimersByTime(MIN)
        expect((await idle()).status).toBe('nothing_due')
        expect(
          await run(t, ({ db }) => db.query('settlerRunStatus').collect())
        ).toHaveLength(left)
        const next = ledgerOf(t)
        expect(await next.acquireLease('following')).toBe(true)
        await next.releaseLease('following')
      }
      expect(await fresh()).toMatchObject({ level: 'ok', lastOkAt: Date.now() })
    }
  )

  it('a chain configuration change during a run cannot attest to a success', async () => {
    const t = convexTest(schema, modules)
    const ledger = ledgerOf(t)
    expect(await ledger.acquireLease('first')).toBe(true)
    for (const value of ['', 'invalid']) {
      vi.stubEnv('TAB_CONTRACT_ID', value)
      await ledger.recordRun(T0)
      expect(await lastOkAt(t)).toBeNull()
      expect(
        await run(t, ({ db }) => db.query('settlerRunStatus').collect())
      ).toEqual([])
    }
  })

  it('a legacy lease may have changed hands since lastOkAt and never proves a good run', async () => {
    const t = convexTest(schema, modules)
    await run(t, async (ctx) => {
      await ctx.db.insert('chainLeases', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        name: 'settler',
        holder: 'legacy',
        expiresAt: 0,
        lastOkAt: T0,
      })
    })
    expect(
      await t.query(internal.chain.settlerStatus.readSettlerFreshness, {})
    ).toMatchObject({ level: 'warning', lastOkAt: null })
  })

  it.each([5, 50, 1000, 60000])(
    'bounds action clock skew of %i ms at the database clock',
    async (ahead) => {
      const t = convexTest(schema, modules)
      const ledger = ledgerOf(t)
      expect(await ledger.acquireLease('clock')).toBe(true)
      await ledger.recordRun(T0 + 61000)
      expect(await lastOkAt(t)).toBeNull()
      await ledger.recordRun(T0 + ahead)
      expect(
        await t.query(internal.chain.settlerStatus.readSettlerFreshness, {})
      ).toMatchObject({ level: 'ok', lastOkAt: await lastOkAt(t), ageMs: 0 })
      expect(await lastOkAt(t)).toBeLessThanOrEqual(Date.now() + 1)
    }
  )

  it('an immediate successor sees the good run even if the successor fails', async () => {
    const t = convexTest(schema, modules)
    const deps = depsFor(t, new FakeTab())
    const release = deps.ledger.releaseLease
    deps.ledger.releaseLease = async (holder) => {
      await release(holder)
      expect(await ledgerOf(t).acquireLease('a different worker')).toBe(true)
    }
    expect((await runSettlementCycle(deps)).status).toBe('nothing_due')
    expect(
      await t.query(internal.chain.settlerStatus.readSettlerFreshness, {})
    ).toMatchObject({ level: 'ok', lastOkAt: T0 })
  })

  it('releases the lease even if writing the status fails', async () => {
    const t = convexTest(schema, modules)
    const deps = depsFor(t, new FakeTab())
    deps.ledger.recordRun = async () => {
      throw new Error('status unavailable')
    }
    expect(await runSettlementCycle(deps)).toMatchObject({
      status: 'nothing_due',
    })
    expect(deps.logs).toContainEqual({
      code: 'TAB_SETTLER_STATUS_NOT_RECORDED',
    })
    expect(await ledgerOf(t).acquireLease('following')).toBe(true)
    expect(await lastOkAt(t)).toBeNull()
  })

  it('an idle check from an older action is accepted without claiming a scoped time', async () => {
    const t = convexTest(schema, modules)
    const legacy = await t.mutation(internal.tabSettlement.fallbackRun, {
      ledger: LEDGER,
    })
    expect(legacy.status).toBe('nothing_due')
    expect(await lastOkAt(t)).toBeNull()
    const current = await t.mutation(internal.tabSettlement.fallbackRun, {
      ledger: LEDGER,
      scope: { network: 'TESTNET', chainEpoch: EPOCH, tabContractId: TAB },
    })
    expect(current.status).toBe('nothing_due')
    expect(
      await t.query(internal.chain.settlerStatus.readSettlerFreshness, {})
    ).toMatchObject({ level: 'ok', lastOkAt: await lastOkAt(t) })
  })

  it('records each run that does not fail, also with nothing due; not a busy, failed or thrown run', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    expect(await lastOkAt(t)).toBeNull()

    expect((await runSettlementCycle(depsFor(t, fake))).status).toBe(
      'nothing_due'
    )
    expect(await lastOkAt(t)).toBe(T0)

    const p = await seedPair(t, { ageMs: OLD })
    vi.advanceTimersByTime(10 * MIN)
    fake.simulateSystemic = 'HostError: Error(Contract, #2000)'
    expect((await runSettlementCycle(depsFor(t, fake))).status).toBe('failed')
    fake.simulateSystemic = null
    fake.simulateTransient = 1
    await expect(runSettlementCycle(depsFor(t, fake))).rejects.toThrow(
      'RPC 503'
    )
    // Another holder has the lease: this run does nothing.
    const holder = depsFor(t, fake)
    expect(await holder.ledger.acquireLease('someone-else')).toBe(true)
    expect((await runSettlementCycle(holder)).status).toBe('busy')
    await holder.ledger.releaseLease('someone-else')
    expect(await lastOkAt(t)).toBe(T0)

    vi.advanceTimersByTime(10 * MIN)
    expect((await runSettlementCycle(depsFor(t, fake))).status).toBe(
      'confirmed'
    )
    expect(await lastOkAt(t)).toBe(T0 + 20 * MIN)
    expect((await voucher(t, p.voucherId)).paidOnChain).toBe(
      p.cumulative.toString()
    )
    // An older time does not move it back.
    await t.mutation(internal.tabSettlement.recordSettlerRun, { at: T0 })
    expect(await lastOkAt(t)).toBe(T0 + 20 * MIN)
  })

  it('the operations view reads the age outside the settler, for operators only', async () => {
    const t = convexTest(schema, modules)
    const fake = new FakeTab()
    const opsId = await run(t, (ctx) => userIn(ctx, newAddress(), T0))
    const otherId = await run(t, (ctx) => userIn(ctx, newAddress(), T0))
    vi.stubEnv('OPS_USER_IDS', String(opsId))
    const read = (userId: Id<'users'>) =>
      testReader(t, userId).query(
        api.chain.settlerStatus.getSettlerFreshness,
        {}
      )
    expect(await t.query(api.chain.settlerStatus.getSettlerFreshness, {})).toBe(
      null
    )
    expect(await read(otherId)).toBeNull()
    // Settlement on and no run recorded: a warning, not "unknown".
    expect(await read(opsId)).toMatchObject({
      level: 'warning',
      lastOkAt: null,
      settlementEnabled: true,
    })
    await runSettlementCycle(depsFor(t, fake))
    vi.advanceTimersByTime(31 * MIN)
    expect(await read(opsId)).toMatchObject({
      level: 'warning',
      ageMs: 31 * MIN,
      warnMs: SETTLER_STALE_WARN_MS,
      alertMs: SETTLER_STALE_ALERT_MS,
    })
    // Settlement off: the cron does nothing and the age keeps growing.
    vi.stubEnv('SETTLEMENT_ENABLED', '')
    expect(await t.action(internal.tabSettler.settleDue, {})).toMatchObject({
      status: 'disabled',
    })
    vi.advanceTimersByTime(24 * 60 * MIN)
    expect(await read(opsId)).toMatchObject({
      level: 'alert',
      settlementEnabled: false,
    })
    expect(
      await t.query(internal.chain.settlerStatus.readSettlerFreshness, {})
    ).toMatchObject({ level: 'alert' })
  })

  it('review #662: a settler that fails every run from its first (TAB_SETTLER_UNAVAILABLE) shows a warning at once', async () => {
    const t = convexTest(schema, modules)
    const fresh = () =>
      t.query(internal.chain.settlerStatus.readSettlerFreshness, {})
    // Settlement off, nothing recorded: unknown, nothing to warn about.
    vi.stubEnv('SETTLEMENT_ENABLED', '')
    expect(await fresh()).toMatchObject({
      level: 'unknown',
      settlementEnabled: false,
    })
    // The cutover case: settlement on, the saved secret is not a seed.
    vi.stubEnv('SETTLEMENT_ENABLED', 'true')
    vi.stubEnv('TAB_SETTLER_SECRET', '"not a seed"')
    for (let run = 0; run < 4; run++) {
      await expect(t.action(internal.tabSettler.settleDue, {})).rejects.toThrow(
        'TAB_SETTLER_UNAVAILABLE'
      )
      expect(await lastOkAt(t)).toBeNull()
      expect(await fresh(), `run ${run}`).toMatchObject({
        level: 'warning',
        lastOkAt: null,
        ageMs: null,
      })
      vi.advanceTimersByTime(10 * MIN)
    }
    // With a good run before the failures, the warning comes 25 minutes on.
    await runSettlementCycle(depsFor(t, new FakeTab()))
    const okAt = await lastOkAt(t)
    expect(okAt).not.toBeNull()
    for (let minutes = 5; minutes <= 35; minutes += 5) {
      vi.advanceTimersByTime(5 * MIN)
      await expect(t.action(internal.tabSettler.settleDue, {})).rejects.toThrow(
        'TAB_SETTLER_UNAVAILABLE'
      )
      expect(await lastOkAt(t)).toBe(okAt)
      expect((await fresh()).level, `${minutes} min`).toBe(
        minutes * MIN >= SETTLER_STALE_WARN_MS ? 'warning' : 'ok'
      )
    }
  })
})
