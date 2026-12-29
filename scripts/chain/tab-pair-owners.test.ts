import { convexTest } from 'convex-test'
import { expect, it } from 'vitest'
import { internal } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import {
  modules,
  PASSPHRASE,
  seed,
  tip,
  voucherRow,
  withTabEnv,
} from './tab-kit'

withTabEnv()

it('counts a single snapshot without returning personal data, changing a voucher or counting a missing receipt as a mismatch', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  const count = () => t.query(internal.chain.tabPairOwners.count, {})
  const zero = {
    pairs: 0,
    receipts: 0,
    mixedPairs: 0,
    receiptsInMixedPairs: 0,
    mismatchedReceipts: 0,
    walletsVerifiedByMultipleAccounts: 0,
    unsettledReceiptsInMixedPairs: 0,
    inconsistentSequences: 0,
  }
  expect(await count()).toEqual(zero)
  await tip(t, s)
  await tip(t, s)
  const first = await voucherRow(t)
  expect(await count()).toEqual({ ...zero, pairs: 1, receipts: 2 })
  const { _id, _creationTime, ...basis } = first
  await t.run(async ({ db }) => {
    const rows = await db.query('tabReceipts').collect()
    await db.patch(s.otherAuthorId, { stellarAddress: basis.writerAddress })
    for (let keyId = 1; keyId <= 12; keyId++) {
      await db.insert('tabVouchers', {
        ...basis,
        keyId,
        paidOnChain: keyId === 6 ? basis.cumulative : '0',
      })
      for (const { _id, _creationTime, ...entry } of rows) {
        if (keyId === 7 && entry.seq === 1) continue
        const moved = (keyId === 6 || keyId === 12) && entry.seq === 2
        await db.insert('tabReceipts', {
          ...entry,
          keyId,
          status: keyId === 6 ? 'SETTLED' : 'ACCEPTED',
          authorId: moved ? s.otherAuthorId : s.authorId,
        })
      }
    }
  })
  const expected = {
    pairs: 13,
    receipts: 25,
    mixedPairs: 2,
    receiptsInMixedPairs: 4,
    mismatchedReceipts: 2,
    walletsVerifiedByMultipleAccounts: 1,
    unsettledReceiptsInMixedPairs: 2,
    inconsistentSequences: 1,
  }
  expect(await count()).toEqual(expected)
  expect(await count()).toEqual(expected)
  expect(await voucherRow(t)).toEqual(first)
  await t.run(({ db }) =>
    db.patch(s.otherAuthorId, { stellarAddressVerifiedAt: undefined })
  )
  expect(await count()).toEqual({
    ...expected,
    walletsVerifiedByMultipleAccounts: 0,
  })
})

it.each(['duplicate', 'orphan', 'other epoch', 'other network'] as const)(
  'refuses %s instead of silently counting the wrong receipts',
  async (fault) => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s)
    await t.run(async ({ db }) => {
      const voucher = (await db.query('tabVouchers').unique())!
      const receipt = (await db.query('tabReceipts').unique())!
      if (fault === 'duplicate') {
        const { _id, _creationTime, ...fields } = voucher
        await db.insert('tabVouchers', fields)
      } else if (fault === 'orphan') await db.delete(voucher._id)
      else if (fault === 'other epoch')
        await db.patch(receipt._id, {
          chainEpoch: receipt.chainEpoch + '-other',
        })
      else await db.patch(receipt._id, { network: 'MAINNET' })
    })
    await expect(
      t.query(internal.chain.tabPairOwners.count, {})
    ).rejects.toThrow('Incomplete voucher audit')
  }
)

it('counts duplicate sequences and counts a shared wallet only once even when many users link it', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  await tip(t, s)
  await tip(t, s)
  const first = await voucherRow(t)
  const count = () => t.query(internal.chain.tabPairOwners.count, {})
  const links = await t.run(async ({ db }) => {
    const entries = await db.query('tabReceipts').collect()
    await db.patch(entries[1]!._id, { seq: entries[0]!.seq })
    const links = []
    for (let i = 0; i < 19; i++) {
      links.push(
        await db.insert('users', {
          username: 'extra' + i,
          createdAt: i,
          updatedAt: i,
          stellarAddress: first.writerAddress,
          stellarAddressVerifiedAt: i,
          stellarAddressVerifiedNetwork: 'another network',
        })
      )
    }
    return links
  })
  expect(await count()).toMatchObject({
    pairs: 1,
    receipts: 2,
    inconsistentSequences: 1,
    walletsVerifiedByMultipleAccounts: 0,
  })
  await t.run(async ({ db }) => {
    for (const link of links)
      await db.patch(link, { stellarAddressVerifiedNetwork: PASSPHRASE })
  })
  expect((await count()).walletsVerifiedByMultipleAccounts).toBe(1)
  await t.run(async ({ db }) => {
    for (const link of links)
      await db.patch(link, { stellarAddress: undefined })
  })
  expect((await count()).walletsVerifiedByMultipleAccounts).toBe(0)
})

it('refuses the extra wallet beyond the audit bound', async () => {
  const t = convexTest(schema, modules)
  await t.run(async ({ db }) => {
    for (let i = 0; i < 501; i++)
      await db.insert('users', {
        username: 'linked' + i,
        createdAt: i,
        updatedAt: i,
        stellarAddress: 'test' + i,
      })
  })
  await expect(t.query(internal.chain.tabPairOwners.count, {})).rejects.toThrow(
    'Incomplete voucher audit'
  )
})

it('marks a voucher with no first receipt as inconsistent even if its sequence is zero', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  await tip(t, s)
  await t.run(async ({ db }) => {
    const voucher = (await db.query('tabVouchers').unique())!
    await db.patch(voucher._id, { seq: 0 })
    await db.delete((await db.query('tabReceipts').unique())!._id)
  })
  expect(await t.query(internal.chain.tabPairOwners.count, {})).toMatchObject({
    pairs: 1,
    receipts: 0,
    inconsistentSequences: 1,
  })
})
