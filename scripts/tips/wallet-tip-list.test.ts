/// <reference types="vite/client" />
// The writer's direct tips (`activity.mineDirect`): one row per credited
// writer with that writer's share, standard pages that keep every row when
// a tip arrives with pages loaded, ties paged to the end, and nothing at all
// while the backend switch is off. The balance list (`activity.mine`) is
// the trunk's; scripts/chain/writer-list-pages.test.ts covers it.
import { describe, expect, it, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { prepareTips } from '../../convex/lib/chain/tipPrepare'
import { applyStoredTippedEvent } from '../../convex/lib/chain/submissionStore'
import type { PreparedWalletTip } from '../../convex/walletTips'
import {
  CORE,
  fakeRpcFetch,
  seedAddress,
  successResponse,
} from '../chain/fixtures'
import {
  GUEST2,
  HASH,
  HASH2,
  KEY2,
  VERIFIED,
  as,
  eventFor,
  freshPrice,
  keyOf,
  newWorld,
  prepare,
  seed,
  sendAndVerify,
  storedEvent,
  withWalletTipEnv,
  type Seeded,
  type T,
} from './wallet-tip-kit'

withWalletTipEnv()

type Page = { cursor: string | null; endCursor?: string; numItems?: number }

function direct(t: T, userId: Id<'users'>, page: Page) {
  return as(t, userId).query(api.activity.mineDirect, {
    paginationOpts: {
      cursor: page.cursor,
      numItems: page.numItems ?? 20,
      ...(page.endCursor ? { endCursor: page.endCursor } : {}),
    },
  })
}

function balance(t: T, userId: Id<'users'>) {
  return as(t, userId).query(api.activity.mine, {
    role: 'writer',
    paginationOpts: { cursor: null, numItems: 20 },
  })
}

// The single writer's credit is the identity of a paid row in their list.
async function creditId(t: T, p: PreparedWalletTip) {
  const credit = await t.run((ctx) =>
    ctx.db
      .query('directTipCredits')
      .withIndex('by_tip', (q) => q.eq('tipId', p.items[0]!.tipId))
      .unique()
  )
  return credit!._id
}

/** A paid wallet tip: prepared, recorded, verified. */
async function pay(t: T, s: Seeded, i: number, articleId = s.articleId) {
  await freshPrice(t)
  const key = keyOf(0x800 + i)
  const p = await prepare(t, articleId, {
    payer: seedAddress(800 + (i % 20)),
    key,
  })
  const hash = keyOf(0xf800 + i)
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
  return creditId(t, p)
}

/** Pages the direct list to the end; returns the credit ids and page count. */
async function pageAll(t: T, userId: Id<'users'>, numItems: number) {
  const seen: string[] = []
  let cursor: string | null = null
  let pages = 0
  for (; pages < 100; pages++) {
    const next: Awaited<ReturnType<typeof direct>> = await direct(t, userId, {
      cursor,
      numItems,
    })
    for (const entry of next.page) {
      expect(entry).toMatchObject({ requestId: null, txHash: null })
      seen.push(entry.id)
    }
    cursor = next.continueCursor
    if (next.isDone) return { seen, pages: pages + 1, done: true }
  }
  return { seen, pages, done: false }
}

describe('the writer’s direct tips', () => {
  it('unsent prepares never push a paid tip out of the list', async () => {
    const t = newWorld()
    const s = await seed(t)
    const paid = await prepare(t, s.articleId)
    await sendAndVerify(t, paid, () =>
      successResponse(HASH, [[eventFor(paid)]])
    )
    await freshPrice(t)
    for (let i = 0; i < 50; i++) {
      vi.advanceTimersByTime(1_000)
      await prepare(t, s.articleId, {
        payer: seedAddress(200 + Math.floor(i / 6)),
        key: keyOf(0x300 + i),
      })
    }
    const listed = await direct(t, s.authorId, { cursor: null })
    expect(listed.page.map((e) => e.id)).toEqual([await creditId(t, paid)])
    expect(listed.isDone).toBe(true)
  })

  it('loads on past fifty paid tips, each once, then ends', async () => {
    const t = newWorld()
    const s = await seed(t)
    const ids = new Set<string>()
    for (let i = 0; i < 51; i++) {
      vi.advanceTimersByTime(1_000)
      ids.add(await pay(t, s, i))
    }
    const { seen, done } = await pageAll(t, s.authorId, 20)
    expect(done).toBe(true)
    expect(seen).toHaveLength(51)
    expect(new Set(seen)).toEqual(ids)
  })

  it('twelve paid tips in one millisecond, read one at a time, each once, then ends', async () => {
    const t = newWorld()
    const s = await seed(t)
    const txs: Record<string, unknown> = {}
    const sent: Array<{ p: PreparedWalletTip; key: string; hash: string }> = []
    for (let i = 0; i < 12; i++) {
      const key = keyOf(0x900 + i)
      const p = await prepare(t, s.articleId, {
        payer: seedAddress(900 + i),
        key,
      })
      const hash = keyOf(0xf900 + i)
      txs[hash] = successResponse(hash, [[eventFor(p)]])
      sent.push({ p, key, hash })
    }
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch((method, params) =>
        method === 'getTransaction'
          ? txs[(params as { hash: string }).hash]
          : { status: 'NOT_FOUND' }
      )
    )
    for (const { p, key, hash } of sent)
      await t.mutation(api.walletTips.recordSubmitted, {
        submissionId: p.submissionId,
        observerKey: key,
        txHash: hash,
      })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const { seen, pages, done } = await pageAll(t, s.authorId, 1)
    expect(done).toBe(true)
    expect(seen).toHaveLength(12)
    const ids = await Promise.all(sent.map(({ p }) => creditId(t, p)))
    expect(new Set(seen)).toEqual(new Set(ids))
    expect(pages).toBeLessThanOrEqual(13)
  })

  it('a new tip with two pages loaded leaves every row in the list', async () => {
    const t = newWorld()
    const s = await seed(t)
    const all: string[] = []
    for (let i = 0; i < 25; i++) {
      vi.advanceTimersByTime(1_000)
      all.push(await pay(t, s, i))
    }
    const page1 = await direct(t, s.authorId, { cursor: null })
    const page2 = await direct(t, s.authorId, { cursor: page1.continueCursor })
    vi.advanceTimersByTime(1_000)
    all.push(await pay(t, s, 99))
    // The server keeps each loaded page's end when the page runs again
    // (Convex's query journal); here the end is passed as it was.
    const page1b = await direct(t, s.authorId, {
      cursor: null,
      endCursor: page1.continueCursor,
    })
    const page2b = await direct(t, s.authorId, {
      cursor: page1.continueCursor,
      endCursor: page2.continueCursor,
    })
    const shown = [...page1b.page, ...page2b.page].map((e) => e.id)
    expect(all.filter((id) => !shown.includes(id))).toEqual([])
    expect(shown).toHaveLength(26)
    expect(shown[0]).toBe(all.at(-1))
  })

  it('a split article: each writer’s row shows the share credited to them', async () => {
    const t = newWorld()
    const s = await seed(t)
    const p = await prepare(t, s.splitId, { requestId: 'split-request' })
    await sendAndVerify(t, p, () => successResponse(HASH, [[eventFor(p)]]))
    const earned = (userId: Id<'users'>) =>
      t.run((ctx) =>
        ctx.db
          .query('authorEarnings')
          .withIndex('by_user', (q) => q.eq('userId', userId))
          .first()
      )
    const author = await earned(s.authorId)
    const co = await earned(s.coauthorId)
    expect(author?.v2EarnedCents).toBe(48.75)
    expect(co?.v2EarnedCents).toBe(48.75)
    for (const [userId, credited] of [
      [s.authorId, author!],
      [s.coauthorId, co!],
    ] as const) {
      const { page } = await direct(t, userId, { cursor: null })
      expect(page).toHaveLength(1)
      expect(page[0]).toMatchObject({
        role: 'writer',
        amountCents: 50,
        netCents: credited.v2EarnedCents,
        feeCents: 1.25,
        requestId: null,
        txHash: null,
      })
      const units = Object.values(credited.walletEarnedBaseUnits ?? {})[0]
      expect(page[0]!.baseUnits).toMatchObject({
        gross: '20000000',
        net: units,
      })
    }
  })

  it('counts two wallets on one line as two supporters, public and internal', async () => {
    const t = newWorld()
    const s = await seed(t)
    const a = await prepare(t, s.articleId, { line: true })
    await sendAndVerify(t, a, () => successResponse(HASH, [[eventFor(a)]]))
    await freshPrice(t)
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
    const own = await as(t, s.authorId).query(
      api.highlightTips.getOwnArticlePassageStats,
      { articleId: s.articleId, window: 'all', asOfHour: 0 }
    )
    const stats = await t.query(internal.highlightTips.getArticleStats, {
      articleId: s.articleId,
    })
    expect(own!.totalTips).toBe(2)
    expect(own!.uniqueTippers).toBe(2)
    expect(stats.uniqueTippers).toBe(2)
  })
})

