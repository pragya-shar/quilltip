/// <reference types="vite/client" />
/**
 * The settler's ten-minute run (`tabSettler.settleFallback`) against a run of
 * `settleDue` from the same start: the same rows and the same lines, whatever
 * waits. With nothing to do it costs one call beside its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { internal } from '../../convex/_generated/api'
import crons from '../../convex/crons'
import { createBackendRpcClient } from '../../convex/lib/chain/rpc'
import { localKeySubmitter } from '../../convex/lib/chain/settlementSubmitter'
import { MAX_CLOSE_TIPS } from '../../convex/lib/chain/tabLedger'
import { SETTLER_LEASE_TTL_MS, SWEEP_LIMIT } from '../../convex/tabSettlement'
import { EPOCH, LEDGER, T0, TAB, type T } from './tab-kit'
import {
  FakeAccount,
  LIST,
  USDC_TAB,
  addPair,
  copies,
  deployment,
  errors,
  logged,
  run,
  settlerRow,
  withTwoContracts,
} from './two-contract-kit'

vi.mock('../../convex/lib/chain/rpc', { spy: true })
vi.mock('../../convex/lib/chain/settlementSubmitter', { spy: true })
withTwoContracts()
beforeEach(() => {
  vi.stubEnv('BALANCE_CONTRACTS', '')
})
afterEach(() => {
  vi.mocked(createBackendRpcClient).mockReset()
  vi.mocked(localKeySubmitter).mockReset()
})

/** The settler's account, with a balance and a network that can fail. */
class Account extends FakeAccount {
  balance: bigint | null = BigInt(1_000_000_000)
  down = false
}

/** Puts `account` behind the deployed actions. */
function wire(account: Account) {
  vi.mocked(createBackendRpcClient).mockReturnValue({
    getHealth: async () => {
      account.calls.push({ step: 'getHealth', at: Date.now() - T0 })
      if (account.down) throw new Error('RPC 503')
      return {
        status: 'healthy',
        latestLedger: account.ledger,
        latestLedgerCloseTime: Math.floor(Date.now() / 1000),
      }
    },
  } as unknown as ReturnType<typeof createBackendRpcClient>)
  vi.mocked(localKeySubmitter).mockImplementation(({ tabContractId }) => ({
    ...account.submitter(tabContractId),
    balance: async () => {
      if (account.balance === null) throw new Error('RPC 503')
      return account.balance
    },
  }))
}

const realTimeout = setTimeout

/** Runs the action and what it starts, to the end; the fake clock follows. */
async function toTheEnd(t: T, name: 'settleDue' | 'settleFallback') {
  let done = false
  const running = t
    .action(
      internal.tabSettler[name] as typeof internal.tabSettler.settleDue,
      {}
    )
    .then(
      (result) => (result as { status: string }).status,
      (error: unknown) => String(error)
    )
    .finally(() => (done = true))
  const busy = async () =>
    !done ||
    (
      await run(t, ({ db }) =>
        db.system.query('_scheduled_functions').collect()
      )
    ).some((f) => ['pending', 'inProgress'].includes(f.state.kind))
  while (await busy()) {
    await new Promise((resolve) => realTimeout(resolve, 0))
    if (vi.getTimerCount()) await vi.advanceTimersToNextTimerAsync()
  }
  return running
}

const TABLES = [
  'tabAccounts',
  'tabSessionKeys',
  'tabVouchers',
  'tabSettlements',
  'tabWithdrawals',
  'chainLeases',
  'chainCursor',
  'tabContractCursors',
] as const

/**
 * Every row of the settler's tables, without what names one run. The test
 * backend numbers its rows over all tables and can move its clock by a
 * millisecond at each call: rows are named by table here, and times are in
 * seconds.
 */
const rowsOf = async (t: T) => {
  const rows = await run(t, async ({ db }) =>
    Promise.all(TABLES.map((table) => db.query(table).collect()))
  )
  const names = new Map<unknown, string>()
  return JSON.parse(
    JSON.stringify(rows, (field, value: unknown) => {
      if (field === 'holder' || field === '_creationTime') return undefined
      if (typeof value === 'number' && value > 1e12) {
        return Math.floor(value / 1000)
      }
      const table = /^\d{8,}([a-zA-Z]+)$/.exec(String(value))?.[1]
      if (!table) return value
      if (!names.has(value)) names.set(value, `${table} ${names.size}`)
      return names.get(value)
    })
  ) as unknown
}

