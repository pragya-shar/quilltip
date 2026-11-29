/// <reference types="vite/client" />
/**
 * The gift in the tab ledger in any event order: a granted settlement
 * indexed late, twice or around a gift event is counted once and in order;
 * a granted pair's settled reserve is kept until its event or a
 * reconciliation; a reconciliation reads the granted marks; an own key never
 * tips an unspent gift. Figures beside the server's are the contract's, by
 * its settle rule (a granted key pays from the gift only, any other key from
 * `balance − gift` only).
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import { chunksByTransaction } from '../../convex/chain/indexer'
import {
  DEBIT_PRUNE_BATCH,
  applyPairSettlement,
  potsOf,
} from '../../convex/lib/chain/tabLedger'
import {
  EPOCH,
  LEDGER,
  READER,
  TAB,
  VALID_UNTIL,
  XLM,
  account,
  errorCode,
  ev,
  i128,
  ingestAnyOrder as ingest,
  modules,
  seed,
  tabEvent,
  tip,
  u32,
  withTabEnv,
} from './tab-kit'

withTabEnv()

type T = ReturnType<typeof convexTest>
const FUNDER = Keypair.random().publicKey()
const GIFT = BigInt(5) * XLM
const sessionGranted = (keyId: number, amount: bigint, giftAfter: bigint) =>
  tabEvent(
    'session_granted',
    [FUNDER, READER],
    [
      ['key_id', u32(keyId)],
      ['amount', i128(amount)],
      ['spend_limit', i128(GIFT)],
      ['gift_after', i128(giftAfter)],
    ]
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

async function granted(t: T) {
  const s = await seed(t, { open: false })
  await ingest(
    t,
    ev.deposited(READER, GIFT, GIFT),
    ev.keyRegistered(READER, 0, VALID_UNTIL, GIFT),
    sessionGranted(0, GIFT, GIFT)
  )
  return s
}

async function giftPot(t: T) {
  return t.run(async (ctx) => {
    const a = (await ctx.db.query('tabAccounts').first())!
    return (await potsOf(ctx, a)).gift
  })
}

/** Accepted and unpaid on granted keys: what the contract's gift must pay. */
async function grantedOwed(t: T) {
  return t.run(async (ctx) => {
    const keys = await ctx.db.query('tabSessionKeys').collect()
    let owed = BigInt(0)
    for (const v of await ctx.db.query('tabVouchers').collect()) {
      const k = keys.find((x) => x.keyId === v.keyId)
      if (!k?.granted || v.state !== 'ACTIVE') continue
      owed += BigInt(v.cumulative) - BigInt(v.paidOnChain)
    }
    return owed
  })
}

/** Two granted keys (0 from the first grant, 1 a new key), own key 2, $20 own. */
async function twoGrantedKeys(t: T) {
  const s = await granted(t)
  await ingest(
    t,
    ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT),
    sessionGranted(1, BigInt(0), GIFT)
  )
  await ingest(t, ev.keyRegistered(READER, 2))
  await ingest(t, ev.deposited(READER, BigInt(20) * XLM, BigInt(25) * XLM))
  return s
}

