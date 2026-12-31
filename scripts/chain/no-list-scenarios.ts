/// <reference types="vite/client" />
/**
 * What the indexer, the settler and the reconciliation do on a deployment
 * that lists no second balance contract, as traces that two versions of the
 * code can be compared by (`no-list-baseline.test.ts`).
 *
 * A scenario builds a deployment in memory, runs one job or a few in a row,
 * and records each run: its result or error, every RPC request in order with
 * its arguments and time, the lines it logged and each row it added, changed
 * or removed. The RPC is fake and can fail or keep one chosen request
 * waiting. Nothing here reaches a network, a deployment or a secret.
 *
 * This file has to run on older commits too, so it imports only what they
 * have: no helper of the second contract, and no function that came with it.
 */
import { createHash } from 'node:crypto'
import { convexTest } from 'convex-test'
import { getFunctionName } from 'convex/server'
import { vi } from 'vitest'
import { Buffer } from 'buffer'
import {
  Account,
  Address,
  Asset,
  SorobanDataBuilder,
  StrKey,
  nativeToScVal,
  rpc,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Doc } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import {
  EXPIRING_LEDGERS,
  PARK_RETURNS_PER_RUN,
} from '../../convex/lib/chain/settler'
import { SELECTION_SCAN } from '../../convex/lib/chain/settlementStore'
import { settleDue } from '../../convex/tabSettler'
import { SNAPSHOT_CORE, rpcEventId } from './coreEvents'
import { AUTHOR, OTHER_CONTRACT } from './fixtures'
import {
  EPOCH,
  LEDGER,
  OTHER_WRITER,
  PASSPHRASE,
  READER,
  T0,
  TAB,
  WRITER,
  XLM,
  declareKey,
  ev,
  ingest,
  modules,
  seed,
  tip,
  useVectorClientRefs as pinClientRefs,
  type T,
} from './tab-kit'
import { answerView, viewCall, viewData } from './tab-views'

/** One fault: the n-th RPC request of the scenario, from 1. */
type Fault = {
  nth: number
  /** `fail`: an error at once. `stall`: no answer for 11 seconds. */
  kind: 'fail' | 'stall'
}
const STALL_MS = 11_000

type Row = Record<string, unknown>
export type RunTrace = {
  /** What the job returned, as `value`, or its `error`. */
  result: { value?: unknown; error?: string }
  rpc: Array<[name: string, msSinceTheStart: number, args: unknown]>
  logs: Array<[kind: string, line: unknown]>
  /** By table and id: the new row, `removed`, or the fields that changed. */
  rows: Record<string, Record<string, Row | 'removed'>>
}
export type Trace = {
  start: unknown
  runs: RunTrace[]
  /** How often each run asked the index to read (`settle`). */
  asks: number[]
  /** The deposits and withdrawals that were applied, by event id. */
  moved: string[]
}

// ---------------------------------------------------------------------------
// Values as they are written down

const digest = (text: string) =>
  createHash('sha256').update(text).digest('hex').slice(0, 16)

/** Plain JSON with sorted keys; a long text as its digest and length. */
export function plain(value: unknown): unknown {
  if (typeof value === 'bigint') return `${value}n`
  if (typeof value === 'string')
    return value.length > 80
      ? `${value.slice(0, 12)}… ${digest(value)} (${value.length})`
      : value
  if (Array.isArray(value)) return value.map(plain)
  if (value instanceof Error) return { error: plain(value.message) }
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, v]) => [key, plain(v)])
    )
  return value
}

/**
 * A trace as it is committed: each run in outline, to read, and a digest of
 * everything in it, to compare.
 */
export function outline({ start, runs }: Pick<Trace, 'start' | 'runs'>) {
  return {
    start: digest(JSON.stringify(start)),
    runs: runs.map((of) => ({
      result: of.result,
      rpc: of.rpc.map(([name, at]) => `${name} @${at}`),
      logs: of.logs.map(([kind, line]) =>
        line && typeof line === 'object' && 'code' in line
          ? `${kind} ${line.code}`
          : `${kind} ${JSON.stringify(line)}`
      ),
      rows: Object.entries(of.rows).map(
        ([table, rows]) =>
          `${table}: ${Object.values(rows)
            .map((row) =>
              typeof row === 'string'
                ? row
                : '_id' in row
                  ? 'added'
                  : Object.keys(row).join(' ')
            )
            .join(', ')}`
      ),
      digest: digest(JSON.stringify(of)),
    })),
  }
}

const isEqual = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b)

type Store = Record<string, Record<string, Row>>

/** `t.run` with the app's typed database context. */
const run = <R>(t: T, fn: (ctx: MutationCtx) => Promise<R>) =>
  t.run(fn as never) as Promise<R>

const TABLES = Object.keys(schema.tables) as Array<keyof typeof schema.tables>

const store = (t: T): Promise<Store> =>
  run(t, async ({ db }) => {
    const all: Store = {}
    const keep = (table: string, rows: Row[]) => {
      if (!rows.length) return
      all[table] = Object.fromEntries(
        rows.map((row) => [String(row._id), plain(row) as Row])
      )
    }
    for (const table of TABLES) keep(table, await db.query(table).collect())
    keep('scheduled', await db.system.query('_scheduled_functions').collect())
    // The historical trace has every lease write, but predates the
    // independent status row. First compare it with the successful lease
    // at each snapshot, then compare the original tables as before.
    if ('settlerRunStatus' in schema.tables) {
      const markers = Object.values(all.settlerRunStatus ?? {})
      const lease = Object.values(all.chainLeases ?? {}).find(
        (row) => row.name === 'settler'
      )
      const [marker] = markers
      if (
        lease?.lastOkAt === undefined
          ? markers.length !== 0
          : markers.length !== 1 ||
            !marker ||
            marker.leaseId !== lease._id ||
            marker.at !== lease.lastOkAt ||
            marker.network !== 'TESTNET' ||
            marker.chainEpoch !== EPOCH ||
            marker.tabContractId !== TAB
      ) {
        throw Error('Unexpected settler run status')
      }
      delete all.settlerRunStatus
    }
    return all
  })

