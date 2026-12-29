/**
 * The pairs of a reader's tab answer: every pair of a live key is listed
 * however many older pairs the tab holds, with the newest keys' pairs for
 * their history, and the read stays bounded.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { MAX_PARK_RETURNS } from '../../convex/lib/chain/settler'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  EPOCH,
  LEDGER,
  READER,
  TAB,
  TOKEN,
  WRITER,
  errorCode,
  as,
  ev,
  eventId,
  ingest,
  modules,
  seed,
  withTabEnv,
  type T,
} from './tab-kit'

withTabEnv()

const writerOf = (i: number) => `W${String(i).padStart(4, '0')}`

/** Registers keys `from` to `to`; `ended` keys end before the indexer's ledger. */
async function register(
  t: T,
  from: number,
  to: number,
  ended: (keyId: number) => boolean
) {
  for (let keyId = from; keyId <= to; keyId++)
    await ingest(
      t,
      ended(keyId)
        ? ev.keyRegistered(READER, keyId, LEDGER - 10, undefined, {
            ledger: LEDGER - 1_000 + keyId,
          })
        : ev.keyRegistered(READER, keyId, undefined, undefined, {
            ledger: LEDGER + keyId,
          })
    )
}

/** Inserts `count` pairs on `keyId`, one per writer. */
async function pairs(
  t: T,
  authorId: Id<'users'>,
  keyId: number,
  count: number
) {
  await t.run(async (ctx) => {
    const account = (await ctx.db.query('tabAccounts').first())!
    const now = Date.now()
    for (let i = 0; i < count; i++)
      await ctx.db.insert('tabVouchers', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabAccountId: account._id,
        tabContractId: TAB,
        tokenContractId: TOKEN,
        readerAddress: READER,
        keyId,
        writerAddress: writerOf(i),
        authorId,
        cumulative: '100000',
        receiptsRoot: '',
        leafHashes: [],
        signature: '',
        acceptance: { acceptor: '', signature: '' },
        seq: 1,
        paidOnChain: '0',
        unsettled: true,
        state: 'ACTIVE',
        settleQueue: 'ready',
        earnedNet: '0',
        pendingNet: '0',
        acceptedAt: now,
        updatedAt: now,
      })
  })
}

const listed = async (t: T, readerId: Id<'users'>) =>
  (await as(t, readerId).query(api.tabs.getMyTab, {}))!.pairs.map(
    (p) => `${p.keyId}:${p.writer}`
  )

const ids = (keyId: number, count: number) =>
  Array.from({ length: count }, (_, i) => `${keyId}:${writerOf(i)}`)

describe('the pairs of a tab', () => {
  it('lists every pair of a live key, beyond 500 pairs, with the newest keys’ pairs', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // Key 0 (the seed's) and key 5 are live; keys 1 to 4 ended.
    await register(t, 1, 5, (keyId) => keyId <= 4)
    await pairs(t, s.authorId, 0, 20)
    for (let keyId = 1; keyId <= 4; keyId++)
      await pairs(t, s.authorId, keyId, 130)
    await pairs(t, s.authorId, 5, 20)
    const total = await t.run(
      async (ctx) => (await ctx.db.query('tabVouchers').collect()).length
    )
    expect(total).toBe(560)
    const got = await listed(t, s.readerId)
    // Both live keys' pairs: the oldest key's and the newest key's.
    for (const id of [...ids(0, 20), ...ids(5, 20)]) expect(got).toContain(id)
    // The newest 200 pairs for history: key 5's, key 4's and key 3's last 50.
    expect(got).toEqual([
      ...ids(0, 20),
      ...ids(3, 130).slice(80),
      ...ids(4, 130),
      ...ids(5, 20),
    ])
  })

  it('reads at most 400 pairs of live keys, newest key first', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // Keys 0 and 1 are live; key 2 is turned off and holds the newest 200
    // pairs.
    await register(t, 1, 2, () => false)
    await t.run(async (ctx) => {
      const key = (await ctx.db.query('tabSessionKeys').collect()).find(
        (k) => k.keyId === 2
      )!
      await ctx.db.patch(key._id, { revoked: true })
    })
    await pairs(t, s.authorId, 0, 10)
    await pairs(t, s.authorId, 1, 400)
    await pairs(t, s.authorId, 2, 200)
    const got = await listed(t, s.readerId)
    expect(got).toEqual([...ids(1, 400), ...ids(2, 200)])
  })
})

