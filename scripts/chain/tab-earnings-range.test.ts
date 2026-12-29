import { convexTest } from 'convex-test'
import { expect, it } from 'vitest'
import { api } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { as, modules, seed, tip, voucherRow, withTabEnv } from './tab-kit'

withTabEnv()

it('marks a partial writer history only beyond the last complete pair', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  const earnings = () =>
    as(t, s.authorId).query(api.tabActivity.getMyTabEarnings, {})
  expect(await t.query(api.tabActivity.getMyTabEarnings, {})).toBeNull()
  expect(await earnings()).toMatchObject({ pairs: 0, pendingNet: '0' })
  await tip(t, s, { cents: 10 })
  const { _id, _creationTime, ...pair } = await voucherRow(t)
  const pending = BigInt(pair.pendingNet)
  expect(pending).toBeGreaterThan(BigInt(0))
  const insert = (from: number, through: number) =>
    t.run(async ({ db }) => {
      for (let i = from; i <= through; i++)
        await db.insert('tabVouchers', { ...pair, keyId: pair.keyId + i })
    })
  await t.run(async ({ db }) => {
    await db.insert('tabVouchers', { ...pair, chainEpoch: 'previous' })
    await db.insert('tabVouchers', {
      ...pair,
      tabContractId: 'different-contract',
    })
    await db.insert('tabVouchers', {
      ...pair,
      writerAddress: 'different-writer',
    })
  })
  for (let n = 1; n <= 998; n += 100) await insert(n, Math.min(998, n + 99))
  for (const n of [999, 1000]) {
    if (n === 1000) await insert(999, 999)
    const row = await earnings()
    expect(row?.incomplete).toBeUndefined()
    expect(row).toMatchObject({
      pairs: n,
      pendingNet: (pending * BigInt(n)).toString(),
    })
  }
  await insert(1000, 1000)
  expect(await earnings()).toMatchObject({ pairs: 1000, incomplete: true })
  expect(
    await as(t, s.readerId).query(api.tabActivity.getMyTabEarnings, {})
  ).toMatchObject({ pairs: 0 })
})