describe('the gift in any event order', () => {
  it('an own key never tips an unspent, unreserved gift', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    await ingest(t, ev.keyRegistered(READER, 1))
    await ingest(t, ev.deposited(READER, BigInt(2) * XLM, BigInt(7) * XLM))
    // Balance 7, gift 5 unspent and nothing reserved: own money is 2.
    expect(await errorCode(tip(t, s, { cents: 300, keyId: 1 }))).toBe(
      'TAB_OVER_BALANCE'
    )
    await tip(t, s, { cents: 200, keyId: 1 })
  })

  it('a granted settlement dispatched twice (its event row rebuilt) lowers the gift once', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    const settled = ev.tabSettled({
      keyId: 0,
      cumulative: XLM,
      paidAfter: XLM,
      gross: XLM,
    })
    await ingest(t, settled)
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('chainEvents').collect()).find(
        (e) => e.eventId === settled.id
      )!
      await ctx.db.delete(row._id)
    })
    await ingest(t, settled)
    expect((await account(t)).gift).toBe((GIFT - XLM).toString())
  })

  it('a granted settlement older than the gift event that includes it is not counted again', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    // Chain order: settle 1 (gift 4), then a new key with no money
    // (gift_after 4). The settlement is indexed last.
    const settled = ev.tabSettled({
      keyId: 0,
      cumulative: XLM,
      paidAfter: XLM,
      gross: XLM,
    })
    await ingest(
      t,
      ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT - XLM),
      sessionGranted(1, BigInt(0), GIFT - XLM)
    )
    await ingest(t, settled)
    expect((await account(t)).gift).toBe((GIFT - XLM).toString())
  })

  it('a granted settlement recorded before its event keeps the gift held through a newer balance, and counts once when it arrives', async () => {
    const t = convexTest(schema, modules)
    const s = await twoGrantedKeys(t)
    const chainGift = { value: GIFT }
    await tip(t, s, { cents: 500, keyId: 0 })
    // The settler pays key 0's pair at L+5 and records it; its event is not
    // indexed yet.
    const v0 = await t.run(
      async (ctx) =>
        (await ctx.db.query('tabVouchers').collect()).find(
          (v) => v.keyId === 0
        )!
    )
    await t.run((ctx) =>
      applyPairSettlement(ctx, {
        voucherId: v0._id,
        paidAfter: GIFT,
        cumulative: GIFT,
        sourceLedger: LEDGER + 5,
        now: Date.now(),
      })
    )
    chainGift.value -= GIFT
    const settled = ev.tabSettled(
      { keyId: 0, cumulative: GIFT, paidAfter: GIFT, gross: GIFT },
      { ledger: LEDGER + 5 }
    )
    // A newer deposit is indexed first: it does not free the granted reserve.
    await ingest(
      t,
      ev.deposited(READER, XLM, BigInt(21) * XLM, { ledger: LEDGER + 6 })
    )
    expect(await giftPot(t)).toBe(BigInt(0))
    expect(await errorCode(tip(t, s, { cents: 500, keyId: 1 }))).toBe(
      'TAB_OVER_GIFT'
    )
    // The late event lowers the gift once and frees nothing more.
    await ingest(t, settled)
    expect((await account(t)).gift).toBe('0')
    expect(await errorCode(tip(t, s, { cents: 1, keyId: 1 }))).toBe(
      'TAB_OVER_GIFT'
    )
    expect(await grantedOwed(t)).toBeLessThanOrEqual(chainGift.value)
  })

  it('a gift event indexed after a newer granted settlement keeps that settlement', async () => {
    const t = convexTest(schema, modules)
    const s = await twoGrantedKeys(t)
    // A daily grant raising key 1, in chain order deposit, raise, gift.
    const deposit = ev.deposited(READER, GIFT, BigInt(30) * XLM)
    const raise = grantKeyRaised(1, GIFT * BigInt(2))
    const gift = giftGranted(GIFT, GIFT * BigInt(2))
    const chainGift = { value: GIFT * BigInt(2) }
    await ingest(t, deposit, raise)
    await tip(t, s, { cents: 500, keyId: 0 })
    await ingest(
      t,
      ev.tabSettled({
        keyId: 0,
        cumulative: GIFT,
        paidAfter: GIFT,
        gross: GIFT,
      })
    )
    chainGift.value -= GIFT
    // The gift event, older than the settlement, is indexed last.
    await ingest(t, gift)
    expect((await account(t)).gift).toBe(chainGift.value.toString())
    await tip(t, s, { cents: 500, keyId: 1 })
    expect(await errorCode(tip(t, s, { cents: 500, keyId: 1 }))).toBe(
      'TAB_OVER_GIFT'
    )
    expect(await grantedOwed(t)).toBeLessThanOrEqual(chainGift.value)
  })

  it('a reconciliation marks a granted key whose SessionGranted was lost', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    // Key 1 registered by a new-key grant; its SessionGranted is lost.
    await ingest(t, ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT))
    await ingest(t, ev.keyRegistered(READER, 2))
    await ingest(t, ev.deposited(READER, BigInt(10) * XLM, BigInt(15) * XLM))
    const ledger = LEDGER + 10
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: ledger })
    })
    const snap = await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    })
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap!.tabAccountId,
      digest: snap!.digest,
      pairs: snap!.pairs,
      chain: {
        ledger,
        balance: (BigInt(15) * XLM).toString(),
        gift: GIFT.toString(),
        granted: [0, 1],
        marksRead: snap!.unmarkedKeyIds,
        paid: [],
      },
      apply: true,
    })
    expect(r.status).toBe('applied')
    const key1 = await t.run(
      async (ctx) =>
        (await ctx.db.query('tabSessionKeys').collect()).find(
          (k) => k.keyId === 1
        )!
    )
    expect(key1.granted).toBe(true)
    // Both granted keys now share the gift: $5 in all.
    await tip(t, s, { cents: 500, keyId: 0 })
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 1 }))).toBe(
      'TAB_OVER_GIFT'
    )
  })

  it('a reconciliation refuses a read older than the gift it would replace', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    // Only a gift event at L+20 is newer than the chain read at L+10; the
    // balance is from L.
    await ingest(
      t,
      tabEvent(
        'gift_granted',
        [FUNDER, READER],
        [
          ['amount', i128(BigInt(0))],
          ['gift_after', i128(GIFT - XLM)],
        ],
        { ledger: LEDGER + 20 }
      )
    )
    const ledger = LEDGER + 30
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: ledger })
    })
    const snap = await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    })
    const account0 = await account(t)
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap!.tabAccountId,
      digest: snap!.digest,
      pairs: snap!.pairs,
      chain: {
        ledger: LEDGER + 10,
        balance: account0.confirmedBalance,
        gift: GIFT.toString(),
        paid: [],
      },
      apply: true,
    })
    expect(r).toMatchObject({ status: 'refused', reason: 'STALE_READ' })
  })

  it('an unhandled grant event of this reader blocks a reconciliation', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    const ledger = LEDGER + 10
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: ledger })
      await ctx.db.insert('chainEvents', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        eventId: 'x-session-granted',
        contractId: TAB,
        ledger: LEDGER + 1,
        ledgerCloseTime: 0,
        txHash: 'cd'.repeat(32),
        type: 'session_granted',
        topics: ['session_granted', FUNDER, READER],
        data: {},
        handled: 'error',
      })
    })
    const snap = await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    })
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap!.tabAccountId,
      digest: snap!.digest,
      pairs: snap!.pairs,
      chain: {
        ledger,
        balance: GIFT.toString(),
        gift: XLM.toString(),
        paid: [],
      },
      apply: true,
    })
    expect(r).toMatchObject({ status: 'refused', reason: 'EVENTS_UNHANDLED' })
  })
})