const serial = (row: Row) => parseInt(String(row._id), 10)

/** Ids as they were before the rows with the ids `inserted` were added. */
function renumbered(inserted: number[]) {
  const offset = (n: number) => inserted.filter((id) => id <= n).length
  return (value: unknown): unknown =>
    JSON.parse(
      JSON.stringify(value).replace(
        /\b(0{5,}1\d{4})([a-zA-Z_]+)\b/g,
        (whole: string, id: string, table: string) => {
          if (
            whole.length !== 32 ||
            (table !== '_scheduled_functions' && !(table in schema.tables))
          )
            return whole
          return (
            String(Number(id) - offset(Number(id))).padStart(id.length, '0') +
            table
          )
        }
      )
    )
}

// Keep the historical trace and every job result intact. convex-test uses
// one deterministic insertion sequence across all tables. Setting up two
// accepted tips now allocates a login plus two transient prepare owners.
// Only renumber those fixture offsets, including references in job output.
function historicalSeed(initial: Store) {
  const sessions = Object.values(initial.authSessions ?? {})
  const withdrawals = Object.values(initial.tabWithdrawals ?? {})
  const origins = Object.values(initial.tabWithdrawalOrigins ?? {})
  if (withdrawals.length) {
    if (
      sessions.length !== 1 ||
      withdrawals.length !== 1 ||
      origins.length !== 1 ||
      withdrawals.some(
        (w) =>
          w.userId !== sessions[0]!.userId ||
          !origins.some(
            (o) => o.withdrawalId === w._id && o.sessionId === sessions[0]!._id
          )
      )
    )
      throw Error('Unexpected withdrawal session')
    // The traces predate the table of origins. Its row took one insert tick
    // of the fake clock (1/1024 ms) from the later rows of the same instant.
    delete initial.tabWithdrawalOrigins
    const [origin] = origins
    const number = renumbered([serial(origin!)])
    const instant = Math.floor(Number(origin!._creationTime))
    const earlier = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(earlier)
        : value && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value).map(([key, of]) => [
                key,
                key === '_creationTime' &&
                Math.floor(Number(of)) === instant &&
                Number(of) > Number(origin!._creationTime)
                  ? Number(of) - 1 / 1024
                  : earlier(of),
              ])
            )
          : value
    return (value: unknown) => number(earlier(value))
  }
  if (!sessions.length) return (value: unknown) => value
  const login = sessions[0]!
  const tips = Object.values(initial.tips ?? {})
  if (
    sessions.length !== 1 ||
    tips.length !== 2 ||
    tips.some((t) => t.tipperId !== login.userId) ||
    initial.tabPrepareOwners
  )
    throw Error('Unexpected two-tip seed')
  const inserted = [serial(login), ...tips.map((t) => serial(t) + 1)]
  const offset = (n: number) => inserted.filter((id) => id <= n).length
  delete initial.authSessions
  // One fake-clock insert tick is 1/1024 ms at this fixture's date.
  for (const table of Object.values(initial))
    for (const row of Object.values(table)) {
      const n = serial(row)
      if (n > inserted[0]! && n <= inserted[2]! + 6)
        row._creationTime = Number(row._creationTime) - offset(n) / 1024
    }
  return renumbered(inserted)
}

/** Each row that is new or gone, and each changed field as `[from, to]`. */
function changes(before: Store, after: Store): RunTrace['rows'] {
  const out: RunTrace['rows'] = {}
  for (const table of new Set([...Object.keys(before), ...Object.keys(after)]))
    for (const id of new Set([
      ...Object.keys(before[table] ?? {}),
      ...Object.keys(after[table] ?? {}),
    ])) {
      const [was, is] = [before[table]?.[id], after[table]?.[id]]
      if (isEqual(was, is)) continue
      out[table] ??= {}
      out[table][id] =
        was && is
          ? Object.fromEntries(
              [...new Set([...Object.keys(was), ...Object.keys(is)])]
                .sort()
                .filter((field) => !isEqual(was[field], is[field]))
                .map((field) => [
                  field,
                  [was[field] ?? null, is[field] ?? null],
                ])
            )
          : (is ?? 'removed')
    }
  return out
}

// ---------------------------------------------------------------------------
// The network

/** A contract event as a transaction result carries it. */
function eventXdr(event: RawRpcEvent): string {
  return new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: new xdr.ContractId(StrKey.decodeContract(event.contractId)),
    type: xdr.ContractEventType.contract,
    body: xdr.ContractEventBody.v0(
      new xdr.ContractEventV0({
        topics: event.topic.map((x) => xdr.ScVal.fromXdr(x, 'base64')),
        data: xdr.ScVal.fromXdr(event.value, 'base64'),
      })
    ),
  }).toXdr('base64')
}

const CREDIT = BigInt(975_000)

/** What a request sends or asks about, in words and as a digest. */
function txNote(tx: Transaction) {
  const op = tx.operations[0] as unknown as {
    func: { invokeContract: xdr.InvokeContractArgs }
  }
  const { contractAddress, functionName } = op.func.invokeContract
  const on = Address.fromScAddress(contractAddress).toString()
  return {
    call: `${on === TAB ? 'tab' : on} ${String(functionName)}`,
    sequence: tx.sequence,
    maxTime: tx.timeBounds?.maxTime,
    xdr: tx.toXDR(),
  }
}

