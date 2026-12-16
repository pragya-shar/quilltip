/// <reference types="vite/client" />
/**
 * The indexer on a deployment that lists a second balance contract. The run
 * reads its own contracts first, from its own position; the USDC contract
 * has a position of its own, and no fault of it or of the list changes what
 * the run does for XLM.
 */
import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nativeToScVal } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import {
  FOLLOW_FIRST_MARGIN_LEDGERS,
  FOLLOW_LAST_PAGE_MS,
  FOLLOW_MAX_PAGES,
  FOLLOW_START_MS,
} from '../../convex/chain/indexer'
import {
  RpcError,
  withinMs,
  type RawRpcEvent,
} from '../../convex/lib/chain/rpc'
import { SNAPSHOT_CORE, rpcEventId } from './coreEvents'
import { fakeRpcFetch } from './fixtures'
import {
  EPOCH,
  LEDGER,
  READER,
  T0,
  TAB,
  XLM,
  ev,
  modules,
  seed,
  type T,
} from './tab-kit'
import {
  BAD_LISTS,
  LIST,
  UNLISTED,
  USDC_TAB,
  addPair,
  errors,
  logged,
  nameOf,
  pass,
  run,
  voucherOf,
  withTwoContracts,
} from './two-contract-kit'

withTwoContracts()

const START = LEDGER - 1_000

beforeEach(() => {
  vi.stubEnv('CORE_CONTRACT_ID', SNAPSHOT_CORE)
  vi.stubEnv('INDEXER_START_LEDGER', String(START))
})

type Page = { contracts: string[]; from: number | string; at: number }

/** `getEvents` as Stellar RPC answers it, with a price in time per call. */
function fakeChain() {
  const state = {
    events: [] as RawRpcEvent[],
    latest: LEDGER + 100,
    oldest: LEDGER - 50_000,
    scan: 10_000,
    healthMs: 0,
    pageMs: { xlm: 0, usdc: 0 } as Record<string, number>,
    /** Contracts whose `getEvents` answers with this HTTP status. */
    fails: {} as Record<string, number>,
    /** Contracts whose `getEvents` never answers. */
    hangs: new Set<string>(),
    pages: [] as Page[],
    methods: [] as string[],
  }
  const window = () => ({
    latestLedger: state.latest,
    latestLedgerCloseTime: String(Math.floor(T0 / 1000)),
    oldestLedger: state.oldest,
    oldestLedgerCloseTime: '1795000000',
  })
  vi.stubGlobal(
    'fetch',
    fakeRpcFetch(async (method, params) => {
      state.methods.push(method)
      if (method === 'getHealth') {
        pass(state.healthMs)
        return {
          status: 'healthy',
          ...window(),
          ledgerRetentionWindow: 120_960,
        }
      }
      if (method === 'simulateTransaction')
        return {
          latestLedger: state.latest,
          results: [
            { xdr: nativeToScVal(250, { type: 'u32' }).toXdr('base64') },
          ],
        }
      const p = params as {
        startLedger?: number
        pagination?: { cursor?: string; limit?: number }
        filters: Array<{ contractIds: string[] }>
      }
      const contracts = p.filters.flatMap((f) => f.contractIds)
      const name = contracts.includes(USDC_TAB) ? 'usdc' : 'xlm'
      const after = p.pagination?.cursor
      state.pages.push({
        contracts,
        from: after ?? p.startLedger!,
        at: Date.now() - T0,
      })
      pass(state.pageMs[name]!)
      if (state.hangs.has(name)) return new Promise(() => {})
      if (state.fails[name]) return { httpStatus: state.fails[name] }
      const from = after
        ? Number(BigInt(after.split('-')[0]!) >> BigInt(32))
        : p.startLedger!
      const end = Math.min(from + state.scan, state.latest + 1)
      const limit = p.pagination?.limit ?? 100
      const events = state.events
        .filter((e) => contracts.includes(e.contractId))
        .filter((e) => e.ledger >= from && e.ledger < end)
        .filter((e) => !after || e.id > after)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, limit)
      return {
        events,
        cursor:
          events.length === limit
            ? events[limit - 1]!.id
            : rpcEventId(end - 1, 0xfffff, 0xfff, 4294967295),
        ...window(),
      }
    })
  )
  return state
}

const poll = (t: T) => t.action(internal.chain.indexer.pollEvents, {})

const on = (contract: string, event: RawRpcEvent): RawRpcEvent => ({
  ...event,
  contractId: contract,
})

