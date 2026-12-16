/// <reference types="vite/client" />
// Tip from wallet (convex/walletTips.ts): the guest intent bound before
// signing, the observer-only receipt, and verified reconciliation through
// the shared v2 path (match, mismatch, replay, duplicate, orphan), projected
// once into the counts, the writer's activity and earnings, never a balance.
import { xdr } from '@stellar/stellar-sdk'
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  TIP_V2_ERROR_CODES,
  WALLET_PREPARE_RATE_LIMIT,
  highlightSource,
  prepareTips,
} from '../../convex/lib/chain/tipPrepare'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import { applyStoredTippedEvent } from '../../convex/lib/chain/submissionStore'
import { highlightIdHex } from '../../convex/lib/chain/ids'
import { observerKeyHash } from '../../convex/walletTips'
import type { PreparedWalletTip } from '../../convex/walletTips'
import {
  AUTHOR,
  CORE,
  TOKEN,
  fakeRpcFetch,
  seedAddress,
  successResponse,
  tippedEventXdr,
} from '../chain/fixtures'
import { rpcEventId } from '../chain/coreEvents'

const modules = import.meta.glob('../../convex/**/*.ts')

const PASSPHRASE = 'Test SDF Network ; September 2015'
const EPOCH = 'testnet-test'
const T0 = Date.UTC(2026, 11, 16, 12, 0, 0)
const PRICE = 0.25 // USD per XLM: 100 cents = 4 XLM.
const ARTICLE_KEY = '81'.repeat(32)
const SPLIT_KEY = '82'.repeat(32)
const HASH = 'a1'.repeat(32)
const HASH2 = 'b2'.repeat(32)
const GUEST = seedAddress(51)
const GUEST2 = seedAddress(52)
const COAUTHOR = seedAddress(31)
const KEY = 'c3'.repeat(32)
const KEY2 = 'd4'.repeat(32)
const VERIFIED = {
  stellarAddressVerifiedAt: T0,
  stellarAddressVerifiedNetwork: PASSPHRASE,
}
const HL_TEXT = 'The quick brown fox jumps over the lazy dog'
const HL_START = 120
const HL_END = HL_START + HL_TEXT.length
const BODY = `${'x'.repeat(HL_START)}${HL_TEXT} and then some more words.`

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  for (const [k, v] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    CHAIN_V2_ENABLED: 'true',
    WALLET_TIPS_ENABLED: 'true',
    CHAIN_EPOCH: EPOCH,
    CORE_CONTRACT_ID: CORE,
    TOKEN_CONTRACT_ID: TOKEN,
  }))
    vi.stubEnv(k, v)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const newWorld = () => convexTest(schema, modules)
type T = ReturnType<typeof newWorld>

async function seed(t: T, paused = false) {
  return t.run(async ({ db }) => {
    const now = Date.now()
    const user = (username: string, address?: string) =>
      db.insert('users', {
        username,
        name: username,
        email: `${username}@example.test`,
        ...(address ? { stellarAddress: address, ...VERIFIED } : {}),
        createdAt: now,
        updatedAt: now,
      })
    const authorId = await user('writer', AUTHOR)
    const readerId = await user('reader')
    const coauthorId = await user('coauthor', COAUTHOR)
    const article = (slug: string) =>
      db.insert('articles', {
        slug,
        title: slug,
        content: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: BODY }] },
          ],
        },
        published: true,
        authorId,
        authorUsername: 'writer',
        createdAt: now,
        updatedAt: now,
      })
    const articleId = await article('on-writing-well')
    const splitId = await article('split-two')
    const register = (
      id: Id<'articles'>,
      articleKey: string,
      splits: Array<{ recipient: string; bps: number }> = []
    ) =>
      db.insert('chainArticles', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        articleId: id,
        articleKey,
        authorAddress: AUTHOR,
        contentHash: 'ab'.repeat(32),
        contentVersion: 3,
        splits,
        totals: {},
        status: 'REGISTERED',
        updatedAt: now,
      })
    await register(articleId, ARTICLE_KEY)
    await register(splitId, SPLIT_KEY, [
      { recipient: AUTHOR, bps: 5_000 },
      { recipient: COAUTHOR, bps: 5_000 },
    ])
    // No TAB_CONTRACT_ID anywhere: the balance is not ready.
    await db.insert('chainConfig', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      coreContractId: CORE,
      tokenContractId: TOKEN,
      minTip: '10000000',
      feeBps: 250,
      paused: { core: paused },
      refreshedAt: now,
    })
    await db.insert('xlmPriceCache', {
      priceUsd: PRICE,
      source: 'CoinGecko',
      fetchedAt: now,
    })
    return { authorId, readerId, coauthorId, articleId, splitId }
  })
}