describe('one transaction in one ingest', () => {
  const tx = (hash: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({ txHash: hash, i }))

  it('a chunk never ends inside a transaction', () => {
    // 249 events, then a grant's 3 (Deposited, KeyRegistered, SessionGranted).
    const events = [...tx('a', 249), ...tx('grant', 3), ...tx('b', 10)]
    const chunks = chunksByTransaction(events, 250)
    expect(chunks.map((c) => c.length)).toEqual([252, 10])
    for (const c of chunks) {
      const hashes = new Set(c.map((e) => e.txHash))
      for (const other of chunks) {
        if (other === c) continue
        for (const e of other) expect(hashes.has(e.txHash)).toBe(false)
      }
    }
  })

  it('keeps every event, in order, and splits at the size when a transaction ends there', () => {
    const events = [...tx('a', 250), ...tx('b', 250), ...tx('c', 1)]
    const chunks = chunksByTransaction(events, 250)
    expect(chunks.map((c) => c.length)).toEqual([250, 250, 1])
    expect(chunks.flat()).toEqual(events)
    expect(chunksByTransaction([], 250)).toEqual([])
  })

  it('an event with no transaction hash is a boundary, never a join', () => {
    const missing = Array.from({ length: 600 }, (_, i) => ({
      txHash: '',
      i,
    }))
    expect(chunksByTransaction(missing, 250).map((c) => c.length)).toEqual([
      250, 250, 100,
    ])
  })
})