const state = (t: T) =>
  run(t, async ({ db }) => ({
    xlm: await db.query('chainCursor').first(),
    usdc: await db.query('tabContractCursors').collect(),
    leases: (await db.query('chainLeases').collect()).map((l) => l.name).sort(),
    events: (await db.query('chainEvents').collect()).map((e) => [
      nameOf(e.contractId),
      e.ledger,
      e.handled,
    ]),
    accounts: (await db.query('tabAccounts').collect()).map((a) => [
      nameOf(a.tabContractId),
      a.confirmedBalance,
    ]),
  }))

async function seeded() {
  const t: T = convexTest(schema, modules)
  await seed(t, { open: false })
  await run(t, async ({ db }) => {
    await db.delete((await db.query('chainCursor').first())!._id)
  })
  return t
}

const DEPOSITS = [
  ev.deposited(READER, XLM, XLM, { ledger: LEDGER + 10 }),
  on(USDC_TAB, ev.deposited(READER, XLM, XLM + XLM, { ledger: LEDGER + 11 })),
  on(UNLISTED, ev.deposited(READER, XLM, XLM, { ledger: LEDGER + 12 })),
]

/** The USDC position as an earlier run left it. */
const usdcAt = (t: T, over: Record<string, unknown>) =>
  run(t, ({ db }) =>
    db.insert('tabContractCursors', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: USDC_TAB,
      firstLedger: LEDGER - 40_000,
      lastLedger: LEDGER,
      lastLedgerCloseTime: T0 / 1000,
      latestLedger: LEDGER,
      oldestLedger: LEDGER - 50_000,
      lagLedgers: 0,
      status: 'OK',
      updatedAt: T0,
      ...over,
    })
  )

/** Event rows that wait, or that failed, as earlier runs stored them. */
const store = (
  t: T,
  contract: string,
  handled: 'pending' | 'error',
  count: number,
  first: number
) =>
  run(t, async ({ db }) => {
    for (let i = 0; i < count; i++)
      await db.insert('chainEvents', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        eventId: rpcEventId(first + i, 1, 0, 0),
        contractId: contract,
        ledger: first + i,
        ledgerCloseTime: T0 / 1000,
        txHash: 'ab'.repeat(32),
        type: 'deposited',
        topics: ['deposited', READER],
        data: { amount: '1', balance_after: String(i + 1) },
        handled,
      })
  })

// ---------------------------------------------------------------------------

