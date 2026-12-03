/// <reference types="vite/client" />
/**
 * Tip amounts belong to the people a tip belongs to (#1021). Every public
 * Convex read, called signed out and as a third user, returns no amount at
 * any depth; the tipper and the writer still read exact amounts in their own
 * lists, receipts and stats.
 *
 * The read table must name every public query and action under convex/: a
 * new one fails the coverage test until it is added here.
 */
import { StrKey } from '@stellar/stellar-sdk'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import * as highlightTips from '../../convex/highlightTips'
import * as tips from '../../convex/tips'
import { CORE, TOKEN, seedAddress } from '../chain/fixtures'

const modules = import.meta.glob('../../convex/**/*.ts')
const sources = import.meta.glob('../../convex/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const EPOCH = 'testnet-private-amounts'
const NFT = StrKey.encodeContract(new Uint8Array(32).fill(41))
const WRITER_ADDRESS = seedAddress(61)
const TIPPER_ADDRESS = seedAddress(62)
const T0 = Date.UTC(2026, 11, 2, 12, 0, 0)

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  for (const [k, v] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    CHAIN_V2_ENABLED: 'true',
    CHAIN_EPOCH: EPOCH,
    CORE_CONTRACT_ID: CORE,
    NFT_CONTRACT_ID: NFT,
    TOKEN_CONTRACT_ID: TOKEN,
    SITE_URL: 'https://example.test',
  })) {
    vi.stubEnv(k, v)
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

type T = ReturnType<typeof convexTest>

/**
 * Paid article tips on each of the writer's two articles, in cents. The
 * values are distinctive, so the value check can find any of them, or a sum,
 * whatever the key that carries it.
 */
const ARTICLE_TIP_CENTS = [263, 517]
/** Each article's total: 7.80; the writer's article tips: 15.60. */
const ARTICLE_TOTAL_CENTS = 780
/**
 * Paid passage tips on the open article, oldest first: `PB` has one large tip,
 * `PA` two small ones, `PC` (the newest) one in between. By count the order
 * is PA, PC, PB (a tie goes to the newest); by amount it is PB, PC, PA.
 */
const PASSAGE_TIPS = [
  { highlightId: 'PB', cents: 1009, at: T0 - 500 },
  { highlightId: 'PA', cents: 37, at: T0 - 400 },
  { highlightId: 'PA', cents: 41, at: T0 - 300 },
  { highlightId: 'PC', cents: 229, at: T0 - 200 },
]
const PASSAGE_TOTAL_CENTS = 1316
const PASSAGE = 'PA'
/** The collectible's stored totals at mint, and the indexed chain total. */
const NFT_TOTAL_CENTS = 1613
const NFT_TOTAL_BASE_UNITS = '530417000'
const CHAIN_TOTAL = '120417000'
const CHAIN_REMAINING = '379583000'
const THRESHOLD = '500000000'

/**
 * Every seeded amount, and each sum a read could give, as numbers (cents,
 * dollars and stroops) and as strings: no caller other than the tipper or the
 * writer may receive one of them, under any key.
 */
const SEEDED_AMOUNTS: number[] = (() => {
  const cents = [
    ...ARTICLE_TIP_CENTS,
    ...PASSAGE_TIPS.map((p) => p.cents),
    ARTICLE_TOTAL_CENTS,
    2 * ARTICLE_TOTAL_CENTS,
    37 + 41,
    PASSAGE_TOTAL_CENTS,
    2 * ARTICLE_TOTAL_CENTS + PASSAGE_TOTAL_CENTS,
    NFT_TOTAL_CENTS,
  ]
  return [
    ...cents,
    ...cents.map((c) => c / 100),
    ...cents.map((c) => c * 200_000),
    Number(NFT_TOTAL_BASE_UNITS),
    Number(CHAIN_TOTAL),
    Number(CHAIN_REMAINING),
  ]
})()

async function seed(t: T) {
  const ids = await t.run(async (ctx) => {
    const { db } = ctx
    const user = (username: string, extra: Record<string, unknown> = {}) =>
      db.insert('users', {
        username,
        usernameLower: username,
        email: `${username}@example.test`,
        createdAt: T0,
        updatedAt: T0,
        ...extra,
      })
    const writer = await user('writer', {
      stellarAddress: WRITER_ADDRESS,
      stellarAddressVerifiedAt: T0,
    })
    const tipper = await user('tipper')
    const stranger = await user('stranger')
    // A writer with a published article of their own, on someone else's.
    const otherWriter = await user('otherwriter', {
      stellarAddress: TIPPER_ADDRESS,
      stellarAddressVerifiedAt: T0,
    })
    const article = (
      slug: string,
      authorId = writer,
      authorUsername = 'writer'
    ) =>
      db.insert('articles', {
        slug,
        title: `Article ${slug}`,
        excerpt: 'About words.',
        content: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'The words we keep.' }],
            },
          ],
        },
        published: true,
        publishedAt: T0,
        authorId,
        authorUsername,
        tipCount: 2,
        totalTipsUsd: ARTICLE_TOTAL_CENTS / 100,
        tags: ['words'],
        createdAt: T0,
        updatedAt: T0,
      })
    const minted = await article('minted')
    const open = await article('open')
    const elsewhere = await article('elsewhere', otherWriter, 'otherwriter')
    for (const articleId of [minted, open]) {
      for (const cents of ARTICLE_TIP_CENTS) {
        await db.insert('tips', {
          articleId,
          tipperId: tipper,
          authorId: writer,
          articleTitle: 'Words',
          articleSlug: 'words',
          amountUsd: cents / 100,
          amountCents: cents,
          expectedAmountStroops: String(cents * 200_000),
          stellarTxId: crypto.randomUUID(),
          status: 'CONFIRMED',
          verifiedAt: T0,
          createdAt: T0,
          updatedAt: T0,
        })
      }
      await db.insert('chainArticles', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        articleId,
        articleKey: (articleId === minted ? 'cd' : 'ef').repeat(32),
        authorAddress: WRITER_ADDRESS,
        contentHash: '12'.repeat(32),
        arweaveId: '34'.repeat(32),
        contentVersion: 1,
        splits: [],
        totals: { [TOKEN]: CHAIN_TOTAL },
        status: 'REGISTERED',
        updatedAt: T0,
      })
    }
    const highlight = await db.insert('highlights', {
      articleId: open,
      userId: tipper,
      articleTitle: 'Words',
      articleSlug: 'open',
      articleAuthor: 'writer',
      text: 'The words we keep.',
      startOffset: 0,
      endOffset: 18,
      startContainerPath: '0',
      endContainerPath: '0',
      highlightId: PASSAGE,
      isPublic: true,
      createdAt: T0,
      updatedAt: T0,
    })
    for (const passage of PASSAGE_TIPS) {
      await db.insert('highlightTips', {
        highlightId: passage.highlightId,
        articleId: open,
        tipperId: tipper,
        authorId: writer,
        highlightText: `Passage ${passage.highlightId}`,
        articleTitle: 'Words',
        articleSlug: 'open',
        amountUsd: passage.cents / 100,
        amountCents: passage.cents,
        expectedAmountStroops: String(passage.cents * 200_000),
        stellarTxId: crypto.randomUUID(),
        stellarNetwork: 'TESTNET',
        stellarMemo: 'passage',
        startOffset: 0,
        endOffset: 18,
        status: 'CONFIRMED',
        verifiedAt: passage.at,
        createdAt: passage.at,
        processedAt: passage.at,
        updatedAt: passage.at,
      })
    }
    // A collectible row that holds both stored totals at mint.
    await db.insert('articleNFTs', {
      articleId: minted,
      tokenId: '3',
      metadataUrl: 'https://example.test/nft/3',
      mintedBy: writer,
      currentOwner: tipper,
      tipThreshold: 1000,
      totalTipsAtMint: NFT_TOTAL_CENTS,
      totalAtMintBaseUnits: NFT_TOTAL_BASE_UNITS,
      mintedAt: T0,
      updatedAt: T0,
    })
    await db.insert('chainConfig', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      coreContractId: CORE,
      nftContractId: NFT,
      tokenContractId: TOKEN,
      nftThreshold: THRESHOLD,
      nftThresholdToken: TOKEN,
      paused: { nft: false },
      refreshedAt: T0 - 60_000,
    })
    const submission = await db.insert('chainSubmissions', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      kind: 'tip',
      userId: tipper,
      contractId: CORE,
      requestId: 'tipper-request',
      clientRefs: [],
      maxTime: Math.floor(T0 / 1000) + 300,
      status: 'SUBMITTED',
      attempts: 1,
      related: [],
      createdAt: T0,
      updatedAt: T0,
    })
    const storageId = await ctx.storage.store(new Blob(['cover']))
    return {
      writer,
      tipper,
      stranger,
      otherWriter,
      minted,
      open,
      elsewhere,
      highlight,
      submission,
      storageId,
    }
  })
  return ids
}