describe('withdrawal, gift tip and own tip in every index order', () => {
  it('ends with the contract balance and gift, and no own money that is not there', async () => {
    const perms = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]
    for (const order of perms) {
      const t = convexTest(schema, modules)
      const s = await granted(t)
      await ingest(t, ev.keyRegistered(READER, 2))
      await ingest(t, ev.deposited(READER, BigInt(10) * XLM, BigInt(15) * XLM))
      // A $3 gift tip (key 0) and a $4 own tip (key 2), accepted.
      await tip(t, s, { cents: 300, keyId: 0 })
      await tip(t, s, { cents: 400, keyId: 2 })
      const three = BigInt(3) * XLM
      const four = BigInt(4) * XLM
      // Chain order: the gift tip settles (gift 2, balance 12), the own tip
      // settles (balance 8), the withdrawal starts and pays 6 of own money:
      // balance 2, gift 2, own 0.
      const groups = [
        [
          ev.tabSettled(
            { keyId: 0, cumulative: three, paidAfter: three, gross: three },
            { ledger: LEDGER + 1 }
          ),
        ],
        [
          ev.tabSettled(
            { keyId: 2, cumulative: four, paidAfter: four, gross: four },
            { ledger: LEDGER + 2 }
          ),
        ],
        [
          ev.withdrawStarted(BigInt(8) * XLM, 9_000_000, {
            ledger: LEDGER + 3,
          }),
          ev.withdrawn(BigInt(6) * XLM, { ledger: LEDGER + 4 }),
        ],
      ]
      for (const i of order) await ingest(t, ...groups[i]!)
      const a = await account(t)
      expect([order, a.confirmedBalance, a.gift]).toEqual([
        order,
        (BigInt(2) * XLM).toString(),
        (BigInt(2) * XLM).toString(),
      ])
      expect(
        await errorCode(tip(t, s, { cents: 100, keyId: 2 })),
        `order ${order}`
      ).toBe('TAB_OVER_BALANCE')
    }
  })
})

