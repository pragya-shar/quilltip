/// <reference types="vite/client" />
// The world the Tip from wallet tests share: a writer with a verified
// payout address, a plain and a split article registered on Core, a fresh
// XLM price, and helpers to prepare, send, verify and read a wallet tip.
import { testReader } from '../chain/fixtures/liveCaller'
import { xdr } from '@stellar/stellar-sdk'
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { TIP_V2_ERROR_CODES } from '../../convex/lib/chain/tipPrepare'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import { applyStoredTippedEvent } from '../../convex/lib/chain/submissionStore'
import type { PreparedWalletTip } from '../../convex/walletTips'
import {
  AUTHOR,
  CORE,
  TOKEN,
  fakeRpcFetch,
  seedAddress,
  tippedEventXdr,
} from '../chain/fixtures'
import { rpcEventId } from '../chain/coreEvents'

const modules = import.meta.glob('../../convex/**/*.ts')

export const PASSPHRASE = 'Test SDF Network ; September 2015'
export const EPOCH = 'testnet-test'
export const T0 = Date.UTC(2026, 11, 16, 12, 0, 0)
export const PRICE = 0.25 // USD per XLM: 100 cents = 4 XLM.
export const ARTICLE_KEY = '81'.repeat(32)
export const SPLIT_KEY = '82'.repeat(32)
export const HASH = 'a1'.repeat(32)
export const HASH2 = 'b2'.repeat(32)
export const GUEST = seedAddress(51)
export const GUEST2 = seedAddress(52)
export const COAUTHOR = seedAddress(31)
export const KEY = 'c3'.repeat(32)
export const KEY2 = 'd4'.repeat(32)
export const VERIFIED = {
  stellarAddressVerifiedAt: T0,
  stellarAddressVerifiedNetwork: PASSPHRASE,
}
export const HL_TEXT = 'The quick brown fox jumps over the lazy dog'
export const HL_START = 120
export const HL_END = HL_START + HL_TEXT.length
export const BODY = `${'x'.repeat(HL_START)}${HL_TEXT} and then some more words.`

/** Fake timers at T0 and the backend switches on, for each test. */
export function withWalletTipEnv() {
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
    vi.restoreAllMocks()
  })
}

export const newWorld = () => convexTest(schema, modules)
export type T = ReturnType<typeof newWorld>