type Seeded = Awaited<ReturnType<typeof seed>>

let seq = 0
const rid = () => `wt-${++seq}`

function as(t: T, userId: Id<'users'>) {
  return t.withIdentity({ subject: `${userId}|session` })
}

async function prepare(
  t: T | ReturnType<T['withIdentity']>,
  articleId: Id<'articles'>,
  options: {
    payer?: string
    key?: string
    requestId?: string
    line?: boolean
    amountCents?: number
  } = {}
): Promise<PreparedWalletTip> {
  return t.mutation(api.walletTips.prepare, {
    requestId: options.requestId ?? rid(),
    articleId,
    amountCents: options.amountCents ?? 100,
    payerAddress: options.payer ?? GUEST,
    observerKey: options.key ?? KEY,
    highlight: options.line
      ? { text: HL_TEXT, startOffset: HL_START, endOffset: HL_END }
      : null,
  })
}

async function code(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(ConvexError)
  const data = (error as { data: { code: string } }).data
  expect(TIP_V2_ERROR_CODES).toContain(data.code)
  return data.code
}

function eventFor(
  prepared: PreparedWalletTip,
  overrides: Record<string, unknown> = {}
) {
  const input = prepared.items[0]!.tipInput
  return tippedEventXdr({
    articleId: input.article_id,
    author: prepared.items[0]!.authorAddress,
    tipper: prepared.tipperAddress,
    token: prepared.tokenContractId,
    gross: BigInt(input.amount),
    highlightId: input.highlight_id,
    clientRef: input.client_ref,
    ...overrides,
  })
}

/** The stored `Tipped` event, as the indexer hands it on. */
function storedEvent(
  prepared: PreparedWalletTip,
  overrides: Partial<Record<string, string | number | null>> = {}
) {
  const input = prepared.items[0]!.tipInput
  const gross = BigInt(input.amount)
  const fee = (gross * BigInt(250)) / BigInt(10_000)
  return {
    article_id: input.article_id,
    author: prepared.items[0]!.authorAddress,
    tipper: prepared.tipperAddress,
    token: prepared.tokenContractId,
    gross: gross.toString(),
    fee: fee.toString(),
    net: (gross - fee).toString(),
    highlight_id: input.highlight_id,
    content_hash: 'ab'.repeat(32),
    content_version: 3,
    client_ref: input.client_ref,
    total_after: gross.toString(),
    split_count: 1,
    ...overrides,
  } as Parameters<typeof applyStoredTippedEvent>[1]['event']
}

async function sendAndVerify(
  t: T,
  prepared: PreparedWalletTip,
  respond: () => unknown,
  hash = HASH
) {
  vi.stubGlobal('fetch', fakeRpcFetch(respond))
  const recorded = await t.mutation(api.walletTips.recordSubmitted, {
    submissionId: prepared.submissionId,
    observerKey: KEY,
    txHash: hash,
  })
  expect(recorded).toMatchObject({ status: 'SUBMITTED', duplicate: false })
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  return receipt(t, prepared)
}

async function receipt(t: T, prepared: PreparedWalletTip, key = KEY) {
  return t.query(api.walletTips.receipt, {
    submissionId: prepared.submissionId,
    observerKey: key,
  })
}

async function money(t: T, s: Seeded) {
  return t.run(async (ctx) => ({
    earnings: await ctx.db
      .query('authorEarnings')
      .withIndex('by_user', (q) => q.eq('userId', s.authorId))
      .first(),
    stats: await ctx.db
      .query('articleTipStats')
      .withIndex('by_article', (q) => q.eq('articleId', s.articleId))
      .first(),
    passages: await ctx.db.query('passageStats').collect(),
    tabReceipts: (await ctx.db.query('tabReceipts').collect()).length,
    tabClaims: (await ctx.db.query('tabClaims').collect()).length,
    tabVouchers: (await ctx.db.query('tabVouchers').collect()).length,
  }))
}

