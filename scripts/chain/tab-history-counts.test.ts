import { convexTest } from 'convex-test'
import { expect, it } from 'vitest'
import { internal } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { LIMIT } from '../../convex/windowCounts'
import {
  EPOCH,
  LEDGER,
  modules,
  READER,
  seed,
  TAB,
  tip,
  TOKEN,
  withTabEnv,
  WRITER,
} from './tab-kit'

withTabEnv()

const history = internal.windowCounts.tabHistory

const historyTest = () =>
  convexTest({
    schema,
    modules,
    transactionLimits: { documentsRead: 4 * (LIMIT + 1) },
  })

async function seedHistory(t: ReturnType<typeof historyTest>) {
  const s = await seed(t)
  await tip(t, s)
  await tip(t, s) // Same pair, still one voucher.
  await t.run(async ({ db }) => {
    const now = Date.now()
    const common = {
      network: 'TESTNET' as const,
      chainEpoch: EPOCH,
      tabContractId: TAB,
      userId: s.readerId,
      updatedAt: now,
    }
    await db.insert('firstTipHolds', {
      ...common,
      requestId: 'unsigned-attempt',
      status: 'unsigned',
      devicePublicKey: 'device',
      reader: READER,
      articleId: s.articleId,
      writerAddress: WRITER,
      amountCents: 10,
      amount: '1000000',
      priceUsd: 1,
      priceSource: 'test',
      priceFetchedAt: now,
      clientRef: 'client-ref',
      contentHash: 'content',
      articleKey: 'article',
      highlightId: null,
      day: '2026-12-02',
      expiresAt: now + 60_000,
      createdAt: now,
    })
    for (const state of ['not_sent', 'queued'] as const)
      await db.insert('tabWithdrawals', {
        ...common,
        address: READER,
        verifiedAt: now,
        token: TOKEN,
        state,
        active: state === 'queued',
        indexedThroughAtRequest: LEDGER,
      })
  })
}

it('reports only table counts and caps, including unused keys and unsent attempts', async () => {
  const t = historyTest()
  const zero = { count: 0, capped: false }
  expect(await t.query(history, {})).toStrictEqual({
    tabSessionKeys: zero,
    tabVouchers: zero,
    firstTipHolds: zero,
    tabWithdrawals: zero,
  })
  await seedHistory(t)
  const one = { count: 1, capped: false }
  expect(await t.query(history, {})).toStrictEqual({
    tabSessionKeys: one,
    tabVouchers: one,
    firstTipHolds: one,
    tabWithdrawals: { count: 2, capped: false },
  })
})

it('distinguishes exactly the limit from more, even without a single tip', async () => {
  const t = convexTest(schema, modules)
  await seed(t)
  const key = await t.run(({ db }) => db.query('tabSessionKeys').unique())
  const { _id, _creationTime, ...fields } = key!
  await t.run(async ({ db }) => {
    for (let keyId = 1; keyId < LIMIT; keyId++)
      await db.insert('tabSessionKeys', { ...fields, keyId, revoked: true })
  })
  const exact = await t.query(history, {})
  expect(exact.tabSessionKeys).toEqual({ count: LIMIT, capped: false })
  expect(exact.tabVouchers).toEqual({ count: 0, capped: false })
  await t.run(({ db }) =>
    db.insert('tabSessionKeys', { ...fields, keyId: LIMIT })
  )
  expect(await t.query(history, {})).toStrictEqual({
    ...exact,
    tabSessionKeys: { count: LIMIT, capped: true },
  })
})

it('reads at most one extra row per table to detect a cap', async () => {
  const t = historyTest()
  await seedHistory(t)
  for (const table of [
    'tabSessionKeys',
    'tabVouchers',
    'firstTipHolds',
    'tabWithdrawals',
  ] as const) {
    await t.run(async ({ db }) => {
      const { _id, _creationTime, ...row } = (await db.query(table).first())!
      for (let i = 0; i <= LIMIT; i++) await db.insert(table, row)
    })
  }
  const capped = { count: LIMIT, capped: true }
  expect(await t.query(history, {})).toStrictEqual({
    tabSessionKeys: capped,
    tabVouchers: capped,
    firstTipHolds: capped,
    tabWithdrawals: capped,
  })
})