export async function seed(t: T, paused = false) {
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

export type Seeded = Awaited<ReturnType<typeof seed>>

let seq = 0
export const rid = () => `wt-${++seq}`

export function as(t: T, userId: Id<'users'>) {
  return testReader(t, userId)
}

export async function prepare(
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

export async function code(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(ConvexError)
  const data = (error as { data: { code: string } }).data
  expect(TIP_V2_ERROR_CODES).toContain(data.code)
  return data.code
}

export function eventFor(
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
export function storedEvent(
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

export async function sendAndVerify(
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

export async function receipt(t: T, prepared: PreparedWalletTip, key = KEY) {
  return t.query(api.walletTips.receipt, {
    submissionId: prepared.submissionId,
    observerKey: key,
  })
}

export async function money(t: T, s: Seeded) {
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

/** Returns the error code, or 'ok' when the call went through. */
export async function outcome(promise: Promise<unknown>) {
  return promise.then(
    () => 'ok',
    (e: unknown) => (e as { data: { code: string } }).data.code
  )
}

/** A 64-hex browser key from a number. */
export const keyOf = (n: number) => n.toString(16).padStart(4, '0').repeat(16)

export async function freshPrice(t: T) {
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('xlmPriceCache').collect())
      await ctx.db.patch(row._id, { fetchedAt: Date.now() })
  })
}

/** Rows that a wallet tip can leave behind, and the scheduled jobs. */
export async function tableCounts(t: T) {
  return t.run(async (ctx) => ({
    chainSubmissions: (await ctx.db.query('chainSubmissions').collect()).length,
    tips: (await ctx.db.query('tips').collect()).length,
    highlightTips: (await ctx.db.query('highlightTips').collect()).length,
    rateLimits: (await ctx.db.query('rateLimits').collect()).length,
    chainEvents: (await ctx.db.query('chainEvents').collect()).length,
    scheduled: (
      await ctx.db.system.query('_scheduled_functions').collect()
    ).filter((job) => job.state.kind === 'pending').length,
  }))
}

/** RPC calls by method. */
export function tally(calls: Array<{ method: string }>) {
  const out: Record<string, number> = {}
  for (const c of calls) out[c.method] = (out[c.method] ?? 0) + 1
  return out
}

/** The ledger that closed at T0. */
export const BASE_LEDGER = 6_000_000
/** Seven days of five-second ledgers. */
const RETENTION_LEDGERS = 120_960
const MAX_ID_IN_LEDGER = [0xfffff, 0xfff, 4294967295] as const

/**
 * A testnet RPC whose ledgers close every `ledgerMs` on the fake clock:
 * health, `getEvents` from a start ledger or a cursor, in pages, and
 * `getTransaction` by hash. `down` answers every call with HTTP 503.
 */
export function fakeChain(options: { ledgerMs?: number } = {}) {
  const ledgerMs = options.ledgerMs ?? 5_000
  const ledgerAt = (ms: number) =>
    BASE_LEDGER + Math.floor((ms - T0) / ledgerMs)
  const closeOf = (ledger: number) =>
    Math.floor((T0 + (ledger - BASE_LEDGER) * ledgerMs) / 1000)
  const state = {
    events: [] as RawRpcEvent[],
    txs: {} as Record<string, unknown>,
    down: false,
    /** Answers `getEvents` with a body RPC never sends. */
    garbled: false,
  }
  const window = () => {
    const latest = ledgerAt(Date.now())
    const oldest = latest - RETENTION_LEDGERS
    return {
      latestLedger: latest,
      latestLedgerCloseTime: String(closeOf(latest)),
      oldestLedger: oldest,
      oldestLedgerCloseTime: String(closeOf(oldest)),
    }
  }
  const fetch = fakeRpcFetch((method, params) => {
    if (state.down) return { httpStatus: 503 }
    const w = window()
    if (method === 'getHealth')
      return {
        ...w,
        status: 'healthy',
        ledgerRetentionWindow: RETENTION_LEDGERS,
      }
    if (method === 'getEvents') {
      if (state.garbled) return { ...w, events: 'none' }
      const p = (params ?? {}) as {
        startLedger?: number
        pagination?: { cursor?: string; limit?: number }
      }
      const limit = p.pagination?.limit ?? 100
      const after = p.pagination?.cursor
      const visible = state.events
        .filter((e) => e.ledger <= w.latestLedger)
        .filter((e) =>
          after !== undefined ? e.id > after : e.ledger >= (p.startLedger ?? 0)
        )
        .sort((a, b) => (a.id < b.id ? -1 : 1))
      const events = visible.slice(0, limit)
      return {
        ...w,
        events,
        cursor:
          events.length === limit
            ? events[events.length - 1]!.id
            : rpcEventId(w.latestLedger, ...MAX_ID_IN_LEDGER),
      }
    }
    if (method === 'getTransaction') {
      const hash = (params as { hash: string }).hash
      return state.txs[hash] ?? { ...w, status: 'NOT_FOUND' }
    }
    throw new Error(`unexpected RPC ${method}`)
  })
  /**
   * The `Tipped` event of `prepared` in the ledger open at `atMs` (now by
   * default), with event overrides.
   */
  const land = (
    prepared: PreparedWalletTip,
    txHash: string,
    options: { atMs?: number; overrides?: Record<string, unknown> } = {}
  ) => {
    const ledger = ledgerAt(options.atMs ?? Date.now()) + 1
    const event = xdr.ContractEvent.fromXdr(
      eventFor(prepared, options.overrides),
      'base64'
    )
    if (event.body.type !== 'v0') throw new Error('unexpected event body')
    const body = event.body.v0
    const tx = state.events.length + 1
    const raw: RawRpcEvent = {
      type: 'contract',
      ledger,
      ledgerClosedAt: new Date(closeOf(ledger) * 1000).toISOString(),
      contractId: CORE,
      id: rpcEventId(ledger, tx, 0, 0),
      operationIndex: 0,
      transactionIndex: tx,
      txHash,
      topic: body.topics.map((topic) => topic.toXdr('base64')),
      value: body.data.toXdr('base64'),
      inSuccessfulContractCall: true,
    }
    state.events.push(raw)
    return raw
  }
  return Object.assign(state, { fetch, land, ledgerAt, closeOf })
}

export type FakeChain = ReturnType<typeof fakeChain>

/** One run of the wallet tip sweep, as the cron starts it. */
export function sweepOnce(t: T) {
  return t.action(internal.walletTipSweep.run, {})
}

/**
 * Runs the sweep once a minute for `minutes` minutes, as the cron does;
 * returns each run's result.
 */
export async function sweepFor(t: T, minutes: number) {
  const results: string[] = []
  for (let i = 0; i < minutes; i++) {
    vi.advanceTimersByTime(60_000)
    results.push(await sweepOnce(t))
  }
  return results
}

/** Long enough for any tip prepared now to pass its expiry and margin. */
export const PAST_EXPIRY_MINUTES = 7
