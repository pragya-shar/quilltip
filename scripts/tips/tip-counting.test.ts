/// <reference types="vite/client" />
// One rule for which tips count (#712): every figure a reader or a writer
// sees counts the rows `countsAsPaid` accepts. The figures that differ on
// purpose keep their own rule (docs/architecture/v2/06-app-integration.md,
// "Which tips count").
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { AGGREGATE_LIMIT, countsAsPaid } from '../../convex/lib/tipReads'
import { AUTHOR, CORE, TIPPER, TOKEN } from '../chain/fixtures'

const modules = import.meta.glob('../../convex/**/*.ts')

const T0 = Date.UTC(2026, 11, 1, 12, 0, 0)
const VERIFIED = {
  stellarAddressVerifiedAt: T0,
  stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
}
const PASSAGE = 'p'.repeat(64)

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  const env = {
    STELLAR_NETWORK: 'TESTNET',
    CHAIN_V2_ENABLED: 'true',
    CHAIN_EPOCH: 'testnet-test',
    CORE_CONTRACT_ID: CORE,
    TOKEN_CONTRACT_ID: TOKEN,
  }
  for (const [k, value] of Object.entries(env)) vi.stubEnv(k, value)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

const newTest = () => convexTest(schema, modules)
type T = ReturnType<typeof newTest>