describe('account changes beyond the first thousand pairs', () => {
  it('a deposit rescues both parked and exhausted pairs and every earlier shortfall', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await pairs(t, s.authorId, 0, 1062)
    await t.run(async ({ db }) => {
      const all = await db.query('tabVouchers').withIndex('by_pair').collect()
      for (const row of [all[0]!, ...all.slice(1000)]) {
        await db.patch(row._id, {
          settleQueue: 'blocked',
          ...(row === all[0] || row === all.at(-1)
            ? {
                parked: {
                  since: Date.now(),
                  returns: row === all[0] ? 0 : MAX_PARK_RETURNS,
                  retryAt: row === all[0] ? Date.now() + 60000 : null,
                  reason: 'UNKNOWN' as const,
                },
              }
            : {}),
        })
      }
    })
    await ingest(t, ev.deposited(READER, BigInt(1), BigInt(100000001)))
    // An unrelated update to a later page does not create a new shortfall.
    await t.run(async ({ db }) => {
      const rows = await db.query('tabVouchers').collect()
      const v = rows.find((r) => r.settleQueue === 'blocked' && !r.parked)!
      await db.patch(v._id, {
        settleBy: LEDGER + 100,
        updatedAt: Date.now() + 1,
      })
    })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const blocked = await t.run(async ({ db }) =>
      (await db.query('tabVouchers').collect())
        .filter((v) => v.settleQueue === 'blocked')
        .map((v) => v.writerAddress)
    )
    expect(blocked).toEqual([])
  })

  it('does not release a later shortfall when an older deposit arrives late', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await pairs(t, s.authorId, 0, 1)
    const pair = await t.run(
      async ({ db }) => (await db.query('tabVouchers').first())!
    )
    await t.run((ctx) =>
      ctx.db.patch(pair._id, {
        settleQueue: 'blocked',
        lastSkipEventId: eventId(LEDGER + 2),
        lastSkipReason: 'SHORTFALL',
      })
    )
    const queue = async () =>
      (await t.run((ctx) => ctx.db.get(pair._id)))?.settleQueue
    await ingest(
      t,
      ev.deposited(READER, BigInt(1), BigInt(100000001), { ledger: LEDGER + 1 })
    )
    expect(await queue()).toBe('blocked')
    await ingest(
      t,
      ev.deposited(READER, BigInt(1), BigInt(100000002), { ledger: LEDGER + 3 })
    )
    expect(await queue()).toBe('ready')
  })

  it('shortens every deadline and closes only eligible unpaid pairs across key boundaries', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await register(t, 1, 1, () => false)
    await pairs(t, s.authorId, 0, 1001)
    await pairs(t, s.authorId, 1, 2)
    await t.run(async ({ db }) => {
      const account = (await db.query('tabAccounts').first())!
      await db.patch(account._id, { outstanding: '300000' })
      const all = await db.query('tabVouchers').withIndex('by_pair').collect()
      for (const row of all.slice(0, 1000))
        await db.patch(row._id, {
          paidOnChain: row.cumulative,
          settleQueue: 'done',
          unsettled: false,
        })
    })
    await ingest(t, ev.keyRevoked(READER, 0, LEDGER, { ledger: LEDGER + 2 }))
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const read = () =>
      t.run(async ({ db }) =>
        (await db.query('tabVouchers').withIndex('by_pair').collect()).slice(-3)
      )
    const last = (await read())[0]!
    expect(last.settleBy).toBe(LEDGER + 7 * 17280)
    await ingest(t, ev.withdrawn(BigInt(1), { ledger: last.settleBy! + 1 }))
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect((await read()).map((row) => row.state)).toEqual([
      'UNPAID',
      'ACTIVE',
      'ACTIVE',
    ])
    expect(
      await t.run(
        async ({ db }) => (await db.query('tabAccounts').first())!.outstanding
      )
    ).toBe('200000')
  })
})