describe('intent binding', () => {
  it('binds network, Core, payee, token, units, article, expiry and one reference before signing, with no account', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    expect(prepared).toMatchObject({
      method: 'tip',
      status: 'PREPARED',
      existing: false,
      network: 'TESTNET',
      networkPassphrase: PASSPHRASE,
      chainEpoch: EPOCH,
      contractId: CORE,
      tokenContractId: TOKEN,
      tipperAddress: GUEST,
      maxTime: Math.floor(T0 / 1000) + 300,
      boundContentVersion: 3,
      totals: { amountCents: 100, grossBaseUnits: '40000000' },
    })
    const item = prepared.items[0]!
    expect(item.authorAddress).toBe(AUTHOR)
    expect(item.tipInput).toMatchObject({
      article_id: ARTICLE_KEY,
      amount: '40000000',
      highlight_id: null,
    })
    expect(item.tipInput.client_ref).toMatch(/^[0-9a-f]{32}$/)
    const stored = await t.run(async (ctx) => {
      const submission = await ctx.db.get(prepared.submissionId)
      const row = await ctx.db.get(item.tipId as Id<'tips'>)
      return { submission, row }
    })
    expect(stored.submission).toMatchObject({
      payerKind: 'wallet',
      payerAddress: GUEST,
      observerKeyHash: await observerKeyHash(KEY),
      boundContentVersion: 3,
    })
    expect(stored.submission!.userId).toBeUndefined()
    // The key itself is never stored.
    expect(JSON.stringify(stored.submission)).not.toContain(KEY)
    expect(stored.row!.tipperId).toBeUndefined()
    expect(stored.row!.tipperName).toBeUndefined()
    expect(stored.row).toMatchObject({
      channel: 'direct',
      expectedTipperAddress: GUEST,
      expectedAuthorAddress: AUTHOR,
    })
  })

  it('binds the canonical line', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId, { line: true })
    const expected = await highlightIdHex(
      highlightSource('on-writing-well', HL_START, HL_END, HL_TEXT)
    )
    expect(prepared.items[0]!.tipInput.highlight_id).toBe(expected)
    expect(prepared.items[0]!.table).toBe('highlightTips')
    expect(
      await code(
        t.mutation(api.walletTips.prepare, {
          requestId: rid(),
          articleId: s.articleId,
          amountCents: 100,
          payerAddress: GUEST,
          observerKey: KEY,
          highlight: { text: 'not in it', startOffset: 0, endOffset: 9 },
        })
      )
    ).toBe('HIGHLIGHT_INVALID')
  })

  it('is off unless the backend switch is on', async () => {
    const t = newWorld()
    const s = await seed(t)
    vi.stubEnv('WALLET_TIPS_ENABLED', '')
    expect(await code(prepare(t, s.articleId))).toBe('WALLET_TIPS_OFF')
    expect(
      await t.query(api.walletTips.terms, { articleId: s.articleId })
    ).toMatchObject({ eligible: false, reason: 'WALLET_TIPS_OFF' })
  })

  it('makes a writer with a verified payout address eligible without the balance', async () => {
    const t = newWorld()
    const s = await seed(t)
    expect(
      await t.query(api.walletTips.terms, { articleId: s.articleId })
    ).toMatchObject({
      eligible: true,
      reason: null,
      network: 'TESTNET',
      amountCents: 100,
      payee: AUTHOR,
      coreContractId: CORE,
      tokenContractId: TOKEN,
    })
    // The writer's verified address moved off the registered payee.
    await t.run(async (ctx) => {
      await ctx.db.patch(s.authorId, { stellarAddress: seedAddress(60) })
    })
    expect(
      await t.query(api.walletTips.terms, { articleId: s.articleId })
    ).toMatchObject({ eligible: false, reason: 'PAYOUT_ADDRESS_CHANGED' })
    expect(await code(prepare(t, s.articleId))).toBe('PAYOUT_ADDRESS_CHANGED')
  })

  it('applies the pause guard and the self-tip rules', async () => {
    const t = newWorld()
    const s = await seed(t, true)
    expect(await code(prepare(t, s.articleId))).toBe('PAUSED')
    const t2 = newWorld()
    const s2 = await seed(t2)
    // The payee's own wallet, a co-author's wallet, the owner signed in.
    expect(await code(prepare(t2, s2.articleId, { payer: AUTHOR }))).toBe(
      'SELF_TIP'
    )
    expect(await code(prepare(t2, s2.splitId, { payer: COAUTHOR }))).toBe(
      'SELF_TIP'
    )
    expect(await code(prepare(as(t2, s2.authorId), s2.articleId))).toBe(
      'SELF_TIP'
    )
  })

  it('refuses a malformed payer or observer', async () => {
    const t = newWorld()
    const s = await seed(t)
    expect(
      await code(prepare(t, s.articleId, { payer: 'GNOTANADDRESS' }))
    ).toBe('INVALID_ADDRESS')
    expect(
      await code(
        t.mutation(api.walletTips.prepare, {
          requestId: rid(),
          articleId: s.articleId,
          amountCents: 100,
          payerAddress: GUEST,
          observerKey: 'xyz',
        })
      )
    ).toBe('INVALID_PREPARE')
  })

  it('replays one request id only for the same payer, observer and request', async () => {
    const t = newWorld()
    const s = await seed(t)
    const first = await prepare(t, s.articleId, { requestId: 'wt-replay' })
    const again = await prepare(t, s.articleId, { requestId: 'wt-replay' })
    expect(again).toMatchObject({
      submissionId: first.submissionId,
      existing: true,
    })
    expect(
      await code(prepare(t, s.articleId, { requestId: 'wt-replay', key: KEY2 }))
    ).toBe('REQUEST_CONFLICT')
    expect(
      await code(
        prepare(t, s.articleId, { requestId: 'wt-replay', payer: GUEST2 })
      )
    ).toBe('REQUEST_CONFLICT')
    expect(
      await code(
        prepare(t, s.articleId, { requestId: 'wt-replay', line: true })
      )
    ).toBe('REQUEST_CONFLICT')
  })

  it('rate-limits each browser key, never a paying address', async () => {
    const t = newWorld()
    const s = await seed(t)
    for (let i = 0; i < WALLET_PREPARE_RATE_LIMIT; i++)
      await prepare(t, s.articleId)
    expect(await code(prepare(t, s.articleId))).toBe('RATE_LIMITED')
    // Another browser naming the same wallet is not held up.
    await prepare(t, s.articleId, { key: KEY2 })
    // The window passes.
    vi.advanceTimersByTime(60_000)
    await prepare(t, s.articleId)
  })

  it('lets the same wallet tip again while a sent tip is still checked', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => ({ status: 'NOT_FOUND' }))
    )
    await t.mutation(api.walletTips.recordSubmitted, {
      submissionId: prepared.submissionId,
      observerKey: KEY,
      txHash: HASH,
    })
    await prepare(t, s.articleId)
  })

  it('takes only the fixed one-dollar amount', async () => {
    const t = newWorld()
    const s = await seed(t)
    expect(await code(prepare(t, s.articleId, { amountCents: 500 }))).toBe(
      'INVALID_PREPARE'
    )
  })

  it('attaches a signed-in reader’s tip to them', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(as(t, s.readerId), s.articleId)
    const row = await t.run((ctx) =>
      ctx.db.get(prepared.items[0]!.tipId as Id<'tips'>)
    )
    expect(row!.tipperId).toBe(s.readerId)
    const submission = await t.run((ctx) => ctx.db.get(prepared.submissionId))
    expect(submission).toMatchObject({
      userId: s.readerId,
      payerKind: 'wallet',
    })
  })
})

