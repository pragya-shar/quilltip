/// <reference types="vite/client" />
/**
 * The reconciliation at size (`chain/tabReconcile:run`): a reader with 200
 * keys and 200 pairs is read in invocations of at most `CALLS_PER_RUN` view
 * calls, through the scheduler, while the ledger moves; `reconcile` refuses
 * when an event of the reader falls between the opening and closing reads.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import { CALLS_PER_RUN } from '../../convex/chain/tabReconcile'
import { fakeRpcFetch } from './fixtures'
import {
  LEDGER,
  READER,
  WRITER,
  XLM,
  account,
  ev,
  ingest,
  modules,
  seed,
  tip,
  voucherRow,
  withTabEnv,
} from './tab-kit'
import { answerView, viewData, type FakeTab } from './tab-views'

withTabEnv()

type T = ReturnType<typeof convexTest>
const START = LEDGER + 1000
const CHAIN_GIFT = BigInt(3) * XLM

/** 200 keys (0 to 199) and 200 pairs (one per key), none settled. */
async function manyKeysAndPairs(t: T) {
  const s = await seed(t)
  for (let i = 1; i < 200; i += 50) {
    await ingest(
      t,
      ...Array.from({ length: Math.min(50, 200 - i) }, (_, j) =>
        ev.keyRegistered(READER, i + j)
      )
    )
  }
  await tip(t, s, { cents: 10, keyId: 0 })
  const row = await voucherRow(t)
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...base } = row
    void _id
    void _creationTime
    for (let keyId = 1; keyId < 200; keyId++) {
      await ctx.db.insert('tabVouchers', {
        ...base,
        keyId,
        cumulative: '0',
        paidOnChain: '0',
        unsettled: false,
      })
    }
    const cursor = (await ctx.db.query('chainCursor').first())!
    await ctx.db.patch(cursor._id, { lastLedger: START + 1000 })
  })
  return s
}

/** The contract: still, with keys 5 and 7 granted and a 3 XLM gift. */
function chainAt(balance: bigint, o: Partial<FakeTab> = {}) {
  const tab: FakeTab = {
    ledger: (n) => START + Math.floor(n / 25),
    balance: () => balance,
    gift: () => CHAIN_GIFT,
    paid: () => BigInt(0),
    granted: (k) => k === 5 || k === 7,
    ...o,
  }
  let n = 0
  const fetch = fakeRpcFetch((method, params) => {
    if (method !== 'simulateTransaction') {
      throw new Error(`unexpected RPC ${method}`)
    }
    const {
      method: view,
      ledger,
      value,
    } = answerView(tab, (params as { transaction: string }).transaction, n++)
    return {
      latestLedger: ledger,
      results: [{ xdr: value.toXDR('base64') }],
      ...viewData(view),
    }
  })
  vi.stubGlobal('fetch', fetch)
  return { calls: () => n }
}

describe('a reconciliation with 200 keys and 200 pairs', () => {
  it('an applying run (runApply) reads in bounded invocations through the scheduler while the ledger moves, then applies the marks and the gift', async () => {
    const t = convexTest(schema, modules)
    await manyKeysAndPairs(t)
    const before = await account(t)
    const rpc = chainAt(BigInt(before.confirmedBalance))
    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '))
    })

    const first = await t.action(internal.chain.tabReconcile.runApply, {
      reader: READER,
    })
    expect(first).toMatchObject({ status: 'continuing', invocation: 1 })
    expect(rpc.calls()).toBe(CALLS_PER_RUN)
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())

    // 200 marks, the opening reads, 200 pairs, the closing reads.
    expect(rpc.calls()).toBe(200 + 2 + 200 + 2)
    const result = logged.find((line) =>
      line.startsWith('tabReconcile.run result')
    )
    expect(result).toBeDefined()
    const parsed = JSON.parse(result!.slice('tabReconcile.run result '.length))
    expect(parsed.invocation).toBe(Math.ceil(404 / CALLS_PER_RUN))
    expect(parsed.result.status).toBe('applied')
    // The opening read (call 200) and the closing one (call 402) differ.
    expect(parsed.result.ledger).toBe(START + Math.floor(402 / 25))

    const after = await account(t)
    expect(after.gift).toBe(CHAIN_GIFT.toString())
    expect(after.confirmedBalance).toBe(before.confirmedBalance)
    const keys = await t.run((ctx) => ctx.db.query('tabSessionKeys').collect())
    expect(keys.filter((k) => k.granted === true).map((k) => k.keyId)).toEqual([
      5, 7,
    ])
  })
})