type Ids = Awaited<ReturnType<typeof seed>>
type Caller = Pick<T, 'query' | 'action'>

const as = (t: T, userId: Id<'users'>) =>
  t.withIdentity({ subject: `${userId}|session` })

const page = { numItems: 20, cursor: null }

/** Every public query and action, called with this fixture's ids. */
const READS: Record<string, (c: Caller, ids: Ids) => Promise<unknown>> = {
  'articles.listArticles': (c) => c.query(api.articles.listArticles, {}),
  'articles.scanReadingRoomSearch': (c) =>
    c.query(api.articles.scanReadingRoomSearch, {
      search: 'words',
      paginationOpts: page,
    }),
  'articles.getRankingOrder': (c, ids) =>
    c.query(api.articles.getRankingOrder, {
      articleIds: [ids.minted, ids.open],
      view: 'trending',
      sort: 'most_tipped',
    }),
  'articles.loadReadingRoomSearchPage': (c, ids) =>
    c.query(api.articles.loadReadingRoomSearchPage, {
      ids: [ids.minted, ids.open],
    }),
  'articles.loadReadingRoomWriterOptions': (c, ids) =>
    c.query(api.articles.loadReadingRoomWriterOptions, {
      ids: [ids.minted, ids.open],
    }),
  'articles.getReadNextArticles': (c, ids) =>
    c.query(api.articles.getReadNextArticles, { articleId: ids.minted }),
  'articles.listBrowseTags': (c) => c.query(api.articles.listBrowseTags, {}),
  'articles.listBrowseAuthors': (c) =>
    c.query(api.articles.listBrowseAuthors, {}),
  'articles.getContinueReadingArticle': (c, ids) =>
    c.query(api.articles.getContinueReadingArticle, { ids: [ids.minted] }),
  'articles.getArticleBySlug': async (c) => [
    await c.query(api.articles.getArticleBySlug, {
      username: 'writer',
      slug: 'minted',
    }),
    await c.query(api.articles.getArticleBySlug, {
      username: 'writer',
      slug: 'open',
    }),
  ],
  'articles.listSitemapEntries': (c) =>
    c.query(api.articles.listSitemapEntries, { paginationOpts: page }),
  'articles.getArticleById': (c, ids) =>
    c.query(api.articles.getArticleById, { id: ids.minted }),
  'articles.getUserDrafts': (c) => c.query(api.articles.getUserDrafts, {}),
  'articles.getCreatorRecentWork': (c) =>
    c.query(api.articles.getCreatorRecentWork, {}),
  'articles.getCreatorWorkspaceSummary': (c) =>
    c.query(api.articles.getCreatorWorkspaceSummary, {}),
  'chain/articles.getRegistration': (c, ids) =>
    c.query(api.chain.articles.getRegistration, { articleId: ids.minted }),
  'chain/articles.getArticleTipAvailability': (c, ids) =>
    c.query(api.chain.articles.getArticleTipAvailability, {
      articleId: ids.minted,
    }),
  'chain/config.getChainConfig': (c) =>
    c.query(api.chain.config.getChainConfig, {}),
  'chain/indexer.getIndexerStatus': (c) =>
    c.query(api.chain.indexer.getIndexerStatus, {}),
  'chain/review.getFlaggedTips': (c) =>
    c.query(api.chain.review.getFlaggedTips, {}),
  'chain/settlerStatus.getSettlerFreshness': (c) =>
    c.query(api.chain.settlerStatus.getSettlerFreshness, {}),
  'chain/submissions.getSubmissionStatus': (c, ids) =>
    c.query(api.chain.submissions.getSubmissionStatus, {
      submissionId: ids.submission,
    }),
  'chain/tabOutside.getOutsideTabActivity': (c) =>
    c.query(api.chain.tabOutside.getOutsideTabActivity, {}),
  'chain/tabReadiness.getTabReadiness': (c) =>
    c.query(api.chain.tabReadiness.getTabReadiness, {}),
  'chain/tabReconcile.getStaleReserves': (c) =>
    c.query(api.chain.tabReconcile.getStaleReserves, {}),
  'handles.checkHandle': (c) =>
    c.query(api.handles.checkHandle, { handle: 'writer' }),
  'handles.suggestHandle': (c) => c.query(api.handles.suggestHandle, {}),
  'highlightTips.getByTipper': (c) =>
    c.query(api.highlightTips.getByTipper, {}),
  'highlightTips.listMySent': (c) =>
    c.query(api.highlightTips.listMySent, { paginationOpts: page }),
  'highlightTips.getByAuthor': (c) =>
    c.query(api.highlightTips.getByAuthor, {}),
  'highlightTips.listMyReceived': (c) =>
    c.query(api.highlightTips.listMyReceived, { paginationOpts: page }),
  'highlightTips.getArticleStats': (c, ids) =>
    c.query(api.highlightTips.getArticleStats, { articleId: ids.open }),
  'highlights.getArticleHighlights': (c, ids) =>
    c.query(api.highlights.getArticleHighlights, { articleId: ids.open }),
  'highlights.getUserHighlights': (c, ids) =>
    c.query(api.highlights.getUserHighlights, { userId: ids.tipper }),
  'highlights.getPassageContext': (c, ids) =>
    c.query(api.highlights.getPassageContext, { id: ids.highlight }),
  'nfts.getNFTsByOwner': (c, ids) =>
    c.query(api.nfts.getNFTsByOwner, { ownerId: ids.tipper }),
  'nfts.getNFTsByOwnerPaginated': (c, ids) =>
    c.query(api.nfts.getNFTsByOwnerPaginated, { ownerId: ids.tipper }),
  'nfts.getNFTByArticle': async (c, ids) => [
    await c.query(api.nfts.getNFTByArticle, { articleId: ids.minted }),
    await c.query(api.nfts.getNFTByArticle, { articleId: ids.open }),
  ],
  'nfts.getUserMintedNFTs': (c, ids) =>
    c.query(api.nfts.getUserMintedNFTs, { userId: ids.writer }),
  'nfts.getUserMintedNFTsPaginated': (c, ids) =>
    c.query(api.nfts.getUserMintedNFTsPaginated, { userId: ids.writer }),
  'nftsV2.getMintEligibility': (c, ids) =>
    c.action(api.nftsV2.getMintEligibility, { articleId: ids.open }),
  'nftsV2.getMintProgress': async (c, ids) => [
    await c.query(api.nftsV2.getMintProgress, { articleId: ids.minted }),
    await c.query(api.nftsV2.getMintProgress, { articleId: ids.open }),
  ],
  'nftsV2.getNftSubmissionStatus': (c, ids) =>
    c.query(api.nftsV2.getNftSubmissionStatus, {
      submissionId: ids.submission,
    }),
  'nftsV2.getTokenMetadata': (c) =>
    c.query(api.nftsV2.getTokenMetadata, { tokenId: 3 }),
  'permanentStorage.isEnabled': (c) =>
    c.query(api.permanentStorage.isEnabled, {}),
  'publicRoutes.resolvePublicRoute': (c) =>
    c.query(api.publicRoutes.resolvePublicRoute, {
      username: 'writer',
      slug: 'open',
    }),
  'publicRoutes.publicRouteExists': (c) =>
    c.query(api.publicRoutes.publicRouteExists, {
      username: 'writer',
      slug: 'open',
    }),
  'tabActivity.getTabSettlement': (c) =>
    c.query(api.tabActivity.getTabSettlement, {}),
  'tabActivity.getMyTabTips': (c) => c.query(api.tabActivity.getMyTabTips, {}),
  'tabActivity.getMyTabEarnings': (c) =>
    c.query(api.tabActivity.getMyTabEarnings, {}),
  'tabActivity.getMyWaitingTabTips': (c) =>
    c.query(api.tabActivity.getMyWaitingTabTips, {}),
  'tabs.getMyTab': (c) => c.query(api.tabs.getMyTab, {}),
  'tabs.getWriterPending': (c) => c.query(api.tabs.getWriterPending, {}),
  'tabs.getLatestVouchersForWriter': (c) =>
    c.query(api.tabs.getLatestVouchersForWriter, {}),
  'tips.getUserSentTips': (c) => c.query(api.tips.getUserSentTips, {}),
  'tips.listMySentTips': (c) =>
    c.query(api.tips.listMySentTips, { paginationOpts: page }),
  'tips.getUserReceivedTips': (c) => c.query(api.tips.getUserReceivedTips, {}),
  'tips.listMyReceivedTips': (c) =>
    c.query(api.tips.listMyReceivedTips, { paginationOpts: page }),
  'tips.getAuthorEarnings': (c) => c.query(api.tips.getAuthorEarnings, {}),
  'tips.getMyEarningsSummary': (c) =>
    c.query(api.tips.getMyEarningsSummary, {}),
  'tipsV2.getTipStatus': (c, ids) =>
    c.query(api.tipsV2.getTipStatus, { submissionId: ids.submission }),
  'tipsV2.getTipEligibility': (c, ids) =>
    c.query(api.tipsV2.getTipEligibility, { articleId: ids.open }),
  'uploads.getFileUrl': (c, ids) =>
    c.query(api.uploads.getFileUrl, { storageId: ids.storageId }),
  'uploads.getUserUploads': (c) => c.query(api.uploads.getUserUploads, {}),
  'users.getCurrentUser': (c) => c.query(api.users.getCurrentUser, {}),
  'users.getUserByUsername': (c) =>
    c.query(api.users.getUserByUsername, { username: 'writer' }),
  'users.isUsernameAvailable': (c) =>
    c.query(api.users.isUsernameAvailable, { username: 'writer' }),
  'users.getUserStats': (c, ids) =>
    c.query(api.users.getUserStats, { userId: ids.writer }),
  'walletLink.getMyWalletLink': (c) =>
    c.query(api.walletLink.getMyWalletLink, {}),
  'xlmPrice.getCachedXlmPrice': (c) =>
    c.query(api.xlmPrice.getCachedXlmPrice, {}),
}

