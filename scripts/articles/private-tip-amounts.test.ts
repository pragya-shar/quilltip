/// <reference types="vite/client" />
// Readers see that an article was tipped, never how much: the public reads
// carry counts of verified tips and no amount, except a user's own total.
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import * as highlightTips from '../../convex/highlightTips'
import * as tips from '../../convex/tips'
import { TESTNET_PASSPHRASE } from '../../convex/lib/stellarNetwork'

const modules = import.meta.glob('../../convex/**/*.ts')

async function tippedArticle() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const author = await ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'writer',
      createdAt: 1,
      updatedAt: 1,
    })
    const reader = await ctx.db.insert('users', {
      email: 'reader@example.test',
      username: 'reader',
      createdAt: 1,
      updatedAt: 1,
    })
    const article = await ctx.db.insert('articles', {
      title: 'Words to keep',
      slug: 'words-to-keep',
      content: {},
      authorId: author,
      authorUsername: 'writer',
      published: true,
      tipCount: 2,
      totalTipsUsd: 7.5,
      createdAt: 1,
      updatedAt: 1,
    })
    for (const amountUsd of [2.5, 5]) {
      await ctx.db.insert('tips', {
        articleId: article,
        tipperId: reader,
        authorId: author,
        articleTitle: 'Words to keep',
        articleSlug: 'words-to-keep',
        amountUsd,
        amountCents: amountUsd * 100,
        stellarTxId: `fixture-${amountUsd}`,
        stellarNetwork: 'TESTNET',
        status: 'CONFIRMED',
        verifiedAt: 1,
        createdAt: 1,
        updatedAt: 1,
      })
    }
    return { author, article }
  })
  return { t, ...ids }
}

/** Every key of the answer, at any depth. */
function keysOf(value: unknown): string[] {
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)])
}

const AMOUNT_KEYS = ['total', 'totalTipsUsd', 'amountUsd', 'amountCents']

const args = { username: 'writer', slug: 'words-to-keep' }

test('a signed-out read of an article by its slug gets the tip count and no amount', async () => {
  const { t } = await tippedArticle()
  const read = await t.query(api.articles.getArticleBySlug, args)
  expect(read?.tipStats).toEqual({ count: 2 })
  expect(read?.tipCount).toBe(2)
  expect(keysOf(read).filter((k) => AMOUNT_KEYS.includes(k))).toEqual([])
})

test("the writer's own read by slug carries no amount either", async () => {
  const { t, author } = await tippedArticle()
  const own = await testReader(t, author).query(
    api.articles.getArticleBySlug,
    args
  )
  expect(own?.tipStats).toEqual({ count: 2 })
  expect(keysOf(own).filter((k) => AMOUNT_KEYS.includes(k))).toEqual([])
})

test('a signed-out read of an article by its id carries no amount', async () => {
  const { t, article } = await tippedArticle()
  const read = await t.query(api.articles.getArticleById, { id: article })
  expect(read?.tipCount).toBe(2)
  expect(keysOf(read).filter((k) => AMOUNT_KEYS.includes(k))).toEqual([])
})

// The tip and passage-tip aggregates carry amounts and no screen reads them:
// they are internal, so no caller of the public API reaches them, signed out
// or signed in as anyone.
test.each([
  ['tips.getArticleTipStats', tips.getArticleTipStats],
  ['tips.getArticleTips', tips.getArticleTips],
  ['tips.listArticleTips', tips.listArticleTips],
  ['highlightTips.getByHighlight', highlightTips.getByHighlight],
  ['highlightTips.getByArticle', highlightTips.getByArticle],
  ['highlightTips.getArticleStats', highlightTips.getArticleStats],
])('%s is not in the public API', (_name, fn) => {
  const visibility = fn as unknown as {
    isPublic?: boolean
    isInternal?: boolean
  }
  expect(visibility.isPublic).toBeUndefined()
  expect(visibility.isInternal).toBe(true)
})

const DAY_MS = 86_400_000

