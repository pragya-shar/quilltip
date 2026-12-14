/// <reference types="vite/client" />
/**
 * Reconciliation on a deployment that lists a second balance contract. A run
 * is for one contract: it reads that contract, waits for that contract's
 * own indexer position and changes that contract's account only.
 */
import { describe, expect, it, vi } from 'vitest'
import { Address, TransactionBuilder } from '@stellar/stellar-sdk'
import { internal } from '../../convex/_generated/api'
import type { Doc } from '../../convex/_generated/dataModel'
import {
  AUTO_HOLD_MS,
  AUTO_PER_CALL,
  AUTO_PER_CALL_EXTRA,
  CALLS_PER_RUN,
  INDEXER_WAIT_MS,
  NEW_READ,
  type ReconcileResult,
} from '../../convex/chain/tabReconcile'
import { fakeRpcFetch } from './fixtures'
import {
  LEDGER,
  PASSPHRASE,
  READER,
  T0,
  TAB,
  WRITER,
  XLM,
  type T,
} from './tab-kit'
import { answerView, viewData } from './tab-views'
import {
  UNLISTED,
  USDC_TAB,
  addPair,
  copies,
  deployment,
  errors,
  logged,
  nameOf,
  run,
  withTwoContracts,
} from './two-contract-kit'

withTwoContracts()

const BALANCE = BigInt(1_000) * XLM
const job = internal.chain.tabReconcile

/** Both contracts answer their views at one ledger; `asked` names each. */
function fakeViews(ledger = LEDGER) {
  const asked: string[] = []
  vi.stubGlobal(
    'fetch',
    fakeRpcFetch((method, params) => {
      if (method !== 'simulateTransaction') throw new Error(method)
      const { transaction } = params as { transaction: string }
      const tx = TransactionBuilder.fromXDR(transaction, PASSPHRASE)
      const op = tx.operations[0] as unknown as {
        func: { invokeContract: { contractAddress: never } }
      }
      asked.push(
        nameOf(
          Address.fromScAddress(
            op.func.invokeContract.contractAddress
          ).toString()
        )
      )
      const view = answerView(
        {
          ledger: () => ledger,
          balance: () => BALANCE,
          gift: () => BigInt(0),
          paid: () => BigInt(0),
          granted: () => false,
        },
        transaction,
        0
      )
      return {
        latestLedger: view.ledger,
        results: [{ xdr: view.value.toXDR('base64') }],
        ...viewData(view.method),
      }
    })
  )
  return asked
}

/** The result of a run whose waits go by on the fake clock. */
async function settled<R>(running: Promise<R>): Promise<R> {
  let done = false
  const result = running.finally(() => {
    done = true
  })
  while (!done) await vi.advanceTimersByTimeAsync(1_000)
  return result
}

const fence = (over: Partial<NonNullable<Doc<'tabAccounts'>['orderFence']>>) =>
  ({
    orderFence: { since: T0 - 1_000, reason: 'backfill', ...over },
  }) satisfies Partial<Doc<'tabAccounts'>>

/** One reader with a fenced account and the same pair in both contracts. */
async function bothFenced(over = {}) {
  const t = await deployment()
  const pair = { reader: READER, writer: WRITER, account: fence(over) }
  await addPair(t, USDC_TAB, pair)
  await addPair(t, TAB, pair)
  return t
}

const account = (t: T, contract: string) =>
  run(
    t,
    async ({ db }) =>
      (await db.query('tabAccounts').collect()).find(
        (a) => a.tabContractId === contract
      )!
  )

const scheduled = (t: T) =>
  run(t, async ({ db }) =>
    (await db.system.query('_scheduled_functions').collect()).map(
      (f) => f.args[0] as Record<string, unknown>
    )
  )

type Call = (operation: string, args: string) => unknown

/**
 * Makes one operation of the platform fail when its arguments hold `holding`,
 * until the returned function is called.
 */