function network(t: T) {
  const net = {
    fault: undefined as Fault | undefined,
    rpc: [] as RunTrace['rpc'],
    ledger: LEDGER + 20,
    oldest: LEDGER - 500,
    /** Ledgers one `getEvents` page covers. */
    scan: 10_000,
    events: [] as RawRpcEvent[],
    sequence: 42,
    /** Sent transactions do not land while this is set. */
    stuck: false,
    /** Writers whose voucher fails the simulation. */
    poisoned: new Set<string>(),
    /** Transactions whose lookup fails, each time. */
    unanswered: new Set<string>(),
    landed: new Map<string, { status: string; events: string[] }>(),
    asked: 0,
  }
  const seconds = () => Math.floor(Date.now() / 1000)
  const window = () => ({
    latestLedger: net.ledger,
    latestLedgerCloseTime: String(seconds()),
    oldestLedger: net.oldest,
    oldestLedgerCloseTime: String(T0 / 1000 - 2_500),
  })

  /** Notes a request; true when this one is to fail or to stall. */
  const note = (name: string, args: unknown) => {
    net.rpc.push([name, Date.now() - T0, plain(args)])
    return ++net.asked === net.fault?.nth
  }
  const answers: Record<
    string,
    (params: Record<string, string>) => unknown | Promise<unknown>
  > = {
    getHealth: () => ({
      ...window(),
      status: 'healthy',
      ledgerRetentionWindow: 500,
    }),
    simulateTransaction: ({ transaction }) => {
      if (viewCall(transaction!).method === 'fee_bps')
        return {
          latestLedger: net.ledger,
          results: [
            { xdr: nativeToScVal(250, { type: 'u32' }).toXDR('base64') },
          ],
        }
      const view = answerView(
        {
          ledger: () => LEDGER,
          balance: () => BigInt(10) * XLM,
          gift: () => BigInt(0),
          paid: () => BigInt(0),
          granted: () => false,
        },
        transaction!,
        0
      )
      return {
        latestLedger: view.ledger,
        results: [{ xdr: view.value.toXDR('base64') }],
        ...viewData(view.method),
      }
    },
    getEvents: (params) => {
      const { startLedger, pagination, filters } = params as unknown as {
        startLedger?: number
        pagination?: { cursor?: string; limit?: number }
        filters: Array<{ contractIds: string[] }>
      }
      const after = pagination?.cursor
      const from = after
        ? Number(BigInt(after.split('-')[0]!) >> BigInt(32))
        : startLedger!
      const end = Math.min(from + net.scan, net.ledger + 1)
      const limit = pagination?.limit ?? 100
      const ids = filters.flatMap((f) => f.contractIds)
      const events = net.events
        .filter((e) => ids.includes(e.contractId))
        .filter((e) => e.ledger >= from && e.ledger < end)
        .filter((e) => !after || e.id > after)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, limit)
      return {
        ...window(),
        events,
        cursor:
          events.length === limit
            ? events[limit - 1]!.id
            : rpcEventId(end - 1, 0xfffff, 0xfff, 4294967295),
      }
    },
    getTransaction: ({ hash }) => {
      const found = net.landed.get(hash!)
      return {
        ...window(),
        status: found?.status ?? 'NOT_FOUND',
        txHash: hash,
        ...(found
          ? {
              ledger: net.ledger,
              createdAt: String(seconds()),
              events: { contractEventsXdr: [found.events] },
            }
          : {}),
      }
    },
  }
  vi.stubGlobal(
    'fetch',
    async (_url: string, init: { body: string; signal?: AbortSignal }) => {
      const { id, method, params } = JSON.parse(init.body)
      const faulty = note(
        method,
        params?.transaction
          ? { ...params, view: viewCall(params.transaction).method }
          : params
      )
      if (
        (faulty && net.fault!.kind === 'fail') ||
        (method === 'getTransaction' && net.unanswered.has(params.hash))
      )
        return { ok: false, status: 503, json: async () => ({}) }
      if (faulty)
        await new Promise<void>((resolve, reject) => {
          setTimeout(resolve, STALL_MS)
          init.signal?.addEventListener('abort', () =>
            reject(new Error('The request was aborted'))
          )
        })
      const result = await answers[method]!(params ?? {})
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: '2.0', id, result }),
      }
    }
  )

  const server = rpc.Server.prototype
  const step = async (from: rpc.Server, name: string, args?: unknown) => {
    const { timeout } = from.httpClient.defaults
    const limit = timeout ? { timeout } : {}
    if (!note(`server ${name}`, { ...(args as object), ...limit })) return
    if (net.fault!.kind === 'fail') throw new Error(`The ${name} call failed`)
    await new Promise<void>((resolve) => setTimeout(resolve, STALL_MS))
  }
  vi.spyOn(server, 'getAccount').mockImplementation(async function (
    this: rpc.Server,
    address
  ) {
    await step(this, 'getAccount', { address })
    return new Account(address, String(net.sequence))
  })
  vi.spyOn(server, 'getAccountEntry').mockImplementation(async function (
    this: rpc.Server,
    address
  ) {
    await step(this, 'getAccountEntry', { address })
    return { balance: BigInt(900_000_000) } as unknown as Awaited<
      ReturnType<rpc.Server['getAccountEntry']>
    >
  })
  vi.spyOn(server, 'simulateTransaction').mockImplementation(async function (
    this: rpc.Server,
    input
  ) {
    const tx = input as Transaction
    await step(this, 'simulateTransaction', txNote(tx))
    const call = viewCall(tx.toXDR())
    const bad = JSON.stringify(call.args, (_key, v) =>
      typeof v === 'bigint' ? `${v}` : v
    )
    if ([...net.poisoned].some((writer) => bad.includes(writer)))
      return {
        id: 'fixture',
        latestLedger: net.ledger,
        _parsed: true,
        events: [],
        error: 'HostError: Error(Crypto, InvalidInput)',
      } as unknown as rpc.Api.SimulateTransactionErrorResponse
    const field: ['symbol', 'address'] = ['symbol', 'address']
    return {
      id: 'fixture',
      latestLedger: net.ledger,
      _parsed: true,
      events: [],
      transactionData: new SorobanDataBuilder().setResourceFee(BigInt(8_156)),
      minResourceFee: '8156',
      result: {
        auth: [],
        retval:
          call.method === 'config'
            ? nativeToScVal(
                { token: NATIVE, treasury: OTHER_CONTRACT },
                { type: { token: field, treasury: field } }
              )
            : nativeToScVal(CREDIT, { type: 'i128' }),
      },
    } as unknown as rpc.Api.SimulateTransactionSuccessResponse
  })
  vi.spyOn(server, 'sendTransaction').mockImplementation(async function (
    this: rpc.Server,
    input
  ) {
    const tx = input as Transaction
    const hash = Buffer.from(tx.hash()).toString('hex')
    const answer = {
      hash,
      latestLedger: net.ledger,
      latestLedgerCloseTime: seconds(),
    }
    // A request that fails never reached the node.
    await step(this, 'sendTransaction', { ...txNote(tx), hash })
    if (net.landed.has(hash)) return { status: 'DUPLICATE', ...answer }
    if (Number(tx.sequence) !== net.sequence + 1)
      return { status: 'ERROR', ...answer }
    if (!net.stuck) {
      await land(hash)
      net.sequence++
    }
    return { status: 'PENDING', ...answer }
  })

  /** Puts a transaction in a ledger, with the events of the job it is for. */
  async function land(hash: string, status = 'SUCCESS') {
    const events = await run(t, async ({ db }) => {
      const row = (await db.query('tabSettlements').collect()).find(
        (s) => s.txHash === hash
      )
      if (!row) return [ev.claimed(AUTHOR, CREDIT, { id: 'claim' })]
      const paid = await Promise.all(row.voucherIds.map((id) => db.get(id)))
      return paid.map((v) => ({
        ...ev.tabSettled(
          {
            keyId: v!.keyId,
            reader: v!.readerAddress,
            writer: v!.writerAddress,
            cumulative: BigInt(v!.cumulative),
            paidAfter: BigInt(v!.cumulative),
            gross: BigInt(v!.cumulative) - BigInt(v!.paidOnChain),
            fee: BigInt(v!.cumulative) / BigInt(40),
          },
          { id: 'paid' }
        ),
        contractId: v!.tabContractId,
      }))
    })
    net.landed.set(hash, { status, events: events.map(eventXdr) })
  }
  return Object.assign(net, { land })
}

