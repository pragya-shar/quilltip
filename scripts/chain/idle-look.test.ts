/// <reference types="vite/client" />
// The minute's look (convex/idleLook.ts): it starts a job when the job has
// work, and only then. The rows here hold only what the questions read, so the
// tables do not check them.
import { convexTest } from 'convex-test'
import { defineSchema } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import { LOOK_MARK_MS } from '../../convex/lib/lookMark'
import { INDEX_WAIT_MS } from '../../convex/practiceStore'
import schema from '../../convex/schema'
import { CORE, TOKEN } from './fixtures'
import { tablesRead } from './fixtures/tablesRead'
import { TAB } from './tab-kit'
import { LIST, USDC_TAB, XLM_SAC } from './two-contract-kit'

const modules = import.meta.glob('../../convex/**/*.ts')
const T0 = Date.UTC(2026, 11, 27, 12, 0, 0)
const EPOCH = 'testnet-look'
const MIN = 60_000

const world = () =>
  convexTest(defineSchema(schema.tables, { schemaValidation: false }), modules)
type T = ReturnType<typeof world>

const look = (t: T) => t.mutation(internal.idleLook.look, {})
const insert = (t: T, table: string, row: Record<string, unknown>) =>
  t.run(async ({ db }) => {
    await db.insert(table as 'users', row as never)
  })

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  for (const [name, value] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    CHAIN_V2_ENABLED: 'true',
    WALLET_TIPS_ENABLED: 'true',
    CHAIN_EPOCH: EPOCH,
    CORE_CONTRACT_ID: CORE,
    TOKEN_CONTRACT_ID: TOKEN,
    NFT_AUTO_MINT_ENABLED: '',
  })) {
    vi.stubEnv(name, value)
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const submission = (row: Record<string, unknown>) => ({
  network: 'TESTNET',
  chainEpoch: EPOCH,
  contractId: CORE,
  maxTime: T0 / 1000 - 3_600,
  updatedAt: T0 - 60 * MIN,
  ...row,
})

/** Rows that are work for exactly one job. */
const WORK: Array<[job: string, table: string, row: Record<string, unknown>]> =
  [
    ...(['tips', 'highlightTips'] as const).flatMap((table) =>
      (['CONFIRMED', 'MISMATCH'] as const).map(
        (status): (typeof WORK)[number] => [
          'sync v2 tip earnings',
          table,
          { contractVersion: 'v2', status },
        ]
      )
    ),
    ...(['PREPARED', 'SUBMITTED', 'FAILED'] as const).map(
      (status): (typeof WORK)[number] => [
        'sweep wallet tips',
        'chainSubmissions',
        submission({ payerKind: 'wallet', status }),
      ]
    ),
    ...(['PREPARED', 'SUBMITTED'] as const).map(
      (status): (typeof WORK)[number] => [
        'recheck pending chain submissions',
        'chainSubmissions',
        submission({ status }),
      ]
    ),
    [
      'reconcile sponsored calls',
      'sponsoredCalls',
      { status: 'pending', updatedAt: T0 - 31_000 },
    ],
    [
      'reconcile sponsored calls',
      'sponsoredCalls',
      { status: 'submitting', updatedAt: T0 - 24 * 60 * MIN },
    ],
    [
      'recover checked adds',
      'sponsoredCalls',
      { status: 'pending', updatedAt: T0, fundingNextCheckAt: T0 - 1 },
    ],
    [
      'reconcile practice grants',
      'practiceGrants',
      { status: 'pending', updatedAt: T0 - 31_000 },
    ],
    [
      'reconcile practice grants',
      'practiceGrants',
      { status: 'sent', updatedAt: T0 - INDEX_WAIT_MS - 1 },
    ],
  ]

/** The same kinds of row, finished or too young to ask about. */
const NO_WORK: Array<[table: string, row: Record<string, unknown>]> = [
  [
    'tips',
    { contractVersion: 'v2', status: 'CONFIRMED', earningsAppliedAt: 1 },
  ],
  ['tips', { contractVersion: 'v2', status: 'SETTLED' }],
  [
    'chainSubmissions',
    submission({ payerKind: 'wallet', status: 'FAILED', needsReview: true }),
  ],
  ['chainSubmissions', submission({ status: 'CONFIRMED' })],
  [
    'chainSubmissions',
    submission({ status: 'SUBMITTED', maxTime: T0 / 1000 + 60 }),
  ],
  ['sponsoredCalls', { status: 'pending', updatedAt: T0 - 29_000 }],
  ['sponsoredCalls', { status: 'sent', updatedAt: T0 - 60 * MIN }],
  [
    'sponsoredCalls',
    { status: 'pending', updatedAt: T0, fundingNextCheckAt: T0 + MIN },
  ],
  ['practiceGrants', { status: 'pending', updatedAt: T0 - 29_000 }],
  ['practiceGrants', { status: 'sent', indexedAt: 1, updatedAt: 1 }],
  ['practiceGrants', { status: 'sent', updatedAt: T0 - INDEX_WAIT_MS + 1 }],
]

describe("the minute's look", () => {
  it('starts nothing on a quiet backend', async () => {
    const t = world()
    expect(await look(t)).toEqual([])
    for (const [table, row] of NO_WORK) await insert(t, table, row)
    expect(await look(t)).toEqual([])
  })

  it.each(WORK)(
    'starts "%s" for a waiting row in %s',
    async (job, table, row) => {
      const t = world()
      await insert(t, table, row)
      expect(await look(t)).toEqual([job])
      const scheduled = await t.run(({ db }) =>
        db.system.query('_scheduled_functions').collect()
      )
      expect(scheduled).toHaveLength(1)
      expect(scheduled[0]).toMatchObject({ scheduledTime: T0 })
    }
  )

  it('begins a run of the event poll each minute, unless one is under way', async () => {
    const POLL = 'poll chain events'
    vi.stubEnv('INDEXER_START_LEDGER', '6000000')
    const t = world()
    expect(await look(t)).toEqual([POLL])
    const lease = await t.run(({ db }) => db.query('chainLeases').unique())
    const starts = () =>
      t.run(async ({ db }) =>
        (await db.system.query('_scheduled_functions').collect()).map(
          ({ name, args }) => ({ name, args })
        )
      )
    const begun = { holder: lease!.holder, at: T0, position: null }
    const run = { name: 'chain/indexer:pollEvents', args: [{ begun }] }
    expect(await starts()).toEqual([run])
    vi.setSystemTime(T0 + MIN)
    expect(await look(t)).toEqual([])
    vi.setSystemTime(T0 + 2 * MIN)
    expect(await look(t)).toEqual([POLL])
    // Its settings cannot be read: the run says so itself, as each minute
    // before, and has no lease that could keep the next one out.
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.stubEnv('INDEXER_START_LEDGER', 'soon')
    vi.setSystemTime(T0 + 4 * MIN)
    expect(await look(t)).toEqual([POLL])
    expect((await starts())[2]).toEqual({ ...run, args: [{}] })
    expect(
      (await t.run(({ db }) => db.query('chainLeases').unique()))!.expiresAt
    ).toBeLessThan(T0 + 4 * MIN)
    vi.stubEnv('INDEXER_START_LEDGER', '')
    expect(await look(t)).toEqual([])
  })

  it('starts a job whose question fails, and still asks the others', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const t = world()
    await insert(t, 'practiceGrants', { status: 'pending', updatedAt: 0 })
    // The poll and the wallet sweep read the chain settings; the rest do not.
    vi.stubEnv('CORE_CONTRACT_ID', 'not a contract')
    expect(await look(t)).toEqual([
      'poll chain events',
      'sweep wallet tips',
      'reconcile practice grants',
    ])
    expect(warn).toHaveBeenCalledTimes(2)
  })

  describe('with settlement on', () => {
    const JOB = 'settle due tab vouchers'
    const pair = (row: Record<string, unknown>) => ({
      tabContractId: TAB,
      chainEpoch: EPOCH,
      state: 'ACTIVE',
      ...row,
    })
    beforeEach(() => {
      vi.stubEnv('SETTLEMENT_ENABLED', 'true')
      vi.stubEnv('TAB_CONTRACT_ID', TAB)
    })

    it.each([
      [
        'a tip accepted just now',
        'tabVouchers',
        pair({ settleQueue: 'ready' }),
      ],
      [
        'a tip on another balance contract',
        'tabVouchers',
        pair({ settleQueue: 'ready', tabContractId: USDC_TAB }),
      ],
      [
        'a parked pair whose time has come',
        'tabVouchers',
        pair({ settleQueue: 'blocked', parked: { retryAt: T0 } }),
      ],
      ['a prepared settlement', 'tabSettlements', { status: 'PREPARED' }],
      ['a sent settlement', 'tabSettlements', { status: 'SUBMITTED' }],
      ['a requested withdrawal', 'tabWithdrawals', { state: 'queued' }],
      ['a signed withdrawal', 'tabWithdrawals', { state: 'prepared' }],
    ])('starts the settler for %s', async (_name, table, row) => {
      const t = world()
      await insert(t, table, row)
      expect(await look(t)).toEqual([JOB])
      // Off, or with no balance contract, it does nothing.
      vi.stubEnv('SETTLEMENT_ENABLED', '')
      expect(await look(t)).toEqual([])
      vi.stubEnv('SETTLEMENT_ENABLED', 'true')
      vi.stubEnv('TAB_CONTRACT_ID', '')
      expect(await look(t)).toEqual([])
    })

    it('leaves the settler alone when nothing waits', async () => {
      const t = world()
      for (const row of [
        pair({ settleQueue: 'done', state: 'SETTLED' }),
        pair({ settleQueue: 'blocked', parked: { retryAt: T0 + MIN } }),
        pair({ settleQueue: 'blocked', parked: { retryAt: null } }),
      ]) {
        await insert(t, 'tabVouchers', row)
      }
      for (const status of ['CONFIRMED', 'FAILED', 'EXPIRED']) {
        await insert(t, 'tabSettlements', { status })
      }
      for (const state of ['awaiting_index', 'not_sent', 'unconfirmed']) {
        await insert(t, 'tabWithdrawals', { state })
      }
      expect(await look(t)).toEqual([])
    })

    it('starts the settler for a parked pair of a listed contract only', async () => {
      const t = world()
      const parked = { retryAt: T0 }
      await insert(
        t,
        'tabVouchers',
        pair({ settleQueue: 'blocked', tabContractId: USDC_TAB, parked })
      )
      expect(await look(t)).toEqual([])
      vi.stubEnv('TOKEN_CONTRACT_ID', XLM_SAC)
      vi.stubEnv('BALANCE_CONTRACTS', LIST)
      expect(await look(t)).toEqual([JOB])
    })
  })

  it('leaves the wallet sweep alone while its failures make it wait', async () => {
    const t = world()
    const wallet = submission({ payerKind: 'wallet', status: 'PREPARED' })
    await insert(t, 'chainSubmissions', wallet)
    await insert(t, 'walletTipSweep', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      failures: 2,
      retryAt: T0 + 2 * MIN,
      updatedAt: T0,
    })
    expect(await look(t)).toEqual([])
    vi.setSystemTime(T0 + 2 * MIN)
    expect(await look(t)).toEqual(['sweep wallet tips'])
  })
})

