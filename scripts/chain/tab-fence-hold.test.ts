/// <reference types="vite/client" />
/**
 * The hold of an automatic reconciliation try (`orderFence.autoRunUntil`,
 * `autoRunStart`), the backlog line, a new fence's first try, and the fields
 * `clearAutoTries` removes before a rollback.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import { fenceForRetry } from '../../convex/lib/chain/tabEventHandlers'
import {
  LEDGER,
  READER,
  TAB,
  XLM,
  account,
  ev,
  ingest,
  modules,
  seed,
  tip,
  withTabEnv,
} from './tab-kit'
import { answerView, viewCall, type FakeTab } from './tab-views'
import missingView from './fixtures/tab-missing-view-testnet.json'

withTabEnv()

type T = ReturnType<typeof convexTest>
const START = LEDGER + 1000
const Z = BigInt(0)
const MIN = 60 * 1000
function repoint(events: string[], to: string): string[] {
  const from = StrKey.decodeContract(missingView.tab)
  const dest = StrKey.decodeContract(to)
  return events.map((e) => {
    const bytes = Buffer.from(e, 'base64')
    const at = bytes.indexOf(from)
    if (at >= 0) Buffer.from(dest).copy(bytes, at)
    return bytes.toString('base64')
  })
}
type Answer = { ledger: number } | null
/** Grant views answered with the verbatim testnet refusal where `missing` says so. */
function rpc(
  model: FakeTab,
  missing: (method: string, call: number, l: number) => Answer = () => null,
  down = false
) {
  const methods: string[] = []
  let n = 0
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    if (down) {
      methods.push('503')
      return { ok: false, status: 503, json: async () => ({}) }
    }
    const req = JSON.parse(init.body) as {
      id: number
      params: { transaction: string }
    }
    const { method } = viewCall(req.params.transaction)
    const call = n++
    const view = answerView(model, req.params.transaction, call)
    const a =
      method === 'gift' || method === 'is_granted_key'
        ? missing(method, call, view.ledger)
        : null
    let result: unknown
    if (a) {
      const fx = (
        missingView as unknown as Record<
          string,
          { response: { result: { error: string; events: string[] } } }
        >
      )[method]!.response.result
      result = {
        error: fx.error,
        latestLedger: a.ledger,
        events: repoint(fx.events, TAB),
      }
    } else {
      result = {
        latestLedger: view.ledger,
        results: [{ xdr: view.value.toXDR('base64') }],
      }
    }
    methods.push(method)
    return {
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: '2.0', id: req.id, result }),
    }
  })
  return { methods }
}
function model(balance: bigint, o: Partial<FakeTab> = {}): FakeTab {
  return {
    ledger: () => START,
    balance: () => balance,
    gift: () => Z,
    paid: () => Z,
    granted: () => false,
    ...o,
  }
}
async function fenceAndFar(t: T, fence: object = {}) {
  await t.run(async (ctx) => {
    const a = (await ctx.db.query('tabAccounts').first())!
    await ctx.db.patch(a._id, {
      orderFence: { since: Date.now(), reason: 'backfill', ...fence },
    })
    const cursor = (await ctx.db.query('chainCursor').first())!
    await ctx.db.patch(cursor._id, { lastLedger: START + 5000 })
  })
}
function capture() {
  const out: string[] = []
  const f = (...x: unknown[]) => void out.push(x.map(String).join(' '))
  const a = vi.spyOn(console, 'log').mockImplementation(f)
  const b = vi.spyOn(console, 'error').mockImplementation(f)
  return { out, stop: () => (a.mockRestore(), b.mockRestore()) }
}
const outcome = (p: Promise<{ status: string }>) =>
  p.then(
    (r) =>
      r.status === 'refused'
        ? `refused ${(r as unknown as { reason: string }).reason}`
        : r.status,
    (e: unknown) =>
      `threw ${String(e)
        .replace(/^Error: /, '')
        .slice(0, 110)}`
  )
async function manyFenced(t: T, n: number, fence: (i: number) => object) {
  const base = await account(t)
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...b } = base
    void _id
    void _creationTime
    for (let i = 0; i < n; i++) {
      await ctx.db.insert('tabAccounts', {
        ...b,
        readerAddress: Keypair.random().publicKey(),
        orderFence: { since: 1 + i, reason: 'backfill', ...fence(i) } as never,
      })
    }
  })
}
const fenceOf = async (t: T) => (await account(t)).orderFence ?? null