function failOn(operation: string, holding: RegExp): () => void {
  const platform = (globalThis as unknown as { Convex: object }).Convex
  const kinds = ['syscall', 'asyncSyscall']
  const real = kinds.map(
    (kind) => Object.getOwnPropertyDescriptor(platform, kind)!
  )
  for (const [i, kind] of kinds.entries())
    Object.defineProperty(platform, kind, {
      configurable: true,
      get: (): Call => {
        const call = real[i]!.get!.call(platform) as Call
        return (name, args) => {
          if (name === operation && holding.test(args))
            throw new Error('The platform refused')
          return call(name, args)
        }
      },
    })
  return () => {
    for (const [i, kind] of kinds.entries())
      Object.defineProperty(platform, kind, real[i]!)
  }
}

// ---------------------------------------------------------------------------

describe('a reconciliation', () => {
  it.each([
    ['XLM', TAB, USDC_TAB, {}],
    ['USDC', USDC_TAB, TAB, { tabContractId: USDC_TAB }],
  ])(
    'of %s reads that contract and lifts the fence of that account only',
    async (name, contract, other, named) => {
      const t = await bothFenced()
      const asked = fakeViews()
      const before = await account(t, other)
      const dry = await settled(t.action(job.run, { reader: READER, ...named }))
      expect(dry).toMatchObject({ status: 'dry_run' })
      expect(new Set(asked)).toEqual(new Set([name.toLowerCase()]))
      expect((await account(t, contract)).orderFence).toBeDefined()
      const applied = await settled(
        t.action(job.runApply, { reader: READER, ...named })
      )
      expect(applied).toMatchObject({ status: 'applied' })
      expect((await account(t, contract)).orderFence).toBeUndefined()
      expect(await account(t, other)).toEqual(before)
    }
  )

  it.each([
    ['XLM', {}, 'tabContractCursors', 'chainCursor'],
    ['USDC', { tabContractId: USDC_TAB }, 'chainCursor', 'tabContractCursors'],
  ] as const)(
    'of %s waits for the position of its own contract, whatever the other one is',
    async (_name, named, ahead, own) => {
      const t = await bothFenced()
      const at = LEDGER + 7
      fakeViews(at)
      const index = (table: 'chainCursor' | 'tabContractCursors') =>
        run(t, async ({ db }) =>
          db.patch(
            (await db.query(table).first())!._id as never,
            {
              lastLedger: at,
            } as never
          )
        )
      await index(ahead)
      const started = Date.now()
      const args = { reader: READER, ...named }
      expect(await settled(t.action(job.run, args))).toMatchObject({
        status: 'refused',
        reason: 'INDEXER_BEHIND',
      })
      expect(Date.now() - started).toBeGreaterThanOrEqual(INDEXER_WAIT_MS)
      await index(own)
      expect(await settled(t.action(job.run, args))).toMatchObject({
        status: 'dry_run',
      })
    }
  )

  it('of USDC takes no account of the position of a contract that was listed before', async () => {
    const t = await bothFenced()
    const at = LEDGER + 7
    fakeViews(at)
    await run(t, async ({ db }) => {
      const { _id, _creationTime, ...usdc } = (await db
        .query('tabContractCursors')
        .first())!
      await db.insert('tabContractCursors', {
        ...usdc,
        tabContractId: UNLISTED,
        lastLedger: at,
      })
    })
    const snap = (await t.query(job.snapshot, {
      reader: READER,
      tabContractId: USDC_TAB,
    }))!
    // The last check, whatever the wait before it said.
    expect(
      await t.mutation(job.reconcile, {
        tabAccountId: snap.tabAccountId,
        digest: snap.digest,
        pairs: snap.pairs,
        chain: {
          ledger: at,
          balance: BALANCE.toString(),
          marksRead: snap.unmarkedKeyIds,
          paid: snap.pairs.map((pair) => ({ ...pair, paid: '0' })),
        },
        apply: false,
      })
    ).toMatchObject({ status: 'refused', reason: 'INDEXER_BEHIND' })
  })

  it('of USDC that takes more than one run stays with that contract', async () => {
    const t = await deployment()
    const pair = { reader: READER, writer: WRITER }
    const owed = BigInt(CALLS_PER_RUN + 1) * XLM
    const usdc = await addPair(t, USDC_TAB, {
      ...pair,
      account: { ...fence({}), outstanding: owed.toString() },
    })
    await addPair(t, TAB, { ...pair, account: fence({}) })
    // One view for each pair, and those of the account beside them.
    await copies(t, usdc, CALLS_PER_RUN)
    const asked = fakeViews()
    const xlm = await account(t, TAB)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const args = { reader: READER, tabContractId: USDC_TAB }
    expect(await settled(t.action(job.runApply, args))).toMatchObject({
      status: 'continuing',
      invocation: 1,
    })
    expect(await scheduled(t)).toMatchObject([
      { ...args, resume: { invocation: 1 } },
    ])
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await account(t, USDC_TAB)).orderFence).toBeUndefined()
    expect(asked.length).toBeGreaterThan(CALLS_PER_RUN)
    expect(new Set(asked)).toEqual(new Set(['usdc']))
    expect(await account(t, TAB)).toEqual(xlm)
  })

  it('finds no account in a contract the deployment does not list', async () => {
    const t = await bothFenced()
    const asked = fakeViews()
    await addPair(t, UNLISTED, { reader: READER })
    const args = { reader: READER, tabContractId: UNLISTED }
    expect(await t.query(job.snapshot, args)).toBeNull()
    expect(await t.query(job.resumeAccountOf, args)).toBeNull()
    expect(await t.action(job.run, args)).toMatchObject({
      status: 'refused',
      reason: 'NOT_FOUND',
    })
    vi.stubEnv('BALANCE_CONTRACTS', 'not a list')
    expect(
      await t.query(job.snapshot, { reader: READER, tabContractId: USDC_TAB })
    ).toBeNull()
    expect(await t.query(job.snapshot, { reader: READER })).toMatchObject({
      tabContractId: TAB,
    })
    expect(asked).toEqual([])
  })

  it('goes on only for the contract its resume value names', async () => {
    const t = await bothFenced()
    fakeViews()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const snap = (await t.query(job.snapshot, {
      reader: READER,
      tabContractId: USDC_TAB,
    }))!
    const resume = {
      snapshot: snap,
      progress: NEW_READ,
      invocation: 1,
      attempt: 0,
      scope: {},
    }
    const outcome: ReconcileResult | string = await t
      .action(job.run, { reader: READER, resume })
      .catch((error: Error) => error.message)
    expect(outcome).toMatchObject({
      status: 'refused',
      reason: 'RESUME_MISMATCH',
    })
  })
})

