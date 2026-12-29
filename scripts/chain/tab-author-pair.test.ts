import { convexTest } from 'convex-test'
import { expect, it } from 'vitest'
import schema from '../../convex/schema'
import {
  account,
  declareKey,
  errorCode,
  ev,
  ingest,
  modules,
  OTHER_WRITER,
  prepare,
  READER,
  receiptStatuses,
  seed,
  submit,
  tip,
  voucherRow,
  withTabEnv,
  WRITER,
} from './tab-kit'

withTabEnv()

async function twoWriters() {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  await t.run(async ({ db }) => {
    await db.patch(s.otherAuthorId, { stellarAddress: WRITER })
    const linked = (await db.query('chainArticles').collect()).find(
      (row) => row.articleId === s.otherArticleId
    )
    await db.patch(linked!._id, { authorAddress: WRITER })
  })
  return { t, s }
}

for (const transferred of [false, true]) {
  it(
    'keeps an open voucher with its first author when the payout wallet is ' +
      (transferred ? 'transferred' : 'shared'),
    async () => {
      const { t, s } = await twoWriters()
      await tip(t, s, { cents: 10 })
      if (transferred)
        await t.run(({ db }) =>
          db.patch(s.authorId, { stellarAddress: OTHER_WRITER })
        )
      const before = await voucherRow(t)
      const balance = await account(t)
      expect
        .soft(await errorCode(tip(t, s, { articleId: s.otherArticleId })))
        .toBe('TAB_WRITER_UNVERIFIED')
      expect.soft(await receiptStatuses(t)).toHaveLength(1)
      expect.soft(await voucherRow(t)).toEqual(before)
      expect.soft(await account(t)).toEqual(balance)
    }
  )
}

it('rechecks the author at acceptance if the article changes hands with the same wallet', async () => {
  const { t, s } = await twoWriters()
  const p = await prepare(t, s)
  const balance = await account(t)
  await t.run(({ db }) => db.patch(s.articleId, { authorId: s.otherAuthorId }))
  expect.soft(await errorCode(submit(t, s, p))).toBe('TAB_STALE_PREPARE')
  expect.soft(await receiptStatuses(t)).toHaveLength(0)
  expect.soft(await account(t)).toEqual(balance)
})

it('keeps normal repeat tips and separate keys for separate writers working', async () => {
  const { t, s } = await twoWriters()
  await tip(t, s)
  await tip(t, s)
  const first = await voucherRow(t)
  expect(first).toMatchObject({ authorId: s.authorId, seq: 2 })
  await declareKey(t)
  await ingest(t, ev.keyRegistered(READER, 1))
  await tip(t, s, { keyId: 1, articleId: s.otherArticleId })
  const pairs = await t.run(({ db }) => db.query('tabVouchers').collect())
  expect(pairs).toHaveLength(2)
  expect(pairs).toContainEqual(first)
  expect(pairs.find((row) => row.keyId === 1)).toMatchObject({
    authorId: s.otherAuthorId,
    seq: 1,
  })
})

it('settles the original pair and answers an accepted retry after a wallet moves', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  const p = await prepare(t, s)
  const first = await submit(t, s, p)
  await t.run(async ({ db }) => {
    await db.patch(s.authorId, { stellarAddress: OTHER_WRITER })
    await db.patch(s.otherAuthorId, { stellarAddress: WRITER })
    const moved = (await db.query('chainArticles').collect()).find(
      (row) => row.articleId === s.otherArticleId
    )
    await db.patch(moved!._id, { authorAddress: WRITER })
  })
  expect(await submit(t, s, p)).toMatchObject({
    alreadyAccepted: true,
    receiptId: first.receiptId,
  })
  const gross = BigInt(p.receipt.amount)
  const event = ev.tabSettled({ cumulative: gross, paidAfter: gross, gross })
  await ingest(t, event)
  await ingest(t, event)
  expect(await receiptStatuses(t)).toEqual(['SETTLED'])
  expect(await voucherRow(t)).toMatchObject({
    authorId: s.authorId,
    seq: 1,
    paidOnChain: gross.toString(),
  })
  expect((await account(t)).outstanding).toBe('0')
  expect(await errorCode(prepare(t, s, { articleId: s.otherArticleId }))).toBe(
    'TAB_WRITER_UNVERIFIED'
  )
  await declareKey(t)
  await ingest(t, ev.keyRegistered(READER, 1))
  await tip(t, s, { keyId: 1, articleId: s.otherArticleId })
  expect(await receiptStatuses(t)).toHaveLength(2)
})