describe('with the backend switch off', () => {
  it('lists no direct tip and writes no list row; the balance list is unchanged', async () => {
    const t = newWorld()
    const s = await seed(t)
    // A wallet tip paid while the switch was on.
    const paid = await prepare(t, s.articleId)
    await sendAndVerify(t, paid, () =>
      successResponse(HASH, [[eventFor(paid)]])
    )
    vi.stubEnv('WALLET_TIPS_ENABLED', 'false')
    // A signed-in reader's verified direct tip.
    await t.run((ctx) =>
      ctx.db.patch(s.readerId, { stellarAddress: GUEST2, ...VERIFIED })
    )
    const signedIn = await t.run((ctx) =>
      prepareTips(ctx, {
        userId: s.readerId,
        requestId: 'signed-in-direct',
        mode: 'direct',
        items: [{ articleId: s.articleId, amountCents: 100, highlight: null }],
        now: Date.now(),
      })
    )
    expect(
      await t.run((ctx) =>
        applyStoredTippedEvent(ctx, {
          contractId: CORE,
          txHash: HASH2,
          ledger: 6_000_000,
          eventId: '0006000000-0000000001',
          event: storedEvent(signedIn as unknown as PreparedWalletTip),
          now: Date.now(),
        })
      )
    ).toBe('linked')
    // Signed-in direct tips are credited by the periodic earnings sync.
    expect(
      await t.mutation(internal.tipEarnings.syncV2TipEarnings, {})
    ).toMatchObject({ credited: 1 })
    expect(await direct(t, s.authorId, { cursor: null })).toEqual({
      page: [],
      isDone: true,
      continueCursor: '',
    })
    const listed = await balance(t, s.authorId)
    expect(listed.page).toEqual([])
    // Credited while off, the signed-in tip wrote no list row.
    const rows = await t.run(async (ctx) =>
      (await ctx.db.query('directTipCredits').collect()).map((r) => r.userId)
    )
    expect(rows).toEqual([s.authorId])
    // On again, the tip credited while on is listed.
    vi.stubEnv('WALLET_TIPS_ENABLED', 'true')
    const on = await direct(t, s.authorId, { cursor: null })
    expect(on.page.map((e) => e.id)).toEqual([await creditId(t, paid)])
  })
})