async function withErrorRow(t: T) {
  await t.run(async (ctx) => {
    await ctx.db.insert('chainEvents', {
      network: 'TESTNET',
      chainEpoch: 'testnet-tab',
      eventId: '0000000000000000001-0000000000',
      contractId: TAB,
      ledger: 1,
      ledgerCloseTime: 0,
      txHash: 'e'.repeat(64),
      type: 'deposited',
      topics: ['deposited', READER],
      data: {},
      handled: 'error',
    })
  })
}
const F = async (t: T) =>
  (await fenceOf(t)) as Record<string, number | string | undefined> | null

describe('the hold of an automatic try and the rollback fields', () => {
  it('150 fences not yet due: nothing starts and no BACKLOG line', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
    await manyFenced(t, 150, (i) => ({
      autoTries: 1,
      autoAt: Date.now(),
      autoDue: Date.now() + 60 * MIN + i,
    }))
    const c = capture()
    const r = await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    c.stop()
    expect(r.started).toEqual([])
    expect(c.out.some((l) => l.includes('AUTO_BACKLOG'))).toBe(false)
  })

  it('a continuing automatic try renews its hold for 15 minutes', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    for (let i = 1; i < 60; i += 30) {
      await ingest(
        t,
        ...Array.from({ length: 30 }, (_, j) => ev.keyRegistered(READER, i + j))
      )
    }
    await tip(t, s, { cents: 10, keyId: 0 })
    await fenceAndFar(t, {
      autoTries: 1,
      autoAt: Date.now(),
      autoDue: Date.now() + 10 * MIN,
      autoRunUntil: Date.now() + MIN,
      autoRunStart: 1,
    })
    rpc(model(BigInt((await account(t)).confirmedBalance)))
    const c = capture()
    const r = await t.action(internal.chain.tabReconcile.runApply, {
      reader: READER,
      automatic: true,
      autoRunStart: 1,
    })
    c.stop()
    expect(r.status).toBe('continuing')
    expect(Number((await F(t))!.autoRunUntil)).toBeGreaterThanOrEqual(
      Date.now() + 14 * MIN
    )
    // The continuation carries the try's start, so it renews its own hold.
    const next = await t.run((ctx) =>
      ctx.db.system.query('_scheduled_functions').collect()
    )
    expect(
      next.map((f) => (f.args[0] as { autoRunStart?: number }).autoRunStart)
    ).toEqual([1])
    expect((await F(t))!.autoRunStart).toBe(1)
  })

  it('an automatic try that ends refused releases its hold', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await withErrorRow(t)
    await fenceAndFar(t, {
      autoTries: 1,
      autoAt: Date.now(),
      autoDue: Date.now() + 10 * MIN,
      autoRunUntil: Date.now() + 15 * MIN,
      autoRunStart: 1,
    })
    rpc(model(BigInt((await account(t)).confirmedBalance)))
    const c = capture()
    const r = await outcome(
      t.action(internal.chain.tabReconcile.runApply, {
        reader: READER,
        automatic: true,
        autoRunStart: 1,
      })
    )
    c.stop()
    expect(r).toMatch(/refused/)
    expect((await F(t))!.autoRunUntil).toBeUndefined()
  })

  it('an automatic try that throws releases its hold', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await fenceAndFar(t, {
      autoTries: 1,
      autoAt: Date.now(),
      autoDue: Date.now() + 10 * MIN,
      autoRunUntil: Date.now() + 15 * MIN,
      autoRunStart: 1,
    })
    rpc(model(Z), () => null, true)
    const c = capture()
    const r = await outcome(
      t.action(internal.chain.tabReconcile.runApply, {
        reader: READER,
        automatic: true,
        autoRunStart: 1,
      })
    )
    c.stop()
    expect(r).toMatch(/threw/)
    expect((await F(t))!.autoRunUntil).toBeUndefined()
  })

  it("an operator's runApply leaves an automatic try's hold", async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await withErrorRow(t)
    const until = Date.now() + 15 * MIN
    await fenceAndFar(t, {
      autoTries: 1,
      autoAt: Date.now(),
      autoDue: Date.now() + 10 * MIN,
      autoRunUntil: until,
      autoRunStart: 1,
    })
    rpc(model(BigInt((await account(t)).confirmedBalance)))
    const c = capture()
    await outcome(
      t.action(internal.chain.tabReconcile.runApply, { reader: READER })
    )
    c.stop()
    expect((await F(t))!.autoRunUntil).toBe(until)
  })

  it('holdAutoRun leaves the same reader in another epoch', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    const a = await account(t)
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...b } = a
      void _id
      void _creationTime
      await ctx.db.insert('tabAccounts', {
        ...b,
        chainEpoch: 'an-old-epoch',
        orderFence: {
          since: 1,
          reason: 'backfill',
          autoRunUntil: 123,
          autoRunStart: 1,
        } as never,
      })
    })
    await t.mutation(internal.chain.tabReconcile.holdAutoRun, {
      reader: READER,
      autoRunStart: 1,
    })
    const old = await t.run(async (ctx) =>
      (await ctx.db.query('tabAccounts').collect()).find(
        (x) => x.chainEpoch === 'an-old-epoch'
      )
    )
    expect((old!.orderFence as { autoRunUntil?: number }).autoRunUntil).toBe(
      123
    )
  })

  it('a renewal does not create a hold on a fence that has none', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await fenceAndFar(t, { autoDue: Date.now() })
    await t.mutation(internal.chain.tabReconcile.holdAutoRun, {
      reader: READER,
      autoRunStart: 1,
      until: Date.now() + 15 * MIN,
    })
    expect((await F(t))!.autoRunUntil).toBeUndefined()
  })

  it('clearAutoTries clears a fence that has only autoDue', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await fenceAndFar(t, { autoDue: Date.now() })
    await t.mutation(internal.chain.tabReconcile.clearAutoTries, {
      apply: true,
    })
    expect(Object.keys((await F(t))!).sort()).toEqual(['reason', 'since'])
  })

  it('clearAutoTries clears a fence that has only autoRunUntil', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await fenceAndFar(t, { autoRunUntil: Date.now() })
    await t.mutation(internal.chain.tabReconcile.clearAutoTries, {
      apply: true,
    })
    expect(Object.keys((await F(t))!).sort()).toEqual(['reason', 'since'])
  })

  it('fenceForRetry during a running try keeps its hold', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    const until = Date.now() + 15 * MIN
    await fenceAndFar(t, {
      autoTries: 2,
      autoAt: Date.now(),
      autoDue: Date.now() + 20 * MIN,
      autoRunUntil: until,
      autoRunStart: 2,
    })
    await t.run(async (ctx) => {
      await fenceForRetry(
        ctx as never,
        {
          network: 'TESTNET',
          chainEpoch: 'testnet-tab',
          type: 'deposited',
          topics: ['deposited', READER],
        } as never,
        Date.now()
      )
    })
    expect((await F(t))!.autoRunUntil).toBe(until)
    expect((await F(t))!.autoRunStart).toBe(2)
  })

  it('a new fence is started by the next cron call', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
    await t.mutation(internal.chain.indexer.ingestBackfill, {
      events: [
        ev.deposited(READER, XLM, BigInt(11) * XLM, { ledger: LEDGER + 5 }),
      ],
    })
    const r = await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    expect(r.started).toEqual([READER])
  })

  it('with the cron off, a new fence has no automatic field (nothing to clear before a rollback)', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', '')
    await t.mutation(internal.chain.indexer.ingestBackfill, {
      events: [
        ev.deposited(READER, XLM, BigInt(11) * XLM, { ledger: LEDGER + 5 }),
      ],
    })
    await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    expect(Object.keys((await F(t))!).sort()).toEqual(['reason', 'since'])
  })

  it('the same try number after returned error rows does not take over a running hold', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    const until = Date.now() + 15 * MIN
    // A try started at 1000 holds the fence; returned error rows reset the
    // tries, so the next try is number 1 again, but it started later.
    await fenceAndFar(t, {
      autoTries: 1,
      autoAt: 1000,
      autoRunUntil: until,
      autoRunStart: 1000,
    })
    await t.mutation(internal.chain.tabReconcile.holdAutoRun, {
      reader: READER,
      autoRunStart: 2000,
    })
    expect((await F(t))!.autoRunUntil).toBe(until)
  })
})
