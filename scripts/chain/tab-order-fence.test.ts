/// <reference types="vite/client" />
/**
 * The order fence and the reconciliation around it: a Tab handler that
 * throws fences its account; an account's high-water mark (`lastEventId`)
 * fences an older event handled for the first time, on every path, at a
 * constant cost and never for another reader's events; a key registered
 * after the snapshot keeps the fence; a Tab without the grant views reads
 * as no gift and no marks; a reconciliation that fails part way says so;
 * a run limited to one pair stays limited; fenced readers are listed;
 * error rows go back to pending under a fence; fenced readers are
 * reconciled automatically, a bounded number of times.
 */
import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import {
  ViewError,
  forgetCodeDecision,
  NEW_READ,
  AUTO_BACKOFF_MS,
  AUTO_HOLD_MS,
  AUTO_PER_CALL,
  AUTO_SCAN,
  AUTO_TRIES,
  PRE_GRANT_TAB_WASM,
  codeHashesOf,
  READ_TIME_MS,
  RECONCILE_ATTEMPTS,
  UNHANDLED_SCAN,
  autoReconcileDue,
  endOfLedgerEventId,
  isMissingFunction,
} from '../../convex/chain/tabReconcile'
import { internal } from '../../convex/_generated/api'
import {
  EVENT_HANDLERS,
  ingestEvents,
  redispatchPending,
  type ChainEventHandler,
} from '../../convex/lib/chain/indexerStore'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import { fakeRpcFetch } from './fixtures'
import {
  EPOCH,
  LEDGER,
  READER,
  TAB,
  TOKEN,
  VALID_UNTIL,
  WRITER,
  XLM,
  account,
  dryRunToEnd,
  errorCode,
  ev,
  i128,
  ingest,
  modules,
  seed,
  tabEvent,
  tip,
  u32,
  voucherRow,
  withTabEnv,
} from './tab-kit'
import {
  OLD_TAB_CONFIG_DATA,
  answerView,
  viewData,
  type FakeTab,
} from './tab-views'

withTabEnv()
// The cron runs only when the switch is exactly `on`; its own test checks
// the default.
beforeEach(() => {
  vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'on')
})

type T = ReturnType<typeof convexTest>
const FUNDER = Keypair.random().publicKey()
const GIFT = BigInt(5) * XLM
const Z = BigInt(0)
const START = LEDGER + 1000
import missingView from './fixtures/tab-missing-view-testnet.json'

/**
 * The testnet RPC's answer for `gift` on the Tab from before grants,
 * verbatim (`fixtures/tab-missing-view-testnet.json`, read-only, with the
 * request, the whole response and the text the view call throws).
 */
const MISSING = missingView.gift.response.result.error
/** The same refusal from a host that adds diagnostics. */
/** The same refusal from a host that writes its event log into the error. */
const MISSING_WITH_DIAGNOSTICS = (fn: string) =>
  `HostError: Error(WasmVm, MissingValue)\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error, Error(WasmVm, MissingValue)], data:["trying to invoke non-existent contract function", ${fn}]`
/** The host's error event for a missing `gift` or `is_granted_key`, re-pointed from the testnet Tab to `contract`. */
function missingEvents(
  fn: 'gift' | 'is_granted_key',
  contract: string
): string[] {
  const from = StrKey.decodeContract(missingView.tab)
  const to = StrKey.decodeContract(contract)
  return missingView[fn].response.result.events.map((e) => {
    const bytes = Buffer.from(e, 'base64')
    const at = bytes.indexOf(from)
    if (at >= 0) Buffer.from(to).copy(bytes, at)
    return bytes.toString('base64')
  })
}

const sessionGranted = (
  keyId: number,
  amount: bigint,
  giftAfter: bigint,
  o = {}
) =>
  tabEvent(
    'session_granted',
    [FUNDER, READER],
    [
      ['key_id', u32(keyId)],
      ['amount', i128(amount)],
      ['spend_limit', i128(GIFT)],
      ['gift_after', i128(giftAfter)],
    ],
    o
  )
const grantKeyRaised = (keyId: number, spendLimit: bigint) =>
  tabEvent(
    'grant_key_raised',
    [READER],
    [
      ['key_id', u32(keyId)],
      ['spend_limit', i128(spendLimit)],
    ]
  )
const giftGranted = (amount: bigint, giftAfter: bigint) =>
  tabEvent(
    'gift_granted',
    [FUNDER, READER],
    [
      ['amount', i128(amount)],
      ['gift_after', i128(giftAfter)],
    ]
  )

/** Gives each event of one transaction the same, distinct hash. */
let txSeq = 0
function tx(...events: RawRpcEvent[]): RawRpcEvent[] {
  txSeq++
  const hash = txSeq.toString(16).padStart(64, 'c')
  return events.map((e) => ({ ...e, txHash: hash }))
}

/** Runs `body` while the handler for `name` throws, then restores it. */
async function whileThrowing<R>(
  name: string,
  body: () => Promise<R>
): Promise<R> {
  const key = `tab:${name}`
  const handlers = EVENT_HANDLERS as Record<string, ChainEventHandler>
  const original = handlers[key]!
  handlers[key] = async () => {
    throw new Error(`${name}: a handler bug`)
  }
  try {
    return await body()
  } finally {
    handlers[key] = original
  }
}

/** The first grant (gift 5 on key 0), own key 2, and `own` deposited. */
async function opened(t: T, own: bigint) {
  const s = await seed(t, { open: false })
  await ingest(
    t,
    ...tx(
      ev.deposited(READER, GIFT, GIFT),
      ev.keyRegistered(READER, 0, VALID_UNTIL, GIFT),
      sessionGranted(0, GIFT, GIFT)
    )
  )
  await ingest(t, ...tx(ev.keyRegistered(READER, 2)))
  if (own > Z) await ingest(t, ...tx(ev.deposited(READER, own, GIFT + own)))
  return s
}

/**
 * A reader with own money and one unmarked key, and no grant in the
 * server's copy: the only kind of reader the old-code reading may serve.
 */
async function ownOnly(t: T) {
  const s = await seed(t, { open: false })
  await ingest(t, ...tx(ev.deposited(READER, XLM, XLM)))
  await ingest(t, ...tx(ev.keyRegistered(READER, 2)))
  return s
}

const env = () => ({
  roles: { tab: TAB },
  network: 'TESTNET' as const,
  chainEpoch: EPOCH,
  now: Date.now(),
})

describe('a Tab handler that throws fences its account', () => {
  it('a raise whose GiftGranted throws: the Deposited applies, and the account takes no tab tip', async () => {
    const t = convexTest(schema, modules)
    const s = await opened(t, Z)
    await whileThrowing('gift_granted', () =>
      ingest(
        t,
        ...tx(
          ev.deposited(READER, GIFT, GIFT * BigInt(2)),
          grantKeyRaised(0, GIFT * BigInt(2)),
          giftGranted(GIFT, GIFT * BigInt(2))
        )
      )
    )
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'handler_error',
    })
    expect(await errorCode(tip(t, s, { cents: 500, keyId: 2 }))).toBe(
      'TAB_RECONCILE_PENDING'
    )
  })

  it('a new granted key whose SessionGranted throws: its tips, and every other tab tip, wait for a reconciliation', async () => {
    const t = convexTest(schema, modules)
    const s = await opened(t, GIFT)
    expect(await errorCode(tip(t, s, { cents: 500, keyId: 0 }))).toBe(
      'no error'
    )
    await whileThrowing('session_granted', () =>
      ingest(
        t,
        ...tx(
          ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT),
          sessionGranted(1, Z, GIFT)
        )
      )
    )
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'handler_error',
    })
    expect(await errorCode(tip(t, s, { cents: 500, keyId: 1 }))).toBe(
      'TAB_RECONCILE_PENDING'
    )
  })
})

/** Counts the chainEvents documents read through ctx.db. */
function counting<C extends { db: unknown }>(ctx: C) {
  const tally = { docs: 0 }
  const note = (res: unknown) => {
    tally.docs += Array.isArray(res) ? res.length : res ? 1 : 0
    return res
  }
  const wrap = (q: object): object =>
    new Proxy(q, {
      get(target, prop) {
        const value = (target as Record<string | symbol, unknown>)[prop]
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          const r = (value as (...a: unknown[]) => unknown).apply(target, args)
          if (['take', 'collect', 'first', 'unique'].includes(String(prop))) {
            return (r as Promise<unknown>).then(note)
          }
          return r && typeof r === 'object' && !(r instanceof Promise)
            ? wrap(r as object)
            : r
        }
      },
    })
  const db = ctx.db as { query: (table: string) => object }
  const proxyDb = new Proxy(db, {
    get(target, prop) {
      const value = (target as Record<string | symbol, unknown>)[prop]
      if (prop === 'query') {
        return (table: string) => {
          const q = target.query(table)
          return table === 'chainEvents' ? wrap(q) : q
        }
      }
      return typeof value === 'function'
        ? (value as () => unknown).bind(target)
        : value
    },
  })
  return { ctx: { ...ctx, db: proxyDb } as C, tally }
}

