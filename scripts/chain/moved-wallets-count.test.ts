/// <reference types="vite/client" />
/**
 * `earnings:movedWalletsCount`, the operator's count of accounts whose
 * "Arrived" a payout to another account made wrong: ten numbers from one
 * snapshot, or none.
 */
import { convexTest } from 'convex-test'
import { expect, it } from 'vitest'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { MOVED_PAIR_LIMIT, MOVED_ROW_LIMIT } from '../../convex/earnings'
import { netOf } from '../../convex/lib/chain/tabLedger'
import {
  EPOCH,
  LEDGER,
  OTHER_WRITER,
  TAB,
  TOKEN,
  WRITER,
  earnings,
  ev,
  eventId,
  ingest,
  modules,
  seed,
  tip,
  voucherRow,
  withTabEnv,
  type T,
} from './tab-kit'

withTabEnv()

const big = BigInt
const count = (t: T) => t.query(internal.earnings.movedWalletsCount, {})
const ZERO = {
  accounts: 0,
  accountsCollectedAboveSettled: 0,
  pairs: 0,
  wallets: 0,
  walletsOfTwoAccounts: 0,
  payouts: 0,
  payoutsWithAnotherAccount: 0,
  accountsPaidAboveOwnAtWallet: 0,
  payoutsOfNoAccount: 0,
  payoutsWithoutRecord: 0,
}
/** The account holds this wallet from now; null: it holds none. */
const holds = (t: T, userId: Id<'users'>, stellarAddress: string | null) =>
  t.run((ctx) =>
    ctx.db.patch(
      userId,
      stellarAddress
        ? { stellarAddress, stellarAddressVerifiedAt: Date.now() }
        : { stellarAddress: undefined, stellarAddressVerifiedAt: undefined }
    )
  )
const settle = (to: number, gross: number, writer = WRITER) =>
  ev.tabSettled({
    cumulative: big(to),
    paidAfter: big(to),
    gross: big(gross),
    writer,
  })

/** Each of two writers has a tip that arrived at the wallet they hold. */
async function world(bytesRead?: number) {
  const t = convexTest({
    schema,
    modules,
    ...(bytesRead ? { transactionLimits: { bytesRead } } : {}),
  })
  const s = await seed(t)
  await tip(t, s, { cents: 100 })
  await tip(t, s, { cents: 10, articleId: s.otherArticleId })
  // Accepted only: nothing arrived, so no wallet counts yet.
  expect(await count(t)).toEqual({ ...ZERO, accounts: 2, pairs: 2 })
  await ingest(
    t,
    settle(10_000_000, 10_000_000),
    settle(1_000_000, 1_000_000, OTHER_WRITER)
  )
  return { t, s }
}
const PLAIN = { ...ZERO, accounts: 2, pairs: 2, wallets: 2 }

it('counts nothing where each wallet stays with its account', async () => {
  const empty = convexTest(schema, modules)
  expect(await count(empty)).toEqual(ZERO)

  const { t } = await world()
  expect(await count(t)).toEqual(PLAIN)
  await ingest(t, ev.claimed(WRITER, netOf(big(10_000_000))))
  expect(await count(t)).toEqual({ ...PLAIN, payouts: 1 })
})

