/// <reference types="vite/client" />
/**
 * Fixtures for the reader loop tests (supporter number, thanks, follows): a
 * writer, a second writer and readers, each reader with a tab account of
 * their own; balance tips written as the money layer writes them and
 * counted by the real counts sync; a copy of the count tables to show that
 * no loop function writes them.
 */
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import schema from '../../convex/schema'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import { syncTipCountsForReceipt } from '../../convex/lib/counts/sync'
import { syncDeskRow } from '../../convex/lib/write/deskRow'
import { CONTENT, SENTENCES } from '../counts/fixtures'

export const modules = import.meta.glob('../../convex/**/*.ts')

/** The epoch of the fixture receipts; tests set `CHAIN_EPOCH` to it. */
export const EPOCH = 'loop-test'

type T = ReturnType<typeof convexTest>

export const as = (t: T, userId: Id<'users'>) => testReader(t, userId)

export async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    const data = (error as { data?: unknown }).data
    const parsed = typeof data === 'string' ? JSON.parse(data) : data
    return (parsed as { code?: string })?.code ?? String(error)
  }
  return 'no error'
}

/** A distinct reader address per index (below 26 readers). */
const address = (n: number) => 'G' + String.fromCharCode(65 + n).repeat(55)

/**
 * The backend's own limits per function (16 MiB read, 32,000 documents) are
 * on: the fixture runtime counts every read and refuses past them. A test
 * may set a tighter one.
 */
export async function loopWorld(
  readerCount = 4,
  transactionLimits: true | { bytesRead: number } = true
) {
  const t = convexTest({ schema, modules, transactionLimits })
  const ids = await t.run(async (ctx) => {
    const user = (username: string, name?: string) =>
      ctx.db.insert('users', {
        email: `${username}@example.test`,
        username,
        ...(name ? { name } : {}),
        createdAt: 1,
        updatedAt: 1,
      })
    const writer = await user('tomas', 'Tomás Reyes')
    const otherWriter = await user('mara', 'Mara Ito')
    const readers: Id<'users'>[] = []
    const accounts: Id<'tabAccounts'>[] = []
    for (let i = 0; i < readerCount; i++) {
      const reader = await user(`reader${i}`, `Reader ${i}`)
      readers.push(reader)
      accounts.push(
        await ctx.db.insert('tabAccounts', {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          userId: reader,
          readerAddress: address(i),
          tabContractId: 'C' + 'A'.repeat(55),
          status: 'OPEN',
          confirmedBalance: '0',
          outstanding: '0',
          acceptedToday: '0',
          acceptedDay: '2026-12-13',
          settledSinceBalance: [],
          pendingKeys: [],
          createdAt: 1,
          updatedAt: 1,
        } as never)
      )
    }
    const article = (authorId: Id<'users'>, slug: string, at: number) =>
      ctx.db.insert('articles', {
        title: `Title ${slug}`,
        slug,
        content: CONTENT,
        authorId,
        authorUsername: authorId === writer ? 'tomas' : 'mara',
        published: true,
        publishedAt: at,
        contentVersion: 1,
        createdAt: at,
        updatedAt: at,
      })
    const articles = [
      await article(writer, 'first', 10),
      await article(writer, 'second', 20),
    ]
    const otherArticle = await article(otherWriter, 'elsewhere', 30)
    // Each article's desk row, as every article write keeps it.
    for (const id of [...articles, otherArticle])
      await syncDeskRow(ctx as unknown as MutationCtx, id)
    return { writer, otherWriter, readers, accounts, articles, otherArticle }
  })
  return { t, ...ids }
}

export type LoopWorld = Awaited<ReturnType<typeof loopWorld>>

let keySeq = 0

/**
 * A balance tip by reader `index`, accepted and counted in the same step as
 * `tabs.submitTip` counts it (`syncTipCountsForReceipt`).
 */