describe('observer', () => {
  it('reads and records only with the key it started with', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    expect(await receipt(t, prepared, KEY2)).toBeNull()
    expect(await receipt(t, prepared, 'short')).toBeNull()
    expect(await receipt(t, prepared)).toMatchObject({
      network: 'TESTNET',
      status: 'PREPARED',
      uiState: 'checking',
      payerAddress: GUEST,
      amountCents: 100,
      quote: { gross: '40000000', fee: '1000000', net: '39000000' },
      paid: null,
    })
    expect(
      await code(
        t.mutation(api.walletTips.recordSubmitted, {
          submissionId: prepared.submissionId,
          observerKey: KEY2,
          txHash: HASH,
        })
      )
    ).toBe('NOT_FOUND')
    expect(
      await code(
        t.mutation(api.walletTips.recordSendFailed, {
          submissionId: prepared.submissionId,
          observerKey: KEY2,
          reason: 'wallet_rejected',
        })
      )
    ).toBe('NOT_FOUND')
    // A signed-in user's own v2 status read does not open a guest tip.
    expect(
      await as(t, s.readerId).query(api.tipsV2.getTipStatus, {
        submissionId: prepared.submissionId,
      })
    ).toBeNull()
  })

  it('a cancelled approval spends nothing and says so', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    await t.mutation(api.walletTips.recordSendFailed, {
      submissionId: prepared.submissionId,
      observerKey: KEY,
      reason: 'wallet_rejected',
    })
    expect(await receipt(t, prepared)).toMatchObject({
      status: 'FAILED',
      uiState: 'failed',
      failureReason: 'wallet_rejected',
      canRetry: true,
      paid: null,
    })
    const m = await money(t, s)
    expect(m.earnings).toBeNull()
    expect(m.stats?.tipCount ?? 0).toBe(0)
    // The same wallet may tip again at once.
    await prepare(t, s.articleId)
  })
})

