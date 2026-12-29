/**
 * What a writer can export of the balances that tipped them. An export names
 * the reader's address, so only pairs that are truly stuck are in it, and
 * nothing in either answer shows that other pairs were left out.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import {
  DAY_LEDGERS,
  SETTLE_GRACE_LEDGERS,
} from '../../convex/lib/chain/tabLedger'
import { EXPIRING_LEDGERS } from '../../convex/lib/chain/settler'
import {
  EPOCH,
  LEDGER,
  OTHER_WRITER,
  PASSPHRASE,
  READER,
  T0,
  TAB,
  TOKEN,
  WRITER,
  as,
  errorCode,
  ev,
  ingest,
  modules,
  seed,
  setLedger,
  tip,
  voucherRow,
  withTabEnv,
  type Seeded,
  type T,
} from './tab-kit'

withTabEnv()

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
/** The window's end of a key that is good for days: its tips are new. */
const FAR = LEDGER + DAY_LEDGERS + SETTLE_GRACE_LEDGERS

type Pair = Partial<Omit<Doc<'tabVouchers'>, '_id' | '_creationTime'>>
const parked = (since: number, retryAt: number | null = null) => ({
  since,
  returns: 1,
  retryAt,
  reason: 'NOT_ACCEPTED' as const,
})

/** Adds pairs of the seed's reader with the writer; key `from` and up. */
async function add(t: T, authorId: Id<'users'>, from: number, pairs: Pair[]) {
  await t.run(async (ctx) => {
    const account = (await ctx.db.query('tabAccounts').first())!
    const now = Date.now()
    for (const [i, pair] of pairs.entries())
      await ctx.db.insert('tabVouchers', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabAccountId: account._id,
        tabContractId: TAB,
        tokenContractId: TOKEN,
        readerAddress: READER,
        keyId: from + i,
        writerAddress: WRITER,
        authorId,
        cumulative: '100000',
        receiptsRoot: 'aa'.repeat(32),
        leafHashes: ['bb'.repeat(32)],
        signature: 'cc'.repeat(64),
        acceptance: { acceptor: 'dd'.repeat(32), signature: 'ee'.repeat(64) },
        seq: 1,
        paidOnChain: '0',
        unsettled: true,
        oldestUnsettledAt: now,
        settleBy: FAR,
        state: 'ACTIVE',
        settleQueue: 'ready',
        earnedNet: '0',
        pendingNet: '97500',
        acceptedAt: now,
        updatedAt: now,
        ...pair,
      })
  })
}
const start = async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  // The seed moves the clock by a moment; the cases count from here.
  vi.setSystemTime(T0)
  return { t, s }
}
const first = (numItems = 100) => ({
  paginationOpts: { cursor: null as string | null, numItems },
})
/** Both answers to `userId`: the pages to their end, and the one list. */
async function exported(t: T, userId: Id<'users'>, numItems = 100) {
  const who = as(t, userId)
  const pages = []
  let cursor: string | null = null
  for (;;) {
    const batch: Awaited<ReturnType<typeof read>> = await read(cursor)
    pages.push(batch)
    if (batch.isDone) break
    cursor = batch.continueCursor
  }
  function read(cursor: string | null) {
    return who.query(api.tabs.writerVoucherPage, {
      paginationOpts: { cursor, numItems },
    })
  }
  return {
    pages,
    list: await who.query(api.tabs.getLatestVouchersForWriter, {}),
  }
}
const keysOf = ({ pages, list }: Awaited<ReturnType<typeof exported>>) => ({
  paged: pages.flatMap((p) => p.page.map((v) => v.keyId)),
  listed: list?.vouchers.map((v) => v.keyId),
})