/** Public functions left out of the table, each with the reason. */
const NOT_CALLED: Record<string, string> = {
  'uploadIngress.issueTicket':
    'A Node action that returns an upload URL and token to a signed-in user; it reads no tip row.',
}

/** `module.name` of every public query and action, from the source. */
function publicFunctions(): string[] {
  const names: string[] = []
  for (const [path, source] of Object.entries(sources)) {
    if (path.includes('/_generated/')) continue
    const file = path.replace('../../convex/', '').replace(/\.ts$/, '')
    for (const m of source.matchAll(
      /^export const (\w+) = (query|action)\(/gm
    )) {
      names.push(`${file}.${m[1]}`)
    }
  }
  return names.sort()
}

/**
 * Keys that name an amount: a tip's value, a total, earnings, a balance, or
 * the gap to a threshold (which gives the total). A key counts only when it
 * holds a non-zero number or decimal string, or a record of them; null holds
 * nothing. Every seeded tip and total is non-zero, so zero is never one of
 * them: it is a caller's own empty figure (their earnings summary).
 */
const AMOUNT_KEY =
  /amount|^total(?!Pages$)|earn|cents|usd|baseunits|stroops|gross|^remaining$|balance|outstanding|^available$|cumulative|paidonchain|net$/i

/** Keys that match the pattern but are no tip amount, per read. */
const NOT_AN_AMOUNT: Record<string, { keys: string[]; reason: string }> = {
  'highlightTips.getArticleStats': {
    keys: ['totalTips'],
    reason: 'the number of passage tips',
  },
  'articles.listArticles': {
    keys: ['total'],
    reason: 'the number of listed articles',
  },
  'nfts.getNFTsByOwnerPaginated': {
    keys: ['total'],
    reason: 'the number of NFT rows',
  },
  'nfts.getUserMintedNFTsPaginated': {
    keys: ['total'],
    reason: 'the number of NFT rows',
  },
  'tipsV2.getTipEligibility': {
    keys: ['minTipBaseUnits', 'minTipCents', 'priceUsd'],
    reason: 'the contract minimum and the market price, not a tip',
  },
  'xlmPrice.getCachedXlmPrice': {
    keys: ['priceUsd'],
    reason: 'the market price, not a tip',
  },
}

function holdsAmount(value: unknown): boolean {
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    return /^-?\d+(\.\d+)?$/.test(value) && Number(value) !== 0
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.values(value).some(holdsAmount)
  }
  return false
}

