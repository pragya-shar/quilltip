/// <reference types="vite/client" />
// The writer's direct tips (`activity.mineDirect`): one row per credited
// writer with that writer's share, standard pages that keep every row when
// a tip arrives with pages loaded, ties paged to the end, and the same rows
// whatever the backend switch says. The balance list (`activity.mine`) is
// the trunk's; scripts/chain/writer-list-pages.test.ts covers it.
import { describe, expect, it, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { prepareTips } from '../../convex/lib/chain/tipPrepare'
import { applyStoredTippedEvent } from '../../convex/lib/chain/submissionStore'
import { applyV2TipEarnings } from '../../convex/lib/v2Earnings'
import { UNLISTED_ROW_LIMIT } from '../../convex/tipEarnings'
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
  code,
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
import { sharedWalletTip } from './shares-kit'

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
    await sharedWalletTip(t, s, { requestId: 'split-request' })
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

/** What the writer's earnings count, and what their list shows. */
async function shown(t: T, userId: Id<'users'>) {
  const { page } = await direct(t, userId, { cursor: null })
  const earnings = await t.run((ctx) =>
    ctx.db
      .query('authorEarnings')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .first()
  )
  return {
    counted: [earnings?.v2TipCount ?? 0, earnings?.v2EarnedCents ?? 0],
    listed: [page.length, page.reduce((sum, e) => sum + e.netCents, 0)],
  }
}
const switchTips = (to: 'on' | 'off') =>
  vi.stubEnv('WALLET_TIPS_ENABLED', to === 'on' ? 'true' : '')

/** A signed-in reader's verified direct tip, credited by the periodic sync. */
async function signedInTip(t: T, s: Seeded) {
  await t.run((ctx) =>
    ctx.db.patch(s.readerId, { stellarAddress: GUEST2, ...VERIFIED })
  )
  const tip = await t.run((ctx) =>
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
        event: storedEvent(tip as unknown as PreparedWalletTip),
        now: Date.now(),
      })
    )
  ).toBe('linked')
  return tip
}
const sync = (t: T) => t.mutation(internal.tipEarnings.syncV2TipEarnings, {})