describe("an account's high-water mark", () => {
  it('restores a historical key event without changing the balance or moving a newer mark back', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    const key = ev.keyRegistered(READER, 4, VALID_UNTIL, XLM, {
      ledger: LEDGER + 4,
    })
    await t.run((ctx) => ingestEvents(ctx, { ...env(), events: [key] }))
    const original = await account(t)
    await t.run((ctx) => ctx.db.patch(original._id, { lastEventId: undefined }))

    const dry = await t.mutation(internal.chain.backfill.seedTabEventOrder, {})
    expect(dry.advancing).toBe(1)
    expect(dry.updated).toBe(0)
    expect((await account(t)).lastEventId).toBeUndefined()

    const applied = await t.mutation(
      internal.chain.backfill.seedTabEventOrder,
      { apply: true }
    )
    expect(applied.updated).toBe(1)
    expect(await account(t)).toMatchObject({
      lastEventId: key.id,
      confirmedBalance: original.confirmedBalance,
    })

    const newer = ev.deposited(READER, XLM, GIFT + XLM, { ledger: LEDGER + 8 })
    await t.run((ctx) => ingestEvents(ctx, { ...env(), events: [newer] }))
    const again = await t.mutation(internal.chain.backfill.seedTabEventOrder, {
      apply: true,
    })
    expect(again.updated).toBe(0)
    expect((await account(t)).lastEventId).toBe(newer.id)
  })

  it.each([
    ['an earlier epoch', { chainEpoch: 'prior-testnet-epoch' }],
    ['another contract', { contractId: TOKEN }],
    ['a pending event', { handled: 'pending' }],
  ] as const)('excludes %s from seeded positions', async (_, change) => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    const original = await account(t)
    const key = ev.keyRegistered(READER, 4, VALID_UNTIL, XLM, {
      ledger: LEDGER + 4,
    })
    await t.run(async (ctx) => {
      await ingestEvents(ctx, { ...env(), events: [key] })
      const row = await ctx.db
        .query('chainEvents')
        .withIndex('by_event_id', (q) => q.eq('eventId', key.id))
        .unique()
      await ctx.db.patch(row!._id, change)
      await ctx.db.patch(original._id, { lastEventId: original.lastEventId })
    })

    const result = await t.mutation(internal.chain.backfill.seedTabEventOrder, {
      apply: true,
    })
    expect(result).toMatchObject({ advancing: 0, updated: 0 })
    expect((await account(t)).lastEventId).toBe(original.lastEventId)
  })

  it('keeps the reconciled position of an account stored before event-order tracking', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    const original = await account(t)
    const ledger = LEDGER + 100
    await t.run((ctx) =>
      ctx.db.patch(original._id, {
        balanceLedger: ledger,
        balanceEventId: endOfLedgerEventId(ledger),
        lastEventId: undefined,
      })
    )
    const before = await account(t)
    for (const apply of [false, true]) {
      const result = await t.mutation(
        internal.chain.backfill.seedTabEventOrder,
        { apply }
      )
      expect(result).toMatchObject({ advancing: 0, updated: 0 })
      expect(await account(t)).toEqual(before)
    }
  })

  it('resumes the history scan across pages while new events are indexed', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    const other = Keypair.random().publicKey()
    const noise = Array.from({ length: 55 }, (_, index) =>
      ev.deposited(other, XLM, XLM, { ledger: LEDGER + 10 + index })
    )
    await t.run((ctx) => ingestEvents(ctx, { ...env(), events: noise }))
    const history = ev.keyRegistered(READER, 4, VALID_UNTIL, XLM, {
      ledger: LEDGER + 100,
    })
    await t.run((ctx) => ingestEvents(ctx, { ...env(), events: [history] }))
    const before = await account(t)
    await t.run((ctx) => ctx.db.patch(before._id, { lastEventId: undefined }))

    const first = await t.mutation(internal.chain.backfill.seedTabEventOrder, {
      apply: true,
    })
    expect(first.isDone).toBe(false)
    expect(first.scanned).toBe(50)
    expect((await account(t)).lastEventId).not.toBe(history.id)

    const newer = ev.deposited(READER, XLM, GIFT + XLM, {
      ledger: LEDGER + 101,
    })
    await t.run((ctx) => ingestEvents(ctx, { ...env(), events: [newer] }))
    const last = await t.mutation(internal.chain.backfill.seedTabEventOrder, {
      apply: true,
      cursor: first.continueCursor,
    })
    expect(last.isDone).toBe(true)
    expect(last.updated).toBe(0)
    expect((await account(t)).lastEventId).toBe(newer.id)
  })

  it('preserves a pre-upgrade account’s confirmed position when indexing resumes', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    const current = ev.deposited(READER, XLM, GIFT + XLM, {
      ledger: LEDGER + 10,
    })
    await t.run((ctx) => ingestEvents(ctx, { ...env(), events: [current] }))
    const existing = await account(t)
    expect(existing.balanceEventId).toBe(current.id)
    await t.run((ctx) => ctx.db.patch(existing._id, { lastEventId: undefined }))

    const earlier = ev.deposited(READER, XLM, GIFT, { ledger: LEDGER + 5 })
    await t.run((ctx) => ingestEvents(ctx, { ...env(), events: [earlier] }))
    const upgraded = await account(t)
    expect(upgraded.lastEventId).toBe(current.id)
    expect(upgraded.orderFence?.reason).toBe('out_of_order')
  })
  it("another reader's later events never fence a reader, and a re-dispatch reads only the pending rows", async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    // 20 events of this reader, each its newest when stored: pending and
    // never handled (as before their handler shipped).
    const own: RawRpcEvent[] = []
    for (let i = 0; i < 20; i++) {
      const e = tx(
        ev.keyRevoked(READER, 100 + i, VALID_UNTIL, { ledger: LEDGER + 1 })
      )
      own.push(...e)
      await ingest(t, ...e)
    }
    // 300 later events of another reader.
    const other = Keypair.random().publicKey()
    for (let i = 0; i < 300; i += 100) {
      await ingest(
        t,
        ...Array.from({ length: 100 }, (_, j) =>
          tx(
            ev.deposited(other, XLM, XLM * BigInt(i + j + 1), {
              ledger: LEDGER + 10 + i + j,
            })
          )
        ).flat()
      )
    }
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').collect()).find(
        (row) => row.readerAddress === READER
      )!
      // The mark stands before the 20: they are handled in chain order.
      await ctx.db.patch(a._id, { lastEventId: undefined })
      for (const e of await ctx.db.query('chainEvents').collect()) {
        if (e.type === 'key_revoked') {
          await ctx.db.patch(e._id, {
            handled: 'pending',
            firstHandledAt: undefined,
          })
        }
      }
    })
    const read = await t.run(async (ctx) => {
      const { ctx: c, tally } = counting(ctx)
      const r = await redispatchPending(c as never, {
        roles: { tab: TAB },
        chainEpoch: EPOCH,
        limit: 200,
        now: Date.now(),
      })
      return { r, docs: tally.docs }
    })
    expect(read.r).toMatchObject({ checked: 20, resolved: 20 })
    // The 20 pending rows; no scan of later events.
    expect(read.docs).toBe(20)
    expect((await account(t)).orderFence).toBeUndefined()
    expect((await account(t)).lastEventId).toBe(own[own.length - 1]!.id)
  })

  it('the live ingest path fences an older event it never stored (a replay over a gap)', async () => {
    const t = convexTest(schema, modules)
    const s = await opened(t, GIFT)
    const older = ev.deposited(READER, XLM, GIFT + GIFT + XLM, {
      ledger: LEDGER - 5,
    })
    await t.run((ctx) => ingestEvents(ctx, { ...env(), events: [older] }))
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'out_of_order',
    })
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 2 }))).toBe(
      'TAB_RECONCILE_PENDING'
    )
  })

  it('the operator backfill fences an older event also when the caller says the events are in chain order', async () => {
    const t = convexTest(schema, modules)
    const s = await opened(t, GIFT)
    const older = ev.deposited(READER, XLM, GIFT + GIFT + XLM, {
      ledger: LEDGER - 5,
    })
    await t.mutation(internal.chain.indexer.ingestBackfill, {
      events: [older],
      inChainOrder: true,
    })
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'out_of_order',
    })
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 2 }))).toBe(
      'TAB_RECONCILE_PENDING'
    )
  })

  it('in chain order the live ingest path fences nothing and raises the mark', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    const newer = ev.deposited(READER, XLM, GIFT + XLM, { ledger: LEDGER + 5 })
    await t.run((ctx) => ingestEvents(ctx, { ...env(), events: [newer] }))
    expect(await account(t)).toMatchObject({ lastEventId: newer.id })
    expect((await account(t)).orderFence).toBeUndefined()
  })

  it('a claim changes no tab account: its writer is never fenced or marked by it', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    const before = await account(t)
    const claim = ev.claimed(READER, XLM, { ledger: LEDGER - 5 })
    await t.run((ctx) => ingestEvents(ctx, { ...env(), events: [claim] }))
    const after = await account(t)
    expect(after.orderFence).toBeUndefined()
    expect(after.lastEventId).toBe(before.lastEventId)
  })
})