it('two accounts that changed wallets, each paid what the other earned', async () => {
  const { t, s } = await world()
  await holds(t, s.authorId, null)
  await holds(t, s.otherAuthorId, WRITER)
  await holds(t, s.authorId, OTHER_WRITER)
  // A wallet that moved is no fault before a payout.
  expect(await count(t)).toEqual(PLAIN)

  await ingest(t, ev.claimed(WRITER, netOf(big(10_000_000))))
  const paidOnce = {
    ...PLAIN,
    payouts: 1,
    payoutsWithAnotherAccount: 1,
    accountsCollectedAboveSettled: 1,
    accountsPaidAboveOwnAtWallet: 1,
  }
  expect(await count(t)).toEqual(paidOnce)
  // The one with too much is not above: it collected less than it earned.
  await ingest(t, ev.claimed(OTHER_WRITER, netOf(big(1_000_000))))
  const row = (await earnings(t, s.authorId))!
  expect(row.collectedBaseUnits).toEqual({ [TOKEN]: '975000' })
  // Here it is: at this wallet nothing was ever for it.
  const both = {
    ...paidOnce,
    payouts: 2,
    payoutsWithAnotherAccount: 2,
    accountsPaidAboveOwnAtWallet: 2,
  }
  const before = await t.run((ctx) => ctx.db.query('authorEarnings').collect())
  expect(await count(t)).toEqual(both)
  expect(await count(t)).toEqual(both)
  expect(
    await t.run((ctx) => ctx.db.query('authorEarnings').collect())
  ).toEqual(before)

  // A tip of the new holder arrives there too, from another reader's key.
  const { _id, _creationTime, ...pair } = await voucherRow(t)
  void [_id, _creationTime]
  const add = (over: Partial<typeof pair>) =>
    t.run((ctx) => ctx.db.insert('tabVouchers', { ...pair, ...over }))
  const theirs = { authorId: s.otherAuthorId, keyId: 9 }
  await add({ ...theirs, earnedNet: '0' })
  expect(await count(t)).toEqual({ ...both, pairs: 3 })
  await add({ ...theirs, keyId: 10, chainEpoch: `${EPOCH}-earlier` })
  await add({ ...theirs, keyId: 11, tokenContractId: 'C-OTHER' })
  expect(await count(t)).toEqual({ ...both, pairs: 5, wallets: 4 })
  // Its own tips there, in two parts, reach what it was paid: hidden again.
  await add({ ...theirs, keyId: 12, earnedNet: '9749999' })
  const twice = { ...both, pairs: 6, wallets: 4, walletsOfTwoAccounts: 1 }
  expect(await count(t)).toEqual(twice)
  await add({ ...theirs, keyId: 13, earnedNet: '1' })
  expect(await count(t)).toEqual({
    ...twice,
    pairs: 7,
    accountsPaidAboveOwnAtWallet: 1,
  })
})

it('a wallet that was emptied before it moved is no fault, whatever the upper limit says', async () => {
  const { t, s } = await world()
  const half = netOf(big(5_000_000))
  await ingest(t, ev.claimed(WRITER, half))
  await ingest(t, ev.claimed(WRITER, half))
  await holds(t, s.authorId, null)
  await holds(t, s.otherAuthorId, WRITER)
  // The next holder's own tip arrives there and is paid to them.
  const { _id, _creationTime, ...pair } = await voucherRow(t)
  void [_id, _creationTime]
  await t.run((ctx) =>
    ctx.db.insert('tabVouchers', {
      ...pair,
      authorId: s.otherAuthorId,
      keyId: 9,
      earnedNet: '975000',
    })
  )
  await ingest(t, ev.claimed(WRITER, netOf(big(1_000_000))))
  const clean = {
    ...PLAIN,
    pairs: 3,
    walletsOfTwoAccounts: 1,
    payouts: 3,
    payoutsWithAnotherAccount: 3,
  }
  expect(await count(t)).toEqual(clean)
  // Paid to an account from a wallet where no tip arrived, as fees are.
  await t.run((ctx) =>
    ctx.db.insert('tabClaims', { ...claim(s.authorId, 0), recipient: TAB })
  )
  expect(await count(t)).toEqual({ ...clean, payouts: 4 })
  // Two payouts, each below their own tips there, and together above them.
  await ingest(t, ev.claimed(WRITER, big(1)))
  expect(await count(t)).toMatchObject({
    payouts: 5,
    accountsPaidAboveOwnAtWallet: 1,
  })
})

it('a payout while nobody held the wallet, and none of a wallet without tips', async () => {
  const { t, s } = await world()
  await holds(t, s.authorId, null)
  await ingest(
    t,
    ev.claimed(WRITER, netOf(big(10_000_000))),
    // The treasury's own: no tip arrived for it.
    ev.claimed(TAB, big(250_000))
  )
  expect(await count(t)).toEqual({ ...PLAIN, payoutsOfNoAccount: 1 })
  // Of another contract: not one of these. Not applied yet: without a record.
  await t.run(async (ctx) => {
    const events = await ctx.db.query('chainEvents').collect()
    const own = events.find(
      (e) => e.type === 'claimed' && e.topics[1] === WRITER
    )!
    await ctx.db.patch(own._id, { contractId: 'C-OTHER' })
  })
  expect(await count(t)).toEqual(PLAIN)
  await t.run(async (ctx) => {
    const events = await ctx.db.query('chainEvents').collect()
    const own = events.find(
      (e) => e.type === 'claimed' && e.topics[1] === WRITER
    )!
    await ctx.db.patch(own._id, { contractId: TAB, handled: 'pending' })
  })
  expect(await count(t)).toEqual({ ...PLAIN, payoutsWithoutRecord: 1 })
})