type Net = ReturnType<typeof network>

// ---------------------------------------------------------------------------
// The clock

/** The real clock's: the fake one is in place before a scenario starts. */
const realTimeout = setTimeout
const turn = () => new Promise<void>((resolve) => realTimeout(resolve, 0))

/** Digests are computed off the main thread: no timer may fire meanwhile. */
function countDigests() {
  const pending = { count: 0 }
  const real = crypto.subtle.digest.bind(crypto.subtle)
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (...args) => {
    pending.count++
    try {
      return await real(...args)
    } finally {
      pending.count--
    }
  })
  return pending
}

/** What a scenario works with. */
type World = {
  t: T
  net: Net
  /** Runs one job to its end and records it. */
  job(work: () => Promise<unknown>): Promise<void>
  /** Lets the clock run on with no job. */
  later(ms: number): void
  /** Counts an ask to the index in the present job. */
  asked(): void
}

async function traced(
  build: (t: T) => Promise<void>,
  act: (world: World) => Promise<void>,
  fault?: Fault
): Promise<Trace> {
  vi.spyOn(Math, 'random').mockReturnValue(0.375)
  let ids = 0
  vi.spyOn(crypto, 'randomUUID').mockImplementation(
    () =>
      `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}` as ReturnType<
        typeof crypto.randomUUID
      >
  )
  const logs: RunTrace['logs'] = []
  for (const kind of ['error', 'warn', 'log', 'info'] as const)
    vi.spyOn(console, kind).mockImplementation((...line) => {
      logs.push([kind, plain(parsed(line.join(' ')))])
    })
  // Loaded now, so that no job waits for a file while a timer is due.
  for (const path of Object.keys(modules))
    if (/convex\/(tab|chain\/(indexer|tabReconcile)\.)/.test(path))
      await modules[path]!()
  const t: T = convexTest(schema, modules)
  await build(t)
  vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '')
  logs.length = 0
  const net = network(t)
  net.fault = fault
  const digests = countDigests()
  const runs: RunTrace[] = []
  const asks: number[] = []
  let before = await store(t)
  const initial = structuredClone(before)
  const historical = historicalSeed(initial)
  const start = Object.fromEntries(
    Object.entries(historical(initial) as Store).map(([table, rows]) => [
      table,
      `${Object.keys(rows).length} ${digest(JSON.stringify(rows))}`,
    ])
  )
  await act({
    t,
    net,
    later: (ms) => {
      vi.setSystemTime(Date.now() + ms)
      net.ledger += Math.floor(ms / 5_000)
    },
    asked: () => {
      asks[asks.length - 1]!++
    },
    async job(work) {
      before = await store(t)
      asks.push(0)
      net.rpc = []
      logs.length = 0
      let done = false
      const running = work()
        .then(
          (value) => ({ value }),
          (error: unknown) => ({ error: String(error) })
        )
        .finally(() => {
          done = true
        })
      for (;;) {
        for (let i = 0; i < 3 && !done; i++) await turn()
        if (done) break
        if (!digests.count && vi.getTimerCount())
          await vi.advanceTimersToNextTimerAsync()
      }
      const result = plain(await running) as RunTrace['result']
      const after = await store(t)
      runs.push({
        result,
        rpc: net.rpc,
        logs: [...logs],
        rows: changes(before, after),
      })
    },
  })
  const moved = await run(t, async ({ db }) =>
    (await db.query('chainEvents').collect())
      .filter(
        (of) =>
          ['deposited', 'withdrawn'].includes(of.type) && of.handled === 'done'
      )
      .map((of) => of.eventId)
      .sort()
  )
  // convex-test uses one ID counter for every table. Remove just the
  // allocation for the status row from later test IDs, including RPC
  // results. All of the original settlement rows still have to match.
  const marker =
    'settlerRunStatus' in schema.tables
      ? await run(t, async ({ db }) => db.query('settlerRunStatus').unique())
      : null
  const comparable = marker ? renumbered([serial(marker)])(runs) : runs
  return { start, runs: historical(comparable) as RunTrace[], asks, moved }
}