describe('a run with a second contract listed', () => {
  it('reads each contract by itself, XLM first, and stores each event for its own contract', async () => {
    const t = await seeded()
    const chain = fakeChain()
    chain.events = DEPOSITS
    expect(await poll(t)).toEqual({
      status: 'ok',
      pages: 1,
      stored: 1,
      duplicates: 0,
      lastLedger: LEDGER + 100,
    })
    expect(chain.pages.map((p) => p.contracts)).toEqual([
      [SNAPSHOT_CORE, TAB],
      [USDC_TAB],
    ])
    const after = await state(t)
    expect(after.events).toEqual([
      ['xlm', LEDGER + 10, 'done'],
      ['usdc', LEDGER + 11, 'done'],
    ])
    expect(after.accounts).toEqual([
      ['xlm', XLM.toString()],
      ['usdc', (XLM + XLM).toString()],
    ])
    for (const position of [after.xlm, after.usdc[0]])
      expect(position).toMatchObject({
        lastLedger: LEDGER + 100,
        status: 'OK',
        chainEpoch: EPOCH,
      })
    expect(after.usdc).toMatchObject([{ tabContractId: USDC_TAB }])
    expect(after.leases).toEqual(['indexer'])
  })

  it('goes on from its own position, whatever the other one is', async () => {
    const t = await seeded()
    const chain = fakeChain()
    await poll(t)
    const usdcCursor = (await state(t)).usdc[0]!.cursor
    chain.latest += 12
    chain.events = [
      on(USDC_TAB, ev.deposited(READER, XLM, XLM, { ledger: LEDGER + 105 })),
    ]
    chain.fails.xlm = 503
    errors()
    expect(await poll(t)).toEqual({ status: 'skipped', reason: 'rpc_error' })
    const after = await state(t)
    expect(chain.pages.at(-1)).toMatchObject({
      contracts: [USDC_TAB],
      from: usdcCursor,
    })
    // XLM failed and USDC went on.
    expect(after.xlm).toMatchObject({ lastLedger: LEDGER + 100 })
    expect(after.xlm!.lastError).toBeDefined()
    expect(after.usdc[0]).toMatchObject({ lastLedger: LEDGER + 112 })
    expect(after.usdc[0]!.lastError).toBeUndefined()
    expect(after.accounts).toEqual([['usdc', XLM.toString()]])
  })

  it('changes nothing of the XLM run when the USDC read fails, and logs the contract', async () => {
    const outcome = async (fails: number | null) => {
      vi.setSystemTime(T0)
      const t = await seeded()
      const chain = fakeChain()
      chain.events = DEPOSITS
      await usdcAt(t, { cursor: rpcEventId(LEDGER, 0, 0, 0) })
      if (fails) chain.fails.usdc = fails
      const result = await poll(t)
      const { usdc, xlm, ...rest } = await state(t)
      return {
        result,
        xlm: { ...xlm, _id: '', _creationTime: 0 },
        events: rest.events.filter(([name]) => name === 'xlm'),
        leases: rest.leases,
        usdc: usdc[0]!,
      }
    }
    const { usdc: _well, ...well } = await outcome(null)
    const spy = errors()
    const { usdc, ...failed } = await outcome(503)
    expect(failed).toEqual(well)
    expect(usdc.lastLedger).toBe(LEDGER)
    expect(usdc.lastError).toContain('503')
    expect(logged(spy)).toEqual([
      {
        code: 'CHAIN_INDEXER_RUN_FAILED',
        tabContractId: USDC_TAB,
        message: usdc.lastError,
      },
    ])
  })

  it('does not follow USDC when the network itself answers as after a reset', async () => {
    const t = await seeded()
    const chain = fakeChain()
    await poll(t)
    chain.latest = LEDGER - 5_000
    const before = (await state(t)).usdc
    chain.pages = []
    errors()
    await poll(t)
    expect((await state(t)).xlm).toMatchObject({ status: 'RESET_DETECTED' })
    expect(chain.pages).toEqual([])
    expect((await state(t)).usdc).toEqual(before)
  })

  it('stops USDC alone when its position is older than RPC keeps', async () => {
    const t = await seeded()
    const chain = fakeChain()
    await usdcAt(t, {
      lastLedger: chain.oldest - 10,
      cursor: rpcEventId(chain.oldest - 10, 0, 0, 0),
    })
    const spy = errors()
    expect(await poll(t)).toMatchObject({ status: 'ok' })
    const after = await state(t)
    expect(after.xlm).toMatchObject({ status: 'OK' })
    expect(after.usdc).toMatchObject([
      {
        status: 'BEHIND_RETENTION',
        lastLedger: chain.oldest - 10,
        statusReason: `start_${chain.oldest - 10}_before_oldest_${chain.oldest}`,
      },
    ])
    expect(chain.pages.map((p) => p.contracts)).toEqual([[SNAPSHOT_CORE, TAB]])
    expect(logged(spy)).toMatchObject([
      { code: 'CHAIN_INDEXER_BEHIND_RETENTION', tabContractId: USDC_TAB },
    ])
  })

  it('goes on from the oldest ledger that RPC keeps', async () => {
    const t = await seeded()
    const chain = fakeChain()
    chain.oldest = LEDGER - 10_000
    const cursor = rpcEventId(chain.oldest, 0, 0, 0)
    await usdcAt(t, { lastLedger: chain.oldest, cursor })
    await poll(t)
    expect(chain.pages[1]).toMatchObject({
      contracts: [USDC_TAB],
      from: cursor,
    })
    expect((await state(t)).usdc).toMatchObject([
      { status: 'OK', lastLedger: chain.latest },
    ])
  })

  it('reads a new contract from the oldest ledger RPC keeps, over a few runs, with no alert', async () => {
    vi.stubEnv('INDEXER_START_LEDGER', String(LEDGER - 100_000))
    const t = await seeded()
    const chain = fakeChain()
    chain.oldest = LEDGER - 80_000
    // XLM has its position already.
    await run(t, ({ db }) =>
      db.insert('chainCursor', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        cursor: rpcEventId(LEDGER, 0, 0, 0),
        lastLedger: LEDGER,
        lastLedgerCloseTime: T0 / 1000,
        latestLedger: LEDGER,
        oldestLedger: LEDGER - 80_000,
        lagLedgers: 0,
        status: 'OK',
        updatedAt: T0,
      })
    )
    const early = on(
      USDC_TAB,
      ev.deposited(READER, XLM, XLM, { ledger: chain.oldest + 200 })
    )
    chain.events = [early]
    const spy = errors()
    await poll(t)
    const usdcPages = () => chain.pages.filter((p) => p.contracts.length === 1)
    expect(usdcPages()).toHaveLength(FOLLOW_MAX_PAGES)
    expect(usdcPages()[0]!.from).toBe(
      chain.oldest + FOLLOW_FIRST_MARGIN_LEDGERS
    )
    expect((await state(t)).usdc).toMatchObject([
      {
        firstLedger: chain.oldest + FOLLOW_FIRST_MARGIN_LEDGERS,
        lastLedger: 0,
        status: 'LAGGING',
        statusReason: 'first_read',
      },
    ])
    expect((await state(t)).accounts).toEqual([['usdc', XLM.toString()]])
    await poll(t)
    expect(usdcPages().length).toBeLessThan(2 * FOLLOW_MAX_PAGES)
    const done = (await state(t)).usdc[0]!
    expect(done).toMatchObject({
      firstLedger: chain.oldest + FOLLOW_FIRST_MARGIN_LEDGERS,
      lastLedger: LEDGER + 100,
      status: 'OK',
    })
    expect(done.statusReason).toBeUndefined()
    expect(logged(spy)).toEqual([])
  })

  it('stores where the first read starts before it asks for a page, and starts there later', async () => {
    const t = await seeded()
    const chain = fakeChain()
    chain.fails.usdc = 503
    errors()
    await poll(t)
    const position = {
      tabContractId: USDC_TAB,
      firstLedger: START,
      lastLedger: 0,
      status: 'LAGGING',
      statusReason: 'first_read',
      lastError: expect.stringContaining('503'),
    }
    expect((await state(t)).usdc).toMatchObject([position])
    // Ledgers go by, and the setting moves: the read still starts there.
    chain.latest += 500
    chain.fails = {}
    chain.pages = []
    vi.stubEnv('INDEXER_START_LEDGER', String(LEDGER + 300))
    await poll(t)
    expect(chain.pages[1]).toMatchObject({ contracts: [USDC_TAB], from: START })
    expect((await state(t)).usdc).toMatchObject([
      { firstLedger: START, lastLedger: LEDGER + 600, status: 'OK' },
    ])
  })

  it('starts no read after the latest ledger', async () => {
    vi.stubEnv('INDEXER_START_LEDGER', String(LEDGER + 5_000))
    const t = await seeded()
    const chain = fakeChain()
    errors()
    await poll(t)
    expect((await state(t)).usdc).toMatchObject([{ firstLedger: chain.latest }])
  })

  it('keeps a pair open whose payment is in a ledger before the first one it read', async () => {
    const t = await seeded()
    const chain = fakeChain()
    const amount = XLM
    const pair = await addPair(t, USDC_TAB, {
      amount,
      ageMs: 20 * 86_400_000,
      settleBy: LEDGER - 10,
    })
    // A later pair: every ledger since its receipt is read.
    const later = await addPair(t, USDC_TAB, { settleBy: LEDGER - 10 })
    // Paid on the contract, in a ledger RPC no longer serves.
    const paid = on(
      USDC_TAB,
      ev.tabSettled(
        {
          reader: pair.reader,
          writer: pair.writer,
          cumulative: amount,
          paidAfter: amount,
          gross: amount,
        },
        { ledger: chain.oldest - 100 }
      )
    )
    chain.events = [paid]
    await poll(t)
    expect((await state(t)).usdc).toMatchObject([
      { status: 'OK', lastLedger: LEDGER + 100 },
    ])
    await run(t, async ({ db }) => {
      const row = (await db.query('tabContractCursors').first())!
      await db.patch(later.voucherId, {
        oldestUnsettledAt: Math.ceil(row._creationTime),
      })
    })
    const sweep = () =>
      t.mutation(internal.tabSettlement.sweepExpired, {
        ledger: chain.latest,
        tabContractId: USDC_TAB,
      })
    expect(await sweep()).toEqual({ closed: 1, more: false, uncovered: 1 })
    expect((await voucherOf(t, pair)).state).toBe('ACTIVE')
    expect((await voucherOf(t, later)).state).toBe('UNPAID')
    // The backfill of those ledgers brings the payment.
    errors()
    await t.mutation(internal.chain.indexer.ingestBackfill, {
      inChainOrder: true,
      events: [paid],
    })
    expect(await voucherOf(t, pair)).toMatchObject({
      paidOnChain: amount.toString(),
      settleQueue: 'done',
    })
    expect(await sweep()).toEqual({ closed: 0, more: false, uncovered: 0 })
  })

  it('protects the pairs of a contract that leaves the list before its first page', async () => {
    const t = await seeded()
    const chain = fakeChain()
    const usdc = await addPair(t, USDC_TAB, { settleBy: LEDGER - 10 })
    // The run is too late for a page.
    chain.healthMs = FOLLOW_START_MS
    await poll(t)
    expect(chain.pages).toHaveLength(1)
    vi.stubEnv('BALANCE_CONTRACTS', '')
    expect(
      await t.mutation(internal.tabSettlement.sweepExpired, {
        ledger: LEDGER + 100,
      })
    ).toEqual({ closed: 0, more: false })
    expect((await voucherOf(t, usdc)).state).toBe('ACTIVE')
  })

  it.each([
    ['with the list', LIST],
    ['without it', ''],
  ])('reads up to ten pages for XLM in one run, %s', async (_how, list) => {
    vi.stubEnv('BALANCE_CONTRACTS', list)
    const t = await seeded()
    const chain = fakeChain()
    // 1,101 ledgers: twelve pages.
    chain.scan = 100
    expect(await poll(t)).toMatchObject({ pages: 10, lastLedger: null })
    expect(await poll(t)).toMatchObject({ pages: 2, lastLedger: LEDGER + 100 })
    expect(chain.pages.filter((p) => p.contracts.includes(TAB))).toHaveLength(
      12
    )
  })
})