describe('paged account history', () => {
  it('enumerates all keys, reader pairs, writer earnings and outstanding vouchers without mixing accounts', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await pairs(t, s.authorId, 0, 1)
    const count = 1003
    await t.run(async ({ db }) => {
      const key = (await db.query('tabSessionKeys').first())!
      const pair = (await db.query('tabVouchers').first())!
      const { _id: keyRow, _creationTime: keyTime, ...k } = key
      const { _id: pairRow, _creationTime: pairTime, ...p } = pair
      expect(keyRow && keyTime && pairRow && pairTime).toBeTruthy()
      // Unpaid for two days, so the writer may export them.
      const waiting = {
        oldestUnsettledAt: Date.now() - 2 * 24 * 60 * 60 * 1000,
      }
      await db.patch(pairRow, {
        writerAddress: WRITER,
        pendingNet: '97500',
        ...waiting,
      })
      for (let keyId = 1; keyId < count; keyId++) {
        await db.insert('tabSessionKeys', { ...k, keyId })
        await db.insert('tabVouchers', {
          ...p,
          writerAddress: WRITER,
          keyId,
          pendingNet: '97500',
          ...waiting,
        })
      }
      // Same address on another epoch and a different author's earlier row.
      await db.insert('tabVouchers', {
        ...p,
        writerAddress: WRITER,
        chainEpoch: 'old',
        tabAccountId: p.tabAccountId,
        keyId: count + 1,
      })
      await db.insert('tabVouchers', {
        ...p,
        writerAddress: WRITER,
        authorId: s.otherAuthorId,
        keyId: count + 2,
      })
    })
    const reader = as(t, s.readerId)
    const writer = as(t, s.authorId)
    const listed = (await reader.query(api.tabs.getMyTab, {}))!
    expect(listed.keys.at(-1)?.keyId).toBe(count - 1)
    const opts = { paginationOpts: { cursor: null, numItems: 100 } }
    expect(await errorCode(writer.query(api.tabs.readerPairPage, opts))).toBe(
      'TAB_NO_ACCOUNT'
    )
    expect(await errorCode(writer.query(api.tabs.readerKeyPage, opts))).toBe(
      'TAB_NO_ACCOUNT'
    )
    expect(await errorCode(writer.query(api.tabs.getWriterPending, {}))).toBe(
      'TAB_PAGE_REQUIRED'
    )
    expect(
      await errorCode(writer.query(api.tabs.getLatestVouchersForWriter, {}))
    ).toBe('TAB_PAGE_REQUIRED')
    expect(
      (
        await t.query(internal.tabs.writerPairPage, {
          ...opts,
          authorId: s.readerId,
        })
      ).page
    ).toEqual([])
    const expected = Array.from({ length: count }, (_, i) => i)
    const readAll = async <T>(
      read: (opts: {
        paginationOpts: { cursor: string | null; numItems: number }
      }) => Promise<{ page: T[]; isDone: boolean; continueCursor: string }>
    ) => {
      const results: T[] = []
      let cursor: string | null = null
      for (let i = 0; i < 15; i++) {
        const batch = await read({ paginationOpts: { cursor, numItems: 999 } })
        expect(batch.page.length).toBeLessThanOrEqual(100)
        results.push(...batch.page)
        if (batch.isDone) return results
        cursor = batch.continueCursor
      }
      throw Error('Page cursor did not advance')
    }
    const keys = await readAll((opts) =>
      reader.query(api.tabs.readerKeyPage, opts)
    )
    const readerPairs = await readAll((opts) =>
      reader.query(api.tabs.readerPairPage, opts)
    )
    const writerPairs = await readAll((opts) =>
      t.query(internal.tabs.writerPairPage, { ...opts, authorId: s.authorId })
    )
    const vouchers = await readAll((opts) =>
      writer.query(api.tabs.writerVoucherPage, opts)
    )
    expect(keys.map((k) => k.keyId).reverse()).toEqual(expected)
    expect(readerPairs.map((p) => p.keyId).reverse()).toEqual([
      ...expected,
      count + 1,
      count + 2,
    ])
    expect(writerPairs.map((p) => p.keyId)).toEqual(expected)
    expect(vouchers.map((p) => p.keyId)).toEqual(expected)
    expect(
      writerPairs.reduce((sum, row) => sum + BigInt(row.pendingNet), BigInt(0))
    ).toBe(BigInt(count) * BigInt(97500))
  })
})