it('a payout that was applied before payouts had records', async () => {
  const { t, s } = await world()
  await ingest(
    t,
    ev.claimed(WRITER, netOf(big(10_000_000))),
    ev.claimed(OTHER_WRITER, netOf(big(1_000_000)))
  )
  const paid = { ...PLAIN, payouts: 2 }
  expect(await count(t)).toEqual(paid)
  // The record of one goes. Its event says `done`, and "Arrived" is as before.
  const record = await t.run(async (ctx) => {
    const rows = await ctx.db.query('tabClaims').collect()
    const own = rows.find((row) => row.userId === s.authorId)!
    await ctx.db.delete(own._id)
    return own
  })
  const without = { ...PLAIN, payouts: 1, payoutsWithoutRecord: 1 }
  expect(await count(t)).toEqual(without)
  // A record with the same event id in another epoch is another payout.
  const { _id, _creationTime, ...row } = record
  void [_id, _creationTime]
  await t.run(async (ctx) => {
    await ctx.db.insert('tabClaims', { ...row, chainEpoch: 'earlier' })
  })
  expect(await count(t)).toEqual({ ...without, payouts: 2 })
  // Recorded again: nothing is missing, also where the event was handled once
  // more after the wallet had left the account.
  await t.run(async (ctx) => {
    await ctx.db.insert('tabClaims', row)
    const events = await ctx.db.query('chainEvents').collect()
    const own = events.find((e) => e.eventId === row.eventId)!
    await ctx.db.patch(own._id, { handled: 'orphan' })
  })
  expect(await count(t)).toEqual({ ...paid, payouts: 3 })
})

it('an account above in one token only counts once', async () => {
  const { t, s } = await world()
  const set = (collectedBaseUnits: Record<string, string>) =>
    t.run(async (ctx) => {
      const row = await ctx.db
        .query('authorEarnings')
        .withIndex('by_user', (q) => q.eq('userId', s.authorId))
        .unique()
      await ctx.db.patch(row!._id, { collectedBaseUnits })
    })
  const above = async () => (await count(t)).accountsCollectedAboveSettled
  await set({ [TOKEN]: '9750000' })
  expect(await above()).toBe(0)
  await set({ [TOKEN]: '9750001' })
  expect(await above()).toBe(1)
  await set({ [TOKEN]: '1', 'C-OTHER': '1', 'C-THIRD': '1' })
  expect(await above()).toBe(1)
})

it.each([
  ['authorEarnings', MOVED_ROW_LIMIT, 2],
  ['tabVouchers', MOVED_PAIR_LIMIT, 2],
  ['tabClaims', MOVED_ROW_LIMIT, 0],
  ['chainEvents', MOVED_ROW_LIMIT, 0],
] as const)(
  'answers at the limit of %s, and gives no count one past it',
  async (table, limit, there) => {
    const { t, s } = await world()
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...earned } = (await ctx.db
        .query('authorEarnings')
        .first())!
      const {
        _id: v,
        _creationTime: c,
        ...pair
      } = (await ctx.db.query('tabVouchers').first())!
      void [_id, _creationTime, v, c]
      for (let i = there; i < limit; i++)
        if (table === 'authorEarnings') await ctx.db.insert(table, earned)
        else if (table === 'tabVouchers')
          await ctx.db.insert(table, { ...pair, keyId: 100 + i })
        else if (table === 'tabClaims')
          await ctx.db.insert(table, claim(s.authorId, i))
        else await ctx.db.insert(table, event(i))
    })
    const at = await count(t)
    if (table !== 'chainEvents')
      expect(
        {
          authorEarnings: at.accounts,
          tabVouchers: at.pairs,
          tabClaims: at.payouts,
        }[table]
      ).toBe(limit)
    await t.run(async (ctx) => {
      if (table === 'tabClaims')
        return void (await ctx.db.insert(table, claim(s.authorId, limit)))
      if (table === 'chainEvents')
        return void (await ctx.db.insert(table, event(limit)))
      const { _id, _creationTime, ...row } = (await ctx.db
        .query(table)
        .first())!
      void [_id, _creationTime]
      await ctx.db.insert(table, row as never)
    })
    await expect(count(t)).rejects.toThrow('Incomplete wallet count. No count.')
  }
)

