/// <reference types="vite/client" />
/**
 * The settler on a deployment that lists a second balance contract. The XLM
 * contract settles first and its result, errors and freshness are its own;
 * the USDC contract then gets a short cycle from the same Stellar account.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  Account,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  type rpc,
} from '@stellar/stellar-sdk'
import { api, internal } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { ActionCtx, QueryCtx } from '../../convex/_generated/server'
import type { RpcClient } from '../../convex/lib/chain/rpc'
import {
  DUE_AMOUNT,
  EXPIRING_LEDGERS,
  EXTRA_POLL_MS,
  HOLD_DUE_RULE,
  LAG_ALERT_MS,
  MAX_PARK_RETURNS,
  MAX_SETTLE_BATCH,
  PARK_RETURNS_PER_RUN,
  SETTLE_FEE_LAST,
  SETTLE_TX_WINDOW_SECONDS,
  newRun,
  noteIncluded,
  parseSettlementEvents,
  runSettlementCycle,
  settledContract,
  type SelectionResult,
} from '../../convex/lib/chain/settler'
import {
  PARKED_SCAN,
  SELECTION_SCAN,
  openSettlements,
  sweepEndedPairs,
} from '../../convex/lib/chain/settlementStore'
import { localKeySubmitter } from '../../convex/lib/chain/settlementSubmitter'
import { extraBalanceContracts } from '../../convex/lib/chain/tokens'
import { convexSettlementLedger } from '../../convex/tabSettler'
import {
  EPOCH,
  LEDGER,
  PASSPHRASE,
  SETTLER,
  T0,
  TAB,
  XLM,
  as,
  ev,
  seed,
  tip,
  type T,
} from './tab-kit'
import {
  BAD_LISTS,
  FakeAccount,
  LIST,
  UNLISTED,
  USDC_TAB,
  addPair,
  contractEventXdr,
  copies,
  deployment,
  errors,
  ledgerFor,
  logged,
  rowsOf,
  run,
  runDeps,
  settlementsOf,
  settlerRow,
  voucherOf,
  withTwoContracts,
} from './two-contract-kit'

withTwoContracts()

const at = { ledger: LEDGER, now: T0 }
const select = (t: T, tabContractId?: string) =>
  t.query(internal.tabSettlement.selectCandidates, {
    ...at,
    ...(tabContractId ? { tabContractId } : {}),
  })
const ids = (s: SelectionResult) => s.candidates.map((c) => c.voucherId).sort()
const older = { chainEpoch: 'an-older-epoch' }

// ---------------------------------------------------------------------------

describe('the pairs a cycle selects', () => {
  it.each([
    ['XLM', TAB, USDC_TAB, undefined],
    ['USDC', USDC_TAB, TAB, USDC_TAB],
  ])(
    'are of %s alone, also behind more pairs of the other contract than it reads',
    async (_name, contract, other, named) => {
      const t = await deployment()
      // Sooner window ends and older receipts than the one pair wanted.
      const crowd = await addPair(t, other, {
        settleBy: LEDGER + 1,
        ageMs: 10_000_000,
      })
      await copies(t, crowd, SELECTION_SCAN + 5)
      const wanted = await addPair(t, contract)
      const selection = await select(t, named)
      expect(ids(selection)).toEqual([wanted.voucherId])
      // The alerts count its own pairs too.
      expect(selection).toMatchObject({
        oldestUnsettledAt: T0 - 60_000,
        expiring: { count: 0, amount: '0' },
      })
    }
  )

  it.each([
    // The pair wanted is the first of its own contract in one source, and
    // behind more of its own than a source reads in the other.
    ['longest unsettled', { ageMs: 900_000 }, { settleBy: LEDGER + 9 }],
    ['next to end', { settleBy: LEDGER + 9 }, { ageMs: 900_000 }],
  ])(
    'include the pair that is %s, behind more such pairs of the other contract',
    async (_which, wantedBy, crowdedBy) => {
      const t = await deployment()
      const others = await addPair(t, USDC_TAB, {
        settleBy: LEDGER + 1,
        ageMs: 10_000_000,
      })
      await copies(t, others, SELECTION_SCAN)
      const own = await addPair(t, TAB, crowdedBy)
      await copies(t, own, SELECTION_SCAN)
      const wanted = await addPair(t, TAB, wantedBy)
      expect(ids(await select(t))).toContain(wanted.voucherId)
    }
  )

  it('include a closing account behind a hundred closing accounts of the other contract', async () => {
    const t = await deployment()
    const closing = { account: { status: 'CLOSING' as const } }
    const usdc = await addPair(t, USDC_TAB, closing)
    await run(t, async ({ db }) => {
      const { _id, _creationTime, ...row } = (await db.get(usdc.accountId))!
      for (let i = 0; i < 100; i++) await db.insert('tabAccounts', row)
    })
    // Not in the two other sources: more ready pairs come before it in both.
    const crowd = await addPair(t, TAB, {
      settleBy: LEDGER + 1,
      ageMs: 10_000_000,
    })
    await copies(t, crowd, SELECTION_SCAN)
    const xlm = await addPair(t, TAB, closing)
    expect(ids(await select(t))).toContain(xlm.voucherId)
    expect(ids(await select(t, USDC_TAB))).toEqual([usdc.voucherId])
  })

  it('are refused for a contract the deployment does not list', async () => {
    const t = await deployment()
    await expect(select(t, UNLISTED)).rejects.toThrow(/does not list/)
    vi.stubEnv('BALANCE_CONTRACTS', '')
    await expect(select(t, USDC_TAB)).rejects.toThrow(/does not list/)
    expect((await select(t, TAB)).candidates).toEqual([])
  })
})

// ---------------------------------------------------------------------------

/**
 * The reads of `TAB_CONTRACT_ID` as they were before the indexes by
 * contract, kept here word for word to compare with.
 */
async function selectionBefore(ctx: QueryCtx): Promise<SelectionResult> {
  const rows = new Map<string, Doc<'tabVouchers'>>()
  const closing = await ctx.db
    .query('tabAccounts')
    .withIndex('by_status', (q) => q.eq('status', 'CLOSING'))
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
    .withIndex('by_queue_settle_by', (q) =>
      q.eq('settleQueue', 'ready').gte('settleBy', at.ledger)
    )
    .take(SELECTION_SCAN)) {
    rows.set(v._id, v)
  }
  for (const v of await ctx.db
    .query('tabVouchers')
    .withIndex('by_queue_age', (q) => q.eq('settleQueue', 'ready'))
    .take(SELECTION_SCAN)) {
    rows.set(v._id, v)
  }
  const kept = [...rows.values()].filter(
    (v) =>
      v.settleQueue === 'ready' &&
      v.state === 'ACTIVE' &&
      v.chainEpoch === EPOCH &&
      v.tabContractId === TAB &&
      v.settleBy !== undefined &&
      v.settleBy >= at.ledger &&
      BigInt(v.cumulative) > BigInt(v.paidOnChain)
  )
  const ages = kept.flatMap((v) => v.oldestUnsettledAt ?? [])
  const expiring = kept.filter(
    (v) => v.settleBy! - at.ledger <= EXPIRING_LEDGERS
  )
  return {
    candidates: kept.map((v) => ({ voucherId: v._id }) as never),
    oldestUnsettledAt: ages.length ? Math.min(...ages) : null,
    expiring: {
      count: expiring.length,
      amount: expiring
        .reduce(
          (sum, v) => sum + BigInt(v.cumulative) - BigInt(v.paidOnChain),
          BigInt(0)
        )
        .toString(),
    },
  }
}

/** Every combination of one value of each list. */
function cross<V>(lists: V[][]): V[][] {
  return lists.reduce<V[][]>(
    (rows, list) => rows.flatMap((row) => list.map((v) => [...row, v])),
    [[]]
  )
}

type VoucherPatch = Partial<Doc<'tabVouchers'>>

/**
 * One account for each contract, epoch and status, each with one voucher for
 * every combination of the given parts: rows of every stored shape, those
 * from before an optional field existed included.
 */
async function everyShape(t: T, parts: VoucherPatch[][]) {
  const model = await addPair(t, TAB)
  await run(t, async ({ db }) => {
    const strip = <R extends { _id: unknown; _creationTime: number }>({
      _id,
      _creationTime,
      ...row
    }: R) => row
    const account = strip((await db.get(model.accountId))!)
    const voucher = strip((await db.get(model.voucherId))!)
    for (const where of [
      { tabContractId: TAB },
      { tabContractId: USDC_TAB },
      { tabContractId: UNLISTED },
      { tabContractId: TAB, ...older },
    ])
      for (const status of ['OPEN', 'CLOSING'] as const) {
        const tabAccountId = await db.insert('tabAccounts', {
          ...account,
          ...where,
          status,
        })
        for (const [i, patches] of cross(parts).entries()) {
          const row = { ...voucher, ...where, tabAccountId, keyId: i }
          for (const patch of patches) Object.assign(row, patch)
          await db.insert('tabVouchers', row)
        }
      }
    await db.delete(model.accountId)
    await db.delete(model.voucherId)
  })
}

describe('XLM rows of every stored shape', () => {
  it('give the same selection as before the indexes by contract', async () => {
    const t = await deployment()
    await everyShape(t, [
      [
        { settleQueue: undefined },
        { settleQueue: 'ready' },
        { settleQueue: 'blocked' },
      ],
      [
        { settleBy: undefined },
        { settleBy: LEDGER - 1 },
        { settleBy: LEDGER },
        { settleBy: LEDGER + EXPIRING_LEDGERS + 1 },
      ],
      [{ oldestUnsettledAt: undefined }, { oldestUnsettledAt: T0 - 7_000 }],
      [{ state: 'ACTIVE' }, { state: 'UNPAID' }, { paidOnChain: '10000000' }],
    ])
    const before = await run(t, selectionBefore)
    const now = await select(t)
    // Two accounts, two window ends, two ages, one open state.
    expect(now.candidates).toHaveLength(8)
    expect(ids(now)).toEqual(ids(before))
    expect(now.oldestUnsettledAt).toBe(before.oldestUnsettledAt)
    expect(now.expiring).toEqual(before.expiring)
  })

  it('come back from the parked queue as before, and a row of an older epoch is left as it is', async () => {
    const t = await deployment()
    const parked = (over: Partial<NonNullable<VoucherPatch['parked']>>) => ({
      parked: {
        since: T0 - 1_000,
        returns: 0,
        retryAt: T0,
        reason: 'UNKNOWN' as const,
        ...over,
      },
    })
    await everyShape(t, [
      [
        { parked: undefined },
        parked({ retryAt: null }),
        parked({ retryAt: T0 + 1 }),
        parked({}),
      ],
      [{ settleQueue: 'blocked' }],
    ])
    const rows = () =>
      run(t, async ({ db }) =>
        (await db.query('tabVouchers').collect()).map((v) => ({
          id: v._id,
          contract: v.tabContractId,
          epoch: v.chainEpoch,
          queue: v.settleQueue,
          parked: v.parked,
        }))
      )
    const stored = await rows()
    const dueBefore = await run(t, async (ctx) =>
      (
        await ctx.db
          .query('tabVouchers')
          .withIndex('by_parked_retry', (q) =>
            q.gt('parked.retryAt', 0).lte('parked.retryAt', T0)
          )
          .collect()
      )
        .filter((v) => v.tabContractId === TAB && v.chainEpoch === EPOCH)
        .map((v) => v._id as string)
    )
    expect(dueBefore).toHaveLength(2)
    expect(
      await t.mutation(internal.tabSettlement.returnParked, { now: T0 })
    ).toBe(2)
    expect(await rows()).toEqual(
      stored.map((row) =>
        dueBefore.includes(row.id)
          ? {
              ...row,
              queue: 'ready',
              parked: { ...row.parked, retryAt: null, returns: 1 },
            }
          : row
      )
    )
  })
})