async function passageTips() {
  const { t, article, author } = await tippedArticle()
  const ids = await t.run(async (ctx) => {
    const now = Date.now()
    const user = (username: string) =>
      ctx.db.insert('users', {
        username,
        createdAt: now,
        updatedAt: now,
      })
    const stranger = await user('stranger')
    const tipper = await user('tipper')
    const otherWriter = await user('other-writer')
    const otherArticle = await ctx.db.insert('articles', {
      title: 'Other words',
      slug: 'other-words',
      content: {},
      authorId: otherWriter,
      authorUsername: 'other-writer',
      published: true,
      createdAt: now,
      updatedAt: now,
    })
    const row = {
      articleId: article,
      tipperId: tipper,
      authorId: author,
      articleTitle: 'Words to keep',
      articleSlug: 'words-to-keep',
      highlightId: 'ledger',
      highlightText: 'the ledger',
      startOffset: 4,
      endOffset: 14,
      amountUsd: 0.25,
      amountCents: 25,
      stellarNetwork: 'TESTNET',
      status: 'CONFIRMED',
      verifiedAt: now,
      createdAt: now,
      updatedAt: now,
    }
    await ctx.db.insert('highlightTips', row)
    await ctx.db.insert('highlightTips', {
      ...row,
      amountUsd: 0.75,
      amountCents: 75,
    })
    await ctx.db.insert('highlightTips', {
      ...row,
      tipperId: stranger,
      highlightId: 'green',
      highlightText: 'green cloth',
      startOffset: 25,
      endOffset: 36,
      amountUsd: 2,
      amountCents: 200,
      createdAt: now - 12 * DAY_MS,
    })
    await ctx.db.insert('highlightTips', {
      ...row,
      amountUsd: 0.5,
      amountCents: 50,
      createdAt: now - 40 * DAY_MS,
    })
    // A paid row belongs to the writer it paid, even if the article now
    // has another owner. A mismatch that paid a different address stays out.
    await ctx.db.insert('highlightTips', { ...row, authorId: otherWriter })
    await ctx.db.insert('highlightTips', {
      ...row,
      contractVersion: 'v2',
      status: 'MISMATCH',
      onChainAuthorAddress: 'other-address',
    })
    await ctx.db.insert('highlightTips', { ...row, articleId: otherArticle })
    return { stranger, tipper, otherWriter, row }
  })
  return { t, article, author, ...ids }
}

const ownerPassages = api.highlightTips.getOwnArticlePassageStats

test('article passage amounts are refused for a stranger, tipper and another writer', async () => {
  const { t, article, stranger, tipper, otherWriter } = await passageTips()
  const args = { articleId: article, window: 'all', asOfHour: 0 } as const
  expect(await t.query(ownerPassages, args)).toBeNull()
  for (const viewer of [stranger, tipper, otherWriter]) {
    const client = testReader(t, viewer)
    expect(await client.query(ownerPassages, args)).toBeNull()
  }
})

test('the owner sees repeat tips grouped and ranked by paid amount in each time window', async () => {
  const { t, article, author } = await passageTips()
  const client = testReader(t, author)
  const asOfHour = Math.floor(Date.now() / (DAY_MS / 24))
  const all = await client.query(ownerPassages, {
    articleId: article,
    window: 'all',
    asOfHour: 0,
  })
  expect(all).toMatchObject({
    complete: true,
    totalTips: 4,
    uniqueTippers: 2,
    totalAmountCents: 350,
    topHighlights: [
      {
        highlightId: 'green',
        text: 'green cloth',
        startOffset: 25,
        endOffset: 36,
        tipCount: 1,
        totalAmountCents: 200,
      },
      {
        highlightId: 'ledger',
        text: 'the ledger',
        startOffset: 4,
        endOffset: 14,
        tipCount: 3,
        totalAmountCents: 150,
      },
    ],
  })
  expect(
    await client.query(ownerPassages, {
      articleId: article,
      window: '30d',
      asOfHour,
    })
  ).toMatchObject({ totalTips: 3, totalAmountCents: 300 })
  expect(
    await client.query(ownerPassages, {
      articleId: article,
      window: '7d',
      asOfHour,
    })
  ).toMatchObject({ totalTips: 2, totalAmountCents: 100 })
})

test('the passage window uses the server hour even when the client clock is wrong', async () => {
  const { t, article, author } = await passageTips()
  const client = testReader(t, author)
  const args = { articleId: article, window: '7d' } as const
  const trueHour = Math.floor(Date.now() / (DAY_MS / 24))
  const expected = await client.query(ownerPassages, {
    ...args,
    asOfHour: trueHour,
  })
  expect(expected).toMatchObject({ totalTips: 2, totalAmountCents: 100 })
  for (const asOfHour of [0, trueHour + 50 * 365 * 24]) {
    expect(await client.query(ownerPassages, { ...args, asOfHour })).toEqual(
      expected
    )
  }
  for (const asOfHour of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(await client.query(ownerPassages, { ...args, asOfHour })).toBeNull()
  }
})

