/// <reference types="vite/client" />
/**
 * Accepted tips that a person must look at, in the health answer and in the
 * operator's counts: tips near a deadline that stay unpaid, and pairs the
 * settler set aside. Both are read from the stored rows.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Doc } from '../../convex/_generated/dataModel'
import type { QueryCtx } from '../../convex/_generated/server'
import { EXPIRING_LEDGERS } from '../../convex/lib/chain/settler'
import {
  SETTLE_ALLOWANCE_LEDGERS,
  TIP_ALERT_SCAN,
  WITHDRAW_DELAY_LEDGERS,
  tipsNeedAttention,
} from '../../convex/lib/chain/tipAlerts'
import { LEDGER, T0, TAB, type T } from './tab-kit'
import { needsAttention as fundingSignal } from '../../convex/lib/sponsor/fundingQueue'
import {
  BAD_LISTS,
  UNLISTED,
  USDC_TAB,
  addPair,
  copies,
  deployment,
  run,
  withTwoContracts,
} from './two-contract-kit'

// Kept as it is unless a test replaces an answer.
vi.mock('../../convex/lib/sponsor/fundingQueue', { spy: true })

withTwoContracts()

const NONE = { unpaid: 0, ending: 0, closing: 0, setAside: 0, complete: true }
/** One pair with an unpaid tip that is no reason to look. */
const WAITS = { ...NONE, unpaid: 1 }
const counts = (t: T) => t.query(internal.windowCounts.tips, {})
const signal = async (t: T) =>
  (await t.query(api.chain.config.getChainConfig, { health: true }))
    .needsAttention

/** The last window end that counts, and the last start of a withdrawal. */
const ENDING = LEDGER + EXPIRING_LEDGERS - SETTLE_ALLOWANCE_LEDGERS
const CLOSING = LEDGER - SETTLE_ALLOWANCE_LEDGERS + WITHDRAW_DELAY_LEDGERS
const closing = (withdrawUnlockLedger?: number) => ({
  account: { status: 'CLOSING' as const, withdrawUnlockLedger },
})
/** A pair set aside an hour ago, for a tip of two hours ago. */
const HOUR = 3_600_000
const setAside = (over: Partial<Doc<'tabVouchers'>> = {}) => ({
  ageMs: 2 * HOUR,
  voucher: {
    settleQueue: 'blocked' as const,
    parked: {
      since: T0 - HOUR,
      returns: 0,
      retryAt: T0,
      reason: 'UNKNOWN' as const,
    },
    ...over,
  },
})
const paid = { settleQueue: 'done', unsettled: false } as const

describe('nothing to look at', () => {
  it('says no, with tips that wait far from any deadline', async () => {
    const t = await deployment()
    expect(await counts(t)).toEqual(NONE)
    await addPair(t, TAB, { ageMs: 24 * HOUR })
    expect(await counts(t)).toEqual(WAITS)
    expect(await signal(t)).toBe(false)
  })

  it('says no where no balance contract is set', async () => {
    const t = await deployment()
    await addPair(t, TAB, { settleBy: LEDGER })
    vi.stubEnv('BALANCE_CONTRACTS', '')
    vi.stubEnv('TAB_CONTRACT_ID', '')
    expect(await counts(t)).toEqual(NONE)
  })

  it('gives an ordinary reader no answer at all', async () => {
    const t = await deployment()
    await addPair(t, TAB, { settleBy: LEDGER })
    expect(
      await t.query(api.chain.config.getChainConfig, {})
    ).not.toHaveProperty('needsAttention')
  })
})

describe('beside the alarm for added money', () => {
  it.each([
    [true, true, true],
    [true, false, true],
    [true, null, true],
    [false, true, true],
    [false, false, false],
    [false, null, null],
    [null, true, true],
    [null, false, null],
    [null, null, null],
  ])('money %s and tips %s give %s', async (money, tips, answer) => {
    const t = await deployment()
    vi.mocked(fundingSignal).mockResolvedValueOnce(money)
    if (tips === null) vi.stubEnv('BALANCE_CONTRACTS', BAD_LISTS[0]!)
    if (tips) await addPair(t, TAB, { settleBy: LEDGER })
    expect(await signal(t)).toBe(answer)
  })
})