/**
 * What a deployment that lists no second contract does otherwise than before
 * the indexes by contract. Everywhere else it does the same
 * (`no-list-baseline.test.ts`).
 */
describe('with no list, and nowhere else', () => {
  const fullOf = async (t: T, over: VoucherPatch, count: number) => {
    const old = await addPair(t, TAB, {
      settleBy: LEDGER + 1,
      ageMs: 10_000_000,
      account: older,
      voucher: { ...older, ...over },
    })
    await copies(t, old, count - 1)
    return old
  }

  it('a current pair is selected where rows of an older epoch took every place', async () => {
    vi.stubEnv('BALANCE_CONTRACTS', '')
    const t = await deployment()
    await fullOf(t, {}, SELECTION_SCAN)
    const wanted = await addPair(t, TAB)
    expect((await run(t, selectionBefore)).candidates).toEqual([])
    expect(ids(await select(t))).toEqual([wanted.voucherId])
  })

  it('a current parked pair comes back where due rows of an older epoch took every place, and those keep their time', async () => {
    vi.stubEnv('BALANCE_CONTRACTS', '')
    const t = await deployment()
    const parked = (retryAt: number) => ({
      settleQueue: 'blocked' as const,
      parked: {
        since: T0 - 5_000_000,
        returns: 1,
        retryAt,
        reason: 'UNKNOWN' as const,
      },
    })
    const old = await fullOf(t, parked(T0 - 2), PARK_RETURNS_PER_RUN)
    const wanted = await addPair(t, TAB, { voucher: parked(T0 - 1) })
    const before = await voucherOf(t, old)
    // Before, those eight were the whole page: each lost its retry time, no
    // pair came back, and the current one waited for the next run.
    expect(
      await t.mutation(internal.tabSettlement.returnParked, { now: T0 })
    ).toBe(1)
    expect(await voucherOf(t, wanted)).toMatchObject({
      settleQueue: 'ready',
      parked: { retryAt: null, returns: 2 },
    })
    expect(await voucherOf(t, old)).toEqual(before)
  })

  it('an open settlement of another contract costs XLM one run, where the XLM step looked it up itself', async () => {
    const t = await deployment()
    await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    account.stuck.add('usdc')
    await runSettlementCycle(runDeps(t, account))
    const [open] = await settlementsOf(t)
    account.stuck.clear()
    await account.submitter(USDC_TAB).send({
      reference: open!.reference!,
      txHash: open!.txHash!,
      envelopeXdr: open!.envelopeXdr!,
    })
    vi.stubEnv('BALANCE_CONTRACTS', '')
    await addPair(t, TAB)
    const go = () => {
      const { extras: _none, ...alone } = runDeps(t, account)
      return runSettlementCycle(alone)
    }
    expect(await go()).toMatchObject({
      status: 'pending',
      submitted: 0,
      extras: [{ tabContractId: USDC_TAB, status: 'confirmed', settled: 1 }],
    })
    const second = await go()
    expect(second).toMatchObject({ status: 'confirmed', settled: 1 })
    expect(second).not.toHaveProperty('extras')
    expect((await settlementsOf(t))[0]).not.toHaveProperty('holdEndedAt')
  })
})

// ---------------------------------------------------------------------------

describe('a parked pair', () => {
  const parked = (retryAt: number) => ({
    voucher: {
      settleQueue: 'blocked' as const,
      parked: {
        since: T0 - 5_000_000,
        returns: 1,
        retryAt,
        reason: 'UNKNOWN' as const,
      },
    },
  })

  it.each([
    ['XLM', TAB, USDC_TAB, undefined],
    ['USDC', USDC_TAB, TAB, USDC_TAB],
  ])(
    'of %s comes back in its own run, behind a full page of the other contract, whose rows stay',
    async (_name, contract, other, named) => {
      const t = await deployment()
      const crowd = await addPair(t, other, parked(T0 - 9_000))
      await copies(t, crowd, PARK_RETURNS_PER_RUN + 2)
      const pair = await addPair(t, contract, parked(T0 - 1_000))
      const untouched = await rowsOf(t, other)
      expect(
        await t.mutation(internal.tabSettlement.returnParked, {
          now: T0,
          ...(named ? { tabContractId: named } : {}),
        })
      ).toBe(1)
      expect(await voucherOf(t, pair)).toMatchObject({
        settleQueue: 'ready',
        parked: { returns: 2, retryAt: null },
      })
      expect(await rowsOf(t, other)).toEqual(untouched)
    }
  )

  it('is counted for every contract, or for the one that is named', async () => {
    const t = await deployment()
    const soon = parked(T0 - 1)
    await addPair(t, TAB, soon)
    const usdc = await addPair(t, USDC_TAB, soon)
    await copies(t, usdc, 1, {
      parked: { ...soon.voucher.parked, returns: MAX_PARK_RETURNS },
    })
    const count = (args: { tabContractId?: string }) =>
      t.query(internal.tabSettlement.parkedPairs, args)
    expect(await count({})).toMatchObject({ count: 3, exhausted: 1 })
    expect(await count({ tabContractId: USDC_TAB })).toMatchObject({
      count: 2,
      exhausted: 1,
    })
    expect(await count({ tabContractId: TAB })).toMatchObject({
      count: 1,
      exhausted: 0,
    })
    await expect(count({ tabContractId: UNLISTED })).rejects.toThrow(
      /does not list/
    )
  })

  it('of a named contract is counted behind more parked pairs of the other than one read takes', async () => {
    const t = await deployment()
    const first = await addPair(t, TAB, parked(T0 - 1))
    await copies(t, first, PARKED_SCAN)
    const { voucher } = parked(T0 - 1)
    await addPair(t, USDC_TAB, {
      voucher: { ...voucher, parked: { ...voucher.parked, since: T0 - 9 } },
    })
    await addPair(t, USDC_TAB, {
      voucher: { ...voucher, parked: { ...voucher.parked, since: T0 - 2_000 } },
    })
    // Blocked after a shortfall, and never parked.
    await addPair(t, USDC_TAB, { voucher: { settleQueue: 'blocked' } })
    expect(
      await t.query(internal.tabSettlement.parkedPairs, {
        tabContractId: USDC_TAB,
      })
    ).toEqual({
      count: 2,
      oldestSince: T0 - 2_000,
      exhausted: 0,
      more: false,
      uncovered: 0,
    })
    expect(
      await t.query(internal.tabSettlement.parkedPairs, {})
    ).not.toHaveProperty('uncovered')
  })
})