describe('the backend switch refuses new wallet tips and hides no paid one', () => {
  it('a tip under way as the switch goes off is listed as it is counted, then and later', async () => {
    const t = newWorld()
    const s = await seed(t)
    const paid = await prepare(t, s.articleId)
    switchTips('off')
    expect(await code(prepare(t, s.articleId, { key: KEY2 }))).toBe(
      'WALLET_TIPS_OFF'
    )
    await sendAndVerify(t, paid, () =>
      successResponse(HASH, [[eventFor(paid)]])
    )
    const whole = { counted: [1, 97.5], listed: [1, 97.5] }
    expect(await shown(t, s.authorId)).toEqual(whole)
    // The balance list is not where it stands.
    expect((await balance(t, s.authorId)).page).toEqual([])
    switchTips('on')
    expect(await shown(t, s.authorId)).toEqual(whole)
    const { page } = await direct(t, s.authorId, { cursor: null })
    expect(page.map((e) => e.id)).toEqual([await creditId(t, paid)])
  })

  it('a tip from before stays in the list while the switch is off', async () => {
    const t = newWorld()
    const s = await seed(t)
    const paid = await prepare(t, s.articleId)
    await sendAndVerify(t, paid, () =>
      successResponse(HASH, [[eventFor(paid)]])
    )
    switchTips('off')
    expect(await shown(t, s.authorId)).toEqual({
      counted: [1, 97.5],
      listed: [1, 97.5],
    })
  })

  it('a signed-in direct tip credited while it is off is listed too', async () => {
    const t = newWorld()
    const s = await seed(t)
    switchTips('off')
    await signedInTip(t, s)
    expect(await sync(t)).toMatchObject({ credited: 1 })
    expect(await shown(t, s.authorId)).toEqual({
      counted: [1, 97.5],
      listed: [1, 97.5],
    })
  })

  it('a split article’s tip under way: one row for each writer, with their share', async () => {
    const t = newWorld()
    const s = await seed(t)
    await sharedWalletTip(t, s, { beforeSend: () => switchTips('off') })
    for (const userId of [s.authorId, s.coauthorId])
      expect(await shown(t, userId)).toEqual({
        counted: [1, 48.75],
        listed: [1, 48.75],
      })
  })

  it('the same tip credited again, with the switch either way, gets no second row', async () => {
    const t = newWorld()
    const s = await seed(t)
    const paid = await prepare(t, s.articleId)
    switchTips('off')
    await sendAndVerify(t, paid, () =>
      successResponse(HASH, [[eventFor(paid)]])
    )
    const { tipId } = paid.items[0]!
    for (const to of ['off', 'on'] as const) {
      switchTips(to)
      expect(
        await t.run((ctx) => applyV2TipEarnings(ctx, 'tips', tipId, Date.now()))
      ).toBe('already_applied')
      expect(await sync(t)).toMatchObject({ credited: 0 })
      expect(await shown(t, s.authorId)).toEqual({
        counted: [1, 97.5],
        listed: [1, 97.5],
      })
    }
  })

  it('nobody signed in reads nothing', async () => {
    const t = newWorld()
    const s = await seed(t)
    await pay(t, s, 1)
    expect(
      await t.query(api.activity.mineDirect, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).toEqual({ page: [], isDone: true, continueCursor: '' })
    // Nor does a reader who wrote nothing.
    expect(await shown(t, s.readerId)).toEqual({
      counted: [0, 0],
      listed: [0, 0],
    })
  })
})

describe('the operator’s count of tips that the list lacks', () => {
  const count = (t: T) => t.query(internal.tipEarnings.unlistedTipsCount, {})
  const NONE = {
    writers: 0,
    counted: 0,
    listed: 0,
    writersShort: 0,
    missing: 0,
    writersOver: 0,
    tipsWithoutRow: 0,
  }
  /** An earlier release credited `tip` and wrote no row for `userId`. */
  const without = (t: T, tipId: Id<'tips'>, userId?: Id<'users'>) =>
    t.run(async (ctx) => {
      const rows = await ctx.db
        .query('directTipCredits')
        .withIndex('by_tip', (q) => q.eq('tipId', tipId))
        .collect()
      for (const row of rows)
        if (!userId || row.userId === userId) await ctx.db.delete(row._id)
    })
  const paidTip = async (t: T, s: Seeded, i: number, on = s.articleId) => {
    const credit = (await pay(t, s, i, on)) as Id<'directTipCredits'>
    return (await t.run((ctx) => ctx.db.get(credit)))!.tipId as Id<'tips'>
  }

  it('is zero in an empty world, and where each credit has its row', async () => {
    const t = newWorld()
    expect(await count(t)).toEqual(NONE)
    const s = await seed(t)
    await paidTip(t, s, 1)
    await paidTip(t, s, 2)
    expect(await count(t)).toEqual({
      ...NONE,
      writers: 1,
      counted: 2,
      listed: 2,
    })
    switchTips('off')
    expect(await count(t)).toEqual({
      ...NONE,
      writers: 1,
      counted: 2,
      listed: 2,
    })
  })

  it('finds a tip with no row, and one writer of two without theirs', async () => {
    const t = newWorld()
    const s = await seed(t)
    const first = await paidTip(t, s, 1)
    await paidTip(t, s, 2)
    await without(t, first)
    const one = {
      ...NONE,
      writers: 1,
      counted: 2,
      listed: 1,
      writersShort: 1,
      missing: 1,
      tipsWithoutRow: 1,
    }
    expect(await count(t)).toEqual(one)
    // A tip of an earlier epoch: the list would not show it.
    await t.run((ctx) => ctx.db.patch(first, { chainEpoch: 'testnet-before' }))
    expect(await count(t)).toEqual({ ...one, tipsWithoutRow: 0 })
  })

  it('counts each tip that one writer lacks', async () => {
    const t = newWorld()
    const s = await seed(t)
    const first = await paidTip(t, s, 1)
    const second = await paidTip(t, s, 2)
    await paidTip(t, s, 3)
    await without(t, first)
    await without(t, second)
    expect(await count(t)).toEqual({
      ...NONE,
      writers: 1,
      counted: 3,
      listed: 1,
      writersShort: 1,
      missing: 2,
      tipsWithoutRow: 2,
    })
  })

  it('counts a tip that was split once for each writer who lacks it', async () => {
    const t = newWorld()
    const s = await seed(t)
    const p = await sharedWalletTip(t, s)
    const tipId = p.items[0]!.tipId as Id<'tips'>
    await without(t, tipId, s.coauthorId)
    const part = {
      ...NONE,
      writers: 2,
      counted: 2,
      listed: 1,
      writersShort: 1,
      missing: 1,
    }
    // One of its rows is there, so the tip itself is not without one.
    expect(await count(t)).toEqual(part)
    await without(t, tipId)
    expect(await count(t)).toEqual({
      ...part,
      listed: 0,
      writersShort: 2,
      missing: 2,
      tipsWithoutRow: 1,
    })
  })

  it('says when a writer has more rows than counted tips, also with no earnings', async () => {
    const t = newWorld()
    const s = await seed(t)
    const tipId = await paidTip(t, s, 1)
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('directTipCredits').first())!
      const { _id, _creationTime, ...credit } = row
      await ctx.db.insert('directTipCredits', credit)
      await ctx.db.insert('directTipCredits', { ...credit, userId: s.readerId })
    })
    expect(await count(t)).toEqual({
      ...NONE,
      writers: 1,
      counted: 1,
      listed: 3,
      writersOver: 2,
    })
    expect(tipId).toBeDefined()
  })

  it('leaves out a tip held for review, and one not credited yet', async () => {
    const t = newWorld()
    const s = await seed(t)
    const tipId = await paidTip(t, s, 1)
    await without(t, tipId)
    await t.run((ctx) =>
      ctx.db.patch(tipId, { earningsSkipReason: 'needs_review' })
    )
    expect((await count(t)).tipsWithoutRow).toBe(0)
    await t.run((ctx) =>
      ctx.db.patch(tipId, {
        earningsSkipReason: undefined,
        earningsAppliedAt: undefined,
      })
    )
    expect((await count(t)).tipsWithoutRow).toBe(0)
  })

  it('gives no count past its limit', async () => {
    const t = newWorld()
    const s = await seed(t)
    const tipId = await paidTip(t, s, 1)
    const more = (n: number) =>
      t.run(async (ctx) => {
        const row = (await ctx.db
          .query('directTipCredits')
          .withIndex('by_tip', (q) => q.eq('tipId', tipId))
          .first())!
        const { _id, _creationTime, ...credit } = row
        for (let i = 0; i < n; i++)
          await ctx.db.insert('directTipCredits', credit)
      })
    await more(UNLISTED_ROW_LIMIT - 1)
    expect((await count(t)).listed).toBe(UNLISTED_ROW_LIMIT)
    await more(1)
    await expect(count(t)).rejects.toThrow('Incomplete tip count. No count.')
  })
})