const key = (seed: number) =>
  Keypair.fromRawEd25519Seed(Buffer.alloc(32, seed) as never).publicKey()
let people = 0
/** The same reader and writer in both worlds. */
const someone = () => ({ reader: key(++people), writer: key(++people) })

const ENDED = { settleBy: LEDGER - 10 }
const blocked = { voucher: { settleQueue: 'blocked' as const } }
const parkedUntil = (retryAt: number) => ({
  voucher: {
    settleQueue: 'blocked' as const,
    parked: {
      reason: 'UNKNOWN' as const,
      since: T0 - 1,
      retryAt,
      returns: 0,
    },
  },
})

type Start = (t: T, account: Account) => Promise<unknown> | unknown

/** What waits, or is wrong, at the start; and how the action then answers. */
const STARTS: Array<[string, string, Start]> = [
  ['nothing', 'nothing_due', () => undefined],
  [
    'a low balance',
    'nothing_due',
    (_t, account) => {
      account.balance = BigInt(499_999_999)
    },
  ],
  [
    'a balance the network does not give',
    'nothing_due',
    (_t, account) => {
      account.balance = null
    },
  ],
  [
    'a network that does not answer',
    'Error: RPC 503',
    async (t, account) => {
      await toTheEnd(t, 'settleDue')
      vi.setSystemTime(Date.now() + 10 * 60_000)
      account.down = true
    },
  ],
  [
    'another run under way',
    'busy',
    (t) =>
      t.mutation(internal.tabSettlement.acquireSettlerLease, {
        holder: 'another run',
      }),
  ],
  [
    'a run that stopped and left its lease',
    'nothing_due',
    async (t) => {
      await t.mutation(internal.tabSettlement.acquireSettlerLease, {
        holder: 'a run that stopped',
      })
      vi.setSystemTime(Date.now() + SETTLER_LEASE_TTL_MS)
    },
  ],
  [
    'a blocked pair whose window ended',
    'nothing_due',
    (t) => addPair(t, TAB, { ...someone(), ...ENDED, ...blocked }),
  ],
  [
    'a blocked pair whose last ledgers are not indexed',
    'nothing_due',
    async (t) => {
      await addPair(t, TAB, { ...someone(), ...ENDED, ...blocked })
      await run(t, async ({ db }) => {
        const row = (await db.query('chainCursor').first())!
        await db.patch(row._id, { lastLedger: LEDGER - 11 })
      })
    },
  ],
  [
    'more ended pairs than one call closes',
    'started',
    async (t) => {
      const pair = await addPair(t, TAB, { ...someone(), ...ENDED, ...blocked })
      await copies(t, pair, SWEEP_LIMIT + 5)
    },
  ],
  [
    'a pair that waits',
    'started',
    (t) => addPair(t, TAB, { ...someone(), ageMs: 60_000 }),
  ],
  [
    'a pair whose window ended before it was sent',
    'started',
    (t) => addPair(t, TAB, { ...someone(), ...ENDED }),
  ],
  [
    'a parked pair whose time has come',
    'started',
    (t) => addPair(t, TAB, { ...someone(), ...parkedUntil(T0) }),
  ],
  [
    'a parked pair whose time has not come',
    'nothing_due',
    (t) => addPair(t, TAB, { ...someone(), ...parkedUntil(T0 + 60_000) }),
  ],
  [
    'a settlement that did not land',
    'started',
    async (t, account) => {
      await addPair(t, TAB, { ...someone(), ageMs: 60_000 })
      account.stuck.add('xlm')
      await toTheEnd(t, 'settleDue')
      account.stuck.clear()
    },
  ],
]