describe('a key registered after the snapshot', () => {
  it('keeps the fence: the reconciliation refuses CHANGED until it has read that key', async () => {
    const t = convexTest(schema, modules)
    await opened(t, GIFT)
    // grant_gift New with no money: key 1, granted on chain; its
    // SessionGranted handled before its KeyRegistered.
    await ingest(t, ...tx(sessionGranted(1, Z, GIFT, { ledger: LEDGER + 2 })))
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'grant_without_key',
    })
    const L = LEDGER + 10
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: L })
    })
    const snap = (await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    }))!
    await ingest(
      t,
      ...tx(
        ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT, { ledger: LEDGER + 2 })
      )
    )
    const a = await account(t)
    const reconcile = (s: typeof snap) =>
      t.mutation(internal.chain.tabReconcile.reconcile, {
        tabAccountId: s.tabAccountId,
        digest: s.digest,
        pairs: s.pairs,
        chain: {
          ledger: L,
          balance: a.confirmedBalance,
          gift: GIFT.toString(),
          granted: s.unmarkedKeyIds.filter((k) => k === 1),
          marksRead: s.unmarkedKeyIds,
          paid: [],
        },
        apply: true,
      })
    expect(await reconcile(snap)).toMatchObject({
      status: 'refused',
      reason: 'CHANGED',
    })
    expect((await account(t)).orderFence).toBeDefined()
    // Without `marksRead` the marks read are `granted`: still refused.
    const bare = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap.tabAccountId,
      digest: snap.digest,
      pairs: snap.pairs,
      chain: {
        ledger: L,
        balance: a.confirmedBalance,
        gift: GIFT.toString(),
        paid: [],
      },
      apply: true,
    })
    expect(bare).toMatchObject({ status: 'refused', reason: 'CHANGED' })
    // A new snapshot reads key 1's mark: applied, key 1 granted.
    const again = (await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    }))!
    expect(again.unmarkedKeyIds).toContain(1)
    expect((await reconcile(again)).status).toBe('applied')
    expect((await account(t)).lastEventId).toBe(endOfLedgerEventId(L))
    const key1 = await t.run(async (ctx) =>
      (await ctx.db.query('tabSessionKeys').collect()).find(
        (k) => k.keyId === 1
      )
    )
    expect(key1?.granted).toBe(true)
    expect((await account(t)).orderFence).toBeUndefined()
  })
})

/** One pair and `keys` keys; the cursor far ahead. */
async function keysAndPairs(t: T, keys: number, pairs: number) {
  const s = await seed(t)
  for (let i = 1; i < keys; i += 50) {
    await ingest(
      t,
      ...Array.from({ length: Math.min(50, keys - i) }, (_, j) =>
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
    for (let keyId = 1; keyId < pairs; keyId++) {
      await ctx.db.insert('tabVouchers', {
        ...base,
        keyId,
        cumulative: '0',
        paidOnChain: '0',
        unsettled: false,
      })
    }
    const cursor = (await ctx.db.query('chainCursor').first())!
    await ctx.db.patch(cursor._id, { lastLedger: START + 100_000 })
  })
  return s
}

function chainAt(
  balance: bigint,
  o: Partial<FakeTab> & {
    failAt?: number
    noGrantViews?: boolean
    /** The error text of a missing grant view (no diagnostic events). */
    missingText?: string | ((view: string) => string)
    /** Only these views are missing (default both grant views). */
    missingViews?: string[]
    /** `config` fails too (no such contract, or a node fault). */
    configFails?: string
    /** `config` answers with no footprint of the old code. */
    otherCode?: boolean
    /** Runs before each call is answered, with its method and number. */
    onCall?: (method: string, call: number) => void
    /** With `noGrantViews`: the views answer from this call on (an upgrade). */
    upgradedAt?: number
    /** Milliseconds the clock moves at each call. */
    clockStep?: number
    /** The ledger a missing view's answer comes from (a node behind). */
    missingLedger?: (call: number) => number
    /** A missing view's answer carries no diagnostic events. */
    noEvents?: boolean
    /** From call `from` on, a missing view answers `text` with no events. */
    missingTextFrom?: { from: number; text: string }
    /** With `noGrantViews`: the views are missing only from this call on. */
    missingFrom?: number
  } = {}
) {
  const tab: FakeTab = {
    ledger: (n) => START + Math.floor(n / 25),
    balance: () => balance,
    gift: () => Z,
    paid: () => Z,
    granted: () => false,
    ...o,
  }
  let n = 0
  const methods: string[] = []
  vi.stubGlobal(
    'fetch',
    fakeRpcFetch((method, params) => {
      if (method !== 'simulateTransaction') {
        throw new Error(`unexpected RPC ${method}`)
      }
      if (o.failAt !== undefined && n === o.failAt) {
        n++
        return { httpStatus: 503 }
      }
      if (o.clockStep) vi.setSystemTime(Date.now() + o.clockStep)
      const call = n
      const view = answerView(
        tab,
        (params as { transaction: string }).transaction,
        n++
      )
      methods.push(view.method)
      o.onCall?.(view.method, call)
      if (
        o.noGrantViews &&
        (o.upgradedAt === undefined || call < o.upgradedAt) &&
        (o.missingFrom === undefined || call >= o.missingFrom) &&
        (o.missingViews ?? ['gift', 'is_granted_key']).includes(view.method)
      ) {
        return {
          latestLedger: o.missingLedger?.(call) ?? view.ledger,
          error:
            o.missingTextFrom && call >= o.missingTextFrom.from
              ? o.missingTextFrom.text
              : typeof o.missingText === 'function'
                ? o.missingText(view.method)
                : (o.missingText ?? MISSING),
          ...(o.noEvents ||
          o.missingText ||
          (o.missingTextFrom && call >= o.missingTextFrom.from)
            ? {}
            : {
                events: missingEvents(
                  view.method as 'gift' | 'is_granted_key',
                  TAB
                ),
              }),
        }
      }
      if (o.configFails && view.method === 'config') {
        return { latestLedger: view.ledger, error: o.configFails }
      }
      return {
        latestLedger: view.ledger,
        results: [{ xdr: view.value.toXDR('base64') }],
        ...(o.otherCode ? {} : viewData(view.method)),
      }
    })
  )
  return { calls: () => n, methods }
}

function resultLines() {
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  })
  return () =>
    lines
      .filter((l) => l.startsWith('tabReconcile.run result'))
      .map((l) => JSON.parse(l.slice('tabReconcile.run result '.length)))
}