describe('a tip near the end of its settle window', () => {
  it.each([
    ['counts once the settler had its time', ENDING, 'ready', 1],
    ['does not count while the settler has time', ENDING + 1, 'ready', 0],
    ['counts in a settlement with no result', ENDING, 'inflight', 1],
    ['counts past the window while the pair is open', LEDGER - 9, 'ready', 1],
    ['does not count while it waits for a deposit', ENDING, 'blocked', 0],
  ] as const)('%s', async (_name, settleBy, settleQueue, ending) => {
    const t = await deployment()
    await addPair(t, TAB, { settleBy, voucher: { settleQueue } })
    expect(await counts(t)).toEqual({ ...WAITS, ending })
    expect(await signal(t)).toBe(ending > 0)
  })

  it('does not count once it is paid', async () => {
    const t = await deployment()
    await addPair(t, TAB, { settleBy: ENDING, voucher: paid })
    expect(await counts(t)).toEqual(NONE)
  })

  it('is noticed by the clock while the indexer is silent', async () => {
    const t = await deployment()
    await addPair(t, TAB, { settleBy: LEDGER + EXPIRING_LEDGERS })
    vi.setSystemTime(T0 + 15 * 60_000 - 5_000)
    expect(await signal(t)).toBe(false)
    vi.setSystemTime(T0 + 15 * 60_000)
    expect(await signal(t)).toBe(true)
  })
})

describe('an unpaid tip of a balance that closes', () => {
  it.each([
    ['counts once the settler had its time', CLOSING, 'ready', 1],
    ['does not count while the settler has time', CLOSING + 1, 'ready', 0],
    ['counts in a settlement with no result', CLOSING, 'inflight', 1],
    ['counts where the unlock is not known', undefined, 'ready', 1],
    ['does not count while it waits for a deposit', CLOSING, 'blocked', 0],
  ] as const)('%s', async (_name, unlock, settleQueue, count) => {
    const t = await deployment()
    await addPair(t, TAB, { ...closing(unlock), voucher: { settleQueue } })
    expect(await counts(t)).toEqual({ ...WAITS, closing: count })
    expect(await signal(t)).toBe(count > 0)
  })

  it('counts each unpaid pair of the balance', async () => {
    const t = await deployment()
    const pair = await addPair(t, TAB, closing(CLOSING))
    await copies(t, pair, 3)
    await copies(t, pair, 2, { settleQueue: 'inflight' })
    await copies(t, pair, 4, paid)
    expect(await counts(t)).toEqual({ ...NONE, unpaid: 6, closing: 6 })
  })

  it('still counts once the reader has taken the balance out', async () => {
    const t = await deployment()
    await addPair(t, TAB, { account: { status: 'CLOSED' } })
    expect(await counts(t)).toEqual({ ...WAITS, closing: 1 })
    expect(await signal(t)).toBe(true)
  })

  it('does not count when every tip of it is paid', async () => {
    const t = await deployment()
    await addPair(t, TAB, { ...closing(CLOSING), voucher: paid })
    expect(await counts(t)).toEqual(NONE)
  })

  it('uses the delay of the contract, read from its source', () => {
    const source = (file: string) =>
      readFileSync(join(process.cwd(), 'contracts', file), 'utf8')
    const day = source('shared/src/constants.rs').match(
      /pub const DAY: u32 = ([\d_]+);/
    )![1]!
    const days = source('tab/src/storage.rs').match(
      /pub const WITHDRAW_DELAY: u32 = (\d+) \* DAY;/
    )![1]!
    expect(WITHDRAW_DELAY_LEDGERS).toBe(
      Number(days) * Number(day.replaceAll('_', ''))
    )
  })
})

describe('a pair that was set aside', () => {
  const back = { returns: 1, retryAt: null, reason: 'UNKNOWN' as const }
  it.each([
    ['counts at once', {}, 1],
    ['counts while it is tried again', { settleQueue: 'inflight' }, 1],
    ['counts while it waits to be tried again', { settleQueue: 'ready' }, 1],
    ['does not count once it is paid', paid, 0],
    [
      'does not count once it is closed',
      { ...paid, state: 'UNPAID', oldestUnsettledAt: undefined },
      0,
    ],
    ['of a closed chain does not count', { chainEpoch: 'before' }, 0],
    [
      // Paid by the writer's own call, which leaves the mark on the row.
      'does not count for a later tip',
      { settleQueue: 'ready', oldestUnsettledAt: T0 - HOUR + 1 },
      0,
    ],
    [
      'counts for a tip of the moment it was set aside',
      { settleQueue: 'ready', oldestUnsettledAt: T0 - HOUR },
      1,
    ],
    [
      'counts for a later tip that is set aside too',
      {
        oldestUnsettledAt: T0 - HOUR + 1,
        parked: { ...back, since: T0 - HOUR },
      },
      1,
    ],
  ] as [string, Partial<Doc<'tabVouchers'>>, number][])(
    '%s',
    async (_name, over, count) => {
      const t = await deployment()
      await addPair(t, TAB, setAside(over))
      expect(await counts(t)).toMatchObject({ setAside: count })
      expect(await signal(t)).toBe(count > 0)
    }
  )
})