describe('the sweep of ended windows', () => {
  const ended = { settleBy: LEDGER - 10 }
  const sweep = (t: T, tabContractId?: string) =>
    t.mutation(internal.tabSettlement.sweepExpired, {
      ledger: LEDGER,
      ...(tabContractId ? { tabContractId } : {}),
    })

  it('closes a pair only when its own contract is indexed past the window', async () => {
    const t = await deployment({ usdcLedger: LEDGER - 100 })
    const xlm = await addPair(t, TAB, ended)
    const usdc = await addPair(t, USDC_TAB, ended)
    // Only behind: it closes once the position is past its window.
    const waits = { closed: 0, more: false, uncovered: 0 }
    expect(await sweep(t, USDC_TAB)).toEqual(waits)
    expect(await sweep(t)).toEqual({ closed: 1, more: false })
    expect((await voucherOf(t, xlm)).state).toBe('UNPAID')
    expect((await voucherOf(t, usdc)).state).toBe('ACTIVE')
    await run(t, async ({ db }) => {
      const row = (await db.query('tabContractCursors').first())!
      await db.patch(row._id, { lastLedger: LEDGER })
    })
    expect(await sweep(t, USDC_TAB)).toEqual({ ...waits, closed: 1 })
    expect((await voucherOf(t, usdc)).state).toBe('UNPAID')
  })

  it('leaves the pairs of a contract that has no position yet, or has left the list', async () => {
    const t = await deployment({ usdcLedger: null })
    const usdc = await addPair(t, USDC_TAB, ended)
    expect(await sweep(t, USDC_TAB)).toEqual({
      closed: 0,
      more: false,
      uncovered: 1,
    })
    expect(await sweep(t)).toEqual({ closed: 0, more: false })
    const left = await deployment()
    const row = await addPair(left, USDC_TAB, ended)
    vi.stubEnv('BALANCE_CONTRACTS', '')
    expect(await sweep(left)).toEqual({ closed: 0, more: false })
    expect((await voucherOf(left, row)).state).toBe('ACTIVE')
    expect((await voucherOf(t, usdc)).state).toBe('ACTIVE')
  })

  it('closes the pairs of every contract and epoch while no other contract was ever followed', async () => {
    vi.stubEnv('BALANCE_CONTRACTS', '')
    const t = await deployment({ usdcLedger: null })
    await addPair(t, TAB, ended)
    await addPair(t, TAB, { ...ended, voucher: older, account: older })
    await addPair(t, UNLISTED, ended)
    expect(await sweep(t)).toEqual({ closed: 3, more: false })
  })

  it.each([
    ['no list', '', null, 'UNPAID'],
    ['a list', LIST, null, 'ACTIVE'],
    ['the position of a contract that was listed', '', LEDGER, 'ACTIVE'],
  ])(
    'of XLM, with %s, closes pairs of any epoch, and those of a contract with no sweep of its own',
    async (_state, list, usdcLedger, usdc) => {
      vi.stubEnv('BALANCE_CONTRACTS', list)
      const t = await deployment({ usdcLedger })
      const old = { ...ended, voucher: older, account: older }
      const mine = [
        await addPair(t, TAB, ended),
        await addPair(t, TAB, old),
        await addPair(t, TAB, { ...old, voucher: { chainEpoch: 'z-epoch' } }),
        await addPair(t, UNLISTED, ended),
        await addPair(t, UNLISTED, old),
      ]
      const open = await addPair(t, TAB, { voucher: older, account: older })
      const others = [
        await addPair(t, USDC_TAB, ended),
        await addPair(t, USDC_TAB, old),
      ]
      const closed = mine.length + (usdc === 'UNPAID' ? others.length : 0)
      expect(await sweep(t)).toEqual({ closed, more: false })
      for (const pair of mine)
        expect((await voucherOf(t, pair)).state).toBe('UNPAID')
      for (const pair of others)
        expect((await voucherOf(t, pair)).state).toBe(usdc)
      expect((await voucherOf(t, open)).state).toBe('ACTIVE')
    }
  )

  it('of XLM goes on over more than one call, and closes no more in one than without a list', async () => {
    const t = await deployment()
    const usdc = await addPair(t, USDC_TAB, ended)
    for (const over of [{}, older]) {
      const pair = await addPair(t, TAB, { ...ended, voucher: over })
      await copies(t, pair, 2)
      await copies(t, pair, 2, { settleQueue: 'blocked' })
    }
    const calls = []
    do {
      calls.push(
        await t.mutation(internal.tabSettlement.sweepExpired, {
          ledger: LEDGER,
          limit: 2,
        })
      )
    } while (calls.at(-1)!.more && calls.length < 20)
    expect(calls).toEqual([
      ...Array(4).fill({ closed: 2, more: true }),
      { closed: 2, more: false },
    ])
    expect((await voucherOf(t, usdc)).state).toBe('ACTIVE')
  })

  // Two from each queue of each epoch: eight pairs.
  it.each([
    [3, [3, 3, 2]],
    [4, [4, 4]],
    [5, [5, 3]],
  ])(
    'of XLM share one limit of %i over both queues and all epochs, and a call says whether more is left',
    async (limit, closed) => {
      const t = await deployment()
      for (const over of [{}, older]) {
        const pair = await addPair(t, TAB, { ...ended, voucher: over })
        await copies(t, pair, 1)
        await copies(t, pair, 2, { settleQueue: 'blocked' })
      }
      const call = () =>
        t.mutation(internal.tabSettlement.sweepExpired, {
          ledger: LEDGER,
          limit,
        })
      for (const [i, count] of closed.entries())
        expect(await call()).toEqual({
          closed: count,
          more: i < closed.length - 1,
        })
      expect(await call()).toEqual({ closed: 0, more: false })
    }
  )

  it('of XLM says that more is left when a later epoch has nothing to close', async () => {
    const t = await deployment()
    await copies(t, await addPair(t, TAB, ended), 2)
    await addPair(t, TAB, { voucher: { chainEpoch: 'z-epoch' } })
    const call = () =>
      t.mutation(internal.tabSettlement.sweepExpired, {
        ledger: LEDGER,
        limit: 2,
      })
    expect(await call()).toEqual({ closed: 2, more: true })
    expect(await call()).toEqual({ closed: 1, more: false })
  })

  it.each([
    ['XLM', TAB, null],
    ['USDC', USDC_TAB, USDC_TAB],
  ])(
    'of %s counts its own pairs only, after another contract in the same mutation',
    async (_asset, contract, extra) => {
      const t = await deployment()
      await copies(t, await addPair(t, contract, ended), 2)
      const swept = await run(t, (ctx) =>
        sweepEndedPairs(ctx, {
          extra,
          ledger: LEDGER,
          limit: 4,
          now: Date.now(),
          done: { pairs: 2, tips: 2 },
        })
      )
      expect(swept).toMatchObject({ closed: 2, more: true })
    }
  )

  it.each([
    ['is listed', LIST, null],
    ['has a stored position', '', LEDGER],
  ])(
    'leaves an ended pair of an older epoch of a contract that %s in what is on its way to the writer, until that epoch is voided',
    async (_state, list, usdcLedger) => {
      // A tip of the app, on a deployment with no list.
      vi.stubEnv('BALANCE_CONTRACTS', '')
      vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', 'off')
      const t = await deployment({ usdcLedger })
      const people = await seed(t)
      await tip(t, people)
      // The state after a reset of a contract that has this pair.
      await run(t, async ({ db }) => {
        const over = { ...older, tabContractId: USDC_TAB }
        const pair = (await db.query('tabVouchers').first())!
        await db.patch(pair._id, { ...over, ...ended })
        await db.patch(pair.tabAccountId, over)
      })
      vi.stubEnv('BALANCE_CONTRACTS', list)
      const shown = async () => {
        const mine = await as(t, people.authorId).query(api.earnings.mine, {})
        return {
          onItsWay: mine!.pendingCents > 0,
          since: mine!.oldestPendingAt !== null,
          tips: mine!.pendingCount,
          notPaid: mine!.notPaidCount,
        }
      }
      const waiting = { onItsWay: true, since: true, tips: 1, notPaid: 0 }
      expect(await shown()).toEqual(waiting)
      expect(await sweep(t)).toEqual({ closed: 0, more: false })
      if (list)
        expect(await sweep(t, USDC_TAB)).toMatchObject({
          closed: 0,
          more: false,
        })
      expect(await shown()).toEqual(waiting)

      const voided = (chainEpoch: string) =>
        t.mutation(internal.tabs.voidResetEpoch, { chainEpoch })
      await expect(voided(EPOCH)).rejects.toThrow('TAB_EPOCH_CURRENT')
      expect(await voided(older.chainEpoch)).toEqual({ voided: 1, more: false })
      expect(await shown()).toEqual({
        onItsWay: false,
        since: false,
        tips: 0,
        notPaid: 1,
      })
    }
  )

  it('of XLM closes its own pairs when that contract has a stored position too', async () => {
    vi.stubEnv('BALANCE_CONTRACTS', '')
    const t = await deployment()
    await run(t, async ({ db }) =>
      db.patch((await db.query('tabContractCursors').first())!._id, {
        tabContractId: TAB,
      })
    )
    const xlm = await addPair(t, TAB, ended)
    expect(await sweep(t)).toEqual({ closed: 1, more: false })
    expect((await voucherOf(t, xlm)).state).toBe('UNPAID')
  })

  /** Changes the USDC position. */
  const patchPosition = (
    t: T,
    over: Partial<Doc<'tabContractCursors'>>
  ): Promise<void> =>
    run(t, async ({ db }) => {
      const row = (await db.query('tabContractCursors').first())!
      await db.patch(row._id, over)
    })

  it.each([
    ['before', -1, 'ACTIVE'],
    ['at', 0, 'UNPAID'],
  ])(
    'for a USDC pair whose oldest unsettled receipt came %s the start of the USDC read (%i ms): %s',
    async (_when, ms, state) => {
      const t = await deployment({ followedAt: T0 })
      const start = await run(
        t,
        async ({ db }) =>
          (await db.query('tabContractCursors').first())!._creationTime
      )
      const pair = await addPair(t, USDC_TAB, {
        ...ended,
        voucher: { oldestUnsettledAt: start + ms },
      })
      const closed = state === 'UNPAID' ? 1 : 0
      const swept = { closed, more: false, uncovered: 1 - closed }
      expect(await sweep(t, USDC_TAB)).toEqual(swept)
      expect((await voucherOf(t, pair)).state).toBe(state)
      const health = await t.query(internal.tabSettlement.parkedPairs, {
        tabContractId: USDC_TAB,
      })
      expect(health).toMatchObject({ uncovered: 1 - closed })
    }
  )

  it.each([
    ['has no position', null, {}],
    [
      'has a position that stopped',
      LEDGER - 100,
      { status: 'BEHIND_RETENTION' as const },
    ],
  ])(
    'tells an operator what the settler logs while the contract %s',
    async (_why, usdcLedger, over) => {
      const t = await deployment({ usdcLedger })
      if (usdcLedger) await patchPosition(t, over)
      await addPair(t, USDC_TAB, ended)
      await addPair(t, USDC_TAB, { settleBy: LEDGER })
      const health = () =>
        t.query(internal.tabSettlement.parkedPairs, {
          tabContractId: USDC_TAB,
        })
      expect(await sweep(t, USDC_TAB)).toMatchObject({ uncovered: 1 })
      expect(await health()).toMatchObject({ uncovered: 1 })
      // The ledger of another epoch says nothing.
      await run(t, async ({ db }) =>
        db.patch((await db.query('chainCursor').first())!._id, older)
      )
      expect(await health()).toMatchObject({ uncovered: 0 })
    }
  )

  it('tells an operator what the settler logs while the XLM position is the older one', async () => {
    const t = await deployment({ followedAt: T0 })
    await run(t, async ({ db }) =>
      db.patch((await db.query('chainCursor').first())!._id, {
        lastLedger: LEDGER - 100,
        latestLedger: LEDGER - 100,
      })
    )
    await addPair(t, USDC_TAB, ended)
    const uncovered = { uncovered: 1 }
    expect(await sweep(t, USDC_TAB)).toMatchObject(uncovered)
    expect(
      await t.query(internal.tabSettlement.parkedPairs, {
        tabContractId: USDC_TAB,
      })
    ).toMatchObject(uncovered)
  })

  it('closes a covered USDC pair behind more uncovered ones than one call reads, and counts both queues', async () => {
    const t = await deployment({ followedAt: T0 })
    const old = await addPair(t, USDC_TAB, { settleBy: LEDGER - 50 })
    await copies(t, old, 3)
    await copies(t, old, 2, { settleQueue: 'blocked' })
    const later = await addPair(t, USDC_TAB, {
      ...ended,
      voucher: { oldestUnsettledAt: T0 + 1 },
    })
    expect(
      await t.mutation(internal.tabSettlement.sweepExpired, {
        ledger: LEDGER,
        limit: 2,
        tabContractId: USDC_TAB,
      })
    ).toEqual({ closed: 1, more: false, uncovered: 6 })
    expect((await voucherOf(t, later)).state).toBe('UNPAID')
    expect((await voucherOf(t, old)).state).toBe('ACTIVE')
  })

  it.each([
    ['its first read is under way', { lastLedger: 0 }],
    ['it stopped behind retention', { status: 'BEHIND_RETENTION' as const }],
  ])('closes no USDC pair while %s', async (_why, over) => {
    const t = await deployment()
    const pair = await addPair(t, USDC_TAB, ended)
    await patchPosition(t, over)
    const none = { closed: 0, more: false, uncovered: 1 }
    expect(await sweep(t, USDC_TAB)).toEqual(none)
    expect((await voucherOf(t, pair)).state).toBe('ACTIVE')
    await patchPosition(t, { lastLedger: LEDGER, status: 'LAGGING' })
    expect(await sweep(t, USDC_TAB)).toEqual({
      ...none,
      closed: 1,
      uncovered: 0,
    })
  })

  it('counts a USDC pair it may not close only once the position is past its window', async () => {
    const t = await deployment({ followedAt: T0, usdcLedger: LEDGER - 100 })
    const old = await addPair(t, USDC_TAB, ended)
    const waits = { closed: 0, more: false, uncovered: 0 }
    expect(await sweep(t, USDC_TAB)).toEqual(waits)
    await patchPosition(t, { lastLedger: LEDGER })
    expect(await sweep(t, USDC_TAB)).toEqual({ ...waits, uncovered: 1 })
    expect((await voucherOf(t, old)).state).toBe('ACTIVE')
  })

  it('logs the pairs it leaves once a run, with their contract and count', async () => {
    const t = await deployment({ followedAt: T0 })
    const old = await addPair(t, USDC_TAB, ended)
    await copies(t, old, 2)
    const covered = await addPair(t, USDC_TAB, {
      ...ended,
      voucher: { oldestUnsettledAt: T0 + 1 },
    })
    await copies(t, covered, 2)
    const deps = runDeps(t, new FakeAccount())
    let calls = 0
    deps.extras![0]!.ledger.sweepExpired = (ledger) => {
      calls++
      return t.mutation(internal.tabSettlement.sweepExpired, {
        ledger,
        limit: 2,
        tabContractId: USDC_TAB,
      })
    }
    const result = await runSettlementCycle(deps)
    expect(result.extras).toMatchObject([{ swept: 3 }])
    expect(calls).toBe(2)
    expect(deps.logs).toEqual([
      {
        code: 'TAB_SETTLER_PAIRS_UNCOVERED',
        tabContractId: USDC_TAB,
        count: 3,
      },
    ])
  })
})