it('stops inside a long table, once it has read too much', async () => {
  // Reading it to its end would pass the backend's own limit, here 10 MiB.
  const { t } = await world(10 * 1024 * 1024)
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...pair } = (await ctx.db
      .query('tabVouchers')
      .first())!
    void [_id, _creationTime]
    for (let i = 0; i < 48; i++)
      await ctx.db.insert('tabVouchers', {
        ...pair,
        keyId: 100 + i,
        signature: 'a'.repeat(300_000),
      })
  })
  await expect(count(t)).rejects.toThrow('Incomplete wallet count. No count.')
})

const LONG = 'a'.repeat(750_000)
type Table = 'authorEarnings' | 'tabVouchers' | 'tabClaims' | 'chainEvents'
/** More rows of a table that the count reads, 750 KB each. */
const addLong = (
  t: T,
  userId: Id<'users'>,
  table: Table,
  rows: number,
  from = 0
) =>
  t.run(async (ctx) => {
    for (let i = from; i < from + rows; i++) {
      if (table === 'tabClaims')
        await ctx.db.insert(table, { ...claim(userId, i), txHash: LONG })
      else if (table === 'chainEvents')
        await ctx.db.insert(table, { ...event(i), txHash: LONG })
      else {
        const { _id, _creationTime, ...row } = (await ctx.db
          .query(table)
          .first())!
        void [_id, _creationTime]
        await ctx.db.insert(
          table,
          (table === 'authorEarnings'
            ? { ...row, monthlyEarnings: LONG }
            : { ...row, keyId: 100 + i, signature: LONG }) as never
        )
      }
    }
  })
const TABLES = [
  'authorEarnings',
  'tabVouchers',
  'tabClaims',
  'chainEvents',
] as const

it.each(TABLES)(
  'gives no count once a few long rows of %s are too much, and answers one row before',
  async (table) => {
    const { t, s } = await world()
    // 6.75 MB, then 7.5 MB: 7 MiB is between them. Fewer than 32 rows in all.
    await addLong(t, s.authorId, table, 9)
    const under = await count(t)
    const own = table === 'chainEvents' ? 9 : 0
    expect(under.accounts + under.pairs + under.payouts + own).toBe(13)
    await addLong(t, s.authorId, table, 1, 9)
    await expect(count(t)).rejects.toThrow('Incomplete wallet count. No count.')
  }
)

it.each(
  TABLES.slice(0, -1).map((table, i) => [table, TABLES[i + 1]!] as const)
)('too much in %s stops the count before it reads %s', async (table, next) => {
  // Reading on would pass the backend's own limit, set here at 8 MiB.
  const { t, s } = await world(8 * 1024 * 1024)
  await addLong(t, s.authorId, table, 10)
  await addLong(t, s.authorId, next, 2, 20)
  await expect(count(t)).rejects.toThrow('Incomplete wallet count. No count.')
})

const claim = (userId: Id<'users'>, i: number) => ({
  network: 'TESTNET' as const,
  chainEpoch: EPOCH,
  eventId: eventId(LEDGER + 100 + i),
  txHash: 'ef'.repeat(32),
  ledger: LEDGER + 100 + i,
  recipient: WRITER,
  userId,
  token: TOKEN,
  amount: '1',
  source: 'applied' as const,
  createdAt: Date.now(),
})
const event = (i: number) => ({
  network: 'TESTNET' as const,
  chainEpoch: EPOCH,
  eventId: eventId(LEDGER + 100 + i),
  contractId: TAB,
  ledger: LEDGER + 100 + i,
  ledgerCloseTime: 0,
  txHash: 'ef'.repeat(32),
  type: 'claimed',
  topics: ['claimed', WRITER],
  data: { amount: '1' },
  handled: 'done' as const,
})