function parsed(line: unknown): unknown {
  try {
    return JSON.parse(String(line))
  } catch {
    return String(line)
  }
}

// ---------------------------------------------------------------------------
// Deployments

const id = (nth: number, ledger = LEDGER) => rpcEventId(ledger, nth, 0, 0)

/** A reader with a funded tab and one session key. */
async function openTab(t: T) {
  const ids = await seed(t, { open: false })
  const amount = BigInt(10) * XLM
  await ingest(t, ev.deposited(READER, amount, amount, { id: id(1) }))
  await declareKey(t)
  await ingest(t, ev.keyRegistered(READER, 0, undefined, undefined, { id: id(2) })) // prettier-ignore
  return ids
}

/** Tips to two writers, accepted one minute ago. */
async function twoTips(t: T) {
  const ids = await openTab(t)
  pinClientRefs()
  await tip(t, ids, { requestId: 'first' })
  await tip(t, ids, { requestId: 'second', articleId: ids.otherArticleId })
  // Recreate the two historical rows the baseline starts from. Their
  // prepares predate the optional article version. Keep comparing every
  // stored field and every change the jobs make against the original traces.
  await run(t, async ({ db }) => {
    for (const row of await db.query('tips').collect()) {
      if (!row.tabPrepare) continue
      const prepare = { ...row.tabPrepare }
      if (!('contentVersion' in prepare)) continue
      if (prepare.contentVersion !== 1)
        throw Error('Unexpected article version')
      delete prepare.contentVersion
      await db.patch(row._id, { tabPrepare: prepare })
    }
  })
  vi.setSystemTime(Date.now() + 60_000)
}

const vouchers = (t: T) => run(t, ({ db }) => db.query('tabVouchers').collect())

const pairOf = async (t: T, writer: string) =>
  (await vouchers(t)).find((v) => v.writerAddress === writer)!

const parked = (retryAt: number) =>
  ({
    settleQueue: 'blocked',
    parked: {
      reason: 'UNKNOWN',
      since: T0 - 4_000_000,
      returns: 1,
      retryAt,
    },
  }) satisfies Partial<Doc<'tabVouchers'>>

/** `count` copies of a pair with other values, such as an older epoch. */
const copies = (
  t: T,
  of: Doc<'tabVouchers'>,
  count: number,
  over: Partial<Doc<'tabVouchers'>>
) =>
  run(t, async ({ db }) => {
    const { _id, _creationTime, ...row } = of
    for (let i = 1; i <= count; i++)
      await db.insert('tabVouchers', { ...row, ...over, keyId: i })
  })

/**
 * The settler's action as it is deployed, but for one call. After a run that
 * paid, it asks the index to read, which the commit the traces are from did
 * not. That ask is counted and goes no further, so all the rest compares.
 */
const settle =
  ({ t, asked }: World, args: { requested?: boolean } = {}) =>
  () =>
    t.action((ctx) => {
      const { _handler } = settleDue as unknown as {
        _handler: (ctx: unknown, args: object) => Promise<unknown>
      }
      const runAfter: typeof ctx.scheduler.runAfter = async (ms, ref, ...of) =>
        getFunctionName(ref) === 'chain/indexer:pollEvents'
          ? (asked() as never)
          : ctx.scheduler.runAfter(ms, ref, ...of)
      const scheduler = { ...ctx.scheduler, runAfter }
      return _handler({ ...ctx, scheduler }, args)
    })

/** A settler run now, and the two runs after it. */
async function threeRuns(world: World) {
  for (let i = 0; i < 3; i++) {
    if (i) world.later(60_000)
    await world.job(settle(world))
  }
}

/** A run that sends one settlement and does not see it land. */
async function leftOpen(world: World) {
  world.net.stuck = true
  await world.job(settle(world))
  world.net.stuck = false
  const [open] = await run(world.t, ({ db }) =>
    db.query('tabSettlements').collect()
  )
  return open!
}

const NATIVE = Asset.native().contractId(PASSPHRASE)

