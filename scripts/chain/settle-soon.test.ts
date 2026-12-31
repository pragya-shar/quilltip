/// <reference types="vite/client" />
/**
 * When a tip's settlement starts, and what it costs in server calls: a second
 * after a quiet minute, else 15 seconds after the first tip of a window. The
 * acceptance itself is tested in `money-views.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { internal } from '../../convex/_generated/api'
import type { MutationCtx } from '../../convex/_generated/server'
import { createBackendRpcClient } from '../../convex/lib/chain/rpc'
import { localKeySubmitter } from '../../convex/lib/chain/settlementSubmitter'
import {
  MAX_SETTLE_FOLLOW_UPS,
  requestSettlement,
} from '../../convex/lib/chain/settleSchedule'
import { CORE } from './fixtures'
import { costOf, idleWorld } from './idle-hour'
import { LEDGER, T0, TAB, seed, tip, type T } from './tab-kit'
import {
  FakeAccount,
  addPair,
  deployment,
  errors,
  run,
  withTwoContracts,
} from './two-contract-kit'

vi.mock('../../convex/lib/chain/rpc', { spy: true })
vi.mock('../../convex/lib/chain/settlementSubmitter', { spy: true })
withTwoContracts()

const SECOND = 1_000
const MINUTE = 60 * SECOND

beforeEach(() => {
  vi.stubEnv('BALANCE_CONTRACTS', '')
  // The index that a payment asks.
  vi.stubEnv('CORE_CONTRACT_ID', CORE)
  vi.stubEnv('INDEXER_START_LEDGER', String(LEDGER - 1_000))
})
afterEach(() => {
  vi.mocked(createBackendRpcClient).mockReset()
  vi.mocked(localKeySubmitter).mockReset()
})

async function world(t?: T) {
  t ??= await deployment({ t: idleWorld() as unknown as T })
  const account = new FakeAccount()
  const latest = () => ({
    latestLedger: account.ledger,
    latestLedgerCloseTime: Math.floor(Date.now() / 1000),
  })
  vi.mocked(createBackendRpcClient).mockReturnValue({
    getHealth: async () => ({
      status: 'healthy',
      oldestLedger: LEDGER - 100_000,
      ...latest(),
    }),
    getEvents: async () => ({
      events: [],
      cursor: `${String(BigInt(account.ledger) << BigInt(32)).padStart(19, '0')}-0000000000`,
      ...latest(),
    }),
    simulateTransaction: async () => ({ ...latest(), error: 'no such view' }),
  } as unknown as ReturnType<typeof createBackendRpcClient>)
  vi.mocked(localKeySubmitter).mockImplementation(({ tabContractId }) =>
    account.submitter(tabContractId)
  )
  return { t, account }
}

/** One tip accepted now, from another reader to another writer each time. */
async function accept(t: T) {
  await addPair(t, TAB, { ageMs: 0 })
  const mutation = t.mutation as unknown as (
    ask: (ctx: MutationCtx) => Promise<boolean>
  ) => Promise<boolean>
  return mutation((ctx) => requestSettlement(ctx, Date.now()))
}

const jobs = (t: T) =>
  run(t, async ({ db }) =>
    (await db.system.query('_scheduled_functions').collect()).map((f) => ({
      name: f.name.replace(/\.js|\.ts/, ''),
      args: f.args[0] as { followUp?: number },
      at: Math.round((f.scheduledTime - T0) / 10) * 10,
      state: f.state.kind,
    }))
  )
const settlerRuns = async (t: T) =>
  (await jobs(t)).filter((j) => j.name.includes('settleDue'))

const realTimeout = setTimeout
/** Runs what is scheduled up to `until`, and to the end what that started. */
async function runTo(t: T, until = Infinity) {
  const open = async () =>
    (await jobs(t)).some(
      (j) =>
        j.state === 'inProgress' || (j.state === 'pending' && j.at <= until)
    )
  while (await open()) {
    await new Promise((resolve) => realTimeout(resolve, 0))
    if (vi.getTimerCount()) await vi.advanceTimersToNextTimerAsync()
  }
  // The rest of the time: what is still scheduled starts after it.
  const left = T0 + until - Date.now()
  if (until !== Infinity && left > 0) await vi.advanceTimersByTimeAsync(left)
}