describe('a dry run', () => {
  it('schedules nothing and writes nothing at any size: the caller calls again with each resume', async () => {
    const t = convexTest(schema, modules)
    await manyKeysAndPairs(t)
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(a._id, {
        orderFence: { since: Date.now(), reason: 'backfill' },
      })
    })
    const state = () =>
      t.run(async (ctx) => ({
        accounts: await ctx.db.query('tabAccounts').collect(),
        keys: await ctx.db.query('tabSessionKeys').collect(),
        vouchers: await ctx.db.query('tabVouchers').collect(),
      }))
    const scheduled = () =>
      t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())
    const before = await state()
    const rpc = chainAt(BigInt(before.accounts[0]!.confirmedBalance))
    let r = await t.action(internal.chain.tabReconcile.run, { reader: READER })
    let invocations = 1
    while (r.status === 'continuing') {
      expect(await scheduled()).toEqual([])
      expect(r.invocation).toBe(invocations)
      r = await t.action(internal.chain.tabReconcile.run, {
        reader: READER,
        resume: r.resume,
      })
      invocations++
    }
    expect(r.status).toBe('dry_run')
    expect(invocations).toBe(Math.ceil(404 / CALLS_PER_RUN))
    expect(rpc.calls()).toBe(404)
    expect(await scheduled()).toEqual([])
    expect(await state()).toEqual(before)
  })
})

describe('a resume value', () => {
  it("goes no further unless it names the reader's account and contract as they are now", async () => {
    const t = convexTest(schema, modules)
    await manyKeysAndPairs(t)
    const balance = await t.run(
      async (ctx) =>
        (await ctx.db.query('tabAccounts').first())!.confirmedBalance
    )
    const rpc = chainAt(BigInt(balance))
    const first = await t.action(internal.chain.tabReconcile.run, {
      reader: READER,
    })
    expect(first.status).toBe('continuing')
    if (first.status !== 'continuing') return
    const reads = rpc.calls()
    // Another account's id: a copy of this account for another reader.
    const other = await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      const { _id, _creationTime, ...row } = a
      void _id
      void _creationTime
      return ctx.db.insert('tabAccounts', { ...row, readerAddress: WRITER })
    })
    for (const snapshot of [
      { ...first.resume.snapshot, tabAccountId: other },
      { ...first.resume.snapshot, tabContractId: `C${'B'.repeat(55)}` },
    ]) {
      const r = await t.action(internal.chain.tabReconcile.run, {
        reader: READER,
        resume: { ...first.resume, snapshot },
      })
      expect(r).toMatchObject({ status: 'refused', reason: 'RESUME_MISMATCH' })
    }
    // Refused before any contract read.
    expect(rpc.calls()).toBe(reads)
    const next = await t.action(internal.chain.tabReconcile.run, {
      reader: READER,
      resume: first.resume,
    })
    expect(next.status).not.toBe('refused')
  })
})

describe('an applying chain whose account changes between invocations', () => {
  it('ends with the refusal in the result line, schedules nothing more and writes nothing', async () => {
    const t = convexTest(schema, modules)
    await manyKeysAndPairs(t)
    const before = await account(t)
    const rpc = chainAt(BigInt(before.confirmedBalance))
    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '))
    })
    const first = await t.action(internal.chain.tabReconcile.runApply, {
      reader: READER,
      note: 'Ticket 1',
    })
    expect(first).toMatchObject({ status: 'continuing', invocation: 1 })
    const reads = rpc.calls()
    // The account is replaced (a restore, say) before the next invocation.
    const replaced = await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      const { _id, _creationTime, ...row } = a
      void _creationTime
      await ctx.db.delete(_id)
      return ctx.db.insert('tabAccounts', row)
    })
    const stored = await t.run((ctx) => ctx.db.get(replaced))
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())

    const lines = logged.filter((l) => l.startsWith('tabReconcile.run result'))
    expect(lines).toHaveLength(1)
    const parsed = JSON.parse(
      lines[0]!.slice('tabReconcile.run result '.length)
    )
    expect(parsed).toMatchObject({
      reader: READER,
      invocation: 2,
      result: { status: 'refused', reason: 'RESUME_MISMATCH' },
    })
    // Refused before any contract read; no invocation is left waiting.
    expect(rpc.calls()).toBe(reads)
    const pending = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.state.kind === 'pending' || f.state.kind === 'inProgress'
      )
    )
    expect(pending).toEqual([])
    expect(await t.run((ctx) => ctx.db.get(replaced))).toEqual(stored)
  })
})

