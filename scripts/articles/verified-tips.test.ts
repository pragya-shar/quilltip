/// <reference types="vite/client" />
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import { confirmedTipPatch, isVerifiedTip } from '../../convex/lib/verifiedTips'
import { formatXlmFromStroops } from '../../lib/copy/network-status'

const modules = import.meta.glob('../../convex/**/*.ts')
const newTest = () => convexTest(schema, modules)
type TestConvex = ReturnType<typeof newTest>

async function seed(t: TestConvex) {
  return t.run(async ({ db }) => {
    const now = Date.now()
    const authorId = await db.insert('users', {
      username: 'writer',
      email: 'writer@example.test',
      createdAt: now,
      updatedAt: now,
    })
    const tipperId = await db.insert('users', {
      username: 'reader',
      email: 'reader@example.test',
      createdAt: now,
      updatedAt: now,
    })
    const articleId = await db.insert('articles', {
      slug: 'words',
      title: 'Words',
      content: { type: 'doc', content: [] },
      published: true,
      publishedAt: now,
      authorId,
      authorUsername: 'writer',
      createdAt: now,
      updatedAt: now,
    })
    return { authorId, tipperId, articleId, now }
  })
}

type Seed = Awaited<ReturnType<typeof seed>>

async function insertArticleTip(
  t: TestConvex,
  ids: Seed,
  fields: { status: string; verifiedAt?: number; amountCents?: number }
) {
  const cents = fields.amountCents ?? 100
  return t.run(({ db }) =>
    db.insert('tips', {
      articleId: ids.articleId,
      tipperId: ids.tipperId,
      authorId: ids.authorId,
      articleTitle: 'Words',
      articleSlug: 'words',
      amountUsd: cents / 100,
      amountCents: cents,
      expectedAmountStroops: '20000000',
      stellarTxId: crypto.randomUUID(),
      status: fields.status,
      verifiedAt: fields.verifiedAt,
      createdAt: ids.now,
      updatedAt: ids.now,
    })
  )
}

async function insertPassageTip(
  t: TestConvex,
  ids: Seed,
  fields: { status: string; verifiedAt?: number }
) {
  return t.run(({ db }) =>
    db.insert('highlightTips', {
      highlightId: 'passage',
      articleId: ids.articleId,
      tipperId: ids.tipperId,
      authorId: ids.authorId,
      highlightText: 'Words',
      articleTitle: 'Words',
      articleSlug: 'words',
      amountUsd: 2,
      amountCents: 200,
      expectedAmountStroops: '40000000',
      stellarTxId: crypto.randomUUID(),
      stellarNetwork: 'TESTNET',
      stellarMemo: 'passage',
      startOffset: 0,
      endOffset: 5,
      status: fields.status,
      verifiedAt: fields.verifiedAt,
      createdAt: ids.now,
      processedAt: ids.now,
      updatedAt: ids.now,
    })
  )
}

test('confirmation requires a verification time', () => {
  expect(() => confirmedTipPatch(0)).toThrow(/verification time/)
  expect(() => confirmedTipPatch(Number.NaN)).toThrow(/verification time/)
  expect(confirmedTipPatch(123)).toMatchObject({
    status: 'CONFIRMED',
    verifiedAt: 123,
  })
  expect(isVerifiedTip({ status: 'CONFIRMED' })).toBe(false)
  expect(isVerifiedTip({ status: 'PENDING', verifiedAt: 1 })).toBe(false)
  expect(isVerifiedTip({ status: 'CONFIRMED', verifiedAt: 1 })).toBe(true)
})

test('public and writer stats count verified tips only', async () => {
  const t = newTest()
  const ids = await seed(t)
  await insertArticleTip(t, ids, { status: 'CONFIRMED', verifiedAt: ids.now })
  await insertArticleTip(t, ids, { status: 'CONFIRMED', amountCents: 5000 })
  await insertArticleTip(t, ids, { status: 'PENDING' })
  await insertPassageTip(t, ids, { status: 'CONFIRMED', verifiedAt: ids.now })
  await insertPassageTip(t, ids, { status: 'CONFIRMED' })

  const stats = await t.query(internal.tips.getArticleTipStats, {
    articleId: ids.articleId,
  })
  expect(stats).toMatchObject({
    totalTips: 1,
    totalAmountUsd: 1,
    uniqueTippers: 1,
  })

  const tips = await t.query(internal.tips.getArticleTips, {
    articleId: ids.articleId,
  })
  expect(tips).toHaveLength(1)

  const userStats = await testReader(t, ids.authorId).query(
    api.users.getUserStats,
    { userId: ids.authorId }
  )
  expect(userStats).toMatchObject({ totalEarnings: 1, tipsReceivedCount: 1 })

  const passageStats = await t.query(internal.highlightTips.getArticleStats, {
    articleId: ids.articleId,
  })
  expect(passageStats.totalTips).toBe(1)

  const heatmap = await t.query(internal.highlightTips.getByArticle, {
    articleId: ids.articleId,
  })
  expect(heatmap).toEqual([
    expect.objectContaining({ tipCount: 1, totalAmountCents: 200 }),
  ])

  const author = testReader(t, ids.authorId)
  const received = await author.query(api.tips.getUserReceivedTips, {})
  expect(received).toHaveLength(1)
  const summary = await author.query(api.tips.getMyEarningsSummary, {})
  // 2 XLM + 4 XLM verified, minus the 2.5% platform fee.
  expect(summary).toEqual({
    network: 'TESTNET',
    tipCount: 2,
    writerShareStroops: '58500000',
    earnedStroops: '58500000',
    estimatedUsd: 2.925,
    earnedBaseUnits: {},
    v2TipCount: 0,
    unpricedTipCount: 0,
    complete: true,
    lifetime: null,
    updating: false,
  })
})

test('earnings summary is private to the signed-in writer', async () => {
  const t = newTest()
  expect(await t.query(api.tips.getMyEarningsSummary, {})).toBeNull()
})

const convexSources = import.meta.glob('../../convex/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

test('only confirmedTipPatch writes the CONFIRMED status', () => {
  const offenders = Object.entries(convexSources)
    .filter(([path]) => !path.includes('/_generated/'))
    .filter(([path]) => !path.endsWith('/lib/verifiedTips.ts'))
    .filter(([, source]) =>
      /status:\s*['"]CONFIRMED['"]|status:\s*CONFIRMED_TIP_STATUS/.test(source)
    )
    .map(([path]) => path)
  expect(offenders).toEqual([])
})

test('XLM amounts format exactly or rounded for display', () => {
  expect(formatXlmFromStroops('58500000')).toBe('5.85 XLM')
  expect(formatXlmFromStroops('9750000')).toBe('0.975 XLM')
  expect(formatXlmFromStroops('9750000', 2)).toBe('0.98 XLM')
  expect(formatXlmFromStroops('1234567891234567', 2)).toBe('123,456,789.12 XLM')
  expect(formatXlmFromStroops('19999999', 2)).toBe('2 XLM')
  expect(formatXlmFromStroops('0', 2)).toBe('0 XLM')
  expect(formatXlmFromStroops('-5', 2)).toBe('0 XLM')
})