describe('a Tab contract without the grant views', () => {
  it('reads as no gift and no marks: one call finds the views missing, the reconciliation completes', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: START + 5000 })
    })
    const balance = BigInt((await account(t)).confirmedBalance)
    const rpc = chainAt(balance, { noGrantViews: true })
    const r = await t.action(internal.chain.tabReconcile.run, {
      reader: READER,
    })
    expect(r.status).not.toBe('refused')
    expect(['nothing_to_do', 'dry_run']).toContain(r.status)
    // The mark of key 0 finds the view missing; `config` answers and `gift`
    // is missing too, so the contract is the Tab from before grants. No
    // grant view is called again.
    // The close asks `gift` once more, after the closing `account` read.
    expect(rpc.methods).toEqual([
      'is_granted_key',
      'config',
      'gift',
      'account',
      'paid',
      'account',
      'gift',
    ])
  })

  it('a reader with no unmarked key finds the views missing at the opening gift read', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: START + 5000 })
      const key = (await ctx.db.query('tabSessionKeys').first())!
      // No key left unmarked, without a granted key (which rules out the old code).
      await ctx.db.delete(key._id)
    })
    const balance = BigInt((await account(t)).confirmedBalance)
    const rpc = chainAt(balance, { noGrantViews: true })
    const r = await t.action(internal.chain.tabReconcile.run, {
      reader: READER,
    })
    expect(r.status).not.toBe('refused')
    expect(rpc.methods).toEqual([
      'account',
      'gift',
      'config',
      'is_granted_key',
      'paid',
      'account',
      'gift',
    ])
  })

  it('does not take the text of a host that writes its event log into the error alone: the read stops', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await far(t)
    chainAt(BigInt((await account(t)).confirmedBalance), {
      noGrantViews: true,
      missingText: MISSING_WITH_DIAGNOSTICS,
    })
    await expect(
      t.action(internal.chain.tabReconcile.run, { reader: READER })
    ).rejects.toThrow(/MissingValue/)
  })

  it.each([
    ['unset', ''],
    ['another hash', '0'.repeat(64)],
    ['a word', 'on'],
  ])(
    'reads missing views as a fault unless TAB_PRE_GRANT_WASM names the old code (%s): the read stops and the fence stays',
    async (_name, value) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      await tip(t, s, { cents: 10, keyId: 0 })
      await far(t)
      await fencedAt(t, 'backfill')
      chainAt(BigInt((await account(t)).confirmedBalance), {
        noGrantViews: true,
      })
      vi.stubEnv('TAB_PRE_GRANT_WASM', value)
      await expect(
        t.action(internal.chain.tabReconcile.runApply, { reader: READER })
      ).rejects.toThrow(/TAB_PRE_GRANT_WASM/)
      expect((await account(t)).orderFence).toMatchObject({
        reason: 'backfill',
      })
      expect(await errorCode(tip(t, s, { cents: 10, keyId: 0 }))).toBe(
        'TAB_RECONCILE_PENDING'
      )
    }
  )

  it('the recorded testnet config answer ran the code the setting names', () => {
    expect(codeHashesOf(OLD_TAB_CONFIG_DATA)).toContain(PRE_GRANT_TAB_WASM)
    expect(codeHashesOf(null)).toEqual([])
    expect(codeHashesOf('not xdr')).toEqual([])
  })

  it('a config answer that did not run the old code stops the read, naming the code', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await far(t)
    await fencedAt(t, 'backfill')
    chainAt(BigInt((await account(t)).confirmedBalance), {
      noGrantViews: true,
      otherCode: true,
    })
    await expect(
      t.action(internal.chain.tabReconcile.runApply, { reader: READER })
    ).rejects.toThrow(/2773ff1e/)
    expect((await account(t)).orderFence).toMatchObject({ reason: 'backfill' })
  })

  it('a reader whose server copy shows a gift or a granted key never reads as the old code', async () => {
    for (const mirror of [{ gift: '5' }, { grantSeenAt: 1 }]) {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      await tip(t, s, { cents: 10, keyId: 0 })
      await far(t)
      await fencedAt(t, 'backfill')
      await t.run(async (ctx) => {
        const a = (await ctx.db.query('tabAccounts').first())!
        await ctx.db.patch(a._id, mirror)
      })
      chainAt(BigInt((await account(t)).confirmedBalance), {
        noGrantViews: true,
      })
      const out = await t
        .action(internal.chain.tabReconcile.runApply, { reader: READER })
        .then(
          (r) => JSON.stringify(r).slice(0, 300),
          (e) => String(e)
        )
      expect(out).toMatch(/server's copy/)
      expect((await account(t)).orderFence).toMatchObject({
        reason: 'backfill',
      })
    }
    // A granted key in the server's copy.
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await far(t)
    await fencedAt(t, 'backfill')
    await t.run(async (ctx) => {
      const key = (await ctx.db.query('tabSessionKeys').first())!
      await ctx.db.patch(key._id, { granted: true })
    })
    chainAt(BigInt((await account(t)).confirmedBalance), { noGrantViews: true })
    await expect(
      t.action(internal.chain.tabReconcile.runApply, { reader: READER })
    ).rejects.toThrow(/server's copy/)
  })

  it("a reconciliation's own gift event id is not a grant: the old-code reading still applies", async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await far(t)
    await fencedAt(t, 'backfill')
    // As an earlier reconciliation leaves it: a made-up end-of-ledger id
    // and gift "0".
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(a._id, {
        gift: '0',
        giftEventId: endOfLedgerEventId(START - 1),
      })
    })
    chainAt(BigInt((await account(t)).confirmedBalance), { noGrantViews: true })
    const r = await t.action(internal.chain.tabReconcile.runApply, {
      reader: READER,
    })
    expect(r.status).toBe('applied')
    expect((await account(t)).orderFence).toBeUndefined()
  })

  it('a grant event marks the account for good: after the gift is spent, the old-code reading still stops', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    expect((await account(t)).grantSeenAt).toEqual(expect.any(Number))
    await fencedAt(t, 'backfill')
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      // The gift is spent and no key is left marked granted.
      await ctx.db.patch(a._id, { gift: '0' })
      for (const k of await ctx.db.query('tabSessionKeys').collect()) {
        await ctx.db.patch(k._id, { granted: false })
      }
    })
    chainAt(BigInt((await account(t)).confirmedBalance), { noGrantViews: true })
    await expect(
      t.action(internal.chain.tabReconcile.runApply, { reader: READER })
    ).rejects.toThrow(/server's copy/)
  })

  it.each([
    ['GiftGranted', () => giftGranted(GIFT, GIFT)],
    ['GrantKeyRaised', () => grantKeyRaised(0, GIFT)],
  ])(
    '%s alone marks the account as one a grant reached',
    async (_name, event) => {
      const t = convexTest(schema, modules)
      await seed(t)
      expect((await account(t)).grantSeenAt).toBeUndefined()
      await ingest(t, ...tx(event()))
      expect((await account(t)).grantSeenAt).toEqual(expect.any(Number))
    }
  )

  it('the setting unset during a read stops the read at its close', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await far(t)
    await fencedAt(t, 'backfill')
    chainAt(BigInt((await account(t)).confirmedBalance), {
      noGrantViews: true,
      onCall: (method) => {
        if (method === 'paid') vi.stubEnv('TAB_PRE_GRANT_WASM', '')
      },
    })
    await expect(
      t.action(internal.chain.tabReconcile.runApply, { reader: READER })
    ).rejects.toThrow(/TAB_PRE_GRANT_WASM/)
    expect((await account(t)).orderFence).toMatchObject({ reason: 'backfill' })
  })

  it('grant views that answer while the setting is set log an alert', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await far(t)
    chainAt(BigInt((await account(t)).confirmedBalance))
    const alerts: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      alerts.push(a.map(String).join(' '))
    })
    await t.action(internal.chain.tabReconcile.run, { reader: READER })
    expect(
      alerts.filter((l) => l.includes('CHAIN_TAB_PRE_GRANT_WASM_STALE')).length
    ).toBeGreaterThanOrEqual(1)
    vi.stubEnv('TAB_PRE_GRANT_WASM', '')
    alerts.length = 0
    chainAt(BigInt((await account(t)).confirmedBalance))
    await t.action(internal.chain.tabReconcile.run, { reader: READER })
    expect(alerts.filter((l) => l.includes('PRE_GRANT_WASM_STALE'))).toEqual([])
  })

  it('TAB_PRE_GRANT_WASM is the hash of the old Tab in the test data', async () => {
    const { createHash } = await import('node:crypto')
    const { readFileSync } = await import('node:fs')
    const wasm = readFileSync('contracts/tab/testdata/tab_v3_2773ff1e.wasm')
    expect(createHash('sha256').update(wasm).digest('hex')).toBe(
      PRE_GRANT_TAB_WASM
    )
  })

  it.each([
    [
      'one grant view missing, the other answering (code with the views)',
      { missingViews: ['is_granted_key'] },
    ],
    [
      '`config` failing too (no such contract, or a node fault)',
      { configFails: 'HostError: Error(Storage, MissingValue)' },
    ],
    [
      'a missing storage entry, not a missing function',
      { missingText: 'HostError: Error(Storage, MissingValue)' },
    ],
  ])(
    'never reads a fault as no gift: %s stops the read and keeps the fence',
    async (_name, missing) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      await tip(t, s, { cents: 10, keyId: 0 })
      await far(t)
      await t.run(async (ctx) => {
        const a = (await ctx.db.query('tabAccounts').first())!
        await ctx.db.patch(a._id, {
          orderFence: { since: Date.now(), reason: 'backfill' },
        })
      })
      chainAt(BigInt((await account(t)).confirmedBalance), {
        noGrantViews: true,
        ...missing,
      })
      await expect(
        t.action(internal.chain.tabReconcile.run, {
          reader: READER,
          apply: true,
        })
      ).rejects.toThrow(/MissingValue/)
      expect((await account(t)).orderFence).toBeDefined()
    }
  )

  it('matches the testnet answers only with the event that names the view on that Tab', () => {
    const tab = missingView.tab
    for (const fn of ['gift', 'is_granted_key'] as const) {
      const view = missingView[fn]
      expect(view.response.result.error).toBe(MISSING)
      const answer = (events: string[]) =>
        new ViewError(fn, view.response.result.error, 1, events)
      // The verbatim answer, its events included.
      expect(
        isMissingFunction(answer(view.response.result.events), fn, tab)
      ).toBe(true)
      // The error code alone proves nothing: other faults give it too.
      expect(isMissingFunction(answer([]), fn, tab)).toBe(false)
      expect(isMissingFunction(new Error(view.readViewThrows!), fn, tab)).toBe(
        false
      )
      // Another view's event, or another contract's, does not count.
      const other = fn === 'gift' ? 'is_granted_key' : 'gift'
      expect(
        isMissingFunction(answer(view.response.result.events), other, tab)
      ).toBe(false)
      expect(
        isMissingFunction(answer(view.response.result.events), fn, TAB)
      ).toBe(false)
    }
    expect(missingView.config.readViewThrows).toBeNull()
    // Text in the error alone does not name the contract: not enough.
    expect(
      isMissingFunction(
        new Error(`gift: ${MISSING_WITH_DIAGNOSTICS('gift')}`),
        'gift',
        tab
      )
    ).toBe(false)
    expect(
      isMissingFunction(
        new Error(`gift: ${MISSING_WITH_DIAGNOSTICS('is_granted_key')}`),
        'gift',
        tab
      )
    ).toBe(false)
    expect(
      isMissingFunction(
        new Error('gift: HostError: Error(Storage, MissingValue)'),
        'gift',
        tab
      )
    ).toBe(false)
    expect(
      isMissingFunction(
        new Error('gift: HostError: Error(Contract, #44)'),
        'gift',
        tab
      )
    ).toBe(false)
  })
})

/** The cursor far ahead of every read. */
async function far(t: T) {
  await t.run(async (ctx) => {
    const cursor = (await ctx.db.query('chainCursor').first())!
    await ctx.db.patch(cursor._id, { lastLedger: START + 5000 })
  })
}

describe('a reconciliation that fails part way', () => {
  it('an RPC error writes a result line with the error, and a fence stays', async () => {
    const t = convexTest(schema, modules)
    await keysAndPairs(t, 120, 120)
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(a._id, {
        orderFence: { since: Date.now(), reason: 'backfill' },
      })
    })
    const results = resultLines()
    chainAt(BigInt((await account(t)).confirmedBalance), { failAt: 75 })
    await expect(dryRunToEnd(t, { reader: READER })).rejects.toThrow(
      /503|simulateTransaction/
    )
    const lines = results()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ reader: READER, invocation: 2 })
    expect(String(lines[0].error)).toMatch(/503|simulateTransaction/)
    expect((await account(t)).orderFence).toBeDefined()
  })
})

describe('a run limited to one pair', () => {
  it('stays limited to that pair when it is read again in a later invocation', async () => {
    const t = convexTest(schema, modules)
    await keysAndPairs(t, 60, 2)
    // A key of the reader inside the first read's window: STALE_READ, and
    // the read again goes to the next invocation with a new snapshot.
    await ingest(
      t,
      ev.keyRegistered(READER, 100, undefined, undefined, {
        ledger: START + 5,
      })
    )
    // 61 unmarked keys: marks are calls 0 to 60, the opening read 61 and 62,
    // the pair 63, the closing read 64 and 65. The ledger moves at call 63.
    chainAt(BigInt((await account(t)).confirmedBalance), {
      ledger: (n) => START + (n >= 63 ? 10 : 0),
    })
    const results = resultLines()
    await dryRunToEnd(t, { reader: READER, keyId: 0, writer: WRITER })
    const [last] = results()
    expect(last.invocation).toBeGreaterThan(1)
    expect(last.result.pairs.map((p: { keyId: number }) => p.keyId)).toEqual([
      0,
    ])
  })
})