// ---------------------------------------------------------------------------

describe('the time the USDC read may take', () => {
  const timed = async (healthMs: number, usdcMs: number) => {
    vi.setSystemTime(T0)
    const t = await seeded()
    const chain = fakeChain()
    chain.healthMs = healthMs
    chain.pageMs.usdc = usdcMs
    // Every page is full of ledgers and none reaches the latest one.
    chain.scan = 10
    await usdcAt(t, { cursor: rpcEventId(LEDGER, 0, 0, 0) })
    await run(t, async ({ db }) => {
      const { _id, _creationTime, tabContractId, firstLedger, ...row } =
        (await db.query('tabContractCursors').first())!
      await db.insert('chainCursor', {
        ...row,
        cursor: rpcEventId(LEDGER + 95, 0, 0, 0),
        lastLedger: LEDGER + 95,
      })
    })
    expect(await poll(t)).toMatchObject({ status: 'ok' })
    return chain.pages
      .filter((p) => p.contracts.includes(USDC_TAB))
      .map((p) => p.at)
  }

  it('starts before 25 seconds of the run, or waits for the next', async () => {
    expect(await timed(FOLLOW_START_MS - 1, 0)).toHaveLength(FOLLOW_MAX_PAGES)
    expect(await timed(FOLLOW_START_MS, 0)).toEqual([])
    expect(FOLLOW_START_MS).toBe(25_000)
  })

  it('asks for no page at 35 seconds, and for five pages at most', async () => {
    expect(FOLLOW_LAST_PAGE_MS).toBe(35_000)
    expect(await timed(20_000, 7_500)).toEqual([20_000, 27_500])
    expect(await timed(20_000, 7_499)).toEqual([20_000, 27_499, 34_998])
    expect(await timed(0, 1_000)).toEqual([0, 1_000, 2_000, 3_000, 4_000])
  })

  it('gives up a page RPC never answers after 10 seconds, and XLM keeps its result', async () => {
    const t = await seeded()
    const chain = fakeChain()
    chain.hangs.add('usdc')
    const spy = errors()
    let result: unknown
    const running = poll(t).then((r) => {
      result = r
    })
    while (chain.pages.length < 2) await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(result).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await running
    expect(result).toMatchObject({ status: 'ok', lastLedger: LEDGER + 100 })
    expect(logged(spy)).toMatchObject([
      { code: 'CHAIN_INDEXER_RUN_FAILED', tabContractId: USDC_TAB },
    ])
    expect((await state(t)).leases).toEqual(['indexer'])
  })

  it('withinMs answers with the call, its error, or a transient error in time', async () => {
    await expect(withinMs(Promise.resolve(7), 5, 'x')).resolves.toBe(7)
    await expect(
      withinMs(Promise.reject(new Error('no')), 5, 'x')
    ).rejects.toThrow('no')
    expect(vi.getTimerCount()).toBe(0)
    const late = withinMs(new Promise(() => {}), 5_000, 'getHealth')
    const caught = late.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(5_000)
    const error = await caught
    expect(error).toBeInstanceOf(RpcError)
    expect(error).toMatchObject({ kind: 'transient' })
  })
})