test('credited wallet tips use decoded cents only for the passage they paid', async () => {
  const { t, article, author, row } = await passageTips()
  const key = 'ab'.repeat(32)
  const address = 'writer-address'
  await t.run(async (ctx) => {
    await ctx.db.patch(author, {
      stellarAddress: address,
      stellarAddressVerifiedAt: row.createdAt,
      stellarAddressVerifiedNetwork: TESTNET_PASSPHRASE,
    })
    const mismatch = {
      ...row,
      contractVersion: 'v2' as const,
      status: 'MISMATCH',
      onChainAuthorAddress: address,
      reviewResolution: 'credit_decoded' as const,
      amountCents: 100,
      amountUsd: 1,
      grossBaseUnits: '10000000',
      onChainGrossBaseUnits: '20000000',
      chainHighlightKey: key,
    }
    for (const onChainHighlightKey of [key, 'bc'.repeat(32), null, undefined]) {
      await ctx.db.insert('highlightTips', { ...mismatch, onChainHighlightKey })
    }
  })
  const client = testReader(t, author)
  expect(
    await client.query(ownerPassages, {
      articleId: article,
      window: 'all',
      asOfHour: 0,
    })
  ).toMatchObject({
    totalTips: 5,
    totalAmountCents: 550,
    topHighlights: [
      { highlightId: 'ledger', tipCount: 4, totalAmountCents: 350 },
      { highlightId: 'green', tipCount: 1, totalAmountCents: 200 },
    ],
  })
})

test('the owner gets no passage stats after unpublishing or deleting', async () => {
  const { t, article, author } = await passageTips()
  const client = testReader(t, author)
  const args = { articleId: article, window: 'all', asOfHour: 0 } as const
  await t.run(async (ctx) => ctx.db.patch(article, { published: false }))
  expect(await client.query(ownerPassages, args)).toBeNull()
  await t.run(async (ctx) => ctx.db.delete(article))
  expect(await client.query(ownerPassages, args)).toBeNull()
})

test('passage totals and ranking stop at the newest 2000 rows', async () => {
  const { t, article, author, row } = await passageTips()
  await t.run(async (ctx) => {
    await ctx.db.insert('highlightTips', {
      ...row,
      highlightId: 'older-passage',
      amountUsd: 4,
      amountCents: 400,
    })
    for (let i = 0; i < 2_000; i++) await ctx.db.insert('highlightTips', row)
  })
  const client = testReader(t, author)
  expect(
    await client.query(ownerPassages, {
      articleId: article,
      window: 'all',
      asOfHour: 0,
    })
  ).toMatchObject({
    complete: false,
    totalTips: 2_000,
    totalAmountCents: 50_000,
    topHighlights: [
      { highlightId: 'ledger', tipCount: 2_000, totalAmountCents: 50_000 },
    ],
  })
})

test('a user’s stats signed out and as someone else carry counts and no amount; the user sees their own total', async () => {
  const { t, author } = await tippedArticle()
  const reader = await t.run(
    async (ctx) =>
      (await ctx.db
        .query('users')
        .withIndex('by_username', (q) => q.eq('username', 'reader'))
        .first())!._id
  )
  const signedOut = await t.query(api.users.getUserStats, { userId: author })
  expect(signedOut).toEqual({ articleCount: 0, tipsReceivedCount: 2 })
  const other = await testReader(t, reader).query(api.users.getUserStats, {
    userId: author,
  })
  expect(other).toEqual({ articleCount: 0, tipsReceivedCount: 2 })
  for (const read of [signedOut, other]) {
    expect(keysOf(read).filter((k) => /earn|amount|total/i.test(k))).toEqual([])
  }
  const own = await testReader(t, author).query(api.users.getUserStats, {
    userId: author,
  })
  expect(own).toEqual({
    articleCount: 0,
    tipsReceivedCount: 2,
    totalEarnings: 7.5,
  })
  // With no id, the caller's own stats; signed out, nothing.
  expect(await testReader(t, author).query(api.users.getUserStats, {})).toEqual(
    own
  )
  expect(await t.query(api.users.getUserStats, {})).toBeNull()
})

/** The tipped article, its reader, and a legacy NFT row that holds amounts. */
async function withNftAndCopy() {
  const s = await tippedArticle()
  const reader = await s.t.run(
    async (ctx) =>
      (await ctx.db
        .query('users')
        .withIndex('by_username', (q) => q.eq('username', 'reader'))
        .first())!._id
  )
  return { ...s, reader }
}