// ---------------------------------------------------------------------------

describe('the automatic reconciliation', () => {
  const due = fence({ autoTries: 1, autoAt: T0 - 900, autoDue: T0 - 5 })

  it('starts the fences of each listed contract, with places of its own', async () => {
    vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
    const t = await deployment()
    const readers = { usdc: [] as string[], xlm: [] as string[] }
    for (let i = 0; i < AUTO_PER_CALL + 2; i++) {
      readers.usdc.push((await addPair(t, USDC_TAB, { account: due })).reader)
      readers.xlm.push((await addPair(t, TAB, { account: due })).reader)
    }
    await addPair(t, UNLISTED, { account: due })
    const xlm = readers.xlm.slice(0, AUTO_PER_CALL)
    expect(await t.mutation(job.reconcileFenced, {})).toEqual({
      off: false,
      started: xlm,
    })
    // The XLM runs are started as ever: they name no contract. USDC gets one
    // call of its own.
    const runs = await scheduled(t)
    expect(runs.slice(0, -1).map((r) => [r.reader, r.tabContractId])).toEqual(
      xlm.map((reader) => [reader, undefined])
    )
    expect(runs.at(-1)).toEqual({ tabContractId: USDC_TAB })
    const usdc = readers.usdc.slice(0, AUTO_PER_CALL_EXTRA)
    expect(
      await t.mutation(job.reconcileFencedOf, { tabContractId: USDC_TAB })
    ).toEqual({ started: usdc })
    expect(
      (await scheduled(t))
        .slice(runs.length)
        .map((r) => [r.reader, r.tabContractId])
    ).toEqual(usdc.map((reader) => [reader, USDC_TAB]))
    expect((await account(t, UNLISTED)).orderFence).toEqual(due.orderFence)
  })

  it.each([
    ['read', '1.0/queryStream', /"tabAccounts\.by_contract_auto_due"/],
    ['write', '1.0/shallowMerge', /orderFence/],
    ['scheduling', '1.0/schedule', /automatic/],
  ])(
    'keeps the whole XLM work when the %s of the USDC call fails',
    async (_what, operation, holding) => {
      vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
      const t = await deployment()
      const { reader } = await addPair(t, TAB, { account: due })
      const usdc = await addPair(t, USDC_TAB, { account: due })
      fakeViews()
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const before = await account(t, USDC_TAB)
      await t.mutation(job.reconcileFenced, {})
      const call = () =>
        t.mutation(job.reconcileFencedOf, { tabContractId: USDC_TAB })
      const mend = failOn(operation, holding)
      const refused = await call().catch(String)
      mend()
      expect(refused).toContain('The platform refused')
      expect(await account(t, USDC_TAB)).toEqual(before)
      expect((await account(t, TAB)).orderFence).toMatchObject({
        autoTries: 2,
        autoRunStart: expect.any(Number),
      })
      expect((await scheduled(t)).map((r) => r.reader)).toEqual([
        reader,
        undefined,
      ])
      expect(await call()).toEqual({ started: [usdc.reader] })
    }
  )

  it('starts nothing for a contract that left the list after it was scheduled', async () => {
    vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
    const t = await deployment()
    await addPair(t, USDC_TAB, { account: due })
    const before = await account(t, USDC_TAB)
    vi.stubEnv('BALANCE_CONTRACTS', '')
    expect(
      await t.mutation(job.reconcileFencedOf, { tabContractId: USDC_TAB })
    ).toEqual({ started: [] })
    expect(await account(t, USDC_TAB)).toEqual(before)
  })

  it('reads and schedules no more than before with no list', async () => {
    vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
    vi.stubEnv('BALANCE_CONTRACTS', '')
    const t = await deployment()
    const { reader } = await addPair(t, TAB, { account: due })
    await addPair(t, USDC_TAB, { account: due })
    await t.mutation(job.reconcileFenced, {})
    expect((await scheduled(t)).map((r) => r.reader)).toEqual([reader])
  })

  it('reads the XLM fences it read before: those due, and those with no due time', async () => {
    vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
    vi.stubEnv('BALANCE_CONTRACTS', '')
    const t = await deployment()
    const shapes = [
      undefined,
      fence({}).orderFence,
      fence({ autoDue: 0, autoTries: 6, autoAt: 1 }).orderFence,
      fence({ autoDue: T0, autoTries: 1, autoAt: 1 }).orderFence,
      fence({ autoDue: T0 + 9_000, autoTries: 1, autoAt: 1 }).orderFence,
    ]
    for (const where of [
      {},
      { tabContractId: USDC_TAB },
      { chainEpoch: 'an-older-epoch' },
    ])
      for (const orderFence of shapes)
        await addPair(t, TAB, { account: { ...where, orderFence } })
    const rows = () => run(t, ({ db }) => db.query('tabAccounts').collect())
    const before = await rows()
    // The two ranges as they were, with the contract as a filter.
    const read = await run(t, async (ctx) => {
      const range = async (undated: boolean) =>
        ctx.db
          .query('tabAccounts')
          .withIndex('by_epoch_auto_due', (q) => {
            const epoch = q
              .eq('network', 'TESTNET')
              .eq('chainEpoch', before[0]!.chainEpoch)
            return undated
              ? epoch
                  .eq('orderFence.autoDue', undefined)
                  .gt('orderFence.since', 0)
              : epoch
                  .gt('orderFence.autoDue', 0)
                  .lte('orderFence.autoDue', Date.now())
          })
          .filter((q) => q.eq(q.field('tabContractId'), TAB))
          .collect()
      return [...(await range(false)), ...(await range(true))]
    })
    expect(read).toHaveLength(2)
    const { started } = await t.mutation(job.reconcileFenced, {})
    expect(started).toEqual(read.map((a) => a.readerAddress))
    const ids = new Set(read.map((a) => a._id))
    const after = await rows()
    for (const [i, row] of after.entries())
      if (ids.has(row._id)) expect(row.orderFence!.autoRunStart).toBeDefined()
      else expect(row).toEqual(before[i])
  })

  it('lifts a USDC fence from the schedule to the end, and leaves the XLM account', async () => {
    vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
    const t = await deployment()
    await addPair(t, USDC_TAB, {
      reader: READER,
      writer: WRITER,
      account: due,
    })
    await addPair(t, TAB, { reader: READER, writer: WRITER })
    const asked = fakeViews()
    const xlm = await account(t, TAB)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    expect((await t.mutation(job.reconcileFenced, {})).started).toEqual([])
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(new Set(asked)).toEqual(new Set(['usdc']))
    expect((await account(t, USDC_TAB)).orderFence).toBeUndefined()
    expect(await account(t, TAB)).toEqual(xlm)
  })

  it('releases the hold of its own account when a USDC run is refused', async () => {
    vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
    const held = { autoRunStart: T0, autoRunUntil: T0 + AUTO_HOLD_MS }
    const t = await bothFenced({ ...held, autoDue: T0 + 5, autoTries: 1 })
    fakeViews()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const spy = errors()
    // An event of the reader that failed blocks the reconciliation.
    await run(t, ({ db }) =>
      db.insert('chainEvents', {
        network: 'TESTNET',
        chainEpoch: 'testnet-tab',
        eventId: 'a-failed-event',
        contractId: USDC_TAB,
        ledger: LEDGER - 1,
        ledgerCloseTime: T0 / 1000,
        txHash: 'ab'.repeat(32),
        type: 'deposited',
        topics: ['deposited', READER],
        data: {},
        handled: 'error',
      })
    )
    const result = await settled(
      t.action(job.runApply, {
        reader: READER,
        tabContractId: USDC_TAB,
        automatic: true,
        lastTry: true,
        autoRunStart: T0,
      })
    )
    expect(result).toMatchObject({ reason: 'EVENTS_UNHANDLED' })
    expect((await account(t, USDC_TAB)).orderFence).not.toHaveProperty(
      'autoRunUntil'
    )
    expect((await account(t, TAB)).orderFence).toMatchObject(held)
    expect(logged(spy).filter((line) => line.reader !== undefined)).toEqual([
      {
        code: 'CHAIN_TAB_FENCE_AUTO_LAST_TRY',
        reader: READER,
        tabContractId: USDC_TAB,
      },
    ])
  })
})

// ---------------------------------------------------------------------------

describe("an operator's lists", () => {
  it('name the contract of an account that is not in TAB_CONTRACT_ID', async () => {
    const t = await bothFenced({})
    await run(t, async ({ db }) => {
      for (const row of await db.query('tabAccounts').collect())
        await db.patch(row._id, {
          settledUnindexed: '5',
          settledUnindexedSince: T0 - 9_000_000,
        })
    })
    const lists = async () => [
      await t.query(job.listReconcileRequired, {}),
      await t.query(job.listStaleReserves, {}),
    ]
    for (const rows of await lists()) {
      expect(rows).toHaveLength(2)
      expect(rows.map((r) => r.tabContractId).sort()).toEqual([
        USDC_TAB,
        undefined,
      ])
    }
    // The label stays when the contract leaves the list.
    const listed = await lists()
    vi.stubEnv('BALANCE_CONTRACTS', '')
    expect(await lists()).toEqual(listed)
  })
})