describe('reconciliation', () => {
  it('match: one successful transaction and its exact event confirm it, projected once as already paid', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId, { line: true })
    const done = await sendAndVerify(t, prepared, () =>
      successResponse(HASH, [[eventFor(prepared)]])
    )
    expect(done).toMatchObject({
      status: 'CONFIRMED',
      uiState: 'confirmed',
      txHash: HASH,
      line: HL_TEXT,
      paid: { gross: '40000000', fee: '1000000', net: '39000000' },
    })
    const m = await money(t, s)
    // Credited in the verifying mutation, straight to the wallet.
    expect(m.earnings).toMatchObject({
      v2TipCount: 1,
      v2EarnedCents: 97.5,
      walletEarnedBaseUnits: { [TOKEN]: '39000000' },
    })
    expect(m.earnings!.collectedBaseUnits?.[TOKEN] ?? '0').toBe('0')
    expect(m.stats).toMatchObject({
      tipCount: 1,
      tipCents: 100,
      distinctTippers: 0,
      unidentifiedTipCount: 1,
    })
    expect(m.passages).toHaveLength(1)
    // Never a balance: no receipt, voucher or claim anywhere.
    expect([m.tabReceipts, m.tabVouchers, m.tabClaims]).toEqual([0, 0, 0])
    // Earnings shows it as collected (in the wallet), not ready to collect.
    const earnings = await as(t, s.authorId).query(api.earnings.mine, {})
    expect(earnings).toMatchObject({
      collectedCents: 97.5,
      availableCents: 0,
      pendingCents: 0,
    })
    // The writer's activity lists it once, paid, with no reader named.
    const activity = await as(t, s.authorId).query(api.activity.mine, {
      role: 'writer',
      paginationOpts: { cursor: null, numItems: 20 },
    })
    expect(activity.page).toHaveLength(1)
    expect(activity.page[0]).toMatchObject({
      role: 'writer',
      counterparty: { name: 'A reader', username: null },
      passage: HL_TEXT,
      amountCents: 100,
      netCents: 97.5,
      feeCents: 2.5,
      state: 'on-chain',
      txHash: HASH,
    })
  })

  it('replay: the indexer applying the same event again changes nothing', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    await sendAndVerify(t, prepared, () =>
      successResponse(HASH, [[eventFor(prepared)]])
    )
    const before = await money(t, s)
    for (let i = 0; i < 2; i++) {
      const outcome = await t.run((ctx) =>
        applyStoredTippedEvent(ctx, {
          contractId: CORE,
          txHash: HASH,
          ledger: 6_000_000,
          eventId: '0006000000-0000000001',
          event: storedEvent(prepared),
          now: Date.now(),
        })
      )
      expect(outcome).toBe('already_final')
    }
    expect(await money(t, s)).toEqual(before)
  })

  it('mismatch: a different amount is held for review and credits nothing', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    const done = await sendAndVerify(t, prepared, () =>
      successResponse(HASH, [
        [eventFor(prepared, { gross: BigInt('39999999') })],
      ])
    )
    expect(done).toMatchObject({
      status: 'MISMATCH',
      uiState: 'mismatch_review',
      needsReview: true,
      canRetry: false,
      paid: null,
    })
    const m = await money(t, s)
    expect(m.earnings).toBeNull()
    expect(m.stats?.tipCount ?? 0).toBe(0)
  })

  it('mismatch: a transaction without the event is never Sent', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    const done = await sendAndVerify(t, prepared, () =>
      successResponse(HASH, [[]])
    )
    expect(done).toMatchObject({ uiState: 'mismatch_review', paid: null })
  })

  it('duplicate: one hash belongs to one tip; the same hash again is a no-op', async () => {
    const t = newWorld()
    const s = await seed(t)
    const first = await prepare(t, s.articleId)
    const second = await prepare(t, s.articleId, { payer: GUEST2, key: KEY2 })
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => ({ status: 'NOT_FOUND' }))
    )
    await t.mutation(api.walletTips.recordSubmitted, {
      submissionId: first.submissionId,
      observerKey: KEY,
      txHash: HASH,
    })
    expect(
      await t.mutation(api.walletTips.recordSubmitted, {
        submissionId: first.submissionId,
        observerKey: KEY,
        txHash: HASH,
      })
    ).toMatchObject({ duplicate: true })
    expect(
      await code(
        t.mutation(api.walletTips.recordSubmitted, {
          submissionId: second.submissionId,
          observerKey: KEY2,
          txHash: HASH,
        })
      )
    ).toBe('DUPLICATE_TX')
    // A sent tip cannot be marked cancelled.
    expect(
      await code(
        t.mutation(api.walletTips.recordSendFailed, {
          submissionId: first.submissionId,
          observerKey: KEY,
          reason: 'wallet_rejected',
        })
      )
    ).toBe('INVALID_STATE')
  })

  it('orphan: an event whose hash the page never recorded links to its tip, once', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    // The page went away after the wallet sent it: no hash recorded.
    const outcome = await t.run((ctx) =>
      applyStoredTippedEvent(ctx, {
        contractId: CORE,
        txHash: HASH2,
        ledger: 6_000_000,
        eventId: '0006000000-0000000001',
        event: storedEvent(prepared),
        now: Date.now(),
      })
    )
    expect(outcome).toBe('linked')
    expect(await receipt(t, prepared)).toMatchObject({
      status: 'CONFIRMED',
      uiState: 'confirmed',
      txHash: HASH2,
    })
    expect((await money(t, s)).earnings).toMatchObject({ v2TipCount: 1 })
  })

  it('orphan: an event for a tip recorded as cancelled is flagged, never dropped or credited', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    await t.mutation(api.walletTips.recordSendFailed, {
      submissionId: prepared.submissionId,
      observerKey: KEY,
      reason: 'wallet_rejected',
    })
    const outcome = await t.run((ctx) =>
      applyStoredTippedEvent(ctx, {
        contractId: CORE,
        txHash: HASH,
        ledger: 6_000_000,
        eventId: '0006000000-0000000001',
        event: storedEvent(prepared),
        now: Date.now(),
      })
    )
    expect(outcome).toBe('conflict')
    expect(await receipt(t, prepared)).toMatchObject({
      uiState: 'mismatch_review',
      needsReview: true,
      canRetry: false,
    })
    expect((await money(t, s)).earnings).toBeNull()
  })
})