describe("the operator's sweep", () => {
  const ended = { settleBy: LEDGER - 10 }
  const sweep = (t: T, args: { tabContractId?: string } = {}) =>
    t.mutation(internal.tabs.sweepUnpaid, args)

  it('closes XLM pairs alone, and USDC pairs when that contract is named, by its own position', async () => {
    const t = await deployment({ usdcLedger: LEDGER - 100 })
    const xlm = await addPair(t, TAB, ended)
    const usdc = await addPair(t, USDC_TAB, ended)
    expect(await sweep(t)).toEqual({ closed: 1, more: false })
    expect((await voucherOf(t, xlm)).state).toBe('UNPAID')
    expect(await sweep(t, { tabContractId: USDC_TAB })).toEqual({
      closed: 0,
      more: false,
      uncovered: 0,
    })
    expect((await voucherOf(t, usdc)).state).toBe('ACTIVE')
    await run(t, async ({ db }) => {
      const row = (await db.query('tabContractCursors').first())!
      await db.patch(row._id, { lastLedger: LEDGER })
    })
    expect(await sweep(t, { tabContractId: USDC_TAB })).toMatchObject({
      closed: 1,
    })
    expect((await voucherOf(t, usdc)).state).toBe('UNPAID')
    await expect(sweep(t, { tabContractId: UNLISTED })).rejects.toThrow(
      /does not list/
    )
  })

  it('leaves USDC pairs whose receipts are older than the USDC read', async () => {
    const t = await deployment({ followedAt: T0 })
    const usdc = await addPair(t, USDC_TAB, ended)
    expect(await sweep(t, { tabContractId: USDC_TAB })).toEqual({
      closed: 0,
      more: false,
      uncovered: 1,
    })
    expect((await voucherOf(t, usdc)).state).toBe('ACTIVE')
  })
})

// ---------------------------------------------------------------------------