async function addLegacyNft(
  t: Awaited<ReturnType<typeof tippedArticle>>['t'],
  ids: { article: Id<'articles'>; author: Id<'users'>; reader: Id<'users'> }
) {
  await t.run((ctx) =>
    ctx.db.insert('articleNFTs', {
      articleId: ids.article,
      tokenId: 'legacy-1',
      metadataUrl: 'https://example.test/nft/legacy-1',
      mintedBy: ids.author,
      currentOwner: ids.reader,
      tipThreshold: 1000,
      totalTipsAtMint: 1500,
      totalAtMintBaseUnits: '530000000',
      tabTotalAtMintBaseUnits: '270000000',
      mintedAt: 1,
      updatedAt: 1,
    })
  )
}

/**
 * Keys that name an amount, at any depth. The paginated lists' `total` is a
 * count of NFT rows, so it is not one of them here.
 */
const NFT_AMOUNT_KEYS = [
  ...AMOUNT_KEYS.filter((k) => k !== 'total'),
  'totalTips',
  'totalTipsAtMint',
  'totalAtMintBaseUnits',
  'tabTotalAtMintBaseUnits',
  'dollars',
]

test('highlights.getUserHighlightsWithTips is gone from the API', async () => {
  const highlights = await import('../../convex/highlights')
  expect('getUserHighlightsWithTips' in highlights).toBe(false)
})

test('the NFT reads, signed out and as someone else, carry no amount', async () => {
  const s = await withNftAndCopy()
  const callers = [
    ['signed out', s.t],
    ['someone else', testReader(s.t, s.reader)],
  ] as const
  // Not minted yet: eligibility, no total.
  for (const [, as] of callers) {
    const unminted = await as.query(api.nfts.getNFTByArticle, {
      articleId: s.article,
    })
    expect(unminted).toMatchObject({ isMinted: false, isEligible: false })
    expect(keysOf(unminted).filter((k) => NFT_AMOUNT_KEYS.includes(k))).toEqual(
      []
    )
  }
  await addLegacyNft(s.t, s)
  // The holder has published too, so anyone may list what they hold.
  await s.t.run((ctx) =>
    ctx.db.insert('articles', {
      slug: 'of-the-holder',
      title: 'Of the holder',
      content: { type: 'doc', content: [] },
      published: true,
      authorId: s.reader,
      authorUsername: 'reader',
      createdAt: 1,
      updatedAt: 1,
    })
  )
  for (const [, as] of callers) {
    const reads = [
      await as.query(api.nfts.getNFTByArticle, { articleId: s.article }),
      await as.query(api.nfts.getNFTsByOwner, { ownerId: s.reader }),
      await as.query(api.nfts.getNFTsByOwnerPaginated, { ownerId: s.reader }),
      await as.query(api.nfts.getUserMintedNFTs, { userId: s.author }),
      await as.query(api.nfts.getUserMintedNFTsPaginated, {
        userId: s.author,
      }),
    ]
    expect(reads[0]).toMatchObject({ isMinted: true, tokenId: 'legacy-1' })
    for (const read of reads.slice(1)) {
      expect(JSON.stringify(read)).toContain('legacy-1')
    }
    for (const read of reads) {
      expect(keysOf(read).filter((k) => NFT_AMOUNT_KEYS.includes(k))).toEqual(
        []
      )
    }
  }
})

test('counts.article, signed out and as someone else, gives the count and no dollars, also from a copy made before', async () => {
  const s = await withNftAndCopy()
  await s.t.run((ctx) =>
    ctx.db.insert('articleTipSnapshots', {
      articleId: s.article,
      label: 'readers',
      count: 2,
      dollars: 7,
      day: '2026-11-30',
    })
  )
  for (const as of [s.t, testReader(s.t, s.reader)]) {
    expect(
      await as.query(api.counts.article, { articleId: s.article })
    ).toEqual({ label: 'readers', count: 2 })
  }
})

test("a minted NFT's rarity, a band of the article's tip total, goes to the article's author only", async () => {
  const s = await withNftAndCopy()
  await addLegacyNft(s.t, s)
  const read = (as: Pick<typeof s.t, 'query'>) =>
    as.query(api.nfts.getNFTByArticle, { articleId: s.article })
  for (const as of [s.t, testReader(s.t, s.reader)]) {
    expect(await read(as)).toMatchObject({ isMinted: true, rarity: null })
  }
  // $15 of tips at mint: the author sees its band.
  expect(await read(testReader(s.t, s.author))).toMatchObject({
    isMinted: true,
    rarity: 'uncommon',
  })
})