/** `path: value` of every amount field in the answer, at any depth. */
function amountsIn(read: string, value: unknown, path = ''): string[] {
  if (!value || typeof value !== 'object') return []
  const allowed = NOT_AN_AMOUNT[read]?.keys ?? []
  return Object.entries(value).flatMap(([key, inner]) => {
    const at = path ? `${path}.${key}` : key
    const own =
      AMOUNT_KEY.test(key) && !allowed.includes(key) && holdsAmount(inner)
        ? [`${at}: ${JSON.stringify(inner)}`]
        : []
    return [...own, ...amountsIn(read, inner, at)]
  })
}

/**
 * `path: value` of every leaf that equals a seeded amount (or a sum of them,
 * in cents, dollars or stroops, as a number or a decimal string), whatever
 * its key. Exact values only: an id or a timestamp that holds the same
 * digits is not one.
 */
function seededValuesIn(value: unknown, path = ''): string[] {
  if (typeof value === 'number' || typeof value === 'string') {
    const n =
      typeof value === 'number'
        ? value
        : /^-?\d+(\.\d+)?$/.test(value)
          ? Number(value)
          : NaN
    return SEEDED_AMOUNTS.includes(n)
      ? [`${path}: ${JSON.stringify(value)}`]
      : []
  }
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([key, inner]) =>
    seededValuesIn(inner, path ? `${path}.${key}` : key)
  )
}