async function seed(t: T) {
  return t.run(async ({ db }) => {
    const now = Date.now()
    const authorId = await db.insert('users', {
      username: 'writer',
      email: 'writer@example.test',
      stellarAddress: AUTHOR,
      ...VERIFIED,
      createdAt: now,
      updatedAt: now,
    })
    const readerId = await db.insert('users', {
      username: 'reader',
      email: 'reader@example.test',
      stellarAddress: TIPPER,
      ...VERIFIED,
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
    await db.insert('highlights', {
      articleId,
      userId: readerId,
      articleTitle: 'Words',
      articleSlug: 'words',
      articleAuthor: 'writer',
      text: 'words',
      startOffset: 0,
      endOffset: 5,
      startContainerPath: '0',
      endContainerPath: '0',
      highlightId: PASSAGE,
      isPublic: true,
      createdAt: now,
      updatedAt: now,
    })
    return { authorId, readerId, articleId }
  })
}

type Seeded = Awaited<ReturnType<typeof seed>>
type Table = 'tips' | 'highlightTips'

/** One tip row as each kind and status stores it. */
type Kind = {
  name: string
  cents: number
  status: string
  contractVersion?: 'v1' | 'v2'
  channel?: 'direct' | 'batch' | 'tab'
  verified?: boolean
  needsReview?: boolean
  reviewResolution?: 'credit_decoded' | 'no_credit'
  earningsApplied?: boolean
}

/** Every kind and status, with a distinct amount so a total names its rows. */
const KINDS: Kind[] = [
  { name: 'v1 confirmed', cents: 1, status: 'CONFIRMED', verified: true },
  { name: 'v1 confirmed, never verified', cents: 2, status: 'CONFIRMED' },
  { name: 'v1 pending', cents: 4, status: 'PENDING' },
  { name: 'v1 failed', cents: 8, status: 'FAILED' },
  { name: 'v1 unverified legacy', cents: 16, status: 'UNVERIFIED' },
  {
    name: 'v2 confirmed',
    cents: 32,
    status: 'CONFIRMED',
    contractVersion: 'v2',
    channel: 'direct',
    verified: true,
  },
  {
    name: 'v2 batch confirmed',
    cents: 64,
    status: 'CONFIRMED',
    contractVersion: 'v2',
    channel: 'batch',
    verified: true,
  },
  {
    name: 'v2 mismatch, paid',
    cents: 128,
    status: 'MISMATCH',
    contractVersion: 'v2',
    channel: 'direct',
    verified: true,
  },
  {
    name: 'v2 mismatch, needs review',
    cents: 256,
    status: 'MISMATCH',
    contractVersion: 'v2',
    channel: 'direct',
    verified: true,
    needsReview: true,
  },
  {
    name: 'v2 mismatch, resolved credit_decoded',
    cents: 512,
    status: 'MISMATCH',
    contractVersion: 'v2',
    channel: 'direct',
    verified: true,
    reviewResolution: 'credit_decoded',
  },
  {
    name: 'v2 mismatch, resolved no_credit',
    cents: 1024,
    status: 'MISMATCH',
    contractVersion: 'v2',
    channel: 'direct',
    verified: true,
    reviewResolution: 'no_credit',
  },
  ...(['PREPARED', 'SUBMITTED', 'FAILED', 'EXPIRED'] as const).map(
    (status, i): Kind => ({
      name: `v2 ${status.toLowerCase()}`,
      cents: 2048 * 2 ** i,
      status,
      contractVersion: 'v2',
      channel: 'direct',
    })
  ),
  {
    name: 'tab settled',
    cents: 32768,
    status: 'SETTLED',
    contractVersion: 'v2',
    channel: 'tab',
    earningsApplied: true,
  },
  {
    name: 'tab settled, credit not applied yet',
    cents: 65536,
    status: 'SETTLED',
    contractVersion: 'v2',
    channel: 'tab',
  },
  {
    name: 'tab partly paid',
    cents: 131072,
    status: 'SHORTFALL',
    contractVersion: 'v2',
    channel: 'tab',
    earningsApplied: true,
  },
  ...(['ACCEPTED', 'UNPAID', 'VOID_RESET', 'PREPARED', 'EXPIRED'] as const).map(
    (status, i): Kind => ({
      name: `tab ${status.toLowerCase()}`,
      cents: 262144 * 2 ** i,
      status,
      contractVersion: 'v2',
      channel: 'tab',
    })
  ),
]

/** The kinds `countsAsPaid` counts, named, so the test states the rule. */
const COUNTED = [
  'v1 confirmed',
  'v2 confirmed',
  'v2 batch confirmed',
  'v2 mismatch, paid',
  'v2 mismatch, resolved credit_decoded',
  'tab settled',
]

async function insertTip(
  t: T,
  s: Seeded,
  table: Table,
  kind: Kind,
  tipperId: Id<'users'> = s.readerId
) {
  return t.run(async ({ db }) => {
    const row = {
      articleId: s.articleId,
      tipperId,
      authorId: s.authorId,
      articleTitle: 'Words',
      articleSlug: 'words',
      amountUsd: kind.cents / 100,
      amountCents: kind.cents,
      stellarNetwork: 'TESTNET',
      status: kind.status,
      ...(kind.contractVersion
        ? { contractVersion: kind.contractVersion }
        : {}),
      ...(kind.channel ? { channel: kind.channel } : {}),
      ...(kind.verified ? { verifiedAt: T0 } : {}),
      ...(kind.needsReview ? { needsReview: true } : {}),
      ...(kind.reviewResolution
        ? { reviewResolution: kind.reviewResolution }
        : {}),
      ...(kind.earningsApplied ? { earningsAppliedAt: T0 } : {}),
      // A paid mismatch reached the writer's own linked address.
      ...(kind.status === 'MISMATCH' ? { onChainAuthorAddress: AUTHOR } : {}),
      createdAt: T0,
      updatedAt: T0,
    }
    return table === 'tips'
      ? db.insert('tips', row)
      : db.insert('highlightTips', {
          ...row,
          highlightId: PASSAGE,
          highlightText: 'words',
          startOffset: 0,
          endOffset: 5,
        })
  })
}

async function insertMany(t: T, s: Seeded, count: number, kind: Kind) {
  await t.run(async ({ db }) => {
    for (let i = 0; i < count; i += 1) {
      await db.insert('tips', {
        articleId: s.articleId,
        tipperId: s.readerId,
        authorId: s.authorId,
        articleTitle: 'Words',
        articleSlug: 'words',
        amountUsd: kind.cents / 100,
        amountCents: kind.cents,
        status: kind.status,
        ...(kind.verified ? { verifiedAt: T0 } : {}),
        createdAt: T0,
        updatedAt: T0,
      })
    }
  })
}

const sumCents = (names: string[]) =>
  KINDS.filter((k) => names.includes(k.name)).reduce((s, k) => s + k.cents, 0)

/** The article page's tip figures, as the writer reads them (with the total). */
async function articleStats(t: T, s: Seeded) {
  const article = await t
    .withIdentity({ subject: `${s.authorId}|session` })
    .query(api.articles.getArticleBySlug, { username: 'writer', slug: 'words' })
  return article!.tipStats
}

/** The passage stats as the writer reads them: amounts go to the writer only. */
function asWriter(t: T, s: Seeded) {
  return t.withIdentity({ subject: `${s.authorId}|session` })
}

/** One passage's figures (`highlightTips.getByHighlight`, internal). */
async function passageStats(t: T) {
  const one = await t.query(internal.highlightTips.getByHighlight, {
    highlightId: PASSAGE,
  })
  return {
    count: one.tipCount,
    totalUsd: one.totalAmountUsd,
    complete: one.complete,
  }
}

describe('one rule for which tips count (#712)', () => {
  it('the rule counts exactly the paid kinds', () => {
    const counted = KINDS.filter((k) =>
      countsAsPaid({
        status: k.status,
        contractVersion: k.contractVersion,
        channel: k.channel,
        verifiedAt: k.verified ? T0 : undefined,
        needsReview: k.needsReview,
        reviewResolution: k.reviewResolution,
        earningsAppliedAt: k.earningsApplied ? T0 : undefined,
      })
    ).map((k) => k.name)
    expect(counted).toEqual(COUNTED)
  })

  it('every article and passage figure counts the same rows as the lists', async () => {
    const t = newTest()
    const s = await seed(t)
    for (const kind of KINDS) {
      await insertTip(t, s, 'tips', kind)
      await insertTip(t, s, 'highlightTips', kind)
    }
    const cents = sumCents(COUNTED)
    const count = COUNTED.length

    // Article figures, article rows only.
    expect(await articleStats(t, s)).toEqual({
      count,
      total: cents / 100,
      complete: true,
    })
    expect(
      await t.query(internal.tips.getArticleTipStats, {
        articleId: s.articleId,
      })
    ).toMatchObject({
      totalTips: count,
      totalAmountUsd: cents / 100,
      complete: true,
    })
    const list = await t.query(internal.tips.getArticleTips, {
      articleId: s.articleId,
    })
    expect(list.map((tip) => tip.amountCents).sort((a, b) => a - b)).toEqual(
      KINDS.filter((k) => COUNTED.includes(k.name)).map((k) => k.cents)
    )
    const page = await t.query(internal.tips.listArticleTips, {
      articleId: s.articleId,
      paginationOpts: { numItems: 100, cursor: null },
    })
    expect(page.page).toHaveLength(count)

    // The writer's received list holds the same rows.
    const received = await t
      .withIdentity({ subject: `${s.authorId}|session` })
      .query(api.tips.getUserReceivedTips, {})
    expect(received).toHaveLength(count)

    // Passage figures, passage rows only.
    expect(
      await asWriter(t, s).query(api.highlightTips.getArticleStats, {
        articleId: s.articleId,
      })
    ).toMatchObject({ totalTips: count, totalAmountCents: cents })
    expect(
      await t.query(internal.highlightTips.getByHighlight, {
        highlightId: PASSAGE,
      })
    ).toMatchObject({ tipCount: count, totalAmountCents: cents })
    expect(
      await t.query(internal.highlightTips.getByArticle, {
        articleId: s.articleId,
      })
    ).toMatchObject([{ highlightId: PASSAGE, tipCount: count }])
    expect(await passageStats(t)).toEqual({
      count,
      totalUsd: cents / 100,
      complete: true,
    })
    const passagesReceived = await t
      .withIdentity({ subject: `${s.authorId}|session` })
      .query(api.highlightTips.getByAuthor, {})
    expect(passagesReceived).toHaveLength(count)
  })

  it('only a SETTLED tab tip counts, whatever else the row holds', () => {
    const statuses = [
      'PREPARED',
      'ACCEPTED',
      'SHORTFALL',
      'SETTLED',
      'UNPAID',
      'REJECTED',
      'VOID_RESET',
      'EXPIRED',
    ]
    // Credit applied and a verification time on every row: only the
    // status decides.
    const counted = statuses.filter((status) =>
      countsAsPaid({
        status,
        contractVersion: 'v2',
        channel: 'tab',
        verifiedAt: T0,
        earningsAppliedAt: T0,
      })
    )
    expect(counted).toEqual(['SETTLED'])
  })

  it('the live test article: 5 tips and $1.10 on the panel, the passage tip 1 and $0.10 in the heatmap', async () => {
    const t = newTest()
    const s = await seed(t)
    const row = (
      cents: number,
      status: string,
      channel: 'direct' | 'batch' | 'tab'
    ): Kind => ({
      name: `${channel} ${status} ${cents}`,
      cents,
      status,
      contractVersion: 'v2',
      channel,
      verified: channel !== 'tab',
      earningsApplied: status === 'SETTLED',
    })
    // The rows pinned on the live article (issue #712 acceptance record).
    await insertTip(t, s, 'tips', row(20, 'CONFIRMED', 'direct'))
    await insertTip(t, s, 'tips', row(10, 'CONFIRMED', 'batch'))
    await insertTip(t, s, 'tips', row(10, 'CONFIRMED', 'batch'))
    await insertTip(t, s, 'tips', row(40, 'SETTLED', 'tab'))
    await insertTip(t, s, 'tips', row(30, 'SETTLED', 'tab'))
    // The reader's refused 40-cent tab attempt.
    await insertTip(t, s, 'tips', row(40, 'PREPARED', 'tab'))
    await insertTip(t, s, 'highlightTips', row(10, 'CONFIRMED', 'direct'))

    // The panel's count and money line come from the same rows: article
    // tips only. The passage tip is the heatmap's figure on the same page.
    expect(await articleStats(t, s)).toEqual({
      count: 5,
      total: 1.1,
      complete: true,
    })
    expect(
      await t.query(internal.tips.getArticleTipStats, {
        articleId: s.articleId,
      })
    ).toMatchObject({
      totalTips: 5,
      totalAmountUsd: 1.1,
      uniqueTippers: 1,
      complete: true,
    })
    expect(
      await asWriter(t, s).query(api.highlightTips.getArticleStats, {
        articleId: s.articleId,
      })
    ).toMatchObject({
      totalTips: 1,
      totalAmountCents: 10,
      totalAmountUsd: 0.1,
      uniqueTippers: 1,
    })
    expect(
      await t.query(internal.highlightTips.getByArticle, {
        articleId: s.articleId,
      })
    ).toMatchObject([
      { highlightId: PASSAGE, tipCount: 1, totalAmountCents: 10 },
    ])
  })

  it('the figures that differ on purpose keep their own rule', async () => {
    const t = newTest()
    const s = await seed(t)
    for (const kind of KINDS) {
      await insertTip(t, s, 'tips', kind)
      await insertTip(t, s, 'highlightTips', kind)
    }
    // CONFIRMED with verifiedAt, article rows: v1 confirmed, v2 confirmed and
    // v2 batch confirmed.
    const verified = sumCents([
      'v1 confirmed',
      'v2 confirmed',
      'v2 batch confirmed',
    ])

    // The earnings summary keeps its own rule: the v1 rows by the v1 path
    // (one article and one passage tip), the v2 rows only once authorEarnings
    // credited them, which these seeded rows never were.
    const summary = await t
      .withIdentity({ subject: `${s.authorId}|session` })
      .query(api.tips.getMyEarningsSummary, {})
    expect(summary).toMatchObject({
      tipCount: 2,
      // The writer's 97.5% of the two 1-cent v1 tips.
      estimatedUsd: 0.0195,
      earnedStroops: '0',
      v2TipCount: 0,
      complete: true,
    })

    // Not shown on any screen; the total goes to the writer only.
    expect(
      await asWriter(t, s).query(api.users.getUserStats, {
        userId: s.authorId,
      })
    ).toMatchObject({ tipsReceivedCount: 3, totalEarnings: verified / 100 })
    const signedOut = await t.query(api.users.getUserStats, {
      userId: s.authorId,
    })
    expect(signedOut).toMatchObject({ tipsReceivedCount: 3 })
    expect(signedOut).not.toHaveProperty('totalEarnings')

    // The v1 collectible threshold ($10, 1000 cents) counts verified rows
    // only. The read returns whether it is reached, never the total.
    const nft = () =>
      t.query(api.nfts.getNFTByArticle, { articleId: s.articleId })
    expect(await nft()).toMatchObject({
      isMinted: false,
      isEligible: false,
      tipThreshold: 1000,
    })
    expect(await nft()).not.toHaveProperty('totalTips')
    // Unverified cents that would reach it do not count.
    await insertTip(t, s, 'tips', {
      name: 'v1 unverified, to the threshold',
      cents: 1000 - verified,
      status: 'CONFIRMED',
    })
    expect(await nft()).toMatchObject({ isEligible: false })
    // The same cents verified reach it.
    await insertTip(t, s, 'tips', {
      name: 'v1 verified, to the threshold',
      cents: 1000 - verified,
      status: 'CONFIRMED',
      verified: true,
    })
    expect(await nft()).toMatchObject({ isEligible: true })
  })

  it('above AGGREGATE_LIMIT rows the article figures are a lower bound', async () => {
    const t = newTest()
    const s = await seed(t)
    const v1 = KINDS[0]!
    await insertMany(t, s, AGGREGATE_LIMIT, v1)
    expect(await articleStats(t, s)).toEqual({
      count: AGGREGATE_LIMIT,
      total: (AGGREGATE_LIMIT * v1.cents) / 100,
      complete: true,
    })
    await insertMany(t, s, 1, v1)
    expect(await articleStats(t, s)).toEqual({
      count: AGGREGATE_LIMIT,
      total: (AGGREGATE_LIMIT * v1.cents) / 100,
      complete: false,
    })
    expect(
      await t.query(internal.tips.getArticleTipStats, {
        articleId: s.articleId,
      })
    ).toMatchObject({ totalTips: AGGREGATE_LIMIT, complete: false })
  }, 60_000)

  it('above AGGREGATE_LIMIT rows on one passage the passage stats are a lower bound', async () => {
    const t = newTest()
    const s = await seed(t)
    const v1 = KINDS[0]!
    const insertPassages = (count: number) =>
      t.run(async ({ db }) => {
        for (let i = 0; i < count; i += 1) {
          await db.insert('highlightTips', {
            highlightId: PASSAGE,
            articleId: s.articleId,
            tipperId: s.readerId,
            authorId: s.authorId,
            highlightText: 'words',
            articleTitle: 'Words',
            articleSlug: 'words',
            amountUsd: v1.cents / 100,
            amountCents: v1.cents,
            startOffset: 0,
            endOffset: 5,
            status: 'CONFIRMED',
            verifiedAt: T0,
            createdAt: T0,
            updatedAt: T0,
          })
        }
      })
    await insertPassages(AGGREGATE_LIMIT)
    expect(await passageStats(t)).toEqual({
      count: AGGREGATE_LIMIT,
      totalUsd: (AGGREGATE_LIMIT * v1.cents) / 100,
      complete: true,
    })
    await insertPassages(1)
    expect(await passageStats(t)).toEqual({
      count: AGGREGATE_LIMIT,
      totalUsd: (AGGREGATE_LIMIT * v1.cents) / 100,
      complete: false,
    })
  }, 60_000)

  it('a tipper whose only rows do not count is not a unique tipper', async () => {
    const t = newTest()
    const s = await seed(t)
    const other = await t.run(({ db }) =>
      db.insert('users', {
        username: 'other-reader',
        email: 'other-reader@example.test',
        createdAt: T0,
        updatedAt: T0,
      })
    )
    const byName = (name: string) => KINDS.find((k) => k.name === name)!
    for (const table of ['tips', 'highlightTips'] as const) {
      // The reader: counted rows.
      await insertTip(t, s, table, byName('v2 confirmed'))
      await insertTip(t, s, table, byName('tab settled'))
      // Another reader: only rows that do not count.
      await insertTip(t, s, table, byName('tab prepared'), other)
      await insertTip(t, s, table, byName('v2 mismatch, needs review'), other)
      await insertTip(t, s, table, byName('tab accepted'), other)
    }
    expect(
      await t.query(internal.tips.getArticleTipStats, {
        articleId: s.articleId,
      })
    ).toMatchObject({ totalTips: 2, uniqueTippers: 1 })
    expect(
      await t.query(api.highlightTips.getArticleStats, {
        articleId: s.articleId,
      })
    ).toMatchObject({ totalTips: 2, uniqueTippers: 1 })

    // A counted row by the other reader makes two.
    await insertTip(t, s, 'tips', byName('v2 confirmed'), other)
    expect(
      await t.query(internal.tips.getArticleTipStats, {
        articleId: s.articleId,
      })
    ).toMatchObject({ totalTips: 3, uniqueTippers: 2 })
  })
})
