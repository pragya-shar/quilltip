/// <reference types="vite/client" />
// The minute's look (convex/idleLook.ts): it starts a job when the job has
// work, and only then. The rows here hold only what the questions read, so the
// tables do not check them.
import { convexTest } from 'convex-test'
import { defineSchema } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { internal } from '../../convex/_generated/api'
import { INDEX_WAIT_MS } from '../../convex/practiceStore'
import schema from '../../convex/schema'
import { CORE, TOKEN } from './fixtures'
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

  it('starts a job whose question fails, and still asks the others', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const t = world()
    await insert(t, 'practiceGrants', { status: 'pending', updatedAt: 0 })
    // The wallet sweep's question reads the chain settings; the rest do not.
    vi.stubEnv('CORE_CONTRACT_ID', 'not a contract')
    expect(await look(t)).toEqual([
      'sweep wallet tips',
      'reconcile practice grants',
    ])
    expect(warn).toHaveBeenCalledOnce()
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