describe('fenced readers are listed', () => {
  it('with the readers whose balance waits for a reconciliation, one row each, with the reason', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM)))
    )
    const rows = await t.query(
      internal.chain.tabReconcile.listReconcileRequired,
      {}
    )
    expect(rows).toEqual([
      expect.objectContaining({
        readerAddress: READER,
        fence: 'handler_error',
        eventId: null,
        ledger: null,
      }),
    ])
  })
})

/** Fences the account with `reason` and the cursor far ahead. */
async function fencedAt(t: T, reason: string, fence: object = {}) {
  await t.run(async (ctx) => {
    const a = (await ctx.db.query('tabAccounts').first())!
    await ctx.db.patch(a._id, {
      orderFence: { since: Date.now(), reason, ...fence },
    })
    const cursor = (await ctx.db.query('chainCursor').first())!
    await ctx.db.patch(cursor._id, { lastLedger: START + 5000 })
  })
}

const errorRows = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query('chainEvents').collect()).filter(
      (e) => e.handled === 'error'
    )
  )

describe('error rows go back to pending', () => {
  it('a dry run lists them and changes nothing; apply returns them under the fence, and a re-dispatch handles them', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM)))
    )
    const [row] = await errorRows(t)
    expect(row).toBeDefined()
    const dry = await t.mutation(internal.chain.indexer.returnErrors, {})
    expect(dry).toEqual({
      apply: false,
      rows: [
        expect.objectContaining({
          eventId: row!.eventId,
          type: 'deposited',
          role: 'tab',
          reader: READER,
        }),
      ],
      fenced: [],
      undecodable: [],
    })
    expect(await errorRows(t)).toHaveLength(1)
    const applied = await t.mutation(internal.chain.indexer.returnErrors, {
      eventIds: [row!.eventId],
      apply: true,
    })
    expect(applied).toMatchObject({ apply: true, fenced: [READER] })
    expect(applied.rows).toHaveLength(1)
    expect(await errorRows(t)).toHaveLength(0)
    expect(
      await t.mutation(internal.chain.indexer.redispatch, {})
    ).toMatchObject({ checked: 1, resolved: 1 })
    expect((await account(t)).confirmedBalance).toBe((GIFT + XLM).toString())
    // Only a reconciliation lifts the fence.
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'handler_error',
    })
  })

  it('fences the account of an error stored before the fence on handler errors, and gives a fence its automatic tries back', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM)))
    )
    // As stored before the fence: the error row, no fence.
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(a._id, { orderFence: undefined })
    })
    await t.mutation(internal.chain.indexer.returnErrors, { apply: true })
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'handler_error',
    })
    // A fence whose automatic tries ran out gets them back.
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM + XLM)))
    )
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(a._id, {
        orderFence: {
          since: 1,
          reason: 'backfill',
          autoTries: AUTO_TRIES,
          autoAt: Date.now(),
        },
      })
    })
    await t.mutation(internal.chain.indexer.returnErrors, { apply: true })
    expect((await account(t)).orderFence).toEqual({
      since: 1,
      reason: 'backfill',
    })
  })

  it('leaves rows of another chain epoch and of contracts outside the roles', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM)))
    )
    const [row] = await errorRows(t)
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...base } = row!
      void _creationTime
      await ctx.db.patch(_id, { chainEpoch: 'an-older-epoch' })
      await ctx.db.insert('chainEvents', {
        ...base,
        eventId: `${base.eventId}-other`,
        contractId: Keypair.random().publicKey(),
      })
    })
    const r = await t.mutation(internal.chain.indexer.returnErrors, {
      apply: true,
    })
    expect(r.rows).toEqual([])
    expect(await errorRows(t)).toHaveLength(2)
  })
})

describe('fenced readers are reconciled automatically', () => {
  it('starts an applying reconciliation that lifts the fence, and then starts nothing', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await fencedAt(t, 'backfill')
    chainAt(BigInt((await account(t)).confirmedBalance))
    const first = await t.mutation(
      internal.chain.tabReconcile.reconcileFenced,
      {}
    )
    expect(first).toEqual({ off: false, started: [READER] })
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'backfill',
      autoTries: 1,
    })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect((await account(t)).orderFence).toBeUndefined()
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toEqual({ off: false, started: [] })
  })

  it('a refused try writes nothing and keeps the fence; the next waits for its backoff', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM)))
    )
    await fencedAt(t, 'handler_error')
    const before = await account(t)
    chainAt(BigInt(before.confirmedBalance), { gift: () => GIFT })
    await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const after = await account(t)
    // EVENTS_UNHANDLED: the error row blocks it.
    expect(after.orderFence).toMatchObject({
      reason: 'handler_error',
      autoTries: 1,
    })
    expect(after.confirmedBalance).toBe(before.confirmedBalance)
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toMatchObject({ started: [] })
  })

  it('stops after its tries, leaves another epoch, and is off with TAB_FENCE_AUTO_RECONCILE=off', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await fencedAt(t, 'backfill', { autoTries: AUTO_TRIES, autoAt: 0 })
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toMatchObject({ started: [] })
    await fencedAt(t, 'backfill')
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(a._id, { chainEpoch: 'an-older-epoch' })
    })
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toMatchObject({ started: [] })
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(a._id, { chainEpoch: EPOCH })
    })
    vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', 'off')
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toEqual({ off: true, started: [] })
    expect((await account(t)).orderFence?.autoTries).toBeUndefined()
  })

  it('waits 10 minutes after the first try, doubling after each later one', () => {
    const fence = (autoTries: number, autoAt = 0) => ({
      since: 0,
      reason: 'backfill',
      autoTries,
      autoAt,
    })
    expect(autoReconcileDue({ since: 5, reason: 'backfill' }, 5)).toBe(true)
    expect(autoReconcileDue({ since: 5, reason: 'backfill' }, 4)).toBe(false)
    const dated = { since: 0, reason: 'backfill', autoDue: 7 }
    expect(autoReconcileDue(dated, 6)).toBe(false)
    expect(autoReconcileDue(dated, 7)).toBe(true)
    expect(autoReconcileDue({ ...dated, autoRunUntil: 8 }, 7)).toBe(false)
    expect(autoReconcileDue({ ...dated, autoRunUntil: 8 }, 8)).toBe(true)
    expect(autoReconcileDue({ ...dated, autoDue: 0 }, 9)).toBe(false)
    expect(autoReconcileDue(fence(1), AUTO_BACKOFF_MS - 1)).toBe(false)
    expect(autoReconcileDue(fence(1), AUTO_BACKOFF_MS)).toBe(true)
    expect(autoReconcileDue(fence(2), 2 * AUTO_BACKOFF_MS - 1)).toBe(false)
    expect(autoReconcileDue(fence(2), 2 * AUTO_BACKOFF_MS)).toBe(true)
    expect(autoReconcileDue(fence(AUTO_TRIES), Number.MAX_SAFE_INTEGER)).toBe(
      false
    )
  })
})

describe('a reconciliation under a later recorded position', () => {
  it('keeps the later position: the mark is the larger of the two', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    const L = START + 10
    const later = endOfLedgerEventId(L + 5)
    await fencedAt(t, 'backfill')
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(a._id, { lastEventId: later })
    })
    const snap = (await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    }))!
    const a = await account(t)
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap.tabAccountId,
      digest: snap.digest,
      pairs: snap.pairs,
      chain: {
        ledger: L,
        balance: a.confirmedBalance,
        gift: '0',
        granted: [],
        marksRead: snap.unmarkedKeyIds,
        paid: snap.pairs.map((p) => ({ ...p, paid: '0' })),
      },
      apply: true,
    })
    expect(r.status).toBe('applied')
    expect(later > endOfLedgerEventId(L)).toBe(true)
    expect((await account(t)).lastEventId).toBe(later)
    expect((await account(t)).orderFence).toBeUndefined()
  })
})

describe('events the reconciliation cannot prove', () => {
  it('an error event of the reader after the read keeps the fence, and a key granted on chain stays out of tips', async () => {
    const t = convexTest(schema, modules)
    const s = await opened(t, GIFT)
    await ingest(
      t,
      ...tx(
        ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT, { ledger: LEDGER + 2 })
      )
    )
    const L = LEDGER + 10
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: L + 10 })
    })
    const snap = (await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    }))!
    // While the read waits for the indexer: key 1 granted at L+3, and its
    // handler throws.
    await whileThrowing('session_granted', () =>
      ingest(t, ...tx(sessionGranted(1, Z, GIFT, { ledger: L + 3 })))
    )
    const a = await account(t)
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap.tabAccountId,
      digest: snap.digest,
      pairs: snap.pairs,
      chain: {
        ledger: L,
        balance: a.confirmedBalance,
        gift: a.gift ?? '0',
        granted: [],
        marksRead: snap.unmarkedKeyIds,
        paid: snap.pairs.map((p) => ({ ...p, paid: '0' })),
      },
      apply: true,
    })
    expect(r).toMatchObject({ status: 'refused', reason: 'EVENTS_UNHANDLED' })
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'handler_error',
    })
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 1 }))).toBe(
      'TAB_RECONCILE_PENDING'
    )
  })

  it("a full page of error events that are not the reader's refuses: the reader's own may lie past it", async () => {
    const t = convexTest(schema, modules)
    await opened(t, GIFT)
    const other = Keypair.random().publicKey()
    await t.run(async (ctx) => {
      for (let i = 0; i < UNHANDLED_SCAN; i++) {
        await ctx.db.insert('chainEvents', {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          eventId: `0000000000${String(i).padStart(6, '0')}`,
          contractId: TAB,
          ledger: 1,
          ledgerCloseTime: 0,
          txHash: 'e'.repeat(64),
          type: 'deposited',
          topics: ['deposited', other],
          data: {},
          handled: 'error',
        })
      }
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: LEDGER + 100 })
    })
    await whileThrowing('deposited', () =>
      ingest(
        t,
        ...tx(ev.deposited(READER, XLM, GIFT + XLM, { ledger: LEDGER + 3 }))
      )
    )
    const snap = (await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    }))!
    const a = await account(t)
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap.tabAccountId,
      digest: snap.digest,
      pairs: snap.pairs,
      chain: {
        ledger: LEDGER + 50,
        balance: a.confirmedBalance,
        gift: a.gift ?? '0',
        granted: [],
        marksRead: snap.unmarkedKeyIds,
        paid: snap.pairs.map((p) => ({ ...p, paid: '0' })),
      },
      apply: true,
    })
    expect(r).toMatchObject({ status: 'refused', reason: 'EVENTS_UNHANDLED' })
    expect((await account(t)).orderFence).toBeDefined()
  })
})