describe('what it cannot tell', () => {
  const stop = (t: T) =>
    run(t, async ({ db }) => {
      const cursor = (await db.query('chainCursor').first())!
      await db.patch(cursor._id, { status: 'BEHIND_RETENTION' })
    })

  it('is unknown while tips wait and the ledger is not known', async () => {
    const t = await deployment()
    await stop(t)
    // No tip waits: there is no deadline to miss.
    expect(await signal(t)).toBe(false)
    // A pair that waits for a deposit has no deadline to miss either.
    await addPair(t, TAB, { voucher: { settleQueue: 'blocked' } })
    expect(await signal(t)).toBe(false)
    await addPair(t, TAB)
    expect(await counts(t)).toEqual({ ...NONE, unpaid: 2, complete: false })
    expect(await signal(t)).toBeNull()
    await addPair(t, TAB, setAside())
    expect(await signal(t)).toBe(true)
  })

  it('is unknown when the tips cannot be read', async () => {
    await deployment()
    const query = vi.fn(() => {
      throw new Error('The read failed.')
    })
    const ctx = { db: { query } } as unknown as QueryCtx
    expect(await tipsNeedAttention(ctx)).toBeNull()
    expect(query).toHaveBeenCalledWith('tabVouchers')
  })

  it('is unknown past the pairs that one read takes', async () => {
    const t = await deployment()
    const pair = await addPair(t, TAB)
    await copies(t, pair, TIP_ALERT_SCAN - 1)
    expect(await counts(t)).toEqual({ ...NONE, unpaid: TIP_ALERT_SCAN })
    expect(await signal(t)).toBe(false)
    // One more than the read takes: "none" is no longer certain.
    await copies(t, pair, 1)
    const { unpaid, ...rest } = await counts(t)
    expect(unpaid).toBeGreaterThan(TIP_ALERT_SCAN)
    expect(rest).toEqual({
      ending: 0,
      closing: 0,
      setAside: 0,
      complete: false,
    })
    expect(await signal(t)).toBeNull()
    // The soonest window ends are read first, so this one is always seen.
    await addPair(t, TAB, { settleBy: ENDING })
    expect(await counts(t)).toMatchObject({ ending: 1, complete: false })
    expect(await signal(t)).toBe(true)
  })
})

describe('with a second balance contract', () => {
  it('counts the tips of each listed contract, and of no other', async () => {
    const t = await deployment()
    await addPair(t, UNLISTED, { settleBy: ENDING })
    await addPair(t, UNLISTED, closing(CLOSING))
    expect(await counts(t)).toEqual(NONE)
    await addPair(t, USDC_TAB, { settleBy: ENDING })
    await addPair(t, USDC_TAB, closing(CLOSING))
    const one = { ...NONE, unpaid: 2, ending: 1, closing: 1 }
    expect(await counts(t)).toEqual(one)
    await addPair(t, TAB, { settleBy: ENDING })
    await addPair(t, TAB, closing(CLOSING))
    expect(await counts(t)).toEqual({
      ...NONE,
      unpaid: 4,
      ending: 2,
      closing: 2,
    })
    // Without the list only its own contract is settled.
    vi.stubEnv('BALANCE_CONTRACTS', '')
    expect(await counts(t)).toEqual(one)
  })

  it('does not say no when the list cannot be read', async () => {
    const t = await deployment()
    await addPair(t, USDC_TAB, { settleBy: ENDING })
    vi.stubEnv('BALANCE_CONTRACTS', BAD_LISTS[0]!)
    expect(await signal(t)).toBeNull()
    await addPair(t, TAB, { settleBy: ENDING })
    expect(await signal(t)).toBe(true)
  })

  it('does not count a tip of a closed chain', async () => {
    const t = await deployment()
    const before = { chainEpoch: 'before' }
    await addPair(t, TAB, { settleBy: ENDING, voucher: before })
    await addPair(t, TAB, {
      account: { ...closing(CLOSING).account, ...before },
      voucher: before,
    })
    expect(await counts(t)).toEqual(NONE)
  })
})