// ---------------------------------------------------------------------------

describe('a list that is absent or not valid', () => {
  const outcome = async (list: string) => {
    vi.setSystemTime(T0)
    vi.stubEnv('BALANCE_CONTRACTS', list)
    const t = await seeded()
    const chain = fakeChain()
    chain.events = DEPOSITS
    const result = await poll(t)
    const { leases, xlm, ...rows } = await state(t)
    return {
      leases,
      same: {
        result,
        rows,
        xlm: { ...xlm, _id: '', _creationTime: 0 },
        methods: chain.methods,
        pages: chain.pages,
      },
    }
  }

  it('leaves the XLM run as it is: the same calls, rows and result', async () => {
    const spy = errors()
    const alone = await outcome('')
    expect(alone.same.result).toMatchObject({ status: 'ok', stored: 1 })
    expect(alone.same.methods).toEqual([
      'getHealth',
      'simulateTransaction',
      'getEvents',
    ])
    expect(alone.same.rows.usdc).toEqual([])
    expect(alone.leases).toEqual(['indexer'])
    expect(spy).not.toHaveBeenCalled()
    for (const list of BAD_LISTS) {
      const bad = await outcome(list)
      expect(bad.same, list).toEqual(alone.same)
      // One row remembers which value was logged.
      expect(bad.leases, list).toEqual(['balance-contracts', 'indexer'])
    }
    expect(logged(spy).map((l) => l.code)).toEqual(
      BAD_LISTS.map(() => 'CHAIN_BALANCE_CONTRACTS_INVALID')
    )
  })

  it('is logged once for a value, not on every run, and never with the value', async () => {
    const t = await seeded()
    fakeChain()
    const spy = errors()
    const mark = () =>
      run(t, async ({ db }) =>
        (await db.query('chainLeases').collect()).find(
          (l) => l.name === 'balance-contracts'
        )
      )
    const pollWith = async (list: string) => {
      vi.stubEnv('BALANCE_CONTRACTS', list)
      spy.mockClear()
      await poll(t)
      return logged(spy).map((l) => l.code)
    }
    const once = ['CHAIN_BALANCE_CONTRACTS_INVALID']
    expect(await pollWith('')).toEqual([])
    expect(await pollWith(LIST)).toEqual([])
    // A valid first list leaves no mark.
    expect(await mark()).toBeNull()
    expect(await pollWith('usdc:secret-looking-value')).toEqual(once)
    const line = JSON.stringify(logged(spy))
    for (const part of ['usdc', 'secret', 'looking', 'value'])
      expect(line + JSON.stringify(await mark())).not.toContain(part)
    // Nor its length, nor the mark that stands for it.
    expect(logged(spy)).toEqual([
      {
        code: 'CHAIN_BALANCE_CONTRACTS_INVALID',
        message:
          'BALANCE_CONTRACTS is not a valid list. Only TAB_CONTRACT_ID is followed.',
      },
    ])
    const first = await mark()
    expect(await pollWith('usdc:secret-looking-value')).toEqual([])
    expect(await mark()).toEqual(first)
    expect(await pollWith('another bad value')).toEqual(once)
    // Mended, then broken the same way: logged again.
    expect(await pollWith(LIST)).toEqual([])
    expect(await pollWith('another bad value')).toEqual(once)
    // Taken away: nothing is read, and the mark stays as it is.
    const last = await mark()
    expect(await pollWith('')).toEqual([])
    expect(await mark()).toEqual(last)
  })

  it('stops following a contract that leaves the list, and goes on from its position when it is back', async () => {
    const t = await seeded()
    const chain = fakeChain()
    await poll(t)
    const before = (await state(t)).usdc
    vi.stubEnv('BALANCE_CONTRACTS', '')
    chain.latest += 10
    chain.events = [
      on(USDC_TAB, ev.deposited(READER, XLM, XLM, { ledger: LEDGER + 103 })),
    ]
    await poll(t)
    expect((await state(t)).usdc).toEqual(before)
    vi.stubEnv('BALANCE_CONTRACTS', LIST)
    await poll(t)
    expect((await state(t)).accounts).toEqual([['usdc', XLM.toString()]])
  })
})