const NORMAL: [string, () => Pair][] = [
  ['accepted now', () => ({})],
  ['in a settlement', () => ({ settleQueue: 'inflight' })],
  [
    'accepted a minute less than 24 hours ago',
    () => ({ oldestUnsettledAt: T0 - DAY + 60_000 }),
  ],
  [
    'short of money since a moment ago',
    () => ({ settleQueue: 'blocked', lastSkipReason: 'SHORTFALL' }),
  ],
  [
    'tipped again after it was parked and paid',
    () => ({ parked: parked(T0 - 3 * DAY), oldestUnsettledAt: T0 - HOUR }),
  ],
  [
    'tipped again after it was parked and paid, and short of money now',
    () => ({
      parked: parked(T0 - 3 * DAY),
      oldestUnsettledAt: T0 - HOUR,
      settleQueue: 'blocked',
      lastSkipReason: 'SHORTFALL',
    }),
  ],
  ['with no time of its oldest tip', () => ({ oldestUnsettledAt: undefined })],
  [
    'with no time of its oldest tip and no window',
    () => ({ oldestUnsettledAt: undefined, settleBy: undefined }),
  ],
  [
    'one ledger before the last two days of its window',
    () => ({
      oldestUnsettledAt: undefined,
      settleBy: LEDGER + EXPIRING_LEDGERS + 1,
    }),
  ],
]
const STUCK: [string, () => Pair][] = [
  [
    'waiting for more than 24 hours',
    () => ({ oldestUnsettledAt: T0 - DAY - 1 }),
  ],
  [
    'short of money for more than 24 hours',
    () => ({
      oldestUnsettledAt: T0 - DAY - 1,
      settleQueue: 'blocked',
      lastSkipReason: 'SHORTFALL',
    }),
  ],
  [
    'in a settlement for more than 24 hours',
    () => ({ oldestUnsettledAt: T0 - DAY - 1, settleQueue: 'inflight' }),
  ],
  [
    'parked an hour after its tip',
    () => ({
      oldestUnsettledAt: T0 - 2 * HOUR,
      settleQueue: 'blocked',
      parked: parked(T0 - HOUR, T0),
    }),
  ],
  [
    'parked, with no time of its oldest tip',
    () => ({ oldestUnsettledAt: undefined, parked: parked(T0 - HOUR) }),
  ],
  [
    'in the last two days of its window',
    () => ({
      oldestUnsettledAt: undefined,
      settleBy: LEDGER + EXPIRING_LEDGERS,
    }),
  ],
  [
    'at the last ledger of its window',
    () => ({ oldestUnsettledAt: undefined, settleBy: LEDGER }),
  ],
]
const OVER: [string, () => Pair][] = [
  [
    'paid whole',
    () => ({ paidOnChain: '100000', unsettled: false, settleQueue: 'done' }),
  ],
  ['unpaid at the end of its window', () => ({ state: 'UNPAID' })],
  ['refused', () => ({ state: 'REJECTED' })],
  ['void after a reset', () => ({ state: 'VOID_RESET' })],
]
const old = (pair: () => Pair): Pair => ({
  oldestUnsettledAt: T0 - 3 * DAY,
  parked: parked(T0 - DAY),
  settleBy: LEDGER,
  ...pair(),
})

describe('a pair that settles in the normal way', () => {
  it.each(NORMAL)(
    '%s: in neither export, which answer as for a writer with no pair at all',
    async (_name, pair) => {
      const { t, s } = await start()
      const none = await exported(t, s.authorId, 1)
      expect(none).toEqual({
        pages: [{ page: [], isDone: true, continueCursor: expect.any(String) }],
        list: { networkPassphrase: PASSPHRASE, vouchers: [] },
      })
      await add(t, s.authorId, 0, [pair(), pair(), pair()])
      expect(await exported(t, s.authorId, 1)).toEqual(none)
    }
  )

  it.each(OVER)('%s: in neither, however old it is', async (_name, pair) => {
    const { t, s } = await start()
    const none = await exported(t, s.authorId, 1)
    await add(t, s.authorId, 0, [old(pair)])
    expect(await exported(t, s.authorId, 1)).toEqual(none)
  })

  it('a tip through the app: in neither until 24 hours have passed, and in neither once it is paid', async () => {
    const { t, s } = await start()
    const none = await exported(t, s.authorId, 1)
    await tip(t, s)
    expect(await exported(t, s.authorId, 1)).toEqual(none)
    const row = await voucherRow(t)
    vi.setSystemTime(row.oldestUnsettledAt! + DAY)
    expect(await exported(t, s.authorId, 1)).toEqual(none)
    vi.setSystemTime(row.oldestUnsettledAt! + DAY + 1)
    expect(keysOf(await exported(t, s.authorId))).toEqual({
      paged: [row.keyId],
      listed: [row.keyId],
    })
    const gross = BigInt(row.cumulative)
    await ingest(
      t,
      ev.tabSettled({
        cumulative: gross,
        paidAfter: gross,
        gross,
        fee: gross / BigInt(40),
      })
    )
    expect(await exported(t, s.authorId, 1)).toEqual(none)
  })
})

describe('a pair that is stuck', () => {
  it.each(STUCK)(
    '%s: in both, with what the contract takes and no more',
    async (_name, pair) => {
      const { t, s } = await start()
      await add(t, s.authorId, 4, [pair()])
      const got = await exported(t, s.authorId)
      const voucher = {
        tabContractId: TAB,
        reader: READER,
        writer: WRITER,
        keyId: 4,
        cumulative: '100000',
        receiptsRoot: 'aa'.repeat(32),
        signature: 'cc'.repeat(64),
        acceptor: 'dd'.repeat(32),
        acceptanceSignature: 'ee'.repeat(64),
      }
      expect(got.list).toStrictEqual({
        networkPassphrase: PASSPHRASE,
        vouchers: [voucher],
      })
      expect(got.pages.flatMap((p) => p.page)).toStrictEqual([
        {
          version: 1,
          networkPassphrase: PASSPHRASE,
          network: 'TESTNET',
          chainEpoch: EPOCH,
          tokenContractId: TOKEN,
          ...voucher,
        },
      ])
    }
  )

  it('no tip is new in the last two days of its window: the window is longer', () => {
    expect(SETTLE_GRACE_LEDGERS - EXPIRING_LEDGERS).toBeGreaterThan(DAY_LEDGERS)
  })

  it('past its window, or with the ledger not known: only its age or its mark counts', async () => {
    const { t, s } = await start()
    await add(t, s.authorId, 0, [
      { oldestUnsettledAt: undefined, settleBy: LEDGER },
      { oldestUnsettledAt: T0 - DAY - 1, settleBy: LEDGER },
      { oldestUnsettledAt: T0 - HOUR, parked: parked(T0) },
    ])
    expect(keysOf(await exported(t, s.authorId)).listed).toEqual([0, 1, 2])
    await setLedger(t, LEDGER + 1)
    const after = { paged: [1, 2], listed: [1, 2] }
    expect(keysOf(await exported(t, s.authorId))).toEqual(after)
    await setLedger(t, LEDGER)
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { status: 'BEHIND_RETENTION' })
    })
    expect(keysOf(await exported(t, s.authorId))).toEqual(after)
  })
})

