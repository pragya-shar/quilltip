import { convexTest } from 'convex-test'
import { expect, it } from 'vitest'
import { internal } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { modules, seed, tip, voucherRow, withTabEnv } from './tab-kit'

withTabEnv()

it('counts across pages without returning personal data, changing a voucher or counting a missing receipt as a mismatch', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  const count = () => t.action(internal.chain.tabPairOwners.count, {})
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