describe('an applying chain whose account is deleted between invocations', () => {
  it('ends with the refusal in the result line, schedules nothing more and writes no account back', async () => {
    const t = convexTest(schema, modules)
    await manyKeysAndPairs(t)
    const before = await account(t)
    const rpc = chainAt(BigInt(before.confirmedBalance))
    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '))
    })
    const first = await t.action(internal.chain.tabReconcile.runApply, {
      reader: READER,
      note: 'Ticket 1',
    })
    expect(first).toMatchObject({ status: 'continuing', invocation: 1 })
    const reads = rpc.calls()
    const vouchers = () => t.run((ctx) => ctx.db.query('tabVouchers').collect())
    const vouchersBefore = await vouchers()
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.delete(a._id)
    })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())

    const lines = logged.filter((l) => l.startsWith('tabReconcile.run result'))
    expect(lines).toHaveLength(1)
    const parsed = JSON.parse(
      lines[0]!.slice('tabReconcile.run result '.length)
    )
    expect(parsed).toMatchObject({
      reader: READER,
      invocation: 2,
      result: { status: 'refused', reason: 'RESUME_MISMATCH' },
    })
    expect(rpc.calls()).toBe(reads)
    const pending = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.state.kind === 'pending' || f.state.kind === 'inProgress'
      )
    )
    expect(pending).toEqual([])
    // No account was written back, and the pairs are as they were.
    expect(await t.run((ctx) => ctx.db.query('tabAccounts').collect())).toEqual(
      []
    )
    expect(await vouchers()).toEqual(vouchersBefore)
  })
})

describe('a read that is refused and read again', () => {
  it('after STALE_READ the next read waits for the next invocation: one read per invocation, three attempts, the refusal in the logs and in the answer', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    // Each attempt is 9 calls: marks of keys 0, 5, 25 and 45, account and
    // gift at L0, one pair, account and gift at L1. Attempt k reads L0 =
    // START + 20k and L1 = L0 + 10, and a key registration of the reader
    // lies inside every window.
    for (const ledger of [START + 5, START + 25, START + 45]) {
      await ingest(
        t,
        ev.keyRegistered(READER, ledger - START, undefined, undefined, {
          ledger,
        })
      )
    }
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: START + 1000 })
    })
    const balance = BigInt((await account(t)).confirmedBalance)
    const rpc = chainAt(balance, {
      ledger: (n) => START + 20 * Math.floor(n / 9) + (n % 9 >= 6 ? 10 : 0),
      gift: () => BigInt(0),
      granted: () => false,
    })
    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '))
    })
    const first = await t.action(internal.chain.tabReconcile.run, {
      reader: READER,
    })
    expect(first).toMatchObject({ status: 'continuing', invocation: 1 })
    // The first read and its check, and no second read in this invocation.
    expect(rpc.calls()).toBe(9)
    // The caller calls again with each resume.
    let last = first
    while (last.status === 'continuing') {
      last = await t.action(internal.chain.tabReconcile.run, {
        reader: READER,
        resume: last.resume,
      })
    }
    expect(rpc.calls()).toBe(27)
    expect(last).toMatchObject({
      status: 'refused',
      reason: 'STALE_READ',
    })
    const line = logged.find((l) => l.startsWith('tabReconcile.run result'))!
    const parsed = JSON.parse(line.slice('tabReconcile.run result '.length))
    expect(parsed.invocation).toBe(3)
    expect(parsed.result).toMatchObject({
      status: 'refused',
      reason: 'STALE_READ',
    })
  })
})

describe('the read window', () => {
  async function snapshotAndRead(t: T) {
    const snap = (await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    }))!
    const a = await account(t)
    return (fromLedger: number, ledger: number) =>
      t.mutation(internal.chain.tabReconcile.reconcile, {
        tabAccountId: snap.tabAccountId,
        digest: snap.digest,
        pairs: snap.pairs,
        chain: {
          ledger,
          fromLedger,
          balance: a.confirmedBalance,
          gift: CHAIN_GIFT.toString(),
          granted: [],
          marksRead: snap.unmarkedKeyIds,
          paid: snap.pairs.map((p) => ({ ...p, paid: '0' })),
        },
        apply: false,
      })
  }

  it('refuses when an event of the reader falls after the opening read and at or before the closing one', async () => {
    const t = convexTest(schema, modules)
    await manyKeysAndPairs(t)
    const read = await snapshotAndRead(t)
    expect((await read(START, START + 8)).status).toBe('dry_run')
    // A key registration of the reader at START + 5, indexed.
    await ingest(
      t,
      ev.keyRegistered(READER, 200, undefined, undefined, { ledger: START + 5 })
    )
    const fresh = await snapshotAndRead(t)
    const inside = await fresh(START, START + 8)
    expect(inside).toMatchObject({ status: 'refused', reason: 'STALE_READ' })
    // At the opening ledger itself it is in the opening read: no refusal.
    expect((await fresh(START + 5, START + 8)).status).toBe('dry_run')
    // After the closing ledger it is not in any read.
    expect((await fresh(START, START + 4)).status).toBe('dry_run')
  })

  it("does not refuse for another reader's event inside the window", async () => {
    const t = convexTest(schema, modules)
    await manyKeysAndPairs(t)
    await ingest(
      t,
      ev.keyRegistered(WRITER, 0, undefined, undefined, { ledger: START + 5 })
    )
    const read = await snapshotAndRead(t)
    expect((await read(START, START + 8)).status).toBe('dry_run')
  })
})
