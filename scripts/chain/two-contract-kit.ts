/// <reference types="vite/client" />
/**
 * Fixtures for a deployment that lists a second balance contract: the XLM
 * contract (`TAB_CONTRACT_ID`) and a USDC contract in `BALANCE_CONTRACTS`,
 * settled from one Stellar account. The clock is the fake one: every call of
 * the fake chain takes the time a test gives it.
 */
import { convexTest } from 'convex-test'
import { beforeEach, vi } from 'vitest'
import {
  Account,
  Address,
  Contract,
  Keypair,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import schema from '../../convex/schema'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { ActionCtx, MutationCtx } from '../../convex/_generated/server'
import { bytesToHex, hexToBytes } from '../../convex/lib/chain/ids'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import {
  EXTRA_POLL_MS,
  EXTRA_SETTLE_MS,
  MAX_SETTLE_BATCH,
  SETTLE_FEE_PER_PAIR,
  extraRequest,
  newRun,
  settleArgs,
  type ContractCycle,
  type LookupOutcome,
  type SettleVoucher,
  type SettlementSubmitter,
  type SettlerDeps,
  type SimulationOutcome,
} from '../../convex/lib/chain/settler'
import { SETTLE_GRACE_LEDGERS } from '../../convex/lib/chain/tabLedger'
import {
  networkIdOf,
  voucherPayloadBytes,
} from '../../convex/lib/chain/voucher'
import { convexSettlementLedger } from '../../convex/tabSettler'
import { signEd25519 } from '../../lib/stellar/v2/tab/encoding'
import {
  EPOCH,
  LEDGER,
  PASSPHRASE,
  SESSION_PUBLIC,
  SESSION_SEED,
  SETTLER,
  T0,
  TAB,
  XLM,
  bytes,
  i128,
  modules,
  u32,
  withTabEnv,
  type T,
} from './tab-kit'

export const USDC_TAB =
  'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
/** A balance contract no setting names. */
export const UNLISTED = StrKey.encodeContract(Buffer.alloc(32, 9))
export const XLM_SAC =
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
export const USDC_SAC =
  'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
export const LIST = `usdc:${USDC_TAB},xlm:${TAB}`
/** Values of `BALANCE_CONTRACTS` that are not a valid list. */
export const BAD_LISTS = [
  'usdc',
  'usdc:not-a-contract',
  `xlm:${UNLISTED}`,
  `doge:${USDC_TAB}`,
  `usdc:${USDC_TAB}`,
  `usdc:${USDC_TAB},usdc:${UNLISTED},xlm:${TAB}`,
  `usdc:${TAB},xlm:${TAB}`,
  ',,:',
]

export function withTwoContracts() {
  withTabEnv()
  beforeEach(() => {
    vi.stubEnv('TOKEN_CONTRACT_ID', XLM_SAC)
    vi.stubEnv('BALANCE_CONTRACTS', LIST)
    vi.stubEnv('STELLAR_RPC_URL', 'https://two-contracts.invalid')
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '')
  })
}

/** `t.run` with the app's typed database context. */
export const run = <R>(t: T, fn: (ctx: MutationCtx) => Promise<R>) =>
  t.run(fn as never) as Promise<R>

export const errors = () =>
  vi.spyOn(console, 'error').mockImplementation(() => {})

/** The structured lines of a silenced `console.error`, in order. */
export const logged = (spy: ReturnType<typeof errors>) =>
  spy.mock.calls.map(
    ([line]) => JSON.parse(String(line)) as Record<string, unknown>
  )

const position = (lastLedger: number) => ({
  network: 'TESTNET' as const,
  chainEpoch: EPOCH,
  lastLedger,
  lastLedgerCloseTime: Math.floor(T0 / 1000),
  latestLedger: lastLedger,
  oldestLedger: LEDGER - 100_000,
  lagLedgers: 0,
  status: 'OK' as const,
  updatedAt: T0,
})

/**
 * A deployment with one user and both contracts indexed up to `LEDGER`, the
 * USDC contract since `followedAt` (30 days ago, before every receipt).
 */