describe('the mark of the look', () => {
  const marks = (t: T) => t.run(({ db }) => db.query('lookMarks').collect())
  const scheduled = (t: T) =>
    t.run(async ({ db }) =>
      (await db.system.query('_scheduled_functions').collect()).map(
        ({ name }) => name
      )
    )
  const health = async (t: T) =>
    (await t.query(api.chain.config.getChainConfig, { health: true }))
      .lookedUntil
  /** Looks each minute, `minutes` times, and the times that were marked. */
  async function minutes(t: T, n: number) {
    const marked = new Set<number>()
    for (let i = 0; i < n; i++) {
      vi.setSystemTime(Date.now() + MIN)
      await look(t)
      marked.add((await marks(t))[0]!.lookedAt)
    }
    return [...marked].map((at) => (at - T0) / MIN)
  }

  it('is one row, written at the first look and then every five minutes', async () => {
    const t = world()
    expect(await health(t)).toBeNull()
    await look(t)
    expect(await marks(t)).toMatchObject([{ lookedAt: T0, failing: [] }])
    expect(await health(t)).toBe(T0)
    expect(await minutes(t, 60)).toEqual([
      ...Array.from({ length: 13 }, (_, n) => (n * LOOK_MARK_MS) / MIN),
    ])
    expect(await marks(t)).toHaveLength(1)
  })

  type Host = {
    syscall: (op: string, args: string) => string
    asyncSyscall: (op: string, args: string) => Promise<string>
  }
  /** `run` while the backend refuses every call that `refuses` names. */
  async function broken<R>(
    refuses: (op: string, args: string) => boolean,
    run: () => Promise<R>
  ): Promise<R> {
    const host = globalThis as unknown as { Convex: Host }
    const real = host.Convex
    host.Convex = new Proxy(real, {
      get(target, name) {
        const value = Reflect.get(target, name) as unknown
        if (name !== 'syscall' && name !== 'asyncSyscall') return value
        return (op: string, args: string) => {
          if (refuses(op, args)) throw new Error('refused')
          return (value as (o: string, a: string) => unknown)(op, args)
        }
      },
    })
    try {
      return await run()
    } finally {
      host.Convex = real
    }
  }

  it('stays where it was when a look fails as a whole', async () => {
    const t = world()
    await look(t)
    await insert(t, 'practiceGrants', { status: 'pending', updatedAt: 0 })
    vi.setSystemTime(T0 + 10 * MIN)
    await expect(
      broken(
        (op) => op === '1.0/schedule',
        () => look(t)
      )
    ).rejects.toThrow('refused')
    expect(await health(t)).toBe(T0)
    // The next look that ends marks at once.
    vi.setSystemTime(T0 + 11 * MIN)
    await look(t)
    expect(await health(t)).toBe(T0 + 11 * MIN)
  })

  it.each([
    ['the first mark', 0, '1.0/insert'],
    ['a later mark', 1, '1.0/shallowMerge'],
    ['the read of the mark', 1, '1.0/queryStream'],
  ])('starts the jobs also when %s is refused', async (_, looks, refused) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const t = world()
    for (let i = 0; i < looks; i++) await look(t)
    const before = await marks(t)
    await insert(t, 'practiceGrants', { status: 'pending', updatedAt: 0 })
    vi.setSystemTime(T0 + 10 * MIN)
    let refusals = 0
    const started = await broken(
      (op, args) => {
        if (op !== refused || !args.includes('lookMarks')) return false
        refusals++
        return true
      },
      () => look(t)
    )
    expect(refusals).toBe(1)
    expect(started).toEqual(['reconcile practice grants'])
    expect(await scheduled(t)).toEqual(['practice:reconcile'])
    expect(await marks(t)).toEqual(before)
    expect(warn).toHaveBeenCalledOnce()
    // The same work a minute later, with the mark allowed.
    vi.setSystemTime(T0 + 11 * MIN)
    expect(await look(t)).toEqual(started)
    expect(await health(t)).toBe(T0 + 11 * MIN)
    expect(warn).toHaveBeenCalledOnce()
  })

  it('names a job it cannot ask, from the first failure until it answers', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const t = world()
    /** Looks each minute, but cannot read these tables. */
    const without = (tables: string[], n: number) =>
      broken(
        (op, args) =>
          op === '1.0/queryStream' &&
          tables.some((table) => args.includes(`"${table}`)),
        () => minutes(t, n)
      )
    await look(t)
    await without(['practiceGrants'], 1)
    const since = T0 + MIN
    const grants = { job: 'reconcile practice grants', since }
    expect(await marks(t)).toMatchObject([
      { lookedAt: since, failing: [grants] },
    ])
    // The marks go on, and the health answer stays at the failure.
    expect(await without(['practiceGrants'], 24)).toEqual([1, 6, 11, 16, 21])
    expect(await marks(t)).toMatchObject([
      { lookedAt: T0 + 21 * MIN, failing: [grants] },
    ])
    expect(await health(t)).toBe(since)
    // One more that fails is named at once and has its own time.
    await without(['practiceGrants', 'highlightTips'], 1)
    const credits = { job: 'sync v2 tip earnings', since: T0 + 26 * MIN }
    expect((await marks(t))[0]!.failing).toEqual([credits, grants])
    expect(await health(t)).toBe(since)
    // The older one answers: the other one's time stands.
    await without(['highlightTips'], 1)
    expect((await marks(t))[0]!.failing).toEqual([credits])
    expect(await health(t)).toBe(credits.since)
    await minutes(t, 1)
    expect((await marks(t))[0]!.failing).toEqual([])
    expect(await health(t)).toBe(T0 + 28 * MIN)
  })

  it('leaves the answer that pages keep open as it is', async () => {
    const t = world()
    const page = () => t.query(api.chain.config.getChainConfig, {})
    await look(t)
    const before = await page()
    expect(before).not.toHaveProperty('lookedUntil')
    // It reads no mark, so no mark can ask it again.
    expect(await tablesRead(page)).toEqual(['chainConfig'])
    await minutes(t, 10)
    expect(await page()).toEqual(before)
    // The health answer does read it.
    expect(await tablesRead(() => health(t))).toContain('lookMarks')
  })
})

describe('the earnings rebuild', () => {
  it('asks for its next run while rows are left, and for less than an hour', async () => {
    vi.stubEnv('EARNINGS_TOTALS_REBUILD_ENABLED', 'true')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const t = world()
    const waiting = () =>
      t.run(async ({ db }) =>
        (await db.system.query('_scheduled_functions').collect()).map(
          ({ scheduledTime, args }) => ({ in: scheduledTime - T0, args })
        )
      )
    const run = (args: { followUp?: number }) =>
      t.action(internal.earningsTotalsBackfill.run, args)
    // 20 rows a run.
    for (let row = 0; row < 41; row++) await insert(t, 'authorEarnings', {})
    await run({ followUp: 58 })
    expect(await waiting()).toEqual([])
    await run({})
    expect(await waiting()).toEqual([{ in: MIN, args: [{ followUp: 1 }] }])
    await run({ followUp: 1 })
    expect(await waiting()).toHaveLength(1)
  })
})