// ---------------------------------------------------------------------------

describe('waiting and failed events', () => {
  const waiting = (t: T) =>
    run(t, async ({ db }) => {
      const rows = await db.query('chainEvents').collect()
      const count = (contract: string, handled: string) =>
        rows.filter((r) => r.contractId === contract && r.handled === handled)
          .length
      return {
        xlm: [count(TAB, 'pending'), count(TAB, 'error')],
        usdc: [count(USDC_TAB, 'pending'), count(USDC_TAB, 'error')],
        unlisted: [count(UNLISTED, 'pending'), count(UNLISTED, 'error')],
      }
    })

  it('of an unlisted contract take no place in the page of a listed one', async () => {
    const t = await seeded()
    await store(t, UNLISTED, 'pending', 40, LEDGER - 900)
    await store(t, TAB, 'pending', 3, LEDGER - 500)
    await store(t, USDC_TAB, 'pending', 2, LEDGER - 400)
    const page = { limit: 10 }
    expect(await t.mutation(internal.chain.indexer.redispatch, page)).toEqual({
      checked: 3,
      resolved: 3,
    })
    expect(await waiting(t)).toMatchObject({ usdc: [2, 0], unlisted: [40, 0] })
    expect(
      await t.mutation(internal.chain.indexer.redispatch, {
        ...page,
        tabContractId: USDC_TAB,
      })
    ).toEqual({ checked: 2, resolved: 2 })
    expect(await waiting(t)).toMatchObject({
      xlm: [0, 0],
      usdc: [0, 0],
      unlisted: [40, 0],
    })
  })

  it('of one listed contract take no place in the page of the other', async () => {
    const t = await seeded()
    await store(t, TAB, 'pending', 20, LEDGER - 900)
    await store(t, USDC_TAB, 'pending', 1, LEDGER - 400)
    expect(
      await t.mutation(internal.chain.indexer.redispatch, {
        limit: 5,
        tabContractId: USDC_TAB,
      })
    ).toEqual({ checked: 1, resolved: 1 })
    expect((await waiting(t)).xlm).toEqual([20, 0])
  })

  it('that failed are sent back for one contract at a time', async () => {
    const t = await seeded()
    await store(t, TAB, 'error', 2, LEDGER - 900)
    await store(t, USDC_TAB, 'error', 1, LEDGER - 400)
    errors()
    const back = (args: { tabContractId?: string }) =>
      t.mutation(internal.chain.indexer.returnErrors, { apply: true, ...args })
    await back({ tabContractId: USDC_TAB })
    expect(await waiting(t)).toMatchObject({ xlm: [0, 2], usdc: [1, 0] })
    await back({})
    expect(await waiting(t)).toMatchObject({ xlm: [2, 0], usdc: [1, 0] })
  })
})