export async function deployment(
  o: { t?: T; usdcLedger?: number | null; followedAt?: number } = {}
) {
  const t: T = o.t ?? convexTest(schema, modules)
  const now = Date.now()
  vi.setSystemTime(o.followedAt ?? now - 30 * 86_400_000)
  await run(t, async ({ db }) => {
    await db.insert('users', {
      username: 'someone',
      createdAt: T0,
      updatedAt: T0,
    })
    await db.insert('chainCursor', position(LEDGER))
    if (o.usdcLedger === null) return
    await db.insert('tabContractCursors', {
      ...position(o.usdcLedger ?? LEDGER),
      tabContractId: USDC_TAB,
      firstLedger: LEDGER - 50_000,
    })
  })
  vi.setSystemTime(now)
  return t
}

type PairOptions = {
  reader?: string
  writer?: string
  amount?: bigint
  ageMs?: number
  settleBy?: number
  account?: Partial<Doc<'tabAccounts'>>
  voucher?: Partial<Doc<'tabVouchers'>>
}

export type Pair = {
  voucherId: Id<'tabVouchers'>
  accountId: Id<'tabAccounts'>
  reader: string
  writer: string
}

const anAddress = () => Keypair.random().publicKey()

/** A ready pair of one contract, with a voucher its session key signed. */
export async function addPair(
  t: T,
  contract: string,
  o: PairOptions = {}
): Promise<Pair> {
  const { reader = anAddress(), writer = anAddress(), amount = XLM } = o
  const settleBy = o.settleBy ?? LEDGER + 1_000_000
  const acceptedAt = Date.now() - (o.ageMs ?? 60_000)
  const receiptsRoot = 'ab'.repeat(32)
  const signature = bytesToHex(
    signEd25519(
      SESSION_SEED,
      voucherPayloadBytes({
        tab: contract,
        networkId: networkIdOf(PASSPHRASE),
        reader,
        writer,
        keyId: 0,
        publicKey: hexToBytes(SESSION_PUBLIC),
        cumulative: amount,
        receiptsRoot: hexToBytes(receiptsRoot),
      })
    )
  )
  return run(t, async ({ db }) => {
    const user = (await db.query('users').first())!
    const base = { network: 'TESTNET' as const, chainEpoch: EPOCH }
    const accountId = await db.insert('tabAccounts', {
      ...base,
      userId: user._id,
      readerAddress: reader,
      tabContractId: contract,
      status: 'OPEN',
      confirmedBalance: (BigInt(1_000) * XLM).toString(),
      outstanding: amount.toString(),
      acceptedToday: '0',
      acceptedDay: '2026-12-02',
      settledSinceBalance: [],
      pendingKeys: [],
      createdAt: T0,
      updatedAt: T0,
      ...o.account,
    })
    await db.insert('tabSessionKeys', {
      ...base,
      tabAccountId: accountId,
      keyId: 0,
      publicKey: SESSION_PUBLIC,
      validUntilLedger: settleBy - SETTLE_GRACE_LEDGERS,
      spendLimit: (BigInt(1_000) * XLM).toString(),
      spentOnChain: '0',
      acceptedTotal: amount.toString(),
      revoked: false,
      extractable: false,
      createdAt: T0,
      updatedAt: T0,
    })
    const voucherId = await db.insert('tabVouchers', {
      ...base,
      tabAccountId: accountId,
      tabContractId: contract,
      tokenContractId: contract === TAB ? XLM_SAC : USDC_SAC,
      readerAddress: reader,
      keyId: 0,
      writerAddress: writer,
      authorId: user._id,
      cumulative: amount.toString(),
      receiptsRoot,
      leafHashes: [],
      signature,
      acceptance: { acceptor: 'cc'.repeat(32), signature: 'dd'.repeat(64) },
      seq: 1,
      paidOnChain: '0',
      unsettled: true,
      oldestUnsettledAt: acceptedAt,
      settleBy,
      settleQueue: 'ready',
      state: 'ACTIVE',
      earnedNet: '0',
      pendingNet: '0',
      acceptedAt,
      updatedAt: T0,
      ...o.voucher,
    })
    return { voucherId, accountId, reader, writer }
  })
}

/** `count` more vouchers like `pair`, in its account, for other writers. */
export async function copies(
  t: T,
  pair: Pair,
  count: number,
  over: Partial<Doc<'tabVouchers'>> = {}
) {
  await run(t, async ({ db }) => {
    const { _id, _creationTime, ...row } = (await db.get(pair.voucherId))!
    for (let i = 0; i < count; i++)
      await db.insert('tabVouchers', { ...row, ...over, keyId: i + 1 })
  })
}

export const voucherOf = (t: T, pair: Pair) =>
  run(t, async ({ db }) => (await db.get(pair.voucherId))!)