/** The answer, or the error's message: an error carries no amount. */
async function answer(read: Promise<unknown>) {
  return read.then(
    (value) => ({ value }),
    (error: unknown) => ({ error: String(error) })
  )
}

test('the read table names every public query and action', () => {
  expect([...Object.keys(READS), ...Object.keys(NOT_CALLED)].sort()).toEqual(
    publicFunctions()
  )
})

describe('no public read gives a tip amount to someone else (#1021)', () => {
  // The writer of another article is a writer too, but not of these tips.
  const CALLERS = {
    'signed out': () => null,
    'a third user': (ids: Ids) => ids.stranger,
    'the writer of another article': (ids: Ids) => ids.otherWriter,
  } as const
  for (const [who, userOf] of Object.entries(CALLERS)) {
    test(`every public read, ${who}`, async () => {
      const t = convexTest(schema, modules)
      const ids = await seed(t)
      const userId = userOf(ids)
      const caller: Caller = userId ? as(t, userId) : t
      const byKey: Record<string, string[]> = {}
      const byValue: Record<string, string[]> = {}
      for (const [read, call] of Object.entries(READS)) {
        const result = await answer(call(caller, ids))
        const amounts = amountsIn(read, result)
        if (amounts.length > 0) byKey[read] = amounts
        const values = seededValuesIn(result)
        if (values.length > 0) byValue[read] = values
      }
      expect(byKey).toEqual({})
      expect(byValue).toEqual({})
    })
  }

  test('the tipper reads no total of other tips', async () => {
    const t = convexTest(schema, modules)
    const ids = await seed(t)
    const tipper = as(t, ids.tipper)
    for (const read of [
      'articles.getArticleBySlug',
      'highlightTips.getArticleStats',
      'nfts.getNFTByArticle',
      'nftsV2.getMintProgress',
      'users.getUserStats',
    ]) {
      const result = await READS[read]!(tipper, ids)
      expect(amountsIn(read, result), read).toEqual([])
      expect(seededValuesIn(result), read).toEqual([])
    }
  })

  test('the checker finds an amount at any depth', () => {
    expect(
      amountsIn('x', { a: [{ b: { totalAmountCents: 5 } }], total: null })
    ).toEqual(['a.0.b.totalAmountCents: 5'])
    expect(amountsIn('x', { grossBaseUnits: { [TOKEN]: '10' } })).toEqual([
      `grossBaseUnits: {"${TOKEN}":"10"}`,
    ])
    expect(amountsIn('x', { available: true })).toEqual([])
    expect(amountsIn('x', { estimatedUsd: 0, earnedStroops: '0' })).toEqual([])
    // `totalTips` is a count only where a read says so.
    expect(amountsIn('x', { totalTips: 1613 })).toEqual(['totalTips: 1613'])
    expect(
      amountsIn('highlightTips.getArticleStats', { totalTips: 4 })
    ).toEqual([])
  })

  test('the value check finds a seeded amount under any key', () => {
    expect(
      seededValuesIn({ a: [{ value: 1009 }], b: '10.09', c: 'CHAIN' })
    ).toEqual(['a.0.value: 1009', 'b: "10.09"'])
    expect(seededValuesIn({ when: T0, id: 'k17abc1009', count: 4 })).toEqual([])
    expect(seededValuesIn({ x: CHAIN_REMAINING, y: 15.6 })).toEqual([
      `x: "${CHAIN_REMAINING}"`,
      'y: 15.6',
    ])
  })

  test('reader passage stats expose only public counts and passage details', async () => {
    const t = convexTest(schema, modules)
    const ids = await seed(t)
    const passage = (highlightId: string, tipCount: number) => ({
      highlightId,
      text: `Passage ${highlightId}`,
      startOffset: 0,
      endOffset: 18,
      tipCount,
      totalAmountCents: null,
      grossBaseUnits: null,
    })
    const all = {
      totalTips: 4,
      uniqueTippers: 1,
      byVersion: { v1: 4, v2: 0 },
      complete: true,
      totalAmountCents: null,
      totalAmountUsd: null,
      grossBaseUnits: null,
      topHighlights: [passage('PA', 2), passage('PC', 1), passage('PB', 1)],
    }
    const readers: Caller[] = [t, as(t, ids.stranger), as(t, ids.tipper)]
    for (const reader of readers) {
      expect(
        await reader.query(api.highlightTips.getArticleStats, {
          articleId: ids.open,
        })
      ).toStrictEqual(all)
      expect(
        await reader.query(api.highlightTips.getArticleStats, {
          articleId: ids.open,
          sinceMs: T0 - 200,
        })
      ).toStrictEqual({
        ...all,
        totalTips: 1,
        byVersion: { v1: 1, v2: 0 },
        topHighlights: [passage('PC', 1)],
      })
    }
  })

  test('reader mint progress exposes only the public fields before and after minting', async () => {
    const t = convexTest(schema, modules)
    const ids = await seed(t)
    const nftId = await t.run(async (ctx) => {
      const nft = await ctx.db
        .query('articleNFTs')
        .withIndex('by_article', (q) => q.eq('articleId', ids.minted))
        .unique()
      if (!nft) throw new Error('Missing seeded collectible')
      await ctx.db.patch(nft._id, {
        contractVersion: 'v2',
        chainEpoch: EPOCH,
        contractAddress: NFT,
        ownerAddress: TIPPER_ADDRESS,
      })
      return nft._id
    })
    const open = {
      state: 'NOT_MINTED',
      network: 'TESTNET',
      articleId: ids.open,
      nftContractId: NFT,
      thresholdToken: TOKEN,
      threshold: THRESHOLD,
      total: null,
      remaining: null,
      reached: false,
      paused: false,
      tokenId: null,
      nftId: null,
      ownerAddress: null,
      configRefreshedAt: T0 - 60_000,
      chainArticleUpdatedAt: T0,
    }
    const readers: Caller[] = [t, as(t, ids.stranger), as(t, ids.tipper)]
    for (const reader of readers) {
      expect(
        await reader.query(api.nftsV2.getMintProgress, {
          articleId: ids.open,
        })
      ).toStrictEqual(open)
      expect(
        await reader.query(api.nftsV2.getMintProgress, {
          articleId: ids.minted,
        })
      ).toStrictEqual({
        ...open,
        state: 'MINTED',
        articleId: ids.minted,
        thresholdToken: null,
        threshold: null,
        reached: null,
        tokenId: 3,
        nftId,
        ownerAddress: TIPPER_ADDRESS,
        chainArticleUpdatedAt: null,
      })
    }
  })

  test('readers get the top passages by count, ties newest first; the writer by amount', async () => {
    const t = convexTest(schema, modules)
    const ids = await seed(t)
    const order = async (c: Caller) =>
      (
        await c.query(api.highlightTips.getArticleStats, {
          articleId: ids.open,
        })
      ).topHighlights.map((h) => [h.highlightId, h.tipCount])
    for (const caller of [
      t,
      as(t, ids.stranger),
      as(t, ids.tipper),
      as(t, ids.otherWriter),
    ]) {
      expect(await order(caller)).toEqual([
        ['PA', 2],
        ['PC', 1],
        ['PB', 1],
      ])
    }
    expect(await order(as(t, ids.writer))).toEqual([
      ['PB', 1],
      ['PC', 1],
      ['PA', 2],
    ])
  })

  // The aggregates that carry amounts and that no screen reads are internal:
  // no caller of the public API reaches them.
  test.each([
    ['tips.getArticleTipStats', tips.getArticleTipStats],
    ['tips.getArticleTips', tips.getArticleTips],
    ['tips.listArticleTips', tips.listArticleTips],
    ['highlightTips.getByHighlight', highlightTips.getByHighlight],
    ['highlightTips.getByArticle', highlightTips.getByArticle],
  ])('%s is internal', (_name, fn) => {
    const visibility = fn as unknown as {
      isPublic?: boolean
      isInternal?: boolean
    }
    expect(visibility.isPublic).toBeUndefined()
    expect(visibility.isInternal).toBe(true)
  })

  test('highlights.getUserHighlightsWithTips is gone', async () => {
    const highlights = await import('../../convex/highlights')
    expect('getUserHighlightsWithTips' in highlights).toBe(false)
  })
})