/** When each payment was made ready, and how many tips it carried. */
const payments = (account: FakeAccount) =>
  account.calls
    .filter((c) => c.step.startsWith('xlm prepare'))
    .map((c) => [Math.round(c.at / 100) / 10, Number(c.step.split(' ').at(-1))])

const paid = (t: T) =>
  run(t, async ({ db }) =>
    (await db.query('tabVouchers').collect()).filter(
      (v) => v.paidOnChain === v.cumulative
    )
  )

describe('the wait after an acceptance', () => {
  it('is a second for a tip after a quiet minute', async () => {
    const { t, account } = await world()
    expect(await accept(t)).toBe(true)
    await runTo(t)
    expect(payments(account)).toEqual([[1, 1]])
    expect(await paid(t)).toHaveLength(1)
    expect(await settlerRuns(t)).toHaveLength(1)
  })

  it('is 15 seconds until a minute has passed since the last window', async () => {
    const { t, account } = await world()
    // The window of the first tip ends at 1 second, so quiet begins at 61.
    await accept(t)
    await runTo(t, 30 * SECOND)
    await accept(t)
    // That of the second ends at 45 seconds: quiet begins at 105.
    await runTo(t, 105 * SECOND - 10)
    await accept(t)
    await runTo(t, 119 * SECOND + 990 + MINUTE)
    await accept(t)
    await runTo(t)
    expect(payments(account)).toEqual([
      [1, 1],
      [45, 1],
      [120, 1],
      [181, 1],
    ])
  })

  it('takes ten tips at once in one payment', async () => {
    const { t, account } = await world()
    const asked: boolean[] = []
    for (let i = 0; i < 10; i++) asked.push(await accept(t))
    expect(asked.filter(Boolean)).toHaveLength(1)
    await runTo(t)
    expect(payments(account)).toEqual([[1, 10]])
    expect(await paid(t)).toHaveLength(10)
  })

  it('pays two readers in one payment when the other tip comes inside the second', async () => {
    const { t, account } = await world()
    await accept(t)
    await runTo(t, 900)
    expect(await accept(t)).toBe(false)
    await runTo(t)
    expect(payments(account)).toEqual([[1, 2]])
    expect(await paid(t)).toHaveLength(2)
  })

  it('pays two readers once each when the other tip comes a second later, under the first payment', async () => {
    const { t, account } = await world()
    const { submitter } = account
    let other: Promise<boolean> | undefined
    account.submitter = (contract) => {
      const own = submitter.call(account, contract)
      return {
        ...own,
        send: async (prepared) => {
          await (other ??= accept(t))
          return own.send(prepared)
        },
      }
    }
    await accept(t)
    await runTo(t)
    expect(await other).toBe(true)
    expect(payments(account)).toEqual([
      [1, 1],
      [16, 1],
    ])
    expect(await paid(t)).toHaveLength(2)
    expect(await settlerRuns(t)).toHaveLength(2)
  })

  it('pays the later tip of one reader to one writer 15 seconds after it, when it came under the first payment', async () => {
    const known = idleWorld() as unknown as T
    const s = await seed(known)
    const { t, account } = await world(known)
    const { submitter } = account
    let sent = 0
    account.submitter = (contract) => {
      const own = submitter.call(account, contract)
      return {
        ...own,
        send: async (prepared) => {
          if (sent++ === 0) await tip(t, s, { cents: 10 })
          return own.send(prepared)
        },
      }
    }
    await tip(t, s, { cents: 10 })
    await runTo(t)
    expect(payments(account)).toEqual([
      [1, 1],
      [16, 1],
    ])
    const receipts = await run(t, ({ db }) => db.query('tabReceipts').collect())
    expect(receipts.map((r) => r.status)).toEqual(['SETTLED', 'SETTLED'])
    expect(await paid(t)).toHaveLength(1)
  })

  it('is 15 seconds for a run that follows one without an answer', async () => {
    errors()
    const { t, account } = await world()
    account.stuck.add('xlm')
    await accept(t)
    await runTo(t, 30 * SECOND)
    const [first, next] = await settlerRuns(t)
    expect(first).toMatchObject({ at: SECOND, state: 'success' })
    expect(next!.args.followUp).toBe(1)
    // The first run looked for its result and ended at `ended`.
    const ended = account.calls
      .filter((c) => c.step === 'xlm lookup' && c.at < next!.at)
      .at(-1)!.at
    expect(next!.at - ended).toBeGreaterThanOrEqual(15 * SECOND)
    expect(next!.at - ended).toBeLessThan(16 * SECOND)
    expect(payments(account)).toEqual([[1, 1]])
  })

  it('is 15 seconds for each follow-up, also after a quiet minute', async () => {
    const { t } = await world()
    for (let followUp = 1; followUp <= MAX_SETTLE_FOLLOW_UPS; followUp++) {
      const now = Date.now()
      await t.mutation(internal.tabSettlement.requestFollowUp, { followUp })
      expect((await settlerRuns(t)).at(-1)).toMatchObject({
        args: { followUp },
        at: now - T0 + 15 * SECOND,
      })
      vi.setSystemTime(now + 10 * MINUTE)
    }
  })

  it.each([
    ['1000', [1, 11]],
    ['20000', [20, 50]],
  ])('is the set one of %s ms, quiet or not', async (set, expected) => {
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', set)
    const { t, account } = await world()
    await accept(t)
    await runTo(t, expected[1]! * SECOND - Number(set))
    await accept(t)
    await runTo(t)
    expect(payments(account).map(([at]) => at)).toEqual(expected)
  })

  it('is no wait at all while settlement is held: nothing is scheduled', async () => {
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', 'off')
    const { t } = await world()
    expect(await accept(t)).toBe(false)
    expect(await jobs(t)).toEqual([])
  })
})