async function aWithdrawal(t: T) {
  vi.stubEnv('TAB_WITHDRAW_ENABLED', 'true')
  vi.stubEnv('TOKEN_CONTRACT_ID', NATIVE)
  await seed(t, { open: false })
  const userId = await run(t, async ({ db }) => {
    const userId = await db.insert('users', {
      username: 'withdrawing',
      createdAt: T0,
      updatedAt: T0,
      stellarAddress: AUTHOR,
      stellarAddressVerifiedAt: T0,
      stellarAddressVerifiedNetwork: PASSPHRASE,
    })
    await db.insert('authSessions', {
      userId,
      expirationTime: T0 + 3_600_000,
    })
    return userId
  })
  const sessionId = await run(
    t,
    async ({ db }) => (await db.query('authSessions').first())!._id
  )
  await t.mutation(internal.tabWithdraw.setAllowance, {
    granted: 5,
    userId: null,
  })
  const { state, reason } = await t
    .withIdentity({ subject: `${userId}|${sessionId}` })
    .mutation(api.tabWithdraw.request, {
      address: AUTHOR,
      expectedUserId: userId,
    })
  if (state !== 'sending') throw new Error(`No withdrawal: ${reason}`)
  // The run that the request schedules: the scenario starts its own.
  vi.clearAllTimers()
}

const poll =
  ({ t }: World) =>
  () =>
    t.action(internal.chain.indexer.pollEvents, {})

/** Events after the position: of the Tab, and one of another contract. */
const HISTORY = (first = LEDGER + 1) => [
  ev.deposited(READER, XLM, BigInt(11) * XLM, {
    id: id(1, first),
    ledger: first,
  }),
  ev.keyRegistered(READER, 1, undefined, undefined, {
    id: id(1, first + 1),
    ledger: first + 1,
    publicKey: 'cd'.repeat(32),
  }),
  ev.withdrawStarted(BigInt(11) * XLM, LEDGER + 50_000, {
    id: id(1, first + 2),
    ledger: first + 2,
  }),
  {
    ...ev.deposited(READER, XLM, XLM, {
      id: id(1, first + 3),
      ledger: first + 3,
    }),
    contractId: OTHER_CONTRACT,
  },
]

const fenced =
  (fence: Partial<NonNullable<Doc<'tabAccounts'>['orderFence']>>) =>
  async (t: T) => {
    // prettier-ignore
    await twoTips(t)
    await run(t, async ({ db }) => {
      const account = (await db.query('tabAccounts').first())!
      await db.patch(account._id, {
        orderFence: { since: T0, reason: 'backfill', ...fence },
      })
    })
  }

// ---------------------------------------------------------------------------
// The scenarios

type Scenario = (fault?: Fault) => Promise<Trace>

/** Each job once, and with a fault at each of its first run's requests. */
const JOBS: Record<string, { requests: number; scenario: Scenario }> = {
  index: {
    requests: 3,
    scenario: (fault) =>
      traced(
        twoTips,
        async (world) => {
          world.net.events = HISTORY()
          await world.job(poll(world))
          world.later(60_000)
          await world.job(poll(world))
        },
        fault
      ),
  },
  settle: {
    requests: 9,
    scenario: (fault) => traced(twoTips, threeRuns, fault),
  },
  reconcile: {
    requests: 7,
    scenario: (fault) =>
      traced(
        fenced({}),
        async ({ t, job }) =>
          job(() =>
            t.action(internal.chain.tabReconcile.runApply, { reader: READER })
          ),
        fault
      ),
  },
  withdraw: {
    requests: 10,
    scenario: (fault) => traced(aWithdrawal, threeRuns, fault),
  },
}

/** An older epoch's rows of one contract fill the ranges a run reads. */
const ofOlderEpoch = { chainEpoch: 'an-older-epoch' }