/** Every row a settlement may change, of one contract. */
export const rowsOf = (t: T, contract: string) =>
  run(t, async ({ db }) => ({
    accounts: (await db.query('tabAccounts').collect()).filter(
      (a) => a.tabContractId === contract
    ),
    vouchers: (await db.query('tabVouchers').collect()).filter(
      (v) => v.tabContractId === contract
    ),
  }))

export const settlementsOf = (t: T) =>
  run(t, ({ db }) => db.query('tabSettlements').collect())

/** The settler's lease row: its holder and the last run that did not fail. */
export const settlerRow = (t: T) =>
  run(t, async ({ db }) =>
    (await db.query('chainLeases').collect()).find((l) => l.name === 'settler')
  )

// ---------------------------------------------------------------------------
// One Stellar account that settles on both contracts

export function contractEventXdr(contract: string, e: RawRpcEvent): string {
  return new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: new xdr.ContractId(StrKey.decodeContract(contract)),
    type: xdr.ContractEventType.contract,
    body: xdr.ContractEventBody.v0(
      new xdr.ContractEventV0({
        topics: e.topic.map((x) => xdr.ScVal.fromXdr(x, 'base64')),
        data: xdr.ScVal.fromXdr(e.value, 'base64'),
      })
    ),
  }).toXdr('base64')
}

/** The `TabSettled` event of one voucher paid in full. */
export function paidEvent(
  contract: string,
  v: Pick<SettleVoucher, 'reader' | 'writer' | 'keyId' | 'cumulative'>
): string {
  const entries: [string, xdr.ScVal][] = [
    ['by_writer', xdr.ScVal.scvBool(false)],
    ['cumulative', i128(v.cumulative)],
    ['fee', i128((v.cumulative * BigInt(250)) / BigInt(10_000))],
    ['gross', i128(v.cumulative)],
    ['key_id', u32(v.keyId)],
    ['paid_after', i128(v.cumulative)],
    ['receipts_root', bytes('00'.repeat(32))],
  ]
  return contractEventXdr(contract, {
    topic: [
      xdr.ScVal.scvSymbol('tab_settled').toXdr('base64'),
      new Address(v.reader).toScVal().toXdr('base64'),
      new Address(v.writer).toScVal().toXdr('base64'),
    ],
    value: xdr.ScVal.scvMap(
      entries.map(
        ([key, val]) =>
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })
      )
    ).toXdr('base64'),
  } as RawRpcEvent)
}

export const nameOf = (contract: string) => (contract === TAB ? 'xlm' : 'usdc')
type Step = 'health' | 'simulate' | 'prepare' | 'send' | 'lookup'

/** Lets the fake clock run on without firing timers. */
export const pass = (ms: number) => {
  vi.setSystemTime(Date.now() + ms)
}

export class FakeAccount {
  ledger = LEDGER
  /** Every call in order, such as `usdc simulate 2`, with its start time. */
  calls: Array<{ step: string; at: number }> = []
  /** How long a call takes, by `<contract> <step>`. */
  takes: Record<string, number> = {}
  /** Calls that throw, by `<contract> <step>`. */
  throws = new Set<string>()
  /** Contracts whose sent transactions do not land. */
  stuck = new Set<string>()
  /** Writers whose voucher fails a simulation by itself. */
  poisoned = new Set<string>()
  /** Writers whose voucher costs more than the limit of one pair. */
  dear = new Set<string>()
  windows: Record<string, number> = {}
  /** The account's, as of the last transaction that landed. */
  sequence = 42
  txs = new Map<
    string,
    { contract: string; vouchers: SettleVoucher[]; sequence: number }
  >()
  private landed = new Set<string>()

  steps = () => this.calls.map((c) => c.step)

  async call(contract: string, step: Step, size?: number) {
    const key = `${nameOf(contract)} ${step}`
    this.calls.push({
      step: size === undefined ? key : `${key} ${size}`,
      at: Date.now() - T0,
    })
    pass(this.takes[key] ?? 0)
    if (this.throws.has(key)) throw new Error(`${key} failed`)
  }

  async latest(contract: string) {
    await this.call(contract, 'health')
    return {
      sequence: this.ledger,
      closeTime: Math.floor(Date.now() / 1000),
    }
  }