describe("a key's mark and its settlement in either order", () => {
  for (const markFirst of [true, false]) {
    it(`the settlement counts against the gift (${markFirst ? 'mark first' : 'settlement first'})`, async () => {
      const t = convexTest(schema, modules)
      const s = await granted(t)
      await ingest(t, ev.keyRegistered(READER, 2))
      await ingest(t, ev.deposited(READER, BigInt(10) * XLM, BigInt(15) * XLM))
      // A new key for the gift (key 1): chain order KeyRegistered and
      // SessionGranted, then key 1's $5 settles from the gift.
      const register = ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT)
      const mark = sessionGranted(1, BigInt(0), GIFT)
      const settled = ev.tabSettled({
        keyId: 1,
        cumulative: GIFT,
        paidAfter: GIFT,
        gross: GIFT,
      })
      await ingest(t, register)
      if (markFirst) await ingest(t, mark, settled)
      else await ingest(t, settled, mark)
      const a = await account(t)
      expect(a.gift).toBe('0')
      expect(a.confirmedBalance).toBe((BigInt(10) * XLM).toString())
      // Nothing left of the gift for key 0; own money untouched.
      expect(await errorCode(tip(t, s, { cents: 100, keyId: 0 }))).toBe(
        'TAB_OVER_GIFT'
      )
      await tip(t, s, { cents: 500, keyId: 2 })
    })
  }

  it('a reconciliation that marks a key counts its earlier settlement', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    await ingest(t, ev.keyRegistered(READER, 2))
    await ingest(t, ev.deposited(READER, BigInt(10) * XLM, BigInt(15) * XLM))
    // Key 1's SessionGranted is lost; its settlement at L+5 is indexed.
    await ingest(t, ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT))
    await ingest(
      t,
      ev.tabSettled(
        { keyId: 1, cumulative: GIFT, paidAfter: GIFT, gross: GIFT },
        { ledger: LEDGER + 5 }
      )
    )
    // The chain read is from L+6, after the settlement: gift 0.
    const ledger = LEDGER + 6
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: LEDGER + 10 })
    })
    const snap = await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    })
    expect(snap!.unmarkedKeyIds).toEqual([1, 2])
    const a0 = await account(t)
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap!.tabAccountId,
      digest: snap!.digest,
      pairs: snap!.pairs,
      chain: {
        ledger,
        balance: a0.confirmedBalance,
        gift: '0',
        granted: [1],
        marksRead: snap!.unmarkedKeyIds,
        paid: [],
      },
      apply: true,
    })
    expect(r).toMatchObject({ status: 'applied' })
    // Key 1 is marked; its settlement, already in the contract's gift, is
    // not counted twice.
    const marked = await t.run(
      async (ctx) =>
        (await ctx.db.query('tabSessionKeys').collect()).find(
          (k) => k.keyId === 1
        )!
    )
    expect(marked.granted).toBe(true)
    expect((await account(t)).gift).toBe('0')
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 0 }))).toBe(
      'TAB_OVER_GIFT'
    )
  })
})

describe('a reader with many keys', () => {
  it('reconciles with 200 keys, gift or not, and reads marks only for unmarked keys', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const keys = Array.from({ length: 199 }, (_, i) =>
      ev.keyRegistered(READER, i + 1)
    )
    for (let i = 0; i < keys.length; i += 50) {
      await ingest(t, ...keys.slice(i, i + 50))
    }
    const ledger = LEDGER + 10
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: ledger })
    })
    const snap = await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    })
    expect(snap!.unmarkedKeyIds).toHaveLength(200)
    const a0 = await account(t)
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap!.tabAccountId,
      digest: snap!.digest,
      pairs: snap!.pairs,
      chain: {
        ledger,
        balance: a0.confirmedBalance,
        gift: '0',
        granted: [],
        marksRead: snap!.unmarkedKeyIds,
        paid: [],
      },
      apply: true,
    })
    expect(['nothing_to_do', 'applied']).toContain(r.status)
  })
})

describe('the dollar limits for a granted key', () => {
  it('a granted key is held to the $20 day', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    // A larger gift on the same key: 25, cap 25.
    await ingest(
      t,
      ev.deposited(READER, BigInt(20) * XLM, BigInt(25) * XLM),
      grantKeyRaised(0, BigInt(25) * XLM),
      giftGranted(BigInt(20) * XLM, BigInt(25) * XLM)
    )
    for (let i = 0; i < 4; i++) await tip(t, s, { cents: 500, keyId: 0 })
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 0 }))).toBe(
      'TAB_DAILY_LIMIT'
    )
  })
})

