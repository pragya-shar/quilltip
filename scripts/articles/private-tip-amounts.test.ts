/// <reference types="vite/client" />
// Readers see that an article was tipped, never how much: the public reads
// carry counts of verified tips and no amount, except a user's own total.
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import * as highlightTips from '../../convex/highlightTips'
import * as tips from '../../convex/tips'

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
  const own = await t
    .withIdentity({ subject: `${author}|session` })
    .query(api.articles.getArticleBySlug, args)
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
  const other = await t
    .withIdentity({ subject: `${reader}|session` })
    .query(api.users.getUserStats, { userId: author })
  expect(other).toEqual({ articleCount: 0, tipsReceivedCount: 2 })
  for (const read of [signedOut, other]) {
    expect(keysOf(read).filter((k) => /earn|amount|total/i.test(k))).toEqual([])
  }
  const own = await t
    .withIdentity({ subject: `${author}|session` })
    .query(api.users.getUserStats, { userId: author })
  expect(own).toEqual({
    articleCount: 0,
    tipsReceivedCount: 2,
    totalEarnings: 7.5,
  })
  // With no id, the caller's own stats; signed out, nothing.
  expect(
    await t
      .withIdentity({ subject: `${author}|session` })
      .query(api.users.getUserStats, {})
  ).toEqual(own)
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
    ['someone else', s.t.withIdentity({ subject: `${s.reader}|session` })],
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
  for (const as of [
    s.t,
    s.t.withIdentity({ subject: `${s.reader}|session` }),
  ]) {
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
  for (const as of [
    s.t,
    s.t.withIdentity({ subject: `${s.reader}|session` }),
  ]) {
    expect(await read(as)).toMatchObject({ isMinted: true, rarity: null })
  }
  // $15 of tips at mint: the author sees its band.
  expect(
    await read(s.t.withIdentity({ subject: `${s.author}|session` }))
  ).toMatchObject({ isMinted: true, rarity: 'uncommon' })
})