describe('an operator call for one contract', () => {
  const calls = {
    redispatch: (t: T, tabContractId: string) =>
      t.mutation(internal.chain.indexer.redispatch, { tabContractId }),
    returnErrors: (t: T, tabContractId: string) =>
      t.mutation(internal.chain.indexer.returnErrors, { tabContractId }),
    replayFrom: (t: T, tabContractId: string) =>
      t.mutation(internal.chain.indexer.replayFrom, {
        fromLedger: LEDGER,
        tabContractId,
      }),
  }

  it.each(Object.entries(calls))(
    '%s refuses a contract that is not listed, and takes TAB_CONTRACT_ID as no contract at all',
    async (_name, call) => {
      const t = await seeded()
      fakeChain()
      errors()
      await poll(t)
      const { usdc } = await state(t)
      await expect(call(t, UNLISTED)).rejects.toThrow(/does not list/)
      await call(t, TAB)
      expect((await state(t)).usdc).toEqual(usdc)
      vi.stubEnv('BALANCE_CONTRACTS', '')
      await expect(call(t, USDC_TAB)).rejects.toThrow(/does not list/)
    }
  )

  it('replays one contract, with the same refusals, and leaves the other position', async () => {
    const t = await seeded()
    const chain = fakeChain()
    chain.events = DEPOSITS
    await poll(t)
    const { xlm } = await state(t)
    const replay = (fromLedger: number, gapBackfilled?: boolean) =>
      t.mutation(internal.chain.indexer.replayFrom, {
        fromLedger,
        tabContractId: USDC_TAB,
        ...(gapBackfilled ? { gapBackfilled } : {}),
      })
    await expect(replay(0)).rejects.toThrow(/positive/)
    await expect(replay(LEDGER + 5_000)).rejects.toThrow()
    await replay(LEDGER - 10)
    const { usdc, xlm: same } = await state(t)
    expect(same).toEqual(xlm)
    expect(usdc).toMatchObject([
      {
        startLedger: LEDGER - 10,
        status: 'OK',
        statusReason: `replay_from_${LEDGER - 10}`,
        lastLedger: LEDGER + 100,
      },
    ])
    expect(usdc[0]!.cursor).toBeUndefined()
    chain.pages = []
    expect(await poll(t)).toMatchObject({ stored: 0, duplicates: 0 })
    expect(chain.pages[1]).toMatchObject({
      contracts: [USDC_TAB],
      from: LEDGER - 10,
    })
    expect((await state(t)).accounts).toEqual([
      ['xlm', XLM.toString()],
      ['usdc', (XLM + XLM).toString()],
    ])
  })

  it('replays no contract that the indexer has not started to read', async () => {
    const t = await seeded()
    fakeChain()
    await expect(
      t.mutation(internal.chain.indexer.replayFrom, {
        fromLedger: LEDGER - 30,
        tabContractId: USDC_TAB,
        gapBackfilled: true,
      })
    ).rejects.toThrow(/has not started to read/)
    expect((await state(t)).usdc).toEqual([])
  })

  it('replays during a first read from its start, or from later once the gap is filled', async () => {
    const t = await seeded()
    const chain = fakeChain()
    chain.fails.usdc = 503
    errors()
    await poll(t)
    const replay = (fromLedger: number, gapBackfilled?: boolean) =>
      t.mutation(internal.chain.indexer.replayFrom, {
        fromLedger,
        tabContractId: USDC_TAB,
        ...(gapBackfilled ? { gapBackfilled } : {}),
      })
    await replay(START)
    await expect(replay(START + 1)).rejects.toThrow(
      new RegExp(`Ledgers ${START} to ${START} were never indexed`)
    )
    await replay(START + 1, true)
    chain.fails = {}
    chain.pages = []
    await poll(t)
    expect(chain.pages[1]).toMatchObject({ from: START + 1 })
    // The ledger it started at stays on record.
    expect((await state(t)).usdc).toMatchObject([
      { firstLedger: START, lastLedger: LEDGER + 100, status: 'OK' },
    ])
  })
})