describe('events out of chain order fence the account', () => {
  const backfill = (t: T, ...events: ReturnType<typeof ev.deposited>[]) =>
    t.mutation(internal.chain.indexer.ingestBackfill, { events })

  async function reconcileFromChain(t: T, gift: bigint) {
    const ledger = LEDGER + 10
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: ledger })
    })
    const snap = await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    })
    const a = await account(t)
    return t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap!.tabAccountId,
      digest: snap!.digest,
      pairs: snap!.pairs,
      chain: {
        ledger,
        balance: a.confirmedBalance,
        gift: gift.toString(),
        granted: [],
        marksRead: snap!.unmarkedKeyIds,
        paid: [],
      },
      apply: true,
    })
  }

  it('an operator backfill fences every reader it touches until a reconciliation', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    // A grant, handed over by the backfill path.
    await backfill(
      t,
      ev.deposited(READER, GIFT, GIFT),
      ev.keyRegistered(READER, 0, VALID_UNTIL, GIFT),
      sessionGranted(0, GIFT, GIFT)
    )
    expect((await account(t)).orderFence).toMatchObject({ reason: 'backfill' })
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 0 }))).toBe(
      'TAB_RECONCILE_PENDING'
    )
    expect(await reconcileFromChain(t, GIFT)).toMatchObject({
      status: 'applied',
    })
    expect((await account(t)).orderFence).toBeUndefined()
    await tip(t, s, { cents: 100, keyId: 0 })
  })

  it('a grant event handled before its key is fenced, never left as an orphan that over-accepts', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    // A new key's SessionGranted handled before its KeyRegistered.
    const register = ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT)
    const mark = sessionGranted(1, BigInt(0), GIFT)
    await ingest(t, mark)
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'grant_without_key',
    })
    await ingest(t, register)
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 0 }))).toBe(
      'TAB_RECONCILE_PENDING'
    )
  })

  it("a grant transaction in the contract's order (deposited, key_registered, session_granted) marks its key with no fence", async () => {
    // The order is the one `g7_a_grant_publishes_its_key_before_the_grant_event`
    // pins in the contract's tests.
    const t = convexTest(schema, modules)
    const s = await granted(t)
    await ingest(
      t,
      ev.deposited(READER, GIFT, GIFT * BigInt(2)),
      ev.keyRegistered(READER, 1, VALID_UNTIL, GIFT * BigInt(2)),
      sessionGranted(1, GIFT, GIFT * BigInt(2))
    )
    const a = await account(t)
    expect(a.orderFence).toBeUndefined()
    expect(a.gift).toBe((GIFT * BigInt(2)).toString())
    const orphans = await t.run(async (ctx) =>
      (await ctx.db.query('chainEvents').collect()).filter(
        (e) => e.handled === 'orphan'
      )
    )
    expect(orphans).toHaveLength(0)
    await tip(t, s, { cents: 100, keyId: 1 })
  })

  it('a Tab event handled for the first time after a later event of its reader fences its reader', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    // The first Tab event as if stored before its handler shipped: pending
    // and never handled, dispatched after the reader's later events.
    await t.run(async (ctx) => {
      const e = (await ctx.db.query('chainEvents').first())!
      await ctx.db.patch(e._id, {
        handled: 'pending',
        firstHandledAt: undefined,
      })
    })
    await t.mutation(internal.chain.indexer.redispatch, {})
    expect((await account(t)).orderFence).toMatchObject({
      reason: 'out_of_order',
    })
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 0 }))).toBe(
      'TAB_RECONCILE_PENDING'
    )
  })

  it('a re-dispatch in chain order, with no later event of the reader handled, does not fence', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    // The reader's last event, and then every event, left pending: each is
    // dispatched before any later one.
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('chainEvents').collect()
      const last = rows.reduce((a, b) => (a.eventId > b.eventId ? a : b))
      await ctx.db.patch(last._id, { handled: 'pending' })
    })
    await t.mutation(internal.chain.indexer.redispatch, {})
    expect((await account(t)).orderFence).toBeUndefined()
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('chainEvents').collect()) {
        await ctx.db.patch(row._id, { handled: 'pending' })
      }
    })
    await t.mutation(internal.chain.indexer.redispatch, {})
    expect((await account(t)).orderFence).toBeUndefined()
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 0 }))).toBe(
      'no error'
    )
  })

  it("another reader's later handled event does not fence a re-dispatch", async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    const other = Keypair.random().publicKey()
    await ingest(t, ev.deposited(other, XLM, XLM, { ledger: LEDGER + 50 }))
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('chainEvents').collect()
      const mine = rows
        .filter((r) => r.topics[1] === READER || r.topics[2] === READER)
        .reduce((a, b) => (a.eventId > b.eventId ? a : b))
      await ctx.db.patch(mine._id, { handled: 'pending' })
    })
    await t.mutation(internal.chain.indexer.redispatch, {})
    expect((await account(t)).orderFence).toBeUndefined()
  })
})