describe('the tipper and the writer keep exact amounts (#1021)', () => {
  const articleCents = [...ARTICLE_TIP_CENTS, ...ARTICLE_TIP_CENTS]
  const passageCents = PASSAGE_TIPS.map((p) => p.cents).sort((a, b) => a - b)

  test('the tipper reads each sent tip with its amount', async () => {
    const t = convexTest(schema, modules)
    const ids = await seed(t)
    const tipper = as(t, ids.tipper)
    const cents = (rows: { amountCents: number }[]) =>
      rows.map((r) => r.amountCents).sort((a, b) => a - b)
    expect(cents(await tipper.query(api.tips.getUserSentTips, {}))).toEqual(
      [...articleCents].sort((a, b) => a - b)
    )
    expect(
      cents(
        (await tipper.query(api.tips.listMySentTips, { paginationOpts: page }))
          .page
      )
    ).toEqual([...articleCents].sort((a, b) => a - b))
    expect(
      cents(await tipper.query(api.highlightTips.getByTipper, {}))
    ).toEqual(passageCents)
    expect(
      cents(
        (
          await tipper.query(api.highlightTips.listMySent, {
            paginationOpts: page,
          })
        ).page
      )
    ).toEqual(passageCents)
  })

  test('the writer reads received tips, totals and progress with amounts', async () => {
    const t = convexTest(schema, modules)
    const ids = await seed(t)
    const writer = as(t, ids.writer)
    const cents = (rows: { amountCents: number }[]) =>
      rows.map((r) => r.amountCents).sort((a, b) => a - b)
    const sorted = [...articleCents].sort((a, b) => a - b)
    expect(cents(await writer.query(api.tips.getUserReceivedTips, {}))).toEqual(
      sorted
    )
    expect(
      cents(
        (
          await writer.query(api.tips.listMyReceivedTips, {
            paginationOpts: page,
          })
        ).page
      )
    ).toEqual(sorted)
    expect(
      cents(await writer.query(api.highlightTips.getByAuthor, {}))
    ).toEqual(passageCents)
    expect(
      cents(
        (
          await writer.query(api.highlightTips.listMyReceived, {
            paginationOpts: page,
          })
        ).page
      )
    ).toEqual(passageCents)

    // The article page's figures.
    const article = await writer.query(api.articles.getArticleBySlug, {
      username: 'writer',
      slug: 'open',
    })
    expect(article?.tipStats).toEqual({
      count: 2,
      total: ARTICLE_TOTAL_CENTS / 100,
      complete: true,
    })
    // The stored total stays out even for the writer: no client reads it.
    expect(article).not.toHaveProperty('totalTipsUsd')

    // The passage figures.
    expect(
      await writer.query(api.highlightTips.getArticleStats, {
        articleId: ids.open,
      })
    ).toMatchObject({
      totalTips: 4,
      totalAmountCents: PASSAGE_TOTAL_CENTS,
      totalAmountUsd: PASSAGE_TOTAL_CENTS / 100,
      topHighlights: [
        { highlightId: 'PB', tipCount: 1, totalAmountCents: 1009 },
        { highlightId: 'PC', tipCount: 1, totalAmountCents: 229 },
        { highlightId: 'PA', tipCount: 2, totalAmountCents: 78 },
      ],
    })

    // The user's own stats, and the collectible progress.
    expect(
      await writer.query(api.users.getUserStats, { userId: ids.writer })
    ).toMatchObject({
      tipsReceivedCount: 4,
      totalEarnings: (2 * ARTICLE_TOTAL_CENTS) / 100,
    })
    expect(
      await writer.query(api.nftsV2.getMintProgress, { articleId: ids.open })
    ).toMatchObject({
      state: 'NOT_MINTED',
      threshold: THRESHOLD,
      total: CHAIN_TOTAL,
      remaining: CHAIN_REMAINING,
      reached: false,
    })

    // The earnings summary: the writer's 97.5% of the paid v1 tips.
    expect(await writer.query(api.tips.getMyEarningsSummary, {})).toMatchObject(
      {
        tipCount: 8,
        estimatedUsd:
          ((2 * ARTICLE_TOTAL_CENTS + PASSAGE_TOTAL_CENTS) * 0.975) / 100,
      }
    )
  })

  test('readers get the same counts and states without the amounts', async () => {
    const t = convexTest(schema, modules)
    const ids = await seed(t)
    const article = await t.query(api.articles.getArticleBySlug, {
      username: 'writer',
      slug: 'open',
    })
    expect(article?.tipStats).toEqual({ count: 2, complete: true })
    expect(
      await t.query(api.users.getUserStats, { userId: ids.writer })
    ).toEqual({ articleCount: 2, tipsReceivedCount: 4 })
    expect(
      await t.query(api.nftsV2.getMintProgress, { articleId: ids.open })
    ).toMatchObject({
      state: 'NOT_MINTED',
      threshold: THRESHOLD,
      total: null,
      remaining: null,
      reached: false,
    })
    // The minted answer, exactly: no total, no total at mint, no band.
    expect(
      await t.query(api.nfts.getNFTByArticle, { articleId: ids.minted })
    ).toEqual({
      _id: expect.any(String),
      _creationTime: expect.any(Number),
      articleId: ids.minted,
      tokenId: '3',
      metadataUrl: 'https://example.test/nft/3',
      mintedBy: ids.writer,
      currentOwner: ids.tipper,
      tipThreshold: 1000,
      mintedAt: new Date(T0).toISOString(),
      updatedAt: T0,
      contractVersion: 'v1',
      recordLabel: 'v1 record',
      isMinted: true,
      isEligible: true,
      owner: 'tipper',
      transferCount: 0,
      ownerInfo: { id: ids.tipper, username: 'tipper', stellarAddress: null },
      minterInfo: { id: ids.writer, username: 'writer' },
    })
    expect(
      await t.query(api.nfts.getNFTByArticle, { articleId: ids.open })
    ).toEqual({
      // $7.80 of verified tips, below the $10 v1 threshold.
      isMinted: false,
      isEligible: false,
      tipThreshold: 1000,
      transferCount: 0,
    })
  })

  test('the internal aggregates keep their amounts for backend use', async () => {
    const t = convexTest(schema, modules)
    const ids = await seed(t)
    expect(
      await t.query(internal.tips.getArticleTipStats, { articleId: ids.open })
    ).toMatchObject({
      totalTips: 2,
      totalAmountUsd: ARTICLE_TOTAL_CENTS / 100,
    })
    expect(
      await t.query(internal.highlightTips.getByHighlight, {
        highlightId: PASSAGE,
      })
    ).toMatchObject({ tipCount: 2, totalAmountCents: 78 })
  })
})