// ---------------------------------------------------------------------------

describe('a stored page', () => {
  it('of USDC needs the lease of the run, and holds events of USDC only', async () => {
    const t = await seeded()
    const page = (holder: string) =>
      t.mutation(internal.chain.indexer.ingestPage, {
        holder,
        tabContractId: USDC_TAB,
        events: DEPOSITS,
      })
    await expect(page('nobody')).rejects.toThrow(/lease/)
    await t.mutation(internal.chain.indexer.acquireIndexerLease, {
      holder: 'me',
    })
    expect(await page('me')).toMatchObject({ stored: 1, skipped: 2 })
    expect((await state(t)).accounts).toEqual([
      ['usdc', (XLM + XLM).toString()],
    ])
  })

  it('needs a lease that holds for 90 seconds, and then goes to another run', async () => {
    const t = await seeded()
    const acquire = (holder: string) =>
      t.mutation(internal.chain.indexer.acquireIndexerLease, { holder })
    vi.setSystemTime(T0)
    expect(await acquire('me')).toBe(true)
    vi.setSystemTime(T0 + 89_000)
    expect(await acquire('another')).toBe(false)
    vi.setSystemTime(T0 + 91_000)
    expect(await acquire('another')).toBe(true)
  })

  it('that an operator brings holds events of every listed contract', async () => {
    const t = await seeded()
    expect(
      await t.mutation(internal.chain.indexer.ingestBackfill, {
        inChainOrder: true,
        events: DEPOSITS,
      })
    ).toMatchObject({ stored: 2, skipped: 1 })
    expect((await state(t)).accounts).toEqual([
      ['xlm', XLM.toString()],
      ['usdc', (XLM + XLM).toString()],
    ])
  })
})

describe('the indexer status', () => {
  it('lists the position of each contract that has its own, and nothing more without one', async () => {
    const t = await seeded()
    const chain = fakeChain()
    chain.fails.usdc = 503
    errors()
    await poll(t)
    const userId = await run(
      t,
      async ({ db }) => (await db.query('users').first())!._id
    )
    vi.stubEnv('OPS_USER_IDS', userId)
    const status = () =>
      t
        .withIdentity({ subject: `${userId}|session` })
        .query(api.chain.indexer.getIndexerStatus, {})
    const listed = { tabContractId: USDC_TAB, firstLedger: START }
    expect(await status()).toMatchObject({
      cursor: { lastLedger: LEDGER + 100 },
      balanceContracts: [
        { ...listed, status: 'LAGGING', statusReason: 'first_read' },
      ],
    })
    chain.fails = {}
    await poll(t)
    expect(await status()).toMatchObject({
      balanceContracts: [
        {
          ...listed,
          status: 'OK',
          statusReason: null,
          lastLedger: LEDGER + 100,
        },
      ],
    })
    vi.stubEnv('BALANCE_CONTRACTS', '')
    expect(await status()).not.toHaveProperty('balanceContracts')
  })
})