  submitter(contract: string): SettlementSubmitter {
    return {
      kind: 'localKey',
      settlerAddress: SETTLER.publicKey(),
      simulate: async (vouchers): Promise<SimulationOutcome> => {
        await this.call(contract, 'simulate', vouchers.length)
        return vouchers.some((v) => this.poisoned.has(v.writer))
          ? {
              ok: false,
              kind: 'contract',
              message: 'HostError: Error(Crypto, InvalidInput)',
            }
          : {
              ok: true,
              fee: vouchers.reduce(
                (sum, v) =>
                  sum +
                  (this.dear.has(v.writer)
                    ? SETTLE_FEE_PER_PAIR * BigInt(MAX_SETTLE_BATCH)
                    : BigInt(5_000)),
                BigInt(10_000)
              ),
            }
      },
      prepare: async (vouchers, maxTime) => {
        await this.call(contract, 'prepare', vouchers.length)
        this.windows[nameOf(contract)] = maxTime
        const hash = (this.txs.size + 1).toString(16).padStart(64, '0')
        const source = SETTLER.publicKey()
        const tx = new TransactionBuilder(
          new Account(source, String(this.sequence)),
          { fee: '100', networkPassphrase: PASSPHRASE }
        )
          .addOperation(
            new Contract(contract).call(
              'settle',
              ...settleArgs(source, vouchers)
            )
          )
          .setTimebounds(0, maxTime)
          .build()
        this.txs.set(hash, {
          contract,
          vouchers,
          sequence: Number(tx.sequence),
        })
        return { reference: hash, txHash: hash, envelopeXdr: tx.toXDR() }
      },
      send: async ({ reference }) => {
        await this.call(contract, 'send')
        const { contract: on, sequence } = this.txs.get(reference)!
        if (!this.stuck.has(nameOf(on))) {
          this.landed.add(reference)
          this.sequence = Math.max(this.sequence, sequence)
        }
        return { status: 'sent' }
      },
      lookup: async ({ reference }): Promise<LookupOutcome> => {
        await this.call(contract, 'lookup')
        const tx = this.txs.get(reference)
        if (!tx || !this.landed.has(reference)) return { status: 'not_found' }
        return {
          status: 'success',
          txHash: reference,
          ledger: this.ledger,
          contractEventsXdr: [
            tx.vouchers.map((v) => paidEvent(tx.contract, v)),
          ],
        }
      },
      balance: async () => BigInt(100) * XLM,
    }
  }
}

type Call = (ref: unknown, args: unknown) => Promise<unknown>

export const ledgerFor = (t: T, contract?: string) =>
  convexSettlementLedger(
    {
      runQuery: t.query as unknown as Call,
      runMutation: t.mutation as unknown as Call,
    } as unknown as ActionCtx,
    undefined,
    contract
  )

/** A run as `settleDue` builds it while the list is valid. */
export function runDeps(
  t: T,
  account: FakeAccount,
  over: Partial<SettlerDeps> = {}
): SettlerDeps & { logs: Array<Record<string, unknown>> } {
  const logs: Array<Record<string, unknown>> = []
  const state = newRun()
  const ask = extraRequest(state, () => Date.now())
  const cycleOf = (contract: string): ContractCycle => {
    const { simulate, prepare, send, lookup, ...rest } =
      account.submitter(contract)
    return {
      tabContractId: contract,
      ledger: ledgerFor(t, contract),
      latestLedger: () =>
        ask('health', EXTRA_POLL_MS, () => account.latest(contract)),
      submitter: {
        ...rest,
        simulate: (v) => ask('simulate', EXTRA_SETTLE_MS, () => simulate(v)),
        prepare: (v, maxTime, maxFee) =>
          ask('prepare', EXTRA_SETTLE_MS, () => prepare(v, maxTime, maxFee)),
        send: (p) => ask('send', EXTRA_SETTLE_MS, () => send(p)),
        lookup: (p) => ask('lookup', EXTRA_POLL_MS, () => lookup(p)),
      },
    }
  }
  return {
    run: state,
    holder: `holder-${Math.random()}`,
    passphrase: PASSPHRASE,
    tabContractId: TAB,
    ledger: ledgerFor(t),
    latestLedger: () => account.latest(TAB),
    submitter: account.submitter(TAB),
    now: () => Date.now(),
    log: (code, details) => logs.push({ code, ...details }),
    sleep: async (ms) => pass(ms),
    extras: [cycleOf(USDC_TAB)],
    recover: cycleOf,
    logs,
    ...over,
  }
}