/** The same with the USDC contract listed beside `TAB_CONTRACT_ID`. */
const LISTED: Array<[string, string, Start]> = [
  ['nothing', 'nothing_due', () => undefined],
  [
    'an ended pair on each contract',
    'nothing_due',
    async (t) => {
      for (const contract of [TAB, USDC_TAB])
        await addPair(t, contract, { ...someone(), ...ENDED, ...blocked })
    },
  ],
  [
    'an ended pair that no sweep closes',
    'nothing_due',
    async (t) => {
      await run(t, async ({ db }) => {
        const row = (await db.query('tabContractCursors').first())!
        await db.delete(row._id)
      })
      await addPair(t, USDC_TAB, { ...someone(), ...ENDED, ...blocked })
    },
  ],
  [
    'a pair that waits on the listed contract',
    'started',
    (t) => addPair(t, USDC_TAB, { ...someone(), ageMs: 60_000 }),
  ],
  [
    'more ended pairs than one call closes on the listed contract',
    'started',
    async (t) => {
      const pair = await addPair(t, USDC_TAB, {
        ...someone(),
        ...ENDED,
        ...blocked,
      })
      await copies(t, pair, SWEEP_LIMIT)
    },
  ],
  [
    'an ended pair on each contract, with more tips together than one call closes',
    'started',
    async (t) => {
      const voucher = { ...blocked.voucher, seq: MAX_CLOSE_TIPS / 2 + 1 }
      for (const contract of [TAB, USDC_TAB])
        await addPair(t, contract, { ...someone(), ...ENDED, voucher })
    },
  ],
]

async function world(start: Start) {
  vi.setSystemTime(T0)
  people = 0
  const t = await deployment()
  const account = new Account()
  wire(account)
  await start(t, account)
  account.calls = []
  return { t, account }
}

describe('the ten-minute run', () => {
  const same = async (start: Start, status: string) => {
    const lines = errors()
    const after = async (name: 'settleDue' | 'settleFallback') => {
      const { t, account } = await world(start)
      lines.mockClear()
      const answer = await toTheEnd(t, name)
      return {
        answer,
        rows: await rowsOf(t),
        // One line for each contract in turn; the order between them is free.
        lines: logged(lines)
          .map((l) => JSON.stringify(l))
          .sort(),
        sent: account.steps().filter((s) => / (send|prepare)/.test(s)),
      }
    }
    const due = await after('settleDue')
    const fallback = await after('settleFallback')
    expect(fallback.answer).toBe(status)
    expect(fallback.rows).toEqual(due.rows)
    expect(fallback.lines).toEqual(due.lines)
    expect(fallback.sent).toEqual(due.sent)
  }

  it.each(STARTS)('does what settleDue does with %s', async (_name, s, start) =>
    same(start, s)
  )

  it.each(LISTED)(
    'does what settleDue does with a listed contract and %s',
    async (_name, s, start) => {
      vi.stubEnv('BALANCE_CONTRACTS', LIST)
      await same(start, s)
    }
  )

  it('starts nothing, and sends nothing, when nothing waits', async () => {
    const { t, account } = await world(() => undefined)
    expect(await toTheEnd(t, 'settleFallback')).toBe('nothing_due')
    expect(account.steps()).toEqual(['getHealth'])
    expect(
      await run(t, ({ db }) =>
        db.system.query('_scheduled_functions').collect()
      )
    ).toEqual([])
    expect(await settlerRow(t)).toMatchObject({
      chainEpoch: EPOCH,
      expiresAt: 0,
      lastOkAt: Date.now(),
    })
  })

  it('records no run while the network does not answer', async () => {
    errors()
    const { t, account } = await world(() => undefined)
    await toTheEnd(t, 'settleFallback')
    const { lastOkAt } = (await settlerRow(t))!
    vi.setSystemTime(Date.now() + 10 * 60_000)
    account.down = true
    expect(await toTheEnd(t, 'settleFallback')).toBe('Error: RPC 503')
    expect((await settlerRow(t))!.lastOkAt).toBe(lastOkAt)
  })

  it('is what the schedule starts every ten minutes', () => {
    const job = (
      crons as unknown as { crons: Record<string, { name: string }> }
    ).crons['settle due tab vouchers']!
    expect(job.name).toBe('tabSettler:settleFallback')
  })

  it('does nothing, and reads no key, while settlement is off', async () => {
    const { t, account } = await world(() => undefined)
    vi.stubEnv('TAB_SETTLER_SECRET', 'not-a-secret')
    vi.stubEnv('SETTLEMENT_ENABLED', '')
    expect(await t.action(internal.tabSettler.settleFallback, {})).toEqual({
      status: 'disabled',
      reason: 'SETTLEMENT_ENABLED is not true',
    })
    expect(account.steps()).toEqual([])
    vi.stubEnv('SETTLEMENT_ENABLED', 'true')
    await expect(
      t.action(internal.tabSettler.settleFallback, {})
    ).rejects.toThrow('TAB_SETTLER_UNAVAILABLE')
  })
})