/** Returns the error code, or 'ok' when the call went through. */
async function outcome(promise: Promise<unknown>) {
  return promise.then(
    () => 'ok',
    (e: unknown) => (e as { data: { code: string } }).data.code
  )
}

/** A 64-hex browser key from a number. */
const keyOf = (n: number) => n.toString(16).padStart(4, '0').repeat(16)

describe('one caller cannot hold up another', () => {
  it('many browsers preparing at once leave a new reader free to tip', async () => {
    const t = newWorld()
    const s = await seed(t)
    for (let k = 0; k < 20; k++)
      for (let i = 0; i < WALLET_PREPARE_RATE_LIMIT; i++)
        await prepare(t, s.articleId, {
          payer: seedAddress(100 + k),
          key: keyOf(k + 1),
        })
    expect(await outcome(prepare(t, s.articleId))).toBe('ok')
  })

  it('a tip that names someone else’s wallet does not stop that wallet', async () => {
    const t = newWorld()
    const s = await seed(t)
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => ({ status: 'NOT_FOUND' }))
    )
    const theirs = await prepare(t, s.articleId, { payer: GUEST, key: KEY2 })
    await t.mutation(api.walletTips.recordSubmitted, {
      submissionId: theirs.submissionId,
      observerKey: KEY2,
      txHash: 'ee'.repeat(32),
    })
    expect(await outcome(prepare(t, s.articleId, { payer: GUEST }))).toBe('ok')
  })

  it('prepares naming an address do not spend that address’s budget', async () => {
    const t = newWorld()
    const s = await seed(t)
    for (let i = 0; i < WALLET_PREPARE_RATE_LIMIT; i++)
      await prepare(t, s.articleId, { payer: GUEST, key: KEY2 })
    expect(await outcome(prepare(t, s.articleId, { payer: GUEST }))).toBe('ok')
  })

  it('records on other tips do not stop a reader recording a sent hash', async () => {
    const t = newWorld()
    const s = await seed(t)
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => ({ status: 'NOT_FOUND' }))
    )
    for (let a = 0; a < 60; a++) {
      const p = await prepare(t, s.articleId, {
        payer: seedAddress(100 + (a % 20)),
        key: keyOf(a + 1),
      })
      for (let i = 0; i < 10; i++)
        await t.mutation(api.walletTips.recordSubmitted, {
          submissionId: p.submissionId,
          observerKey: keyOf(a + 1),
          txHash: 'ee'.repeat(31) + (a + 16).toString(16),
        })
    }
    const mine = await prepare(t, s.articleId)
    expect(
      await outcome(
        t.mutation(api.walletTips.recordSubmitted, {
          submissionId: mine.submissionId,
          observerKey: KEY,
          txHash: HASH,
        })
      )
    ).toBe('ok')
  })

  it('the same hash recorded again is free', async () => {
    const t = newWorld()
    const s = await seed(t)
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => ({ status: 'NOT_FOUND' }))
    )
    const mine = await prepare(t, s.articleId)
    for (let i = 0; i < 30; i++)
      expect(
        await outcome(
          t.mutation(api.walletTips.recordSubmitted, {
            submissionId: mine.submissionId,
            observerKey: KEY,
            txHash: HASH,
          })
        )
      ).toBe('ok')
  })
})