describe('the automatic reconciliation at size and over time', () => {
  it('reaches a fence of the current epoch behind more fences of an older one', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await fencedAt(t, 'backfill')
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      const { _id, _creationTime, ...base } = a
      void _id
      void _creationTime
      for (let i = 0; i < 250; i++) {
        await ctx.db.insert('tabAccounts', {
          ...base,
          readerAddress: Keypair.random().publicKey(),
          chainEpoch: 'an-older-epoch',
          orderFence: { since: 1 + i, reason: 'backfill' },
        })
      }
    })
    chainAt(BigInt((await account(t)).confirmedBalance))
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toEqual({ off: false, started: [READER] })
  })

  it('an automatic try that is refused at its first invocation writes its result line', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM)))
    )
    await fencedAt(t, 'handler_error')
    chainAt(BigInt((await account(t)).confirmedBalance), { gift: () => GIFT })
    const results = resultLines()
    await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(results()).toEqual([
      expect.objectContaining({
        reader: READER,
        invocation: 1,
        result: expect.objectContaining({
          status: 'refused',
          reason: 'EVENTS_UNHANDLED',
        }),
      }),
    ])
  })

  it('starts no view call after READ_TIME_MS in one invocation, and goes on in the next', async () => {
    const t = convexTest(schema, modules)
    await keysAndPairs(t, 60, 2)
    // Each call takes 20 s: 15 calls fill the time.
    const rpc = chainAt(BigInt((await account(t)).confirmedBalance), {
      clockStep: 20_000,
    })
    const r = await t.action(internal.chain.tabReconcile.run, {
      reader: READER,
    })
    expect(r.status).toBe('continuing')
    expect(rpc.calls()).toBeLessThanOrEqual(READ_TIME_MS / 20_000 + 1)
    const answers = await dryRunToEnd(t, { reader: READER })
    expect(answers.length).toBeGreaterThan(1)
    expect(['nothing_to_do', 'dry_run']).toContain(answers.at(-1)!.status)
  })
})

describe('a Tab upgraded during a read', () => {
  it('a read that began on the code without grant views starts again when gift answers at the close', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await fencedAt(t, 'backfill')
    // Calls 0 to 3 see the old code (mark, config, gift, opening account);
    // the gift view answers from call 4, the opening read's gift.
    const rpc = chainAt(BigInt((await account(t)).confirmedBalance), {
      noGrantViews: true,
      upgradedAt: 5,
      gift: () => XLM,
    })
    const results = resultLines()
    // The read starts again in the next invocation.
    expect(
      (
        await t.action(internal.chain.tabReconcile.runApply, {
          reader: READER,
        })
      ).status
    ).toBe('continuing')
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(results().at(-1)?.result.status).toBe('applied')
    expect((await account(t)).gift).toBe(XLM.toString())
    expect(rpc.methods.filter((m) => m === 'gift').length).toBeGreaterThan(2)
  })
})

describe('an undecodable Tab event', () => {
  it('of a grant names its reader by the third topic', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    const [bad] = tx(sessionGranted(1, Z, GIFT))
    await t.run((ctx) =>
      ingestEvents(ctx, { ...env(), events: [{ ...bad!, value: '!!!!' }] })
    )
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'undecodable',
    })
  })

  it('fences the reader its topics name, and the reconciliation refuses while it stands', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    const [bad] = tx(ev.deposited(READER, XLM, GIFT + XLM))
    await t.run((ctx) =>
      ingestEvents(ctx, { ...env(), events: [{ ...bad!, value: '!!!!' }] })
    )
    const row = await t.run(async (ctx) =>
      (await ctx.db.query('chainEvents').collect()).find(
        (e) => e.type === 'undecodable'
      )
    )
    expect(row).toMatchObject({ handled: 'error' })
    expect(row!.topics[1]).toBe(READER)
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'undecodable',
    })
    await far(t)
    chainAt(BigInt((await account(t)).confirmedBalance), { gift: () => GIFT })
    const r = await t.action(internal.chain.tabReconcile.run, {
      reader: READER,
      apply: true,
    })
    expect(r).toMatchObject({ status: 'refused', reason: 'EVENTS_UNHANDLED' })
  })
})

describe('a gift that moves after the snapshot', () => {
  it('makes the reconciliation refuse CHANGED', async () => {
    const t = convexTest(schema, modules)
    await opened(t, GIFT)
    await fencedAt(t, 'backfill')
    const snap = (await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    }))!
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(a._id, { gift: (GIFT * BigInt(2)).toString() })
    })
    const a = await account(t)
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap.tabAccountId,
      digest: snap.digest,
      pairs: snap.pairs,
      chain: {
        ledger: START + 10,
        balance: a.confirmedBalance,
        gift: GIFT.toString(),
        granted: [],
        marksRead: snap.unmarkedKeyIds,
        paid: snap.pairs.map((p) => ({ ...p, paid: '0' })),
      },
      apply: true,
    })
    expect(r).toMatchObject({ status: 'refused', reason: 'CHANGED' })
  })
})

describe('a resumed read', () => {
  it('is refused for another reader or another pair limit', async () => {
    const t = convexTest(schema, modules)
    await keysAndPairs(t, 60, 2)
    chainAt(BigInt((await account(t)).confirmedBalance))
    const first = await t.action(internal.chain.tabReconcile.run, {
      reader: READER,
    })
    if (first.status !== 'continuing') throw new Error('expected continuing')
    for (const args of [
      { reader: Keypair.random().publicKey() },
      { reader: READER, keyId: 0, writer: WRITER },
    ]) {
      expect(
        await t.action(internal.chain.tabReconcile.run, {
          ...args,
          resume: first.resume,
        })
      ).toMatchObject({ status: 'refused', reason: 'RESUME_MISMATCH' })
    }
    expect(
      (
        await t.action(internal.chain.tabReconcile.run, {
          reader: READER,
          resume: first.resume,
        })
      ).status
    ).not.toBe('refused')
  })

  it('reads from the snapshot it carries: a change since then is refused', async () => {
    const t = convexTest(schema, modules)
    const s = await keysAndPairs(t, 60, 2)
    chainAt(BigInt((await account(t)).confirmedBalance))
    let r = await t.action(internal.chain.tabReconcile.run, { reader: READER })
    if (r.status !== 'continuing') throw new Error('expected continuing')
    // The account moves after the snapshot, and only one attempt is left.
    await tip(t, s, { cents: 10, keyId: 0 })
    let resume = { ...r.resume, attempt: RECONCILE_ATTEMPTS - 1 }
    for (;;) {
      r = await t.action(internal.chain.tabReconcile.run, {
        reader: READER,
        resume,
      })
      if (r.status !== 'continuing') break
      resume = r.resume
    }
    expect(r).toMatchObject({ status: 'refused', reason: 'CHANGED' })
  })

  it('an applying run (runApply) keeps its pair limit on every continuation', async () => {
    const t = convexTest(schema, modules)
    await keysAndPairs(t, 60, 2)
    chainAt(BigInt((await account(t)).confirmedBalance))
    const results = resultLines()
    await t.action(internal.chain.tabReconcile.runApply, {
      reader: READER,
      keyId: 0,
      writer: WRITER,
    })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const [last] = results()
    expect(last.invocation).toBeGreaterThan(1)
    expect(last.result.status).not.toBe('refused')
    expect(last.result.pairs.map((p: { keyId: number }) => p.keyId)).toEqual([
      0,
    ])
  })
})

describe('the old-code rule in either order and once answered', () => {
  it('gift missing first: is_granted_key answering stops the read', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await far(t)
    await t.run(async (ctx) => {
      const key = (await ctx.db.query('tabSessionKeys').first())!
      // No key left unmarked, without a granted key (which rules out the old code).
      await ctx.db.delete(key._id)
    })
    chainAt(BigInt((await account(t)).confirmedBalance), {
      noGrantViews: true,
      missingViews: ['gift'],
    })
    await expect(
      t.action(internal.chain.tabReconcile.run, { reader: READER })
    ).rejects.toThrow(/MissingValue/)
  })

  it('a view missing after the views answered stops the read', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await far(t)
    // Call 0, the mark of key 0, answers; from call 1 on the views are missing.
    chainAt(BigInt((await account(t)).confirmedBalance), {
      noGrantViews: true,
      missingFrom: 1,
    })
    await expect(
      t.action(internal.chain.tabReconcile.run, { reader: READER })
    ).rejects.toThrow(/MissingValue/)
  })
})