describe('gift debit rows are pruned', () => {
  const settle = (keyId: number, gross: bigint, ledger: number) =>
    ev.tabSettled(
      { keyId, cumulative: gross, paidAfter: gross, gross },
      { ledger }
    )
  /** A raise of key 0 in one transaction at `ledger`. */
  const raise = (
    amount: bigint,
    giftAfter: bigint,
    balanceAfter: bigint,
    ledger: number
  ) => [
    ev.deposited(READER, amount, balanceAfter, { ledger }),
    tabEvent(
      'grant_key_raised',
      [READER],
      [
        ['key_id', u32(0)],
        ['spend_limit', i128(GIFT)],
      ],
      { ledger }
    ),
    tabEvent(
      'gift_granted',
      [FUNDER, READER],
      [
        ['amount', i128(amount)],
        ['gift_after', i128(giftAfter)],
      ],
      { ledger }
    ),
  ]
  const rows = (t: T) =>
    t.run(async (ctx) =>
      (await ctx.db.query('tabGiftDebits').collect())
        .map((r) => r.eventId)
        .sort()
    )

  it('a gift event deletes the rows at or before it, granted or own, and keeps the later ones; the gift stays exact', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    await ingest(t, ev.keyRegistered(READER, 1))
    await ingest(t, ev.deposited(READER, BigInt(2) * XLM, BigInt(7) * XLM))
    // Gift 5: two granted settlements of 1 and an own one of 1.
    const before = [
      settle(0, XLM, LEDGER + 1),
      settle(0, XLM, LEDGER + 2),
      settle(1, XLM, LEDGER + 3),
    ]
    await ingest(t, ...before)
    expect(await rows(t)).toHaveLength(3)
    expect((await account(t)).gift).toBe((GIFT - BigInt(2) * XLM).toString())
    // A raise of 2: gift_after 5, balance 4 + 2.
    await ingest(
      t,
      ...raise(BigInt(2) * XLM, GIFT, BigInt(6) * XLM, LEDGER + 4)
    )
    expect(await rows(t)).toEqual([])
    expect((await account(t)).gift).toBe(GIFT.toString())
    const after = settle(0, XLM, LEDGER + 5)
    await ingest(t, after)
    expect(await rows(t)).toEqual([after.id])
    expect((await account(t)).gift).toBe((GIFT - XLM).toString())
  })

  it('a settlement older than the gift event and indexed after it is recorded, changes no gift, and goes with the next gift event', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    const late = settle(0, XLM, LEDGER + 1)
    // The raise's gift_after (4 + 1) already holds the late settlement.
    await ingest(t, ...raise(XLM, GIFT, GIFT, LEDGER + 2))
    await ingest(t, late)
    expect(await rows(t)).toEqual([late.id])
    expect((await account(t)).gift).toBe(GIFT.toString())
    await ingest(t, ...raise(XLM, GIFT + XLM, GIFT + XLM, LEDGER + 3))
    expect(await rows(t)).toEqual([])
    expect((await account(t)).gift).toBe((GIFT + XLM).toString())
  })

  it('a settlement newer than the gift event keeps its row, so a second dispatch counts it once', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    // Chain order: raise at LEDGER + 2, then a settlement at LEDGER + 3,
    // indexed before the raise.
    const newer = settle(0, XLM, LEDGER + 3)
    await ingest(t, newer)
    await ingest(t, ...raise(XLM, GIFT + XLM, GIFT + XLM, LEDGER + 2))
    expect(await rows(t)).toEqual([newer.id])
    expect((await account(t)).gift).toBe(GIFT.toString())
    // The settlement's event row rebuilt and dispatched again.
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('chainEvents').collect()).find(
        (e) => e.eventId === newer.id
      )!
      await ctx.db.delete(row._id)
    })
    await ingest(t, newer)
    expect((await account(t)).gift).toBe(GIFT.toString())
  })

  it('a pruned settlement handled again changes no gift, and the row it writes goes with the next gift event', async () => {
    const t = convexTest(schema, modules)
    const s = await granted(t)
    const first = settle(0, XLM, LEDGER + 1)
    await ingest(t, first)
    await ingest(t, ...raise(XLM, GIFT, GIFT, LEDGER + 2))
    expect(await rows(t)).toEqual([])
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('chainEvents').collect()).find(
        (e) => e.eventId === first.id
      )!
      await ctx.db.patch(row._id, { handled: 'pending' })
    })
    await t.mutation(internal.chain.indexer.redispatch, {})
    // Handled before, so handled again as it was: not out of chain order.
    expect((await account(t)).gift).toBe(GIFT.toString())
    expect((await account(t)).orderFence).toBeUndefined()
    expect(await rows(t)).toEqual([first.id])
    await ingest(t, ...raise(XLM, GIFT + XLM, GIFT + XLM, LEDGER + 3))
    expect(await rows(t)).toEqual([])
    expect(await errorCode(tip(t, s, { cents: 100, keyId: 0 }))).toBe(
      'no error'
    )
  })

  it('a reconciliation deletes the rows at or before its ledger', async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    await ingest(t, settle(0, XLM, LEDGER + 1), settle(0, XLM, LEDGER + 2))
    expect(await rows(t)).toHaveLength(2)
    const ledger = LEDGER + 10
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { lastLedger: ledger })
    })
    const snap = await t.query(internal.chain.tabReconcile.snapshot, {
      reader: READER,
    })
    const a = await account(t)
    const r = await t.mutation(internal.chain.tabReconcile.reconcile, {
      tabAccountId: snap!.tabAccountId,
      digest: snap!.digest,
      pairs: snap!.pairs,
      chain: {
        ledger,
        balance: a.confirmedBalance,
        // A settlement the mirror lost: the contract's gift is 2, not 3.
        gift: (BigInt(2) * XLM).toString(),
        granted: [],
        marksRead: snap!.unmarkedKeyIds,
        paid: [],
      },
      apply: true,
    })
    expect(r.status).toBe('applied')
    expect(await rows(t)).toEqual([])
    const after = settle(0, XLM, LEDGER + 11)
    await ingest(t, after)
    expect(await rows(t)).toEqual([after.id])
    expect((await account(t)).gift).toBe(XLM.toString())
  })

  it(`deletes at most ${DEBIT_PRUNE_BATCH} rows per gift event; the rest go with the next one`, async () => {
    const t = convexTest(schema, modules)
    await granted(t)
    const n = DEBIT_PRUNE_BATCH + 20
    const gross = BigInt(1000)
    const all = Array.from({ length: n }, (_, i) =>
      settle(0, gross, LEDGER + 1 + Math.floor(i / 100))
    )
    for (let i = 0; i < all.length; i += 100) {
      await ingest(t, ...all.slice(i, i + 100))
    }
    expect(await rows(t)).toHaveLength(n)
    const gift = GIFT - gross * BigInt(n)
    expect((await account(t)).gift).toBe(gift.toString())
    await ingest(t, ...raise(XLM, gift + XLM, gift + XLM, LEDGER + 20))
    expect(await rows(t)).toHaveLength(20)
    await ingest(
      t,
      ...raise(XLM, gift + BigInt(2) * XLM, gift + BigInt(2) * XLM, LEDGER + 21)
    )
    expect(await rows(t)).toEqual([])
    expect((await account(t)).gift).toBe((gift + BigInt(2) * XLM).toString())
  })
})