export async function tip(
  w: LoopWorld,
  spec: {
    reader: number
    articleId?: Id<'articles'>
    authorId?: Id<'users'>
    sentence?: number
    requestId?: string
    epoch?: string
  }
) {
  const key = ++keySeq
  const articleId = spec.articleId ?? w.articles[0]!
  const authorId = spec.authorId ?? w.writer
  const requestId = spec.requestId ?? `req-${key}`
  return w.t.run(async (ctx) => {
    const base = {
      articleId,
      tipperId: w.readers[spec.reader]!,
      authorId,
      articleTitle: 'An article',
      articleSlug: 'an-article',
      amountUsd: 0.25,
      amountCents: 25,
      requestId,
      status: 'ACCEPTED',
      contractVersion: 'v2' as const,
      channel: 'tab' as const,
      grossBaseUnits: '2500000',
      createdAt: key,
      updatedAt: key,
    }
    const s = spec.sentence === undefined ? null : SENTENCES[spec.sentence]!
    const rowId = s
      ? await ctx.db.insert('highlightTips', {
          ...base,
          highlightId: `h${key}`,
          highlightText: s.text,
          startOffset: s.start,
          endOffset: s.end,
        } as never)
      : await ctx.db.insert('tips', base as never)
    const receiptId = await ctx.db.insert('tabReceipts', {
      network: 'TESTNET',
      chainEpoch: spec.epoch ?? EPOCH,
      tabAccountId: w.accounts[spec.reader]!,
      keyId: key,
      writerAddress: 'G' + 'C'.repeat(55),
      authorId,
      articleId,
      articleKey: 'k',
      seq: 1,
      amount: '2500000',
      cumulativeAfter: '2500000',
      clientRef: `ref${key}`,
      contentHash: 'h',
      leafHash: 'l',
      tipRowId: rowId,
      status: 'ACCEPTED',
      receiptsRoot: 'r',
      voucherSignature: 's',
      acceptorPublicKey: 'a',
      acceptanceSignature: 'a',
      acceptedAt: 1_000 + key,
      amountCents: 25,
      requestId,
      createdAt: 1_000 + key,
      updatedAt: 1_000 + key,
    } as never)
    await ctx.db.patch(rowId, { tabReceiptId: receiptId } as never)
    await syncTipCountsForReceipt(ctx as unknown as MutationCtx, receiptId, key)
    return { receiptId, rowId, requestId }
  })
}

/** Moves a receipt to `status` and syncs its counts, as a settlement would. */
export async function setStatus(
  w: LoopWorld,
  receiptId: Id<'tabReceipts'>,
  status: 'ACCEPTED' | 'SETTLED' | 'REJECTED' | 'UNPAID'
) {
  await w.t.run(async (ctx) => {
    await ctx.db.patch(receiptId, { status })
    await syncTipCountsForReceipt(ctx as unknown as MutationCtx, receiptId, 9)
  })
}

/** Syncs a receipt's counts again, as a replayed event would. */
export async function resync(w: LoopWorld, receiptId: Id<'tabReceipts'>) {
  await w.t.run((ctx) =>
    syncTipCountsForReceipt(ctx as unknown as MutationCtx, receiptId, 9)
  )
}

/** The count and money tables, to compare before and after a loop call. */
export async function moneyAndCounts(w: LoopWorld) {
  return w.t.run(async (ctx) => ({
    entries: await ctx.db.query('tipCountEntries').collect(),
    articles: await ctx.db.query('articleTipStats').collect(),
    passages: await ctx.db.query('passageStats').collect(),
    memberships: await ctx.db.query('tipperMemberships').collect(),
    receipts: await ctx.db.query('tabReceipts').collect(),
    accounts: await ctx.db.query('tabAccounts').collect(),
    tips: await ctx.db.query('tips').collect(),
    highlightTips: await ctx.db.query('highlightTips').collect(),
    earnings: await ctx.db.query('authorEarnings').collect(),
  }))
}