const SINGLE: Record<string, () => Promise<Trace>> = {
  'index: a history of more pages than one run reads': () =>
    traced(twoTips, async (world) => {
      world.net.scan = 2
      world.net.events = HISTORY(LEDGER + 18)
      await world.job(poll(world))
      world.later(60_000)
      await world.job(poll(world))
    }),
  'index: waiting and failed events': () =>
    traced(
      async (t) => {
        await twoTips(t)
        await run(t, async ({ db }) => {
          for (let i = 0; i < 6; i++)
            await db.insert('chainEvents', {
              network: 'TESTNET',
              chainEpoch: EPOCH,
              eventId: id(i, LEDGER + 1),
              contractId: i % 3 ? TAB : OTHER_CONTRACT,
              ledger: LEDGER + 1,
              ledgerCloseTime: T0 / 1000,
              txHash: 'ab'.repeat(32),
              type: 'deposited',
              topics: ['deposited', READER],
              data: { amount: '1', balance_after: String(i + 1) },
              handled: i < 4 ? 'pending' : 'error',
            })
        })
      },
      async (world) => {
        const { redispatch, returnErrors, pollEvents } = internal.chain.indexer
        await world.job(() => world.t.mutation(redispatch, {}))
        await world.job(() => world.t.mutation(returnErrors, { apply: true }))
        await world.job(() => world.t.action(pollEvents, {}))
      }
    ),
  'index: a position older than the node keeps, then a replay': () =>
    traced(twoTips, async (world) => {
      world.net.oldest = LEDGER + 5
      await world.job(poll(world))
      await world.job(() =>
        world.t.mutation(internal.chain.indexer.replayFrom, {
          fromLedger: LEDGER + 10,
        })
      )
      await world.job(() =>
        world.t.mutation(internal.chain.indexer.replayFrom, {
          fromLedger: LEDGER + 10,
          gapBackfilled: true,
        })
      )
      await world.job(poll(world))
    }),
  'index: a network that started again': () =>
    traced(twoTips, async (world) => {
      world.net.ledger = LEDGER - 5_000
      world.net.oldest = LEDGER - 6_000
      await world.job(poll(world))
      await world.job(poll(world))
    }),
  'settle: ended windows, a closing tab, a parked pair and a bad voucher': () =>
    traced(
      async (t) => {
        await twoTips(t)
        const [good, other] = [
          await pairOf(t, WRITER),
          await pairOf(t, OTHER_WRITER),
        ]
        await copies(t, good, 1, { settleBy: LEDGER - 1 })
        await copies(t, good, 1, { settleQueue: 'ready', signature: '00' })
        await copies(t, other, 1, parked(T0))
        await run(t, async ({ db }) => {
          await db.patch(good.tabAccountId, { status: 'CLOSING' })
          await db.patch(other._id, { settleBy: LEDGER + EXPIRING_LEDGERS })
        })
      },
      async (world) => {
        world.net.poisoned.add(OTHER_WRITER)
        await threeRuns(world)
      }
    ),
  'settle: a full batch, then the runs that follow it': () =>
    traced(
      async (t) => {
        await twoTips(t)
        await copies(t, await pairOf(t, WRITER), 34, {})
      },
      async (world) => {
        await world.job(settle(world))
      }
    ),
  'settle: an open transaction that lands': () =>
    traced(twoTips, async (world) => {
      const open = await leftOpen(world)
      await world.net.land(open.txHash!)
      world.later(60_000)
      await world.job(settle(world))
    }),
  'settle: an open transaction that fails': () =>
    traced(twoTips, async (world) => {
      const open = await leftOpen(world)
      await world.net.land(open.txHash!, 'FAILED')
      world.later(60_000)
      await world.job(settle(world))
    }),
  'settle: an open transaction that is sent again, then expires': () =>
    traced(twoTips, async (world) => {
      await leftOpen(world)
      world.net.stuck = true
      for (const ms of [60_000, 200_000, 60_000]) {
        world.later(ms)
        await world.job(settle(world))
      }
    }),
  'settle: an open transaction past its time with a failing lookup': () =>
    traced(twoTips, async (world) => {
      await leftOpen(world)
      world.later(600_000)
      world.net.fault = { nth: world.net.asked + 2, kind: 'fail' }
      await world.job(settle(world))
    }),
  'settle: a record that was never sent': () =>
    traced(
      async (t) => {
        await twoTips(t)
        const [pair] = await vouchers(t)
        await t.mutation(internal.tabSettlement.begin, {
          voucherIds: [pair!._id],
          cumulatives: [pair!.cumulative],
          submitter: 'localKey',
          maxTime: Math.floor(Date.now() / 1000) + 300,
        })
      },
      async (world) => {
        await world.job(settle(world))
      }
    ),
  'settle: a run asked for while another holds the lease': () =>
    traced(twoTips, async (world) => {
      await world.job(() =>
        world.t.mutation(internal.tabSettlement.acquireSettlerLease, {
          holder: 'another run',
        })
      )
      await world.job(settle(world, { requested: true }))
    }),
  'settle: on hold': () =>
    traced(twoTips, async (world) => {
      vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', 'off')
      await world.job(settle(world))
      world.later(7_200_000)
      await world.job(settle(world))
    }),
  "settle: the operator's sweep and the parked pairs": () =>
    traced(
      async (t) => {
        await twoTips(t)
        const pair = await pairOf(t, WRITER)
        await copies(t, pair, 2, { settleBy: LEDGER - 1 })
        await copies(t, pair, 2, parked(T0 + 9_000_000))
      },
      async ({ t, job }) => {
        await job(() => t.query(internal.tabSettlement.parkedPairs, {}))
        await job(() => t.mutation(internal.tabs.sweepUnpaid, {}))
      }
    ),
  'reconcile: the automatic job': () =>
    traced(
      fenced({ autoTries: 1, autoAt: T0 - 900, autoDue: T0 - 5 }),
      async ({ t, job }) => {
        vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
        await job(() =>
          t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
        )
        await job(() => t.finishAllScheduledFunctions(vi.runAllTimers))
        await job(() =>
          t.query(internal.chain.tabReconcile.listReconcileRequired, {})
        )
      }
    ),
}

/** The populations for which the code differs on purpose. */
export const CHANGED = {
  selection: 'settle: rows of an older epoch fill the ranges of the selection',
  parked: 'settle: due parked rows of an older epoch fill the range',
  landed: 'settle: an open transaction of another contract that has landed',
  neverSent: 'settle: a record of another contract that was never sent',
  outlived: 'settle: an open transaction of another contract past its time',
  outlivedLanded: 'settle: one past its time that has landed',
  outlivedUnanswered: 'settle: one past its time whose lookup fails',
  outlivedUnnamed: 'settle: one past its time that names no contract',
  twoAccounts: 'settle: a reader with an account in each of two contracts',
  fence: 'reconcile: a fenced account of another contract',
} as const

/** Those in which a run stores the end of a hold (`holdEndedAt`). */
export const OUTLIVED: readonly string[] = [
  CHANGED.outlived,
  CHANGED.outlivedLanded,
  CHANGED.outlivedUnanswered,
  CHANGED.outlivedUnnamed,
]

const strip = <R extends { _id: unknown; _creationTime: number }>({
  _id,
  _creationTime,
  ...row
}: R) => row

/**
 * The first pair of `twoTips` moves to another contract, with the account it
 * is in, and the second one gets an account of the run's own contract.
 * `reader` is the one of the account that moved.
 */
const movedPair = (
  t: T,
  reader: string,
  over: Partial<Doc<'tabVouchers'>> = {}
) =>
  run(t, async ({ db }) => {
    const [first, second] = await db.query('tabVouchers').collect()
    const account = (await db.get(first!.tabAccountId))!
    const key = (await db.query('tabSessionKeys').first())!
    const tabAccountId = await db.insert('tabAccounts', strip(account))
    await db.insert('tabSessionKeys', { ...strip(key), tabAccountId })
    await db.patch(second!._id, { tabAccountId })
    const of = { tabContractId: OTHER_CONTRACT, readerAddress: reader }
    await db.patch(account._id, of)
    await db.patch(first!._id, { ...of, ...over })
    return first!
  })

