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
import { internal } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { ActionCtx, QueryCtx } from '../../convex/_generated/server'
import type { RpcClient } from '../../convex/lib/chain/rpc'
import {
  DUE_AMOUNT,
  EXPIRING_LEDGERS,
  HOLD_DUE_RULE,
  LAG_ALERT_MS,
  MAX_PARK_RETURNS,
  MAX_SETTLE_BATCH,
  PARK_RETURNS_PER_RUN,
  SETTLE_TX_WINDOW_SECONDS,
  parseSettlementEvents,
  runSettlementCycle,
  settledContract,
  type SelectionResult,
} from '../../convex/lib/chain/settler'
import { SELECTION_SCAN } from '../../convex/lib/chain/settlementStore'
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
  ev,
  type T,
} from './tab-kit'
import {
  BAD_LISTS,
  FakeAccount,
  UNLISTED,
  USDC_TAB,
  addPair,
  contractEventXdr,
  copies,
  deployment,
  errors,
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
    expect(await sweep(t, USDC_TAB)).toEqual({ closed: 0, more: false })
    expect(await sweep(t)).toEqual({ closed: 1, more: false })
    expect((await voucherOf(t, xlm)).state).toBe('UNPAID')
    expect((await voucherOf(t, usdc)).state).toBe('ACTIVE')
    await run(t, async ({ db }) => {
      const row = (await db.query('tabContractCursors').first())!
      await db.patch(row._id, { lastLedger: LEDGER })
    })
    expect(await sweep(t, USDC_TAB)).toEqual({ closed: 1, more: false })
    expect((await voucherOf(t, usdc)).state).toBe('UNPAID')
  })

  it('leaves the pairs of a contract that has no position yet, or has left the list', async () => {
    const t = await deployment({ usdcLedger: null })
    const usdc = await addPair(t, USDC_TAB, ended)
    expect(await sweep(t, USDC_TAB)).toEqual({ closed: 0, more: false })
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
  it('of USDC is resolved by its own contract, in the XLM step of the next run', async () => {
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
    const result = await runSettlementCycle(runDeps(t, account))
    // Resumed, and not counted as a payment of the XLM cycle.
    expect(result).toMatchObject({
      status: 'nothing_due',
      resumed: 1,
      settled: 0,
    })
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
    expect(await rowsOf(t, TAB)).toEqual(untouched)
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

  it('of USDC makes the next run wait, and the log names the contract', async () => {
    const t = await deployment()
    const xlm = await addPair(t, TAB, { ageMs: 0 })
    await addPair(t, USDC_TAB)
    const account = new FakeAccount()
    account.stuck.add('usdc')
    await runSettlementCycle(runDeps(t, account))
    const [open] = await settlementsOf(t)
    vi.setSystemTime(T0 + 60_000)
    const deps = runDeps(t, account)
    const result = await runSettlementCycle(deps)
    expect(result).toMatchObject({
      status: 'pending',
      settlementId: open!._id,
      extras: [{ tabContractId: USDC_TAB, status: 'waiting' }],
    })
    expect(deps.logs).toEqual([
      {
        code: 'TAB_SETTLER_WAITING',
        tabContractId: USDC_TAB,
        settlementId: open!._id,
        maxTime: T0 / 1000 + 60,
      },
    ])
    expect((await voucherOf(t, xlm)).settleQueue).toBe('ready')
    // Without the setting the same wait logs nothing.
    const { extras: _none, ...alone } = runDeps(t, account)
    expect((await runSettlementCycle(alone)).status).toBe('pending')
    expect(alone.logs).toEqual([])
    // It never landed: 30 s after its window XLM settles again.
    vi.setSystemTime(T0 + 91_000)
    expect(await runSettlementCycle(runDeps(t, account))).toMatchObject({
      status: 'confirmed',
      submitted: 1,
    })
    expect((await settlementsOf(t))[0]!.status).toBe('EXPIRED')
    expect((await voucherOf(t, xlm)).settleQueue).toBe('done')
  })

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
    for (const [sendMs, lookups] of [
      [23_000, [35_000]],
      [23_001, []],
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
      remainingDue: 3,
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
      if (vouchers.length === 1 && ++alone !== 4) return { ok: true as const }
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
    await expect(submitter.prepare([], T0 / 1000)).rejects.toThrow(
      'Not a settlement on this balance contract'
    )
    expect(signed).not.toHaveBeenCalled()
  })

  const begin = (t: T, voucherId: Id<'tabVouchers'>, tabContractId?: string) =>
    t.mutation(internal.tabSettlement.begin, {
      voucherIds: [voucherId],
      cumulatives: [XLM.toString()],
      submitter: 'localKey',
      maxTime: T0 / 1000 + 60,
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
    const settlement = await run(t, ({ db }) =>
      db.insert('tabSettlements', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabContractId: TAB,
        txHash: hash,
        voucherIds: [],
        gross: '0',
        fee: '0',
        status: 'CONFIRMED',
        createdAt: T0,
        updatedAt: T0,
      })
    )
    const half = XLM / BigInt(2)
    const pay = (paidAfter: bigint, ledger: number) =>
      t.mutation(internal.chain.indexer.ingestBackfill, {
        inChainOrder: true,
        events: [
          {
            ...ev.tabSettled(
              {
                reader: usdc.reader,
                writer: usdc.writer,
                cumulative: paidAfter,
                paidAfter,
                gross: half,
              },
              { txHash: hash, ledger }
            ),
            contractId: USDC_TAB,
          },
        ],
      })
    await pay(half, LEDGER + 1)
    const outside = () =>
      run(t, ({ db }) => db.query('tabOutsideEvents').collect())
    expect(await outside()).toMatchObject([{ kind: 'settled_not_sent' }])
    expect(logged(spy).map((l) => l.code)).toContain(
      'CHAIN_TAB_SETTLER_UNRECORDED'
    )
    // The same settlement on the event's own contract is ours.
    await run(t, ({ db }) => db.patch(settlement, { tabContractId: USDC_TAB }))
    await pay(XLM, LEDGER + 2)
    expect(await outside()).toHaveLength(1)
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
      })
    }
    expect(calls.map((c) => c.tabContractId)).toEqual([
      ...Array(4).fill(undefined),
      ...Array(4).fill(USDC_TAB),
    ])
  })
})