describe('a full page of pending events', () => {
  it("that are not the reader's refuses: the reader's own may lie past it", async () => {
    const t = convexTest(schema, modules)
    await opened(t, GIFT)
    const other = Keypair.random().publicKey()
    await t.run(async (ctx) => {
      for (let i = 0; i < UNHANDLED_SCAN; i++) {
        await ctx.db.insert('chainEvents', {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          eventId: `0000000000${String(i).padStart(6, '0')}`,
          contractId: TAB,
          ledger: 1,
          ledgerCloseTime: 0,
          txHash: 'e'.repeat(64),
          type: 'deposited',
          topics: ['deposited', other],
          data: {},
          handled: 'pending',
        })
      }
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: LEDGER + 100 })
    })
    const snap = (await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    }))!
    const a = await account(t)
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap.tabAccountId,
      digest: snap.digest,
      pairs: snap.pairs,
      chain: {
        ledger: LEDGER + 50,
        balance: a.confirmedBalance,
        gift: a.gift ?? '0',
        granted: [],
        marksRead: snap.unmarkedKeyIds,
        paid: snap.pairs.map((p) => ({ ...p, paid: '0' })),
      },
      apply: true,
    })
    expect(r).toMatchObject({ status: 'refused', reason: 'EVENTS_UNHANDLED' })
  })
})

describe('the old-code decision is proved at the close and never carried', () => {
  it('a node behind an upgrade that answers the grant views as missing does not lift the fence', async () => {
    const t = convexTest(schema, modules)
    const s = await opened(t, XLM)
    await fencedAt(t, 'backfill')
    const before = await account(t)
    // The contract runs the new code and holds the gift; the node that
    // answers the grant views is behind the upgrade.
    chainAt(BigInt(before.confirmedBalance), {
      gift: () => GIFT,
      noGrantViews: true,
      missingLedger: () => START - 100,
    })
    await t
      .action(internal.chain.tabReconcile.runApply, { reader: READER })
      .catch(() => undefined)
    await t
      .finishAllScheduledFunctions(() => vi.runAllTimers())
      .catch(() => undefined)
    const after = await account(t)
    expect(after.gift).toBe(before.gift)
    expect(after.orderFence).toBeDefined()
    expect(await errorCode(tip(t, s, { cents: 200, keyId: 2 }))).toBe(
      'TAB_RECONCILE_PENDING'
    )
  })

  it('after an upgrade found at the close, the marks are read again and a granted key is marked', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, keyId: 0 })
    await fencedAt(t, 'backfill')
    // Calls 0 to 5 see the old code (mark, config, gift, account, paid,
    // account); from call 6, the closing gift, the new code answers and
    // key 0 is granted on chain.
    chainAt(BigInt((await account(t)).confirmedBalance), {
      noGrantViews: true,
      upgradedAt: 6,
      granted: () => true,
      gift: () => XLM,
    })
    const results = resultLines()
    await t.action(internal.chain.tabReconcile.runApply, { reader: READER })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(results().at(-1)?.result.status).toBe('applied')
    const key0 = await t.run(async (ctx) =>
      (await ctx.db.query('tabSessionKeys').collect()).find(
        (k) => k.keyId === 0
      )
    )
    expect(key0?.granted).toBe(true)
    expect((await account(t)).gift).toBe(XLM.toString())
  })

  it('a resumed call asks the grant views again', async () => {
    const t = convexTest(schema, modules)
    await keysAndPairs(t, 2, 60)
    const rpc = chainAt(BigInt((await account(t)).confirmedBalance), {
      noGrantViews: true,
    })
    const first = await t.action(internal.chain.tabReconcile.run, {
      reader: READER,
    })
    if (first.status !== 'continuing') throw new Error('expected continuing')
    expect(first.resume.progress.grantViews).toBe(false)
    const before = rpc.methods.length
    await t.action(internal.chain.tabReconcile.run, {
      reader: READER,
      resume: first.resume,
    })
    expect(rpc.methods[before]).toBe('is_granted_key')
  })

  it('forgets the decision, and the marks it skipped, at a restart or a resume', () => {
    expect(
      forgetCodeDecision({ ...NEW_READ, grantViews: false, marksRead: 5 })
    ).toMatchObject({ grantViews: undefined, marksRead: 0, granted: [] })
    expect(
      forgetCodeDecision({
        ...NEW_READ,
        grantViews: true,
        marksRead: 5,
        granted: [3],
      })
    ).toMatchObject({ grantViews: undefined, marksRead: 5, granted: [3] })
  })
})

describe('events that can never name the account', () => {
  it.each([
    ['of an older epoch', { chainEpoch: 'an-older-epoch', contractId: TAB }],
    ['of another contract', { chainEpoch: EPOCH, contractId: 'C-OTHER' }],
  ])(
    '%s do not count toward the page of unhandled events',
    async (_n, where) => {
      const t = convexTest(schema, modules)
      await opened(t, GIFT)
      const contractId =
        where.contractId === 'C-OTHER'
          ? StrKey.encodeContract(Buffer.alloc(32, 9))
          : where.contractId
      await t.run(async (ctx) => {
        for (let i = 0; i < UNHANDLED_SCAN; i++) {
          await ctx.db.insert('chainEvents', {
            network: 'TESTNET',
            chainEpoch: where.chainEpoch,
            eventId: `0000000000${String(i).padStart(6, '0')}`,
            contractId,
            ledger: 1,
            ledgerCloseTime: 0,
            txHash: 'e'.repeat(64),
            type: 'limits_set',
            topics: ['limits_set'],
            data: {},
            handled: 'pending',
          })
        }
        const cursor = (await ctx.db.query('chainCursor').first())!
        await ctx.db.patch(cursor._id, { lastLedger: LEDGER + 100 })
      })
      const snap = (await t.query(internal.chain.tabReconcile.snapshot, {
        reader: READER,
      }))!
      const a = await account(t)
      const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
        tabAccountId: snap.tabAccountId,
        digest: snap.digest,
        pairs: snap.pairs,
        chain: {
          ledger: LEDGER + 50,
          balance: a.confirmedBalance,
          gift: a.gift ?? '0',
          granted: [],
          marksRead: snap.unmarkedKeyIds,
          paid: snap.pairs.map((p) => ({ ...p, paid: '0' })),
        },
        apply: false,
      })
      expect(r.status).not.toBe('refused')
    }
  )
})

describe('the closing check of a Tab without the grant views', () => {
  it('is compared with the closing ledger, not the opening one', async () => {
    const t = convexTest(schema, modules)
    await ownOnly(t)
    await fencedAt(t, 'backfill')
    const before = await account(t)
    // Calls: 0 mark, 1 config, 2 gift, 3 opening account (START),
    // 4 closing account (START + 10), 5 closing gift (from START + 5).
    chainAt(BigInt(before.confirmedBalance), {
      noGrantViews: true,
      ledger: (n) => (n >= 4 ? START + 10 : START),
      missingLedger: (n) => (n >= 5 ? START + 5 : START),
    })
    await t
      .action(internal.chain.tabReconcile.runApply, { reader: READER })
      .catch(() => undefined)
    await t
      .finishAllScheduledFunctions(() => vi.runAllTimers())
      .catch(() => undefined)
    const after = await account(t)
    expect(after.orderFence).toBeDefined()
    expect(after.gift).toBe(before.gift)
  })

  it('a closing gift that fails for another reason stops the read', async () => {
    const t = convexTest(schema, modules)
    await ownOnly(t)
    await fencedAt(t, 'backfill')
    const before = await account(t)
    chainAt(BigInt(before.confirmedBalance), {
      noGrantViews: true,
      missingTextFrom: {
        from: 5,
        text: 'HostError: Error(Storage, MissingValue)',
      },
    })
    await expect(
      t.action(internal.chain.tabReconcile.runApply, { reader: READER })
    ).rejects.toThrow(/Storage, MissingValue/)
    expect((await account(t)).orderFence).toBeDefined()
    expect((await account(t)).gift).toBe(before.gift)
  })
})

/** `n` rows of an older epoch with ids below every real one. */
async function olderEpochRows(t: T, n: number, handled: 'pending' | 'error') {
  await t.run(async (ctx) => {
    for (let i = 0; i < n; i++) {
      await ctx.db.insert('chainEvents', {
        network: 'TESTNET',
        chainEpoch: 'an-older-epoch',
        eventId: `0000000000${String(i).padStart(6, '0')}`,
        contractId: TAB,
        ledger: 1,
        ledgerCloseTime: 0,
        txHash: 'e'.repeat(64),
        type: 'deposited',
        topics: ['deposited', READER],
        data: {},
        handled,
      })
    }
  })
}

