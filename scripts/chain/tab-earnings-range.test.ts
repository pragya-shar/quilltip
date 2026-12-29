import { convexTest } from 'convex-test'
import { expect, it } from 'vitest'
import { api } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import {
  as,
  modules,
  seed,
  tip,
  voucherRow,
  withTabEnv,
  declareKey,
  ev,
  ingest,
  READER,
  WRITER,
  OTHER_WRITER,
} from './tab-kit'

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

it('separates two authors on one verified wallet before and after settlement', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  await t.run(async ({ db }) => {
    await db.patch(s.otherAuthorId, { stellarAddress: WRITER })
    const linked = (await db.query('chainArticles').collect()).find(
      (row) => row.articleId === s.otherArticleId
    )
    await db.patch(linked!._id, { authorAddress: WRITER })
  })
  const first = () =>
    as(t, s.authorId).query(api.tabActivity.getMyTabEarnings, {})
  const second = () =>
    as(t, s.otherAuthorId).query(api.tabActivity.getMyTabEarnings, {})
  await tip(t, s, { cents: 100 })
  expect
    .soft(await second())
    .toMatchObject({
      writerAddress: WRITER,
      pairs: 0,
      pendingNet: '0',
      oldestUnsettledAt: null,
    })
  await declareKey(t)
  await ingest(t, ev.keyRegistered(READER, 1))
  await tip(t, s, { articleId: s.otherArticleId, cents: 50, keyId: 1 })
  expect
    .soft(await first())
    .toMatchObject({ pairs: 1, pendingNet: '9750000', earnedNet: '0' })
  expect
    .soft(await second())
    .toMatchObject({ pairs: 1, pendingNet: '4875000', earnedNet: '0' })
  const paid = BigInt(5_000_000)
  await ingest(
    t,
    ev.tabSettled({
      keyId: 1,
      gross: paid,
      cumulative: paid,
      paidAfter: paid,
      fee: paid / BigInt(40),
    })
  )
  expect
    .soft(await first())
    .toMatchObject({
      pairs: 1,
      pendingNet: '9750000',
      settledGross: '0',
      fee: '0',
      earnedNet: '0',
    })
  expect
    .soft(await second())
    .toMatchObject({
      pairs: 1,
      pendingNet: '0',
      settledGross: '5000000',
      fee: '125000',
      earnedNet: '4875000',
    })
})

it('does not transfer a writer’s pending history to the next account linking their old wallet', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  await tip(t, s, { cents: 100 })
  await t.run(async ({ db }) => {
    await db.patch(s.authorId, { stellarAddress: OTHER_WRITER })
    await db.patch(s.otherAuthorId, { stellarAddress: WRITER })
  })
  for (const id of [s.authorId, s.otherAuthorId]) {
    expect
      .soft(await as(t, id).query(api.tabActivity.getMyTabEarnings, {}))
      .toMatchObject({
        pairs: 0,
        pendingNet: '0',
        oldestUnsettledAt: null,
      })
  }
})

it('keeps records for another token or network out of pending totals', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  await tip(t, s, { cents: 100 })
  const { _id, _creationTime, ...row } = await voucherRow(t)
  await t.run(async ({ db }) => {
    await db.insert('tabVouchers', {
      ...row,
      keyId: 1,
      tokenContractId: 'another-token',
    })
    await db.insert('tabVouchers', { ...row, keyId: 2, network: 'MAINNET' })
  })
  expect(
    await as(t, s.authorId).query(api.tabActivity.getMyTabEarnings, {})
  ).toMatchObject({
    pairs: 1,
    pendingNet: row.pendingNet,
    earnedNet: '0',
    settledGross: '0',
  })
})