const ELSEWHERE = 'ee'.repeat(32)

/**
 * Three runs that find a settlement of another contract open, of another
 * reader's pair, with a due pair of their own beside it. Its time ends
 * `seconds` after the first run starts.
 */
const openElsewhere =
  (
    of: { seconds: number; sent?: boolean; named?: boolean },
    before: (net: Net) => unknown = () => {}
  ) =>
  () =>
    traced(
      async (t) => {
        await twoTips(t)
        const pair = await movedPair(t, AUTHOR)
        const { sent = true, named = true } = of
        await run(t, async ({ db }) => {
          const settlementId = await db.insert('tabSettlements', {
            network: 'TESTNET',
            chainEpoch: EPOCH,
            ...(named ? { tabContractId: OTHER_CONTRACT } : {}),
            submitter: 'localKey',
            ...(sent
              ? {
                  reference: ELSEWHERE,
                  txHash: ELSEWHERE,
                  envelopeXdr: 'AAAA',
                }
              : {}),
            maxTime: Math.floor(Date.now() / 1000) + of.seconds,
            voucherIds: [pair._id],
            cumulatives: [pair.cumulative],
            gross: '0',
            fee: '0',
            status: sent ? 'SUBMITTED' : 'PREPARED',
            attempts: 0,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          })
          await db.patch(pair._id, { settleQueue: 'inflight', settlementId })
        })
      },
      async (world) => {
        await before(world.net)
        await threeRuns(world)
      }
    )
const lands = (net: Net) => net.land(ELSEWHERE)

const DIFFERENT: Record<
  (typeof CHANGED)[keyof typeof CHANGED],
  () => Promise<Trace>
> = {
  [CHANGED.selection]: () =>
    traced(
      async (t) => {
        await twoTips(t)
        await copies(t, await pairOf(t, WRITER), SELECTION_SCAN, {
          ...ofOlderEpoch,
          settleBy: LEDGER + 30,
          oldestUnsettledAt: T0 - 9_000,
        })
      },
      async (world) => {
        await world.job(settle(world))
      }
    ),
  [CHANGED.parked]: () =>
    traced(
      async (t) => {
        await twoTips(t)
        const pair = await pairOf(t, WRITER)
        await run(t, ({ db }) => db.patch(pair._id, parked(T0)))
        await copies(t, pair, PARK_RETURNS_PER_RUN, {
          ...ofOlderEpoch,
          ...parked(T0 - 1),
        })
      },
      async (world) => {
        await world.job(() =>
          world.t.mutation(internal.tabSettlement.returnParked, {
            now: Date.now(),
          })
        )
      }
    ),
  [CHANGED.landed]: openElsewhere({ seconds: 60 }, lands),
  [CHANGED.neverSent]: openElsewhere({ seconds: -100, sent: false }),
  [CHANGED.outlived]: openElsewhere({ seconds: -100 }),
  [CHANGED.outlivedLanded]: openElsewhere({ seconds: -100 }, lands),
  [CHANGED.outlivedUnanswered]: openElsewhere({ seconds: -100 }, (net) =>
    net.unanswered.add(ELSEWHERE)
  ),
  [CHANGED.outlivedUnnamed]: openElsewhere({ seconds: -100, named: false }),
  [CHANGED.twoAccounts]: () =>
    traced(async (t) => {
      await twoTips(t)
      const [pair] = await vouchers(t)
      await movedPair(t, READER, {
        paidOnChain: pair!.cumulative,
        settleQueue: 'done',
        unsettled: false,
      })
    }, threeRuns),
  [CHANGED.fence]: () =>
    traced(
      async (t) => {
        await fenced({ autoTries: 1, autoAt: T0 - 900, autoDue: T0 - 5 })(t)
        await movedPair(t, AUTHOR)
      },
      async ({ t, job }) => {
        const { reconcileFenced, listReconcileRequired } =
          internal.chain.tabReconcile
        vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
        await job(() => t.query(listReconcileRequired, {}))
        await job(() => t.mutation(reconcileFenced, {}))
        await job(() => t.finishAllScheduledFunctions(vi.runAllTimers))
        await job(() => t.query(listReconcileRequired, {}))
      }
    ),
}

/** Every scenario by name. */
export function scenarios(): Record<string, () => Promise<Trace>> {
  const all: Record<string, () => Promise<Trace>> = {}
  for (const [name, { requests, scenario }] of Object.entries(JOBS)) {
    all[name] = async () => {
      const trace = await scenario()
      const { length } = trace.runs[0]!.rpc
      if (length !== requests)
        throw new Error(`${name} made ${length} requests, not ${requests}`)
      return trace
    }
    for (let nth = 1; nth <= requests; nth++)
      for (const kind of ['fail', 'stall'] as const)
        all[`${name}: ${kind} at request ${nth}`] = () =>
          scenario({ nth, kind })
  }
  return { ...all, ...SINGLE, ...DIFFERENT }
}

/** The settings a scenario needs beside those of `withTabEnv`. */
export function scenarioEnv() {
  vi.stubEnv('BALANCE_CONTRACTS', undefined)
  vi.stubEnv('STELLAR_RPC_URL', 'https://no-list.invalid')
  vi.stubEnv('CORE_CONTRACT_ID', SNAPSHOT_CORE)
  vi.stubEnv('INDEXER_START_LEDGER', String(LEDGER))
  vi.stubEnv('TAB_WITHDRAW_ENABLED', 'false')
}