/** Ledgers close every 5 seconds; the latest ledger closes now. */
const LATEST = 6_000_500
const nowSeconds = () => Math.floor(Date.now() / 1000)

/** The raw RPC form of a prepared tip's `Tipped` event. */
function rawEvent(prepared: PreparedWalletTip, txHash: string): RawRpcEvent {
  const event = xdr.ContractEvent.fromXdr(eventFor(prepared), 'base64')
  if (event.body.type !== 'v0') throw new Error('unexpected event body')
  const body = event.body.v0
  return {
    type: 'contract',
    ledger: LATEST - 10,
    ledgerClosedAt: new Date((nowSeconds() - 50) * 1000).toISOString(),
    contractId: CORE,
    id: rpcEventId(LATEST - 10, 1, 0, 0),
    operationIndex: 0,
    transactionIndex: 1,
    txHash,
    topic: body.topics.map((topic) => topic.toXdr('base64')),
    value: body.data.toXdr('base64'),
    inSuccessfulContractCall: true,
  }
}

/** An RPC that answers health and one short events page up to now. */
function chainWith(events: RawRpcEvent[]) {
  return fakeRpcFetch((method) => {
    const window = {
      latestLedger: LATEST,
      latestLedgerCloseTime: String(nowSeconds()),
      oldestLedger: LATEST - 100_000,
      oldestLedgerCloseTime: '1795000000',
    }
    if (method === 'getHealth')
      return { ...window, status: 'healthy', ledgerRetentionWindow: 120960 }
    if (method === 'getEvents')
      return {
        ...window,
        events,
        cursor: rpcEventId(LATEST, 0xfffff, 0xfff, 4294967295),
      }
    if (method === 'getTransaction') return { ...window, status: 'NOT_FOUND' }
    throw new Error(`unexpected RPC ${method}`)
  })
}

describe('the tip is found without the page', () => {
  it('confirms a paid tip by its reference when no hash was recorded', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    vi.stubGlobal('fetch', chainWith([rawEvent(prepared, HASH2)]))
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await receipt(t, prepared)).toMatchObject({
      status: 'CONFIRMED',
      uiState: 'confirmed',
      txHash: HASH2,
    })
    expect((await money(t, s)).earnings).toMatchObject({ v2TipCount: 1 })
  })

  it('ends a tip never sent once every ledger past its expiry was read', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    vi.stubGlobal('fetch', chainWith([]))
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await receipt(t, prepared)).toMatchObject({ status: 'EXPIRED' })
    expect((await money(t, s)).earnings).toBeNull()
  })

  it('changes nothing while RPC cannot answer', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => ({ httpStatus: 503 }))
    )
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await receipt(t, prepared)).toMatchObject({ status: 'PREPARED' })
  })
})