describe('what shows that pairs were left out', () => {
  /** The answers page by page, without the vouchers' own words. */
  const shape = async (t: T, s: Seeded, numItems: number) =>
    (await exported(t, s.authorId, numItems)).pages.map((p) => ({
      keys: p.page.map((v) => v.keyId),
      isDone: p.isDone,
      fields: Object.keys(p).sort(),
    }))
  const stuck = { oldestUnsettledAt: T0 - 2 * DAY }

  it.each([1, 2, 100])(
    'nothing: 250 normal pairs around three stuck ones change no page, %s at a time',
    async (numItems) => {
      const alone = await start()
      const among = await start()
      for (const keyId of [80, 180, 280])
        await add(alone.t, alone.s.authorId, keyId, [stuck])
      let next = 0
      for (const keyId of [80, 180, 280]) {
        await add(
          among.t,
          among.s.authorId,
          next,
          Array.from({ length: keyId - next }, () => ({}))
        )
        await add(among.t, among.s.authorId, keyId, [stuck])
        next = keyId + 1
      }
      const pages = await shape(among.t, among.s, numItems)
      expect(pages).toEqual(await shape(alone.t, alone.s, numItems))
      expect(pages.flatMap((p) => p.keys)).toEqual([80, 180, 280])
      expect(pages[0]!.fields).toEqual(['continueCursor', 'isDone', 'page'])
    }
  )

  it('a caller’s own limit on the rows or bytes read ends no page early', async () => {
    const { t, s } = await start()
    const none = await exported(t, s.authorId, 1)
    await add(
      t,
      s.authorId,
      0,
      Array.from({ length: 20 }, () => ({}))
    )
    for (const limit of [{ maximumRowsRead: 1 }, { maximumBytesRead: 1 }])
      expect(
        await as(t, s.authorId).query(api.tabs.writerVoucherPage, {
          paginationOpts: { cursor: null, numItems: 1, ...limit },
        })
      ).toEqual(none.pages[0])
  })

  it('more than 500 normal pairs ask for no paging; more than 500 stuck ones do', async () => {
    const { t, s } = await start()
    const none = await exported(t, s.authorId, 1)
    await add(
      t,
      s.authorId,
      0,
      Array.from({ length: 501 }, () => ({}))
    )
    expect(await exported(t, s.authorId, 1)).toEqual(none)
    await add(
      t,
      s.authorId,
      501,
      Array.from({ length: 501 }, () => stuck)
    )
    expect(
      await errorCode(
        as(t, s.authorId).query(api.tabs.getLatestVouchersForWriter, {})
      )
    ).toBe('TAB_PAGE_REQUIRED')
  })
})

describe('who may export', () => {
  it('another writer, the reader and a signed-out caller get nothing of a stuck pair', async () => {
    const { t, s } = await start()
    await add(t, s.authorId, 0, [{ oldestUnsettledAt: T0 - 2 * DAY }])
    for (const userId of [s.otherAuthorId, s.readerId]) {
      const got = await exported(t, userId)
      expect(got.pages).toEqual([
        { page: [], isDone: true, continueCursor: expect.any(String) },
      ])
      expect(got.list!.vouchers).toEqual([])
    }
    expect(await t.query(api.tabs.getLatestVouchersForWriter, {})).toBeNull()
    expect(await errorCode(t.query(api.tabs.writerVoucherPage, first()))).toBe(
      'TAB_WRITER_REQUIRED'
    )
  })

  it('an address that another person verified since gets nothing of the pairs from before', async () => {
    const { t, s } = await start()
    await add(t, s.authorId, 0, [{ oldestUnsettledAt: T0 - 2 * DAY }])
    await t.run(async (ctx) => {
      await ctx.db.patch(s.authorId, { stellarAddress: OTHER_WRITER })
      await ctx.db.patch(s.otherAuthorId, { stellarAddress: WRITER })
    })
    for (const userId of [s.authorId, s.otherAuthorId])
      expect(keysOf(await exported(t, userId))).toEqual({
        paged: [],
        listed: [],
      })
  })
})