describe('a run with two contracts', () => {
  it('settles XLM first, then USDC, one contract in each transaction', async () => {
    const t = await deployment()
    // USDC waits longer, and still comes second.
    const usdc = await addPair(t, USDC_TAB, { ageMs: 200_000 })
    const xlm = await addPair(t, TAB)
    const account = new FakeAccount()
    const result = await runSettlementCycle(runDeps(t, account))
    expect(account.steps()).toEqual([
      'xlm health',
      'xlm simulate 1',
      'xlm prepare 1',
      'xlm send',
      'xlm health',
      'xlm lookup',
      'usdc health',
      'usdc simulate 1',
      'usdc prepare 1',
      'usdc send',
      'usdc health',
      'usdc lookup',
    ])
    expect(result).toMatchObject({
      status: 'confirmed',
      submitted: 1,
      settled: 1,
      extras: [
        {
          tabContractId: USDC_TAB,
          status: 'confirmed',
          submitted: 1,
          settled: 1,
        },
      ],
    })
    for (const pair of [xlm, usdc])
      expect(await voucherOf(t, pair)).toMatchObject({
        paidOnChain: XLM.toString(),
        settleQueue: 'done',
      })
    expect(
      (await settlementsOf(t)).map((s) => [
        s.tabContractId,
        s.status,
        s.settled,
        s.voucherIds,
      ])
    ).toEqual([
      [TAB, 'CONFIRMED', 1, [xlm.voucherId]],
      [USDC_TAB, 'CONFIRMED', 1, [usdc.voucherId]],
    ])
  })

  it('is the run of XLM alone with no list: no field, call or row more', async () => {
    const deps = async (list: string) => {
      vi.stubEnv('BALANCE_CONTRACTS', list)
      vi.setSystemTime(T0)
      const t = await deployment({ usdcLedger: null })
      await addPair(t, TAB)
      const account = new FakeAccount()
      const { extras, ...alone } = runDeps(t, account)
      const { contracts, listed } = extraBalanceContracts()
      const result = await runSettlementCycle({
        ...alone,
        ...(listed
          ? {
              extras: extras!.filter((x) =>
                contracts.includes(x.tabContractId)
              ),
            }
          : {}),
      })
      return { result, steps: account.steps(), logs: alone.logs }
    }
    const alone = await deps('')
    expect(alone.result).toMatchObject({ status: 'confirmed' })
    expect(alone.result).not.toHaveProperty('extras')
    expect(alone.logs).toEqual([])
    for (const list of BAD_LISTS) {
      expect(await deps(list), list).toEqual(alone)
      expect(extraBalanceContracts(), list).toEqual({
        contracts: [],
        listed: true,
        valid: false,
      })
    }
  })

  it.each(['health', 'simulate', 'prepare', 'send'])(
    'returns the XLM result when the USDC %s call throws, and logs the contract',
    async (step) => {
      const t = await deployment()
      const xlm = await addPair(t, TAB)
      await addPair(t, USDC_TAB)
      const account = new FakeAccount()
      account.throws.add(`usdc ${step}`)
      const deps = runDeps(t, account)
      const result = await runSettlementCycle(deps)
      expect(result).toMatchObject({
        status: 'confirmed',
        settled: 1,
        extras: [{ tabContractId: USDC_TAB, status: 'error' }],
      })
      expect((await voucherOf(t, xlm)).settleQueue).toBe('done')
      expect(deps.logs).toEqual([
        {
          code: 'TAB_SETTLER_RUN_FAILED',
          tabContractId: USDC_TAB,
          message: `usdc ${step} failed`,
        },
      ])
      expect((await settlerRow(t))!.expiresAt).toBeLessThanOrEqual(Date.now())
    }
  )

  it('settles XLM when its submitter cannot read the balance', async () => {
    const t = await deployment()
    await addPair(t, TAB)
    const deps = runDeps(t, new FakeAccount())
    deps.submitter.balance = async () => {
      throw new Error('no balance')
    }
    expect(await runSettlementCycle(deps)).toMatchObject({
      status: 'confirmed',
      settled: 1,
    })
    expect(deps.logs).toEqual([])
  })

  it('settles USDC when the XLM cycle throws, and still throws that error', async () => {
    const t = await deployment()
    await addPair(t, TAB)
    const usdc = await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    account.throws.add('xlm simulate')
    const deps = runDeps(t, account)
    await expect(runSettlementCycle(deps)).rejects.toThrow(
      'xlm simulate failed'
    )
    expect((await voucherOf(t, usdc)).settleQueue).toBe('done')
    expect(deps.logs).toEqual([
      { code: 'TAB_SETTLER_RUN_FAILED', message: 'xlm simulate failed' },
    ])
    expect((await settlerRow(t))!.lastOkAt).toBeUndefined()
  })

  it('does nothing while another run holds the lease', async () => {
    const t = await deployment()
    await addPair(t, USDC_TAB, { ageMs: LAG_ALERT_MS[1] + 1 })
    await t.mutation(internal.tabSettlement.acquireSettlerLease, {
      holder: 'another run',
    })
    const account = new FakeAccount()
    const deps = runDeps(t, account)
    const result = await runSettlementCycle(deps)
    expect(result.status).toBe('busy')
    expect(result).not.toHaveProperty('extras')
    expect(account.steps()).toEqual([])
    expect(deps.logs).toEqual([])
  })

  it('records the end of the XLM cycle as the last good run, never the USDC one', async () => {
    const t = await deployment()
    await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    account.takes = { 'xlm health': 1_500, 'usdc health': 4_000 }
    const result = await runSettlementCycle(runDeps(t, account))
    expect(result).toMatchObject({
      status: 'nothing_due',
      extras: [{ status: 'confirmed' }],
    })
    expect((await settlerRow(t))!.lastOkAt).toBe(T0 + 1_500)
  })

  it.each([
    ['after it gave the lease back, with no list', '', -2],
    ['before the USDC cycle, under the lease, with one', LIST, 0],
  ])('records a good run %s', async (_when, list, place) => {
    vi.stubEnv('BALANCE_CONTRACTS', list)
    const t = await deployment({ usdcLedger: list ? LEDGER : null })
    await addPair(t, TAB)
    const account = new FakeAccount()
    const { extras, ...alone } = runDeps(t, account)
    const ledger = { ...alone.ledger }
    const order: string[] = []
    let leased: boolean | undefined
    const { recordRun, releaseLease } = alone.ledger
    ledger.recordRun = async (at) => {
      order.push('record')
      leased = (await settlerRow(t))!.expiresAt > Date.now()
      await recordRun(at)
    }
    ledger.releaseLease = async (holder) => {
      order.push('release')
      await releaseLease(holder)
    }
    const result = await runSettlementCycle({
      ...alone,
      ledger,
      ...(list ? { extras } : {}),
    })
    expect(result).toMatchObject({ status: 'confirmed', settled: 1 })
    expect(order).toEqual(place ? ['release', 'record'] : ['record', 'release'])
    expect(leased).toBe(Boolean(list))
    expect((await settlerRow(t))!.lastOkAt).toBe(T0 + 2_000)
  })

  it('records no good run when XLM failed and USDC settled', async () => {
    const t = await deployment()
    await addPair(t, TAB)
    await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    const deps = runDeps(t, account)
    const systemic = {
      ok: false as const,
      kind: 'contract' as const,
      message: 'HostError: Error(Contract, #1)',
    }
    const result = await runSettlementCycle({
      ...deps,
      submitter: { ...deps.submitter, simulate: async () => systemic },
    })
    expect(result).toMatchObject({
      status: 'failed',
      extras: [{ status: 'confirmed' }],
    })
    expect((await settlerRow(t))!.lastOkAt).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------

describe('an open settlement', () => {
  it('of USDC is resolved in the cycle of its own contract, after the XLM one', async () => {
    const t = await deployment()
    const usdc = await addPair(t, USDC_TAB, { amount: BigInt(7_000_000) })
    const account = new FakeAccount()
    account.stuck.add('usdc')
    await runSettlementCycle(runDeps(t, account))
    const [open] = await settlementsOf(t)
    expect(open).toMatchObject({ tabContractId: USDC_TAB, status: 'SUBMITTED' })
    // It lands after the run ended.
    account.stuck.clear()
    await account.submitter(USDC_TAB).send({
      reference: open!.reference!,
      txHash: open!.txHash!,
      envelopeXdr: open!.envelopeXdr!,
    })
    const untouched = await rowsOf(t, TAB)
    const xlm = await addPair(t, TAB)
    account.calls = []
    const result = await runSettlementCycle(runDeps(t, account))
    // The XLM step asks nothing about it, and waits this once.
    expect(result).toMatchObject({
      status: 'pending',
      settlementId: open!._id,
      resumed: 0,
      settled: 0,
      extras: [
        {
          tabContractId: USDC_TAB,
          status: 'nothing_due',
          resumed: 1,
          settled: 1,
        },
      ],
    })
    expect(account.steps()).toEqual([
      'xlm health',
      'usdc health',
      'usdc lookup',
    ])
    expect((await settlementsOf(t))[0]).toMatchObject({
      status: 'CONFIRMED',
      settled: 1,
      gross: '7000000',
    })
    expect(await voucherOf(t, usdc)).toMatchObject({
      paidOnChain: '7000000',
      settleQueue: 'done',
    })
    expect((await voucherOf(t, usdc)).parked).toBeUndefined()
    expect(untouched).toEqual({ accounts: [], vouchers: [] })
    expect((await voucherOf(t, xlm)).settleQueue).toBe('ready')
    expect(await runSettlementCycle(runDeps(t, account))).toMatchObject({
      status: 'confirmed',
      submitted: 1,
    })
  })

  it('reads the events of the contract it names, and of no other', () => {
    const event = ev.tabSettled({
      cumulative: XLM,
      paidAfter: XLM,
      gross: XLM,
    })
    const events = [
      [contractEventXdr(TAB, event), contractEventXdr(USDC_TAB, event)],
    ]
    expect(parseSettlementEvents(events, USDC_TAB)).toHaveLength(1)
    expect(parseSettlementEvents(events, UNLISTED)).toEqual([])
  })

  it('from before settlements named their contract takes it from its vouchers', async () => {
    const t = await deployment()
    const usdc = await addPair(t, USDC_TAB)
    const settlementId = await run(t, ({ db }) =>
      db.insert('tabSettlements', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        voucherIds: [usdc.voucherId],
        gross: '0',
        fee: '0',
        status: 'SUBMITTED',
        createdAt: T0,
        updatedAt: T0,
      })
    )
    expect(
      await t.query(internal.tabSettlement.listOpenSettlements, {})
    ).toMatchObject([{ settlementId, tabContractId: USDC_TAB }])
  })

  /** Both contracts have a due pair, and the USDC one is sent and not found. */
  async function usdcUnderWay() {
    const t = await deployment()
    const xlm = await addPair(t, TAB, { ageMs: 0 })
    await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    account.stuck.add('usdc')
    await runSettlementCycle(runDeps(t, account))
    const [open] = await settlementsOf(t)
    expect(open).toMatchObject({ tabContractId: USDC_TAB, status: 'SUBMITTED' })
    const later = await addPair(t, USDC_TAB)
    account.calls = []
    return { t, xlm, account, open: open!, later }
  }
  const usdcRow = async (t: T) =>
    (await settlementsOf(t)).find((s) => s.tabContractId === USDC_TAB)!

  it.each([
    ['listed', 'listed'],
    ['no longer listed', ''],
  ])(
    'of USDC, %s, makes the next run wait, and the log names the contract',
    async (_how, list) => {
      const { t, xlm, account, open } = await usdcUnderWay()
      vi.stubEnv('BALANCE_CONTRACTS', list && LIST)
      vi.setSystemTime(T0 + 60_000)
      const { extras, ...alone } = runDeps(t, account)
      const deps = list ? { ...alone, extras } : alone
      const result = await runSettlementCycle(deps)
      expect(result).toMatchObject({
        status: 'pending',
        settlementId: open._id,
        extras: [{ tabContractId: USDC_TAB, status: 'pending', resumed: 1 }],
      })
      expect(alone.logs).toEqual([
        {
          code: 'TAB_SETTLER_WAITING',
          tabContractId: USDC_TAB,
          settlementId: open._id,
          maxTime: T0 / 1000 + 60,
        },
      ])
      // Its own contract sends the same envelope again.
      expect(account.steps()).toEqual([
        'xlm health',
        'usdc health',
        'usdc lookup',
        'usdc send',
      ])
      expect((await voucherOf(t, xlm)).settleQueue).toBe('ready')
    }
  )

  it.each([
    [90, 'pending', 0],
    [91, 'confirmed', 1],
  ])(
    'of USDC that never landed: %i s after its start the XLM cycle is %s',
    async (seconds, status, submitted) => {
      const { t, account } = await usdcUnderWay()
      vi.setSystemTime(T0 + seconds * 1_000)
      const result = await runSettlementCycle(runDeps(t, account))
      expect(result).toMatchObject({ status, submitted })
      // Its window is 60 s and the margin 30 s.
      expect(await usdcRow(t)).toMatchObject({
        status: submitted ? 'EXPIRED' : 'SUBMITTED',
        ...(submitted ? { holdEndedAt: T0 / 1000 + seconds } : {}),
      })
      if (!submitted) expect(await usdcRow(t)).not.toHaveProperty('holdEndedAt')
    }
  )

  it('of USDC whose lookup fails holds XLM and Withdraw only until its time has passed', async () => {
    const { t, xlm, account, open, later } = await usdcUnderWay()
    account.throws.add('usdc lookup')
    const heldRows = () => run(t, (ctx) => openSettlements(ctx as QueryCtx))
    const go = () => runSettlementCycle(runDeps(t, account))
    vi.setSystemTime(T0 + 90_000)
    expect(await go()).toMatchObject({ status: 'pending', submitted: 0 })
    expect(await heldRows()).toHaveLength(1)
    const attempts = (await usdcRow(t)).attempts!
    for (let i = 1; i <= 3; i++) {
      vi.setSystemTime(T0 + 90_000 + i * 60_000)
      account.calls = []
      const result = await go()
      expect(result).toMatchObject({
        status: i === 1 ? 'confirmed' : 'nothing_due',
        extras: [{ status: 'pending', submitted: 0 }],
      })
      // Its own contract sends nothing, not even the same envelope again.
      expect(account.steps().filter((step) => step.startsWith('usdc'))).toEqual(
        ['usdc health', 'usdc lookup']
      )
      expect(await usdcRow(t)).toMatchObject({
        _id: open._id,
        status: 'SUBMITTED',
        attempts: attempts + i,
        lastError: 'usdc lookup failed',
        // The close time of the first ledger that proved it.
        holdEndedAt: T0 / 1000 + 150,
      })
      expect(await heldRows()).toEqual([])
    }
    expect((await voucherOf(t, xlm)).settleQueue).toBe('done')
    expect((await voucherOf(t, later)).settleQueue).toBe('ready')
    // An answer at last: not found, so it ends as one that never landed.
    account.throws.clear()
    account.stuck.clear()
    await go()
    expect((await usdcRow(t)).status).toBe('EXPIRED')
  })

  it('of USDC holds XLM while the node gives no ledger time', async () => {
    const { t, xlm, account } = await usdcUnderWay()
    vi.setSystemTime(T0 + 600_000)
    const deps = runDeps(t, account, {
      latestLedger: async () => ({ sequence: LEDGER, closeTime: 0 }),
    })
    expect(await runSettlementCycle(deps)).toMatchObject({ status: 'pending' })
    expect((await voucherOf(t, xlm)).settleQueue).toBe('ready')
  })

  it.each([
    ['in its time', 60],
    ['past its time', -60],
  ])(
    'of a contract that was never sent holds nothing %s, and its own cycle releases the pairs',
    async (_when, seconds) => {
      const t = await deployment()
      const xlm = await addPair(t, TAB)
      const usdc = await addPair(t, USDC_TAB)
      await ledgerFor(t, USDC_TAB).begin({
        voucherIds: [usdc.voucherId],
        cumulatives: [XLM.toString()],
        submitter: 'localKey',
        maxTime: T0 / 1000 + seconds,
        closeTime: T0 / 1000,
      })
      const account = new FakeAccount()
      expect(await runSettlementCycle(runDeps(t, account))).toMatchObject({
        status: 'confirmed',
        extras: [{ resumed: 1, status: 'confirmed' }],
      })
      const all = await settlementsOf(t)
      expect(all.map((s) => s.status)).toEqual([
        'FAILED',
        'CONFIRMED',
        'CONFIRMED',
      ])
      // It had no hold, so no end of one is stored.
      expect(all[0]).not.toHaveProperty('holdEndedAt')
      for (const pair of [xlm, usdc])
        expect((await voucherOf(t, pair)).settleQueue).toBe('done')
    }
  )

  it('of a contract that is no longer listed is followed to its end, and nothing new is sent for it', async () => {
    const { t, xlm, account, later } = await usdcUnderWay()
    vi.stubEnv('BALANCE_CONTRACTS', '')
    const alone = () => {
      const { extras: _none, ...deps } = runDeps(t, account)
      return deps
    }
    vi.setSystemTime(T0 + 91_000)
    const deps = alone()
    expect(await runSettlementCycle(deps)).toMatchObject({
      status: 'confirmed',
      extras: [{ tabContractId: USDC_TAB, status: 'expired', resumed: 1 }],
    })
    expect(deps.logs).toEqual([])
    expect((await voucherOf(t, xlm)).settleQueue).toBe('done')
    // The end of its hold is stored with no list too.
    expect(await usdcRow(t)).toMatchObject({
      status: 'EXPIRED',
      holdEndedAt: T0 / 1000 + 91,
    })
    account.calls = []
    expect(await runSettlementCycle(alone())).not.toHaveProperty('extras')
    expect(account.steps()).toEqual(['xlm health'])
    expect((await voucherOf(t, later)).settleQueue).toBe('ready')
  })

  it('found after a newer transaction does not lower the sequence that the run has seen', async () => {
    const t = await deployment()
    await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    account.throws.add('usdc lookup')
    await runSettlementCycle(runDeps(t, account))
    // It landed at 43, and its time passes with no answer.
    vi.setSystemTime(T0 + 91_000)
    account.throws.clear()
    await addPair(t, TAB)
    const deps = runDeps(t, account)
    expect(await runSettlementCycle(deps)).toMatchObject({
      status: 'confirmed',
      extras: [{ resumed: 1, settled: 1 }],
    })
    expect(account.sequence).toBe(44)
    expect(deps.run!.included).toBe(BigInt(44))
  })

  it('whose lookup is refused for time counts no attempt', async () => {
    const { t, account } = await usdcUnderWay()
    const before = await usdcRow(t)
    account.takes = { 'xlm health': EXTRA_POLL_MS - 1, 'usdc health': 1 }
    const result = await runSettlementCycle(runDeps(t, account))
    expect(result).toMatchObject({ extras: [{ status: 'pending' }] })
    expect(account.steps()).toEqual(['xlm health', 'usdc health'])
    expect(await usdcRow(t)).toEqual(before)
  })

  it.each([
    ['a withdrawal of the run', true],
    ['another open transaction', false],
  ])(
    'of a third contract past its time does not end the hold of %s on USDC',
    async (_what, withdrawing) => {
      const t = await deployment()
      const usdc = await addPair(t, USDC_TAB)
      const openOf = async (
        contract: string,
        hash: string,
        maxTime: number
      ) => {
        const pair = await addPair(t, contract)
        await run(t, async ({ db }) => {
          const settlementId = await db.insert('tabSettlements', {
            network: 'TESTNET',
            chainEpoch: EPOCH,
            tabContractId: contract,
            reference: hash.repeat(32),
            txHash: hash.repeat(32),
            maxTime,
            voucherIds: [pair.voucherId],
            gross: '0',
            fee: '0',
            status: 'SUBMITTED',
            createdAt: T0,
            updatedAt: T0,
          })
          await db.patch(pair.voucherId, {
            settleQueue: 'inflight',
            settlementId,
          })
        })
      }
      if (!withdrawing) await openOf(UNLISTED, 'ab', T0 / 1000 + 60)
      await openOf(UNLISTED, 'cd', T0 / 1000 - 60)
      const account = new FakeAccount()
      const deps = runDeps(t, account, {
        withdrawal: {
          recover: async () => withdrawing,
          dispatch: async () => false,
        },
      })
      expect(await runSettlementCycle(deps)).toMatchObject({
        status: 'pending',
        extras: [
          { tabContractId: USDC_TAB, status: 'waiting', submitted: 0 },
          {},
        ],
      })
      expect(account.steps()).not.toContain('usdc prepare 1')
      expect((await voucherOf(t, usdc)).settleQueue).toBe('ready')
    }
  )

  it('of XLM makes USDC wait, with its own lag alert', async () => {
    const t = await deployment()
    await addPair(t, TAB)
    const usdc = await addPair(t, USDC_TAB, { ageMs: LAG_ALERT_MS[0] + 1 })
    const account = new FakeAccount()
    account.stuck.add('xlm')
    const deps = { ...runDeps(t, account), pollAttempts: 1 }
    const result = await runSettlementCycle(deps)
    expect(result).toMatchObject({
      status: 'pending',
      extras: [{ tabContractId: USDC_TAB, status: 'waiting', submitted: 0 }],
    })
    expect(account.steps().filter((s) => s.startsWith('usdc'))).toEqual([
      'usdc health',
    ])
    expect(deps.logs).toEqual([
      {
        code: 'TAB_SETTLER_LAG',
        tabContractId: USDC_TAB,
        lagMs: LAG_ALERT_MS[0] + 1 + 2_000,
        thresholdMs: LAG_ALERT_MS[0],
      },
    ])
    expect((await voucherOf(t, usdc)).settleQueue).toBe('ready')
  })

  it('of XLM keeps its own contract waiting as before, and USDC only until its time has passed', async () => {
    const t = await deployment()
    await addPair(t, TAB)
    await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    account.stuck.add('xlm')
    account.throws.add('xlm lookup')
    const go = async (seconds: number) => {
      vi.setSystemTime(T0 + seconds * 1_000)
      return runSettlementCycle({ ...runDeps(t, account), pollAttempts: 0 })
    }
    const waits = { status: 'pending', extras: [{ status: 'waiting' }] }
    expect(await go(0)).toMatchObject(waits)
    // Its window is 300 s and the margin 30 s.
    expect(await go(330)).toMatchObject(waits)
    expect(await go(331)).toMatchObject({
      status: 'pending',
      extras: [{ status: 'confirmed', submitted: 1 }],
    })
    const [xlm] = await settlementsOf(t)
    expect(xlm).toMatchObject({ tabContractId: TAB, status: 'SUBMITTED' })
    expect(xlm).not.toHaveProperty('holdEndedAt')
  })

  it('left by an XLM cycle that threw keeps USDC waiting too', async () => {
    const t = await deployment()
    await addPair(t, TAB)
    await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    account.throws.add('xlm send')
    const deps = runDeps(t, account)
    await expect(runSettlementCycle(deps)).rejects.toThrow()
    expect(await settlementsOf(t)).toHaveLength(1)
    expect(account.steps().at(-1)).toBe('usdc health')
    expect(deps.logs).toEqual([
      { code: 'TAB_SETTLER_RUN_FAILED', message: 'xlm send failed' },
    ])
  })

  it('for a withdrawal keeps USDC waiting', async () => {
    const t = await deployment()
    await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    const result = await runSettlementCycle(
      runDeps(t, account, {
        withdrawal: { recover: async () => false, dispatch: async () => true },
      })
    )
    expect(result).toMatchObject({
      status: 'pending',
      extras: [{ status: 'waiting' }],
    })
    expect(await settlementsOf(t)).toEqual([])
  })
})

// ---------------------------------------------------------------------------

describe('a pair of the USDC contract is due', () => {
  const settles = async (
    pair: Parameters<typeof addPair>[2],
    due?: Parameters<typeof runDeps>[2]
  ) => {
    vi.setSystemTime(T0)
    const t = await deployment()
    const row = await addPair(t, USDC_TAB, pair)
    await runSettlementCycle(runDeps(t, new FakeAccount(), due))
    return (await voucherOf(t, row)).settleQueue === 'done'
  }
  const due = { due: { ageMs: 30_000, amount: DUE_AMOUNT } }

  it('by its age, and never by its amount', async () => {
    const large = DUE_AMOUNT * BigInt(1_000)
    expect(await settles({ ageMs: 30_000, amount: large }, due)).toBe(false)
    expect(await settles({ ageMs: 30_000, amount: large })).toBe(false)
    expect(await settles({ ageMs: 30_001, amount: BigInt(1) }, due)).toBe(true)
    // The run after an acceptance takes every ready pair.
    expect(
      await settles({ ageMs: 0 }, { due: { ageMs: 0, amount: DUE_AMOUNT } })
    ).toBe(true)
  })

  it('when its account closes or its window ends, also while settlement is held', async () => {
    const held = { due: HOLD_DUE_RULE }
    expect(await settles({ ageMs: 9_000_000 }, held)).toBe(false)
    expect(await settles({ account: { status: 'CLOSING' } }, held)).toBe(true)
    expect(await settles({ settleBy: LEDGER + EXPIRING_LEDGERS }, held)).toBe(
      true
    )
  })
})

// ---------------------------------------------------------------------------

describe('the time a USDC cycle may take', () => {
  /** XLM is quiet and its one health call takes `xlmMs`. */
  async function timed(
    takes: Record<string, number>,
    pairs = 1,
    prepare?: (account: FakeAccount) => void
  ) {
    const t = await deployment()
    const pair = await addPair(t, USDC_TAB)
    for (let i = 1; i < pairs; i++) await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    account.takes = takes
    prepare?.(account)
    const deps = runDeps(t, account)
    const result = await runSettlementCycle(deps)
    const calls = account.calls.filter((c) => c.step.startsWith('usdc'))
    return { t, pair, account, calls, deps, extra: result.extras![0]! }
  }

  it('starts to settle before 20 seconds of the run, and from then on only reads its queue', async () => {
    const early = await timed({ 'xlm health': 19_999 })
    expect(early.extra.status).toBe('confirmed')
    vi.setSystemTime(T0)
    const late = await timed({ 'xlm health': 20_000 })
    expect(late.extra).toMatchObject({ status: 'waiting', submitted: 0 })
    expect(late.calls.map((c) => c.step)).toEqual(['usdc health'])
    expect(await settlementsOf(late.t)).toEqual([])
    expect(late.deps.logs).toEqual([])
  })

  it('reads its queue by the ledger of the XLM cycle when the run is too late for a call', async () => {
    const t = await deployment()
    await addPair(t, USDC_TAB, { ageMs: LAG_ALERT_MS[0] + 1 })
    const account = new FakeAccount()
    account.takes = { 'xlm health': EXTRA_POLL_MS }
    const deps = runDeps(t, account)
    expect(await runSettlementCycle(deps)).toMatchObject({
      status: 'nothing_due',
      extras: [{ status: 'waiting', submitted: 0 }],
    })
    expect(account.steps()).toEqual(['xlm health'])
    expect(deps.logs).toEqual([
      {
        code: 'TAB_SETTLER_LAG',
        tabContractId: USDC_TAB,
        lagMs: LAG_ALERT_MS[0] + 1 + EXTRA_POLL_MS,
        thresholdMs: LAG_ALERT_MS[0],
      },
    ])
  })

  it('counts its own first call before it starts', async () => {
    const { extra, calls, deps } = await timed({
      'xlm health': 15_000,
      'usdc health': 5_000,
    })
    expect(extra.status).toBe('waiting')
    expect(calls.map((c) => c.step)).toEqual(['usdc health'])
    expect(deps.logs).toEqual([])
  })

  it.each([
    [29_999, 'confirmed'],
    [30_000, 'waiting'],
  ])(
    'with a simulation that ends at %i ms, the settlement is %s',
    async (ends, status) => {
      const { extra, t, pair, deps, calls } = await timed({
        'xlm health': 10_000,
        'usdc simulate': ends - 10_000,
      })
      expect(extra.status).toBe(status)
      expect(deps.logs).toEqual([])
      if (status === 'waiting') {
        // No record, no signature, and the pair waits for the next run.
        expect(await settlementsOf(t)).toEqual([])
        expect(calls.map((c) => c.step)).toEqual([
          'usdc health',
          'usdc simulate 1',
        ])
        expect((await voucherOf(t, pair)).settleQueue).toBe('ready')
      }
    }
  )

  it('starts no second simulation of a failing batch at 30 seconds', async () => {
    const { extra, calls } = await timed(
      { 'xlm health': 10_000, 'usdc simulate': 10_000 },
      3,
      (account) => {
        account.poisoned = {
          has: () => true,
        } as unknown as FakeAccount['poisoned']
      }
    )
    expect(extra.status).toBe('waiting')
    expect(calls.map((c) => [c.step, c.at])).toEqual([
      ['usdc health', 10_000],
      ['usdc simulate 3', 10_000],
      ['usdc simulate 2', 20_000],
    ])
  })

  it('looks a sent transaction up three times at most, never after 35 seconds', async () => {
    const stuck = (account: FakeAccount) => {
      account.stuck.add('usdc')
    }
    const quick = await timed({}, 1, stuck)
    expect(quick.extra.status).toBe('pending')
    expect(
      quick.calls.filter((c) => c.step === 'usdc lookup').map((c) => c.at)
    ).toEqual([2_000, 7_000, 12_000])
    for (const [sendMs, lookups, ends] of [
      [22_999, [34_999], 34_999],
      [23_000, [], 33_000],
    ] as const) {
      vi.setSystemTime(T0)
      const slow = await timed(
        { 'xlm health': 10_000, 'usdc send': sendMs },
        1,
        stuck
      )
      expect(
        slow.calls.filter((c) => c.step === 'usdc lookup').map((c) => c.at)
      ).toEqual(lookups)
      expect(slow.extra.status).toBe('pending')
      // It does not sleep toward a lookup that it may not make.
      expect(slow.deps.now() - T0).toBe(ends)
    }
  })

  it('holds the account for 60 seconds at most, where XLM takes its 300', async () => {
    const t = await deployment()
    await addPair(t, TAB)
    await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    account.takes = { 'xlm lookup': 1_000 }
    await runSettlementCycle(runDeps(t, account))
    expect(account.windows).toEqual({
      xlm: T0 / 1000 + SETTLE_TX_WINDOW_SECONDS,
      // After the XLM cycle: 2 s of sleep and 1 s of lookup.
      usdc: T0 / 1000 + 3 + 60,
    })
  })

  it('sends one batch of 32, and of a failing batch takes the first four pairs apart', async () => {
    const t = await deployment()
    const pairs = []
    for (let i = 0; i < MAX_SETTLE_BATCH + 3; i++)
      pairs.push(await addPair(t, USDC_TAB, { ageMs: 100_000 - i }))
    const account = new FakeAccount()
    account.poisoned.add(pairs[1]!.writer)
    const deps = runDeps(t, account)
    const first = (await runSettlementCycle(deps)).extras![0]!
    expect(first).toMatchObject({
      status: 'confirmed',
      submitted: 3,
      rejected: 1,
      // The 28 it did not take apart, and the 3 past the batch.
      remainingDue: 31,
    })
    expect(
      account.steps().filter((s) => s.startsWith('usdc simulate'))
    ).toEqual([
      'usdc simulate 32',
      'usdc simulate 4',
      'usdc simulate 2',
      'usdc simulate 1',
      'usdc simulate 1',
      'usdc simulate 2',
      'usdc simulate 3',
    ])
    expect(deps.logs).toEqual([
      {
        code: 'TAB_SETTLER_REJECTED',
        tabContractId: USDC_TAB,
        count: 1,
        voucherIds: [pairs[1]!.voucherId],
      },
    ])
    // The rest of the batch settles in the next run.
    const second = (await runSettlementCycle(runDeps(t, account))).extras![0]!
    expect(second).toMatchObject({ status: 'confirmed', submitted: 31 })
  })

  it('dear USDC pairs hold neither XLM nor the USDC pairs behind them', async () => {
    const t = await deployment()
    const xlm = await addPair(t, TAB)
    const pairs = [
      await addPair(t, USDC_TAB, { ageMs: 100_000 }),
      await addPair(t, USDC_TAB, { ageMs: 99_000 }),
      await addPair(t, USDC_TAB, { ageMs: 98_000 }),
      await addPair(t, USDC_TAB, { ageMs: 97_000 }),
      await addPair(t, USDC_TAB),
      await addPair(t, USDC_TAB),
    ]
    const account = new FakeAccount()
    // The first four, which one run of this contract takes apart.
    for (const p of pairs.slice(0, 4)) account.dear.add(p.writer)
    const deps = runDeps(t, account)
    const result = await runSettlementCycle(deps)
    expect(result).toMatchObject({
      status: 'confirmed',
      submitted: 1,
      extras: [
        {
          status: 'confirmed',
          submitted: 2,
          held: { reason: 'fee_ceiling', count: 4 },
        },
      ],
    })
    expect(result.held).toBeUndefined()
    expect(deps.logs).toEqual([
      expect.objectContaining({
        code: 'TAB_SETTLER_FEE_CEILING',
        tabContractId: USDC_TAB,
        count: 4,
      }),
    ])
    expect((await voucherOf(t, xlm))!.paidOnChain).toBe(XLM.toString())
  })

  it('makes 12 simulations at most', async () => {
    const t = await deployment()
    for (let i = 0; i < 6; i++) await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    const deps = runDeps(t, account)
    const [extra] = deps.extras!
    let simulations = 0
    let alone = 0
    // No two pairs ever pass together, and the fourth one alone fails too:
    // 1 for the batch, 7 for its first four, 5 for the three that are left.
    const simulate = async (vouchers: unknown[]) => {
      simulations++
      if (vouchers.length === 1 && ++alone !== 4) {
        return { ok: true as const, fee: BigInt(5_000) }
      }
      return {
        ok: false as const,
        kind: 'contract' as const,
        message: 'HostError: Error(Crypto, InvalidInput)',
      }
    }
    const result = await runSettlementCycle({
      ...deps,
      extras: [{ ...extra!, submitter: { ...extra!.submitter, simulate } }],
    })
    expect(simulations).toBe(12)
    expect(result).toMatchObject({
      status: 'nothing_due',
      extras: [{ status: 'error' }],
    })
    expect(await settlementsOf(t)).toEqual([])
  })
})

// ---------------------------------------------------------------------------

describe('before a settlement is sent', () => {
  const passphrase = PASSPHRASE
  const envelope = (
    contract: string,
    fn = 'settle',
    extra?: 'second operation' | 'payment'
  ) => {
    const builder = new TransactionBuilder(
      new Account(SETTLER.publicKey(), '1'),
      { fee: '100', networkPassphrase: passphrase }
    ).setTimebounds(0, T0 / 1000)
    const call = new Contract(contract).call(fn, nativeToScVal(1))
    const bump = Operation.bumpSequence({ bumpTo: '2' })
    if (extra !== 'payment') builder.addOperation(call)
    if (extra) builder.addOperation(bump)
    return builder.build()
  }

  it('reads the contract of one settle call, and none from any other transaction', () => {
    expect(settledContract(envelope(USDC_TAB).toXDR())).toBe(USDC_TAB)
    expect(settledContract(envelope(USDC_TAB, 'claim').toXDR())).toBeNull()
    expect(
      settledContract(envelope(TAB, 'settle', 'second operation').toXDR())
    ).toBeNull()
    expect(
      settledContract(envelope(TAB, 'settle', 'payment').toXDR())
    ).toBeNull()
    expect(
      settledContract(
        TransactionBuilder.buildFeeBumpTransaction(
          Keypair.random(),
          '200',
          envelope(TAB),
          passphrase
        ).toXDR()
      )
    ).toBeNull()
    for (const none of [null, '', 'fixture', 'AAAA'])
      expect(settledContract(none)).toBeUndefined()
  })

  it('a run notes the sequence of an included envelope, and nothing for what it cannot read', () => {
    const run = newRun()
    const bumped = TransactionBuilder.buildFeeBumpTransaction(
      Keypair.random(),
      '200',
      envelope(TAB),
      passphrase
    ).toXDR()
    for (const none of [undefined, null, '', 'fixture', bumped])
      noteIncluded(run, none)
    expect(run.included).toBeNull()
    noteIncluded(run, envelope(USDC_TAB).toXDR())
    expect(run.included).toBe(BigInt(2))
    // A withdrawal uses the same account.
    run.included = BigInt(1)
    noteIncluded(run, envelope(TAB, 'claim').toXDR())
    expect(run.included).toBe(BigInt(2))
  })

  it.each([
    ['another contract', () => envelope(TAB)],
    ['another function', () => envelope(USDC_TAB, 'claim')],
    [
      'a second operation',
      () => envelope(USDC_TAB, 'settle', 'second operation'),
    ],
  ])('the settler key does not sign %s', async (_name, returned) => {
    const signed = vi.spyOn(Keypair.prototype, 'sign')
    const submitter = localKeySubmitter({
      keypair: SETTLER,
      passphrase,
      tabContractId: USDC_TAB,
      server: {
        getAccount: async (id: string) => new Account(id, '1'),
        prepareTransaction: async () => returned(),
      } as unknown as rpc.Server,
      rpcClient: {} as RpcClient,
    })
    await expect(
      submitter.prepare([], T0 / 1000, SETTLE_FEE_LAST)
    ).rejects.toThrow('Not a settlement on this balance contract')
    expect(signed).not.toHaveBeenCalled()
  })

  const begin = (t: T, voucherId: Id<'tabVouchers'>, tabContractId?: string) =>
    t.mutation(internal.tabSettlement.begin, {
      voucherIds: [voucherId],
      cumulatives: [XLM.toString()],
      submitter: 'localKey',
      maxTime: T0 / 1000 + 60,
      closeTime: T0 / 1000,
      ...(tabContractId ? { tabContractId } : {}),
    })

  it.each([
    ['USDC pair for XLM', USDC_TAB, undefined],
    ['XLM pair for USDC', TAB, USDC_TAB],
  ])('a record refuses a %s', async (_name, of, named) => {
    const t = await deployment()
    const pair = await addPair(t, of)
    const before = await voucherOf(t, pair)
    await expect(begin(t, pair.voucherId, named)).rejects.toThrow(
      /of another balance contract/
    )
    expect(await settlementsOf(t)).toEqual([])
    expect(await voucherOf(t, pair)).toEqual(before)
  })

  it('a record refuses a contract the deployment does not list', async () => {
    const t = await deployment()
    const pair = await addPair(t, UNLISTED)
    await expect(begin(t, pair.voucherId, UNLISTED)).rejects.toThrow(
      /does not list/
    )
  })

  it.each([
    ['of its own contract is open', USDC_TAB, 10_000],
    ['of the other contract may still land', TAB, 0],
  ])('a record refuses while a settlement %s', async (_name, of, after) => {
    const t = await deployment()
    const open = await addPair(t, of)
    const next = await addPair(t, USDC_TAB)
    await run(t, ({ db }) =>
      db.insert('tabSettlements', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabContractId: of,
        reference: 'ab'.repeat(32),
        maxTime: T0 / 1000 - 30 - after,
        voucherIds: [open.voucherId],
        gross: '0',
        fee: '0',
        status: 'SUBMITTED',
        createdAt: T0,
        updatedAt: T0,
      })
    )
    await expect(begin(t, next.voucherId, USDC_TAB)).rejects.toThrow(
      'A settlement is already open'
    )
    // One second more, and that of the other contract cannot land.
    const [row] = await settlementsOf(t)
    await run(t, ({ db }) =>
      db.patch(row!._id, { maxTime: T0 / 1000 - 31 - after })
    )
    const again = begin(t, next.voucherId, USDC_TAB)
    if (of === USDC_TAB) await expect(again).rejects.toThrow('already open')
    else await again
  })

  it('a record takes an envelope of its own contract only, and the next run releases the pair of a refused one', async () => {
    const t = await deployment()
    const pair = await addPair(t, USDC_TAB, { ageMs: 0 })
    const settlementId = await begin(t, pair.voucherId, USDC_TAB)
    const record = (envelopeXdr: string) =>
      t.mutation(internal.tabSettlement.recordPrepared, {
        settlementId,
        reference: 'ab'.repeat(32),
        txHash: 'ab'.repeat(32),
        envelopeXdr,
      })
    for (const wrong of [envelope(TAB), envelope(USDC_TAB, 'claim')])
      await expect(record(wrong.toXDR())).rejects.toThrow(
        /does not settle on this balance contract/
      )
    expect((await settlementsOf(t))[0]).toMatchObject({ status: 'PREPARED' })
    const account = new FakeAccount()
    await runSettlementCycle(runDeps(t, account))
    expect(account.steps()).not.toContain('usdc send')
    expect((await settlementsOf(t))[0]).toMatchObject({
      status: 'FAILED',
      lastError: 'not_sent',
    })
    expect((await voucherOf(t, pair)).settleQueue).toBe('ready')
    const again = await begin(t, pair.voucherId, USDC_TAB)
    await t.mutation(internal.tabSettlement.recordPrepared, {
      settlementId: again,
      reference: 'cd'.repeat(32),
      txHash: 'cd'.repeat(32),
      envelopeXdr: envelope(USDC_TAB).toXDR(),
    })
    expect((await settlementsOf(t))[1]).toMatchObject({ status: 'SUBMITTED' })
  })
})

// ---------------------------------------------------------------------------

describe('a settlement event', () => {
  it("is this deployment's own only with a settlement sent on the same contract", async () => {
    const t = await deployment()
    const usdc = await addPair(t, USDC_TAB)
    const hash = 'ef'.repeat(32)
    const spy = errors()
    const sentOn = (tabContractId: string) =>
      run(t, ({ db }) =>
        db.insert('tabSettlements', {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          tabContractId,
          txHash: hash,
          voucherIds: [],
          gross: '0',
          fee: '0',
          status: 'CONFIRMED',
          createdAt: T0,
          updatedAt: T0,
        })
      )
    const settlement = await sentOn(TAB)
    const quarter = XLM / BigInt(4)
    /** Pays one more quarter of the voucher, outside any settlement run. */
    const pay = (nth: number) =>
      t.mutation(internal.chain.indexer.ingestBackfill, {
        inChainOrder: true,
        events: [
          {
            ...ev.tabSettled(
              {
                reader: usdc.reader,
                writer: usdc.writer,
                cumulative: quarter * BigInt(nth),
                paidAfter: quarter * BigInt(nth),
                gross: quarter,
              },
              { txHash: hash, ledger: LEDGER + nth }
            ),
            contractId: USDC_TAB,
          },
        ],
      })
    await pay(1)
    const outside = () =>
      run(t, ({ db }) => db.query('tabOutsideEvents').collect())
    expect(await outside()).toMatchObject([{ kind: 'settled_not_sent' }])
    expect(logged(spy).map((l) => l.code)).toContain(
      'CHAIN_TAB_SETTLER_UNRECORDED'
    )
    // Nor does a settlement that names no contract speak for every one: its
    // vouchers say which it is.
    const { voucherId } = await addPair(t, TAB)
    await run(t, ({ db }) =>
      db.patch(settlement, {
        tabContractId: undefined,
        voucherIds: [voucherId],
      })
    )
    await pay(2)
    expect(await outside()).toHaveLength(2)
    // One on the event's own contract is ours, also behind the other.
    const own = await sentOn(USDC_TAB)
    await pay(3)
    expect(await outside()).toHaveLength(2)
    await run(t, async ({ db }) => {
      await db.delete(own)
      await db.patch(settlement, { voucherIds: [usdc.voucherId] })
    })
    await pay(4)
    expect(await outside()).toHaveLength(2)
  })
})

describe('the recorded end of a hold', () => {
  const page = 500
  const clear = (t: T, args: { apply?: boolean; cursor?: string } = {}) =>
    t.mutation(internal.tabSettlement.clearHoldEnds, args)
  const withHold = async (t: T) =>
    (await settlementsOf(t)).filter((row) => 'holdEndedAt' in row).length

  it('is counted, and removed from every settlement a page at a time', async () => {
    const t = await deployment()
    await run(t, async ({ db }) => {
      for (let i = 0; i < page + 3; i++)
        await db.insert('tabSettlements', {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          voucherIds: [],
          gross: '0',
          fee: '0',
          status: i % 2 ? 'EXPIRED' : 'SUBMITTED',
          ...(i % 100 && i !== page + 2 ? {} : { holdEndedAt: T0 / 1000 }),
          createdAt: T0,
          updatedAt: T0,
        })
    })
    expect(await clear(t)).toMatchObject({
      apply: false,
      read: page,
      withField: 5,
      isDone: false,
    })
    expect(await withHold(t)).toBe(7)
    const first = await clear(t, { apply: true })
    expect(first).toMatchObject({ apply: true, withField: 5, isDone: false })
    expect(await withHold(t)).toBe(2)
    expect(
      await clear(t, { apply: true, cursor: first.continueCursor })
    ).toMatchObject({ read: 3, withField: 2, isDone: true })
    expect(await withHold(t)).toBe(0)
  })

  it.each([
    ['early', -1, undefined],
    ['proven', 0, undefined],
    ['already recorded', 0, 5],
  ])('is stored once, for a ledger that proves it: %s', async (_n, ms, had) => {
    const t = await deployment()
    const maxTime = T0 / 1000
    const settlementId = await run(t, ({ db }) =>
      db.insert('tabSettlements', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabContractId: USDC_TAB,
        maxTime,
        voucherIds: [],
        gross: '0',
        fee: '0',
        status: 'SUBMITTED',
        ...(had ? { holdEndedAt: had } : {}),
        createdAt: T0,
        updatedAt: T0,
      })
    )
    const closeTime = maxTime + 31 + ms
    await t.mutation(internal.tabSettlement.endHold, {
      settlementId,
      closeTime,
    })
    const [row] = await settlementsOf(t)
    expect(row!.holdEndedAt).toBe(had ?? (ms ? undefined : closeTime))
    // A settled one takes none, and keeps the one it has.
    await run(t, ({ db }) =>
      db.patch(settlementId, { status: 'EXPIRED', holdEndedAt: had })
    )
    await t.mutation(internal.tabSettlement.endHold, {
      settlementId,
      closeTime: closeTime + 60,
    })
    expect((await settlementsOf(t))[0]!.holdEndedAt).toBe(had)
  })
})

describe('the ledger view of a contract', () => {
  it('passes its contract to every call that depends on one', async () => {
    const calls: Array<Record<string, unknown>> = []
    const note = async (_ref: unknown, args: Record<string, unknown>) => {
      calls.push(args)
      return {}
    }
    const ctx = { runQuery: note, runMutation: note } as unknown as ActionCtx
    for (const contract of [undefined, USDC_TAB]) {
      const ledger = convexSettlementLedger(ctx, 'G', contract)
      await ledger.sweepExpired(1)
      await ledger.returnParked(2)
      await ledger.select(at)
      await ledger.begin({
        voucherIds: [],
        cumulatives: [],
        submitter: 's',
        maxTime: 3,
        closeTime: 4,
      })
    }
    expect(calls.map((c) => c.tabContractId)).toEqual([
      ...Array(4).fill(undefined),
      ...Array(4).fill(USDC_TAB),
    ])
  })
})