describe('the writer’s activity and supporters', () => {
  const page = (t: T, s: Seeded, cursor: string | null, numItems = 20) =>
    as(t, s.authorId).query(api.activity.mine, {
      role: 'writer',
      paginationOpts: { cursor, numItems },
    })

  it('unsent prepares never push a paid tip out of the list', async () => {
    const t = newWorld()
    const s = await seed(t)
    const paid = await prepare(t, s.articleId)
    await sendAndVerify(t, paid, () =>
      successResponse(HASH, [[eventFor(paid)]])
    )
    for (let i = 0; i < 50; i++) {
      vi.advanceTimersByTime(1_000)
      await prepare(t, s.articleId, {
        payer: seedAddress(200 + (i % 9)),
        key: keyOf(i + 1),
      })
    }
    const listed = await page(t, s, null)
    expect(listed.page.map((e) => e.txHash)).toEqual([HASH])
    expect(listed.isDone).toBe(true)
  })

  it('loads on past fifty paid tips, each once', async () => {
    const t = newWorld()
    const s = await seed(t)
    const hashes = new Set<string>()
    for (let i = 0; i < 51; i++) {
      vi.advanceTimersByTime(1_000)
      // Each verification runs the clock past the tip's expiry: keep the
      // price fresh.
      await t.run(async (ctx) => {
        for (const row of await ctx.db.query('xlmPriceCache').collect())
          await ctx.db.patch(row._id, { fetchedAt: Date.now() })
      })
      const key = keyOf(i + 1)
      const p = await prepare(t, s.articleId, {
        payer: seedAddress(100 + (i % 20)),
        key,
      })
      const hash = keyOf(0xf000 + i)
      hashes.add(hash)
      vi.stubGlobal(
        'fetch',
        fakeRpcFetch(() => successResponse(hash, [[eventFor(p)]]))
      )
      await t.mutation(api.walletTips.recordSubmitted, {
        submissionId: p.submissionId,
        observerKey: key,
        txHash: hash,
      })
      await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    }
    const seen: string[] = []
    let cursor: string | null = null
    for (let n = 0; n < 10; n++) {
      const next: Awaited<ReturnType<typeof page>> = await page(t, s, cursor)
      seen.push(...next.page.map((e) => e.txHash ?? ''))
      if (next.isDone) break
      cursor = next.continueCursor
    }
    expect(seen).toHaveLength(51)
    expect(new Set(seen)).toEqual(hashes)
  })

  it('counts two wallets on one line as two supporters', async () => {
    const t = newWorld()
    const s = await seed(t)
    const a = await prepare(t, s.articleId, { line: true })
    await sendAndVerify(t, a, () => successResponse(HASH, [[eventFor(a)]]))
    const b = await prepare(t, s.articleId, {
      line: true,
      payer: GUEST2,
      key: KEY2,
    })
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => successResponse(HASH2, [[eventFor(b)]]))
    )
    await t.mutation(api.walletTips.recordSubmitted, {
      submissionId: b.submissionId,
      observerKey: KEY2,
      txHash: HASH2,
    })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const stats = await as(t, s.authorId).query(
      api.highlightTips.getOwnArticlePassageStats,
      { articleId: s.articleId, window: 'all', asOfHour: 0 }
    )
    expect(stats!.totalTips).toBe(2)
    expect(stats!.uniqueTippers).toBe(2)
  })

  it('lists a signed-in reader’s verified direct tip with both switches off', async () => {
    const t = newWorld()
    const s = await seed(t)
    await t.run((ctx) =>
      ctx.db.patch(s.readerId, { stellarAddress: GUEST2, ...VERIFIED })
    )
    vi.stubEnv('WALLET_TIPS_ENABLED', 'false')
    const prepared = await t.run((ctx) =>
      prepareTips(ctx, {
        userId: s.readerId,
        requestId: 'signed-in-direct',
        mode: 'direct',
        items: [{ articleId: s.articleId, amountCents: 100, highlight: null }],
        now: Date.now(),
      })
    )
    const linked = await t.run((ctx) =>
      applyStoredTippedEvent(ctx, {
        contractId: CORE,
        txHash: HASH,
        ledger: 6_000_000,
        eventId: '0006000000-0000000001',
        event: storedEvent(prepared as unknown as PreparedWalletTip),
        now: Date.now(),
      })
    )
    expect(linked).toBe('linked')
    const listed = await page(t, s, null)
    expect(listed.page.map((e) => e.txHash)).toEqual([HASH])
  })
})