describe('the error-row workflow behind rows of an older epoch', () => {
  it("returnErrors finds the current epoch's error row behind 100 older ones", async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    await olderEpochRows(t, 100, 'error')
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM)))
    )
    const dry = await t.mutation(internal.chain.indexer.returnErrors, {})
    expect(dry.rows).toHaveLength(1)
    expect(dry.rows[0]).toMatchObject({ type: 'deposited', reader: READER })
  })

  it('redispatch handles the returned row behind 500 older pending ones', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM)))
    )
    await t.mutation(internal.chain.indexer.returnErrors, { apply: true })
    await olderEpochRows(t, 500, 'pending')
    expect(
      await t.mutation(internal.chain.indexer.redispatch, {})
    ).toMatchObject({ checked: 1, resolved: 1 })
    expect((await account(t)).confirmedBalance).toBe((GIFT + XLM).toString())
  })

  it('an undecodable row is listed and left as an error: no handler can read it', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    const [bad] = tx(ev.deposited(READER, XLM, GIFT + XLM))
    await t.run((ctx) =>
      ingestEvents(ctx, { ...env(), events: [{ ...bad!, value: '!!!!' }] })
    )
    const r = await t.mutation(internal.chain.indexer.returnErrors, {
      apply: true,
    })
    expect(r.rows).toEqual([])
    expect(r.undecodable).toHaveLength(1)
    expect(await errorRows(t)).toHaveLength(1)
  })
})

describe("the cron's switch, cap and alerts", () => {
  it('starts nothing unless the switch is exactly on', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await fencedAt(t, 'backfill')
    for (const value of [undefined, 'off', 'OFF', 'On', 'true', '1']) {
      if (value === undefined) vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', '')
      else vi.stubEnv('TAB_FENCE_AUTO_RECONCILE', value)
      expect(
        await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
      ).toEqual({ off: true, started: [] })
    }
  })

  it('starts at most five readers a call', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await fencedAt(t, 'backfill')
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      const { _id, _creationTime, ...base } = a
      void _id
      void _creationTime
      for (let i = 0; i < 7; i++) {
        await ctx.db.insert('tabAccounts', {
          ...base,
          readerAddress: Keypair.random().publicKey(),
          orderFence: { since: 1 + i, reason: 'backfill' },
        })
      }
    })
    const r = await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    expect(r.started).toHaveLength(5)
  })

  it('logs the last try when the sixth try fails, not when it starts', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM)))
    )
    await fencedAt(t, 'handler_error', {
      autoTries: AUTO_TRIES - 1,
      autoAt: 0,
    })
    chainAt(BigInt((await account(t)).confirmedBalance), { gift: () => GIFT })
    const alerts: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      alerts.push(a.map(String).join(' '))
    })
    await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    expect(alerts.filter((l) => l.includes('LAST_TRY'))).toEqual([])
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(alerts.filter((l) => l.includes('LAST_TRY'))).toHaveLength(1)
  })

  it('1,000 fences without tries left do not hold back a new fence', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      const { _id, _creationTime, ...base } = a
      void _id
      void _creationTime
      for (let i = 0; i < 1000; i++) {
        await ctx.db.insert('tabAccounts', {
          ...base,
          readerAddress: Keypair.random().publicKey(),
          orderFence: {
            since: 1 + i,
            reason: 'backfill',
            autoTries: AUTO_TRIES,
            autoAt: 1 + i,
            autoDue: 0,
          },
        })
      }
    })
    await fencedAt(t, 'backfill', { autoDue: Date.now() })
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toEqual({ off: false, started: [READER] })
  })

  it('fences from before due times get one: those without tries left leave the scan, a new fence then starts', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      const { _id, _creationTime, ...base } = a
      void _id
      void _creationTime
      for (let i = 0; i < AUTO_SCAN + 10; i++) {
        await ctx.db.insert('tabAccounts', {
          ...base,
          readerAddress: Keypair.random().publicKey(),
          orderFence: {
            since: 1 + i,
            reason: 'backfill',
            autoTries: AUTO_TRIES,
            autoAt: 0,
          },
        })
      }
    })
    await fencedAt(t, 'backfill', { autoTries: 1, autoAt: Date.now() })
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toMatchObject({ started: [] })
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toMatchObject({ started: [] })
    const fences = await t.run(async (ctx) =>
      (await ctx.db.query('tabAccounts').collect()).map((a) => a.orderFence)
    )
    expect(fences.filter((f) => f?.autoDue === 0)).toHaveLength(AUTO_SCAN + 10)
    expect((await account(t)).orderFence?.autoDue).toBe(
      Date.now() + AUTO_BACKOFF_MS
    )
    vi.advanceTimersByTime(AUTO_BACKOFF_MS)
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toEqual({ off: false, started: [READER] })
  })

  it('logs a backlog when a full page of fences is due', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await t.run(async (ctx) => {
      const a = (await ctx.db.query('tabAccounts').first())!
      const { _id, _creationTime, ...base } = a
      void _id
      void _creationTime
      for (let i = 0; i < AUTO_SCAN; i++) {
        await ctx.db.insert('tabAccounts', {
          ...base,
          readerAddress: Keypair.random().publicKey(),
          orderFence: { since: 1 + i, reason: 'backfill', autoDue: 1 + i },
        })
      }
    })
    const alerts: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      alerts.push(a.map(String).join(' '))
    })
    const r = await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    expect(r.started).toHaveLength(AUTO_PER_CALL)
    expect(alerts.filter((l) => l.includes('AUTO_BACKLOG'))).toHaveLength(1)
  })

  it('a try that still runs holds its fence: the next starts after it ends, or after the hold', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM)))
    )
    await fencedAt(t, 'handler_error')
    chainAt(BigInt((await account(t)).confirmedBalance), { gift: () => GIFT })
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toMatchObject({ started: [READER] })
    const t0 = (await account(t)).orderFence!.autoAt!
    expect((await account(t)).orderFence).toMatchObject({
      autoTries: 1,
      autoDue: t0 + AUTO_BACKOFF_MS,
      autoRunUntil: t0 + AUTO_HOLD_MS,
    })
    // The try has not run yet: its backoff passes, the hold does not.
    vi.setSystemTime(t0 + AUTO_BACKOFF_MS)
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toMatchObject({ started: [] })
    expect((await account(t)).orderFence).toMatchObject({
      autoTries: 1,
      autoDue: t0 + AUTO_HOLD_MS,
    })
    // A try that never released its hold: the next starts when it ends.
    vi.setSystemTime(t0 + AUTO_HOLD_MS)
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toMatchObject({ started: [READER] })
    expect((await account(t)).orderFence?.autoTries).toBe(2)
  })

  it('a try releases its hold when it ends, and the fence is due after its backoff', async () => {
    const t = convexTest(schema, modules)
    await opened(t, Z)
    await whileThrowing('deposited', () =>
      ingest(t, ...tx(ev.deposited(READER, XLM, GIFT + XLM)))
    )
    await fencedAt(t, 'handler_error')
    chainAt(BigInt((await account(t)).confirmedBalance), { gift: () => GIFT })
    await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    const t0 = (await account(t)).orderFence!.autoAt!
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const fence = (await account(t)).orderFence!
    expect(fence.autoRunUntil).toBeUndefined()
    expect(fence).toMatchObject({ autoTries: 1, autoDue: t0 + AUTO_BACKOFF_MS })
  })

  it('renews and releases a hold only on a fence that has one', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await fencedAt(t, 'backfill', {
      autoTries: 1,
      autoRunUntil: 5,
      autoRunStart: 1,
    })
    // Another try's call leaves the hold.
    await t.mutation(internal.chain.tabReconcile.holdAutoRun, {
      reader: READER,
      autoRunStart: 2,
    })
    expect((await account(t)).orderFence?.autoRunUntil).toBe(5)
    await t.mutation(internal.chain.tabReconcile.holdAutoRun, {
      reader: READER,
      autoRunStart: 1,
      until: 9,
    })
    expect((await account(t)).orderFence?.autoRunUntil).toBe(9)
    await t.mutation(internal.chain.tabReconcile.holdAutoRun, {
      reader: READER,
      autoRunStart: 1,
    })
    expect((await account(t)).orderFence).not.toHaveProperty('autoRunUntil')
    expect((await account(t)).orderFence).not.toHaveProperty('autoRunStart')
    await t.mutation(internal.chain.tabReconcile.holdAutoRun, {
      reader: READER,
      autoRunStart: 1,
      until: 9,
    })
    expect((await account(t)).orderFence).not.toHaveProperty('autoRunUntil')
  })

  it('reads no chain setting when nothing is fenced', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    vi.stubEnv('STELLAR_NETWORK', 'NOT-A-NETWORK')
    expect(
      await t.mutation(internal.chain.tabReconcile.reconcileFenced, {})
    ).toEqual({ off: false, started: [] })
  })
})

describe('a reconciliation that cannot start', () => {
  it('writes a result line when the chain settings fail', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const results = resultLines()
    vi.stubEnv('STELLAR_NETWORK', 'NOT-A-NETWORK')
    await expect(
      t.action(internal.chain.tabReconcile.run, { reader: READER })
    ).rejects.toThrow()
    expect(results()).toEqual([
      expect.objectContaining({ reader: READER, invocation: 1 }),
    ])
  })
})

describe("clearing the cron's fields before a rollback", () => {
  it('counts them in a dry run, removes them with apply, and keeps every fence', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await fencedAt(t, 'backfill', {
      autoTries: 3,
      autoAt: 1,
      autoDue: 2,
      autoRunUntil: 3,
      autoRunStart: 3,
    })
    const dry = await t.mutation(internal.chain.tabReconcile.clearAutoTries, {})
    expect(dry).toMatchObject({
      apply: false,
      fenced: 1,
      withFields: 1,
      isDone: true,
    })
    expect((await account(t)).orderFence?.autoTries).toBe(3)
    await t.mutation(internal.chain.tabReconcile.clearAutoTries, {
      apply: true,
    })
    const fence = (await account(t)).orderFence
    expect(fence).toEqual({ since: expect.any(Number), reason: 'backfill' })
    expect(
      await t.mutation(internal.chain.tabReconcile.clearAutoTries, {})
    ).toMatchObject({ withFields: 0 })
  })
})