/**
 * The hosting plan bounds the function calls of a month. A higher count here
 * is a cost to decide on, not a number to raise.
 */
describe('the server calls of a tip', () => {
  const s = (name: string) => `tabSettlement:${name}`
  const ALWAYS = {
    'tabSettler:settleDue': 1,
    [s('acquireSettlerLease')]: 1,
  }
  const LOOK = {
    ...ALWAYS,
    [s('listOpenSettlements')]: 1,
    'tabWithdraw:work': 1,
    [s('sweepExpired')]: 1,
    [s('selectCandidates')]: 1,
    [s('recordSettlerRun')]: 1,
    [s('releaseSettlerLease')]: 1,
  }

  it('are 14 for one that comes alone', async () => {
    const { t } = await world()
    await accept(t)
    const { calls, by } = await costOf(() => runTo(t))
    expect(by).toEqual({
      ...LOOK,
      [s('begin')]: 1,
      [s('recordPrepared')]: 1,
      [s('finish')]: 1,
      'chain/indexer:pollEvents': 1,
      'chain/indexer:beginRun': 1,
      'chain/indexer:ingestPage': 1,
    })
    expect(calls).toBe(14)
  })

  it('are the same 14 for ten at once', async () => {
    const { t } = await world()
    for (let i = 0; i < 10; i++) await accept(t)
    expect((await costOf(() => runTo(t))).calls).toBe(14)
  })

  it('are 9 more when the look of the minute finds it waiting, and 2 when a run is at work', async () => {
    const { t } = await world()
    await accept(t)
    const look = () => costOf(() => t.action(internal.tabSettler.settleDue, {}))
    const waiting = await look()
    expect(waiting.by).toEqual({ ...LOOK, [s('returnParked')]: 1 })
    expect(waiting.calls).toBe(9)
    await t.mutation(internal.tabSettlement.acquireSettlerLease, {
      holder: 'another run',
    })
    expect((await look()).by).toEqual(ALWAYS)
  })
})
