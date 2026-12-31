/// <reference types="vite/client" />
/**
 * The money views (`balance.session`, `activity.mine`, `earnings.mine`) and
 * their invariants M1 to M4 (`convex/lib/moneyViews.ts`): one receipt, one
 * reader entry and one writer entry per tip under double tap, retry, reload
 * during send and a second device, in every settlement state; spendable
 * never above the on-chain balance minus accepted unsettled value; pending
 * plus available equal to the net of the tips that have not failed; a failed
 * payout never increasing available. Fixtures: `tab-kit.ts`.
 */
import { signedInFixture } from './fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  DAY_LEDGERS,
  SETTLE_GRACE_LEDGERS,
  netOf,
  paidPartOf,
} from '../../convex/lib/chain/tabLedger'
import { tabShareCents } from '../../convex/lib/authorEarnings'
import {
  reservedHeld,
  syncCollectedCents,
  syncPaidPart,
  unpaidCents,
} from '../../convex/lib/chain/balanceFigures'
import {
  centsFromBaseUnits,
  receiptShareCents,
} from '../../convex/lib/moneyViews'
import { SETTLE_REQUEST_LEASE } from '../../convex/lib/chain/settleSchedule'
import {
  TAB_STATE_MAX_SILENCE_MS,
  TAB_STATE_STALE_LOG_CODE,
} from '../../convex/lib/chain/tabReadiness'
import {
  RECOUNT_PAGE,
  rebuildCollected,
  resyncReaderPage,
} from '../../convex/lib/chain/balanceRecount'
import { RECENT_REQUESTS } from '../../convex/balance'
import { OWN_TIPS_ON_ARTICLE_LIMIT } from '../../convex/activity'
import { activityItemOf } from '../../lib/payments/views'
import {
  SETTLER,
  ACCEPTOR_PUBLIC,
  EPOCH,
  HIGHLIGHT,
  LEDGER,
  OTHER_WRITER,
  PASSPHRASE,
  READER,
  TAB,
  TOKEN,
  WRITER,
  VALID_UNTIL,
  XLM,
  as,
  errorCode,
  ev,
  ingest,
  modules,
  prepare,
  seed,
  setLedger,
  sign,
  submit,
  tip,
  withTabEnv,
  type Seeded,
  type T,
} from './tab-kit'

withTabEnv()

const page = { numItems: 50, cursor: null }

it('both receipt reads keep the history without linking an unpublished article', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  await t.run((ctx) => ctx.db.patch(s.authorId, { name: 'Writer name' }))
  await tip(t, s, { cents: 25, highlight: HIGHLIGHT })

  const reader = as(t, s.readerId)
  const writer = as(t, s.authorId)
  const activity = async () =>
    Promise.all([
      reader
        .query(api.activity.mine, { role: 'reader', paginationOpts: page })
        .then(({ page }) => page[0]!),
      writer
        .query(api.activity.mine, { role: 'writer', paginationOpts: page })
        .then(({ page }) => page[0]!),
    ])
  const tab = async () =>
    (await reader.query(api.tabActivity.getMyTabTips, {}))!.tips[0]!
  const before = await activity()
  const tabBefore = await tab()
  expect(tabBefore.authorUsername).toBe('writer')
  for (const row of before) {
    expect(activityItemOf(row, Date.now()).article.href).toBe(
      `/writer/${row.article.slug}`
    )
    expect(row.passage).toBeTruthy()
  }

  await t.run(async (ctx) => {
    await ctx.db.patch(s.articleId, { published: false })
    await ctx.db.patch(s.articleId, {
      title: 'Unpublished title',
      slug: 'unpublished-slug',
      authorUsername: 'new-writer-handle',
    })
    await ctx.db.patch(s.authorId, { username: 'new-writer-handle' })
  })
  for (const [i, row] of (await activity()).entries()) {
    const original = before[i]!
    expect(row.article).toEqual({ ...original.article, authorUsername: null })
    expect(JSON.stringify(row.article)).not.toContain('new-writer-handle')
    expect(row).toMatchObject({
      passage: original.passage,
      amountCents: original.amountCents,
    })
    expect(activityItemOf(row, Date.now()).article.href).toBeNull()
  }
  const tabAfter = await tab()
  expect(tabAfter).toEqual({ ...tabBefore, authorUsername: null })
  expect(JSON.stringify(tabAfter)).not.toContain('new-writer-handle')
})

async function views(t: T, s: Seeded) {
  const reader = as(t, s.readerId)
  const writer = as(t, s.authorId)
  const [session, readerActivity, writerActivity, earnings] = await Promise.all(
    [
      reader.query(api.balance.session, {}),
      reader.query(api.activity.mine, { role: 'reader', paginationOpts: page }),
      writer.query(api.activity.mine, { role: 'writer', paginationOpts: page }),
      writer.query(api.earnings.mine, {}),
    ]
  )
  return {
    session: session!,
    readerActivity,
    writerActivity,
    earnings: earnings!,
  }
}

async function receipts(t: T) {
  return t.run(async (ctx) => ctx.db.query('tabReceipts').collect())
}

async function tipCents(t: T) {
  const rows = await receipts(t)
  return new Map(rows.map((r) => [r._id as string, r.amountCents ?? 0]))
}

/** Equal on the 1/10,000-cent grid of the running figures. */
function expectCents(actual: number, expected: number) {
  expect(Math.round(actual * 10_000)).toBe(Math.round(expected * 10_000))
}

/**
 * Checks M1 to M3 against the ledger rows after any step, and returns the
 * writer's available cents for M4.
 */
async function checkInvariants(t: T, s: Seeded) {
  const v = await views(t, s)
  const rows = await receipts(t)
  const cents = await tipCents(t)
  const account = await t.run(async (ctx) =>
    ctx.db.query('tabAccounts').first()
  )
  const pairs = await t.run(async (ctx) =>
    ctx.db.query('tabVouchers').collect()
  )
  const paidOf = (r: (typeof rows)[number]) => {
    const pair = pairs.find(
      (p) =>
        p.tabAccountId === r.tabAccountId &&
        p.keyId === r.keyId &&
        p.writerAddress === r.writerAddress
    )
    return paidPartOf(r, BigInt(pair?.paidOnChain ?? '0'))
  }

  // M1: one entry per receipt on each side, and one receipt per tip row.
  const readerIds = v.readerActivity.page.map((e) => e.id)
  const writerIds = v.writerActivity.page.map((e) => e.id)
  expect(new Set(readerIds).size).toBe(readerIds.length)
  expect(new Set(writerIds).size).toBe(writerIds.length)
  expect([...readerIds].sort()).toEqual(rows.map((r) => r._id).sort())
  // The writer's side lists the receipts of the seeded writer only.
  const writerRows = rows.filter((r) => r.authorId === s.authorId)
  expect([...writerIds].sort()).toEqual(writerRows.map((r) => r._id).sort())
  expect(new Set(rows.map((r) => r.tipRowId)).size).toBe(rows.length)
  expect(new Set(rows.map((r) => r.clientRef)).size).toBe(rows.length)
  // Every receipt's money is applied to the running figures.
  expect(rows.every((r) => r.moneyAppliedStatus === r.status)).toBe(true)

  // M2: spendable is the confirmed balance minus the unpaid value of every
  // ACTIVE pair, never more than confirmed minus accepted-and-unsettled.
  if (account) {
    const confirmed = BigInt(account.confirmedBalance)
    const owed = pairs
      .filter((p) => p.state === 'ACTIVE')
      .reduce((sum, p) => {
        const d = BigInt(p.cumulative) - BigInt(p.paidOnChain)
        return sum + (d > BigInt(0) ? d : BigInt(0))
      }, BigInt(0))
    expect(BigInt(account.outstanding)).toBe(owed)
    const acceptedUnsettled = rows
      .filter((r) => r.status === 'ACCEPTED')
      .reduce((sum, r) => sum + BigInt(r.amount), BigInt(0))
    const available = BigInt(v.session.tokens[0]!.available)
    expect(available).toBe(
      confirmed - owed > BigInt(0) ? confirmed - owed : BigInt(0)
    )
    expect(available <= confirmed - acceptedUnsettled).toBe(true)
    expect(v.session.availableCents).toBe(centsFromBaseUnits(available, 1))
    // The reader's pending: the unpaid part of every tip still reserved.
    expectCents(
      v.session.pendingCents,
      rows
        .filter((r) => r.status === 'ACCEPTED' || r.status === 'SHORTFALL')
        .reduce(
          (sum, r) =>
            sum +
            unpaidCents(
              cents.get(r._id) ?? 0,
              BigInt(r.amount),
              paidOf(r).gross
            ),
          0
        )
    )
  }

  // M3: what is paid on chain is settled (a tip paid in part counts its
  // paid part, #552); the rest of a tip is pending while accepted, on hold
  // while short, not paid once its pair closed. Pending, available and
  // collected sum to the tips that did not fail plus the paid parts of
  // those that did.
  const shareOf = (r: (typeof rows)[number]) =>
    receiptShareCents(r, cents.get(r._id)!)
  const paidShare = (r: (typeof rows)[number]) =>
    tabShareCents(cents.get(r._id)!, paidOf(r).gross, BigInt(r.amount))
  const sumOf = (
    statuses: string[] | null,
    pick: (r: (typeof rows)[number]) => number
  ) =>
    writerRows
      .filter((r) => !statuses || statuses.includes(r.status))
      .reduce((sum, r) => sum + pick(r), 0)
  const e = v.earnings
  expectCents(e.pendingCents, sumOf(['ACCEPTED'], shareOf))
  expectCents(e.figures.settledCents, sumOf(null, paidShare))
  expectCents(
    e.availableCents + e.figures.tabCollectedCents,
    sumOf(null, paidShare)
  )
  expectCents(
    e.onHoldCents,
    sumOf(['SHORTFALL'], (r) => shareOf(r) - paidShare(r))
  )
  expectCents(
    e.notPaidCents,
    sumOf(
      ['UNPAID', 'REJECTED', 'VOID_RESET'],
      (r) => shareOf(r) - paidShare(r)
    )
  )
  expectCents(
    e.pendingCents + e.availableCents + e.collectedCents,
    sumOf(['ACCEPTED'], shareOf) +
      sumOf(null, paidShare) +
      e.figures.walletCents
  )
  expectCents(
    e.totalCents,
    e.pendingCents + e.availableCents + e.collectedCents
  )
  expect(e.pendingCount).toBe(
    writerRows.filter((r) => r.status === 'ACCEPTED').length
  )
  // A tip counts once, from its first paid part.
  expect(e.settledCount).toBe(
    writerRows.filter((r) => paidOf(r).net > BigInt(0)).length
  )
  // Base units: available is the paid net minus what was collected, the
  // same paid parts as the cents.
  const writerPairs = pairs.filter((p) => p.authorId === s.authorId)
  const settledBase = writerRows.reduce(
    (sum, r) => sum + paidOf(r).net,
    BigInt(0)
  )
  const ready = settledBase - BigInt(e.baseUnits.collected)
  expect(BigInt(e.baseUnits.available)).toBe(
    ready > BigInt(0) ? ready : BigInt(0)
  )
  expect(BigInt(e.baseUnits.pendingAndOnHold)).toBe(
    writerPairs.reduce((sum, p) => sum + BigInt(p.pendingNet), BigInt(0))
  )
  return { available: e.availableCents, views: v }
}

describe('exactly once per tip', () => {
  it('lists a double-tapped, retried tip once on each side', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // Double tap: both taps carry the request id of one tip.
    const a = await prepare(t, s, { cents: 100, requestId: 'tap-1' })
    const b = await prepare(t, s, { cents: 100, requestId: 'tap-1' })
    expect(b.prepareId).toBe(a.prepareId)
    const first = await submit(t, s, a)
    // A lost response: the same signed voucher again.
    const again = await submit(t, s, a)
    expect(again).toMatchObject({
      receiptId: first.receiptId,
      alreadyAccepted: true,
    })
    const { views: v } = await checkInvariants(t, s)
    expect(v.readerActivity.page).toHaveLength(1)
    expect(v.writerActivity.page).toHaveLength(1)
    expect(v.session.recentRequestIds).toEqual(['tap-1'])
    expect(v.readerActivity.page[0]).toMatchObject({
      requestId: 'tap-1',
      amountCents: 100,
      state: 'accepted',
      notPaidReason: null,
      counterparty: { name: 'writer', username: 'writer' },
    })
    expect(v.writerActivity.page[0]).toMatchObject({
      state: 'accepted',
      id: first.receiptId,
      requestId: null,
      txHash: null,
      // The tipper is never named to the writer.
      counterparty: { name: 'A reader', username: null },
    })
    expect(v.earnings).toMatchObject({ pendingCount: 1, settledCount: 0 })
  })

  it('accepts a tip once when the same request is prepared and sent again', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // Prepared twice under one request id, as a call made again after a lost
    // answer: the same receipt to sign.
    const before = await prepare(t, s, { cents: 25, requestId: 'reload-1' })
    const after = await prepare(t, s, { cents: 25, requestId: 'reload-1' })
    expect(after).toEqual({ ...before, existing: true })
    expect(sign(after)).toBe(sign(before))
    await submit(t, s, after)
    // And again after the submit landed but before its answer.
    const replay = await prepare(t, s, { cents: 25, requestId: 'reload-1' })
    expect((await submit(t, s, replay)).alreadyAccepted).toBe(true)
    const { views: v } = await checkInvariants(t, s)
    expect(v.readerActivity.page.map((e) => e.requestId)).toEqual(['reload-1'])
    expect(v.writerActivity.page).toHaveLength(1)
  })

  it('accepts one receipt when two devices submit the same tip', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, { cents: 50, requestId: 'shared-1' })
    const [x, y] = await Promise.all([submit(t, s, p), submit(t, s, p)])
    expect(x.receiptId).toBe(y.receiptId)
    expect([x.alreadyAccepted, y.alreadyAccepted].sort()).toEqual([false, true])
    // Any other voucher for the accepted tip is refused.
    // Flip the first byte, so the voucher always differs from the accepted one.
    const valid = sign(p)
    const forged =
      (parseInt(valid.slice(0, 2), 16) ^ 0xff).toString(16).padStart(2, '0') +
      valid.slice(2)
    expect(await errorCode(submit(t, s, p, { signature: forged }))).toBe(
      'TAB_DUPLICATE_REFERENCE'
    )
    // Another user cannot claim the request id.
    expect(
      await errorCode(
        prepare(t, s, {
          cents: 50,
          requestId: 'shared-1',
          userId: s.authorId,
        })
      )
    ).toBe('INVALID_PREPARE')
    const { views: v } = await checkInvariants(t, s)
    expect(v.readerActivity.page).toHaveLength(1)
    expect(v.writerActivity.page).toHaveLength(1)
  })
})

describe('what each side is told', () => {
  it('states each tip’s fee and unpaid part, so no screen subtracts', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 25 }) // 2.5 M base units
    const entry = async (role: 'reader' | 'writer') =>
      (
        await as(t, role === 'reader' ? s.readerId : s.authorId).query(
          api.activity.mine,
          { role, paginationOpts: page }
        )
      ).page[0]!
    expect(await entry('writer')).toMatchObject({
      amountCents: 25,
      netCents: 24.375,
      feeCents: 0.625,
      paidCents: 0,
      unpaidCents: 25,
      unpaidNetCents: 24.375,
    })
    // Paid for 0.5 M of 2.5 M: a fifth.
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(2_500_000),
        paidAfter: BigInt(500_000),
        gross: BigInt(500_000),
      })
    )
    expect(await entry('writer')).toMatchObject({
      feeCents: 0.625,
      paidCents: 5,
      paidNetCents: 4.875,
      unpaidCents: 20,
      unpaidNetCents: 19.5,
    })
    expect(await entry('reader')).toMatchObject({
      paidCents: 5,
      unpaidCents: 20,
    })
  })

  it('places a tip on hold for shortfall: reserved for the reader, on hold for the writer, ready for neither', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t) // 10 XLM on chain
    await tip(t, s, { cents: 100 })
    await ingest(t, ev.voucherSkipped(BigInt(10_000_000), 4))
    const v = (await checkInvariants(t, s)).views
    // The reader: inside pending (still reserved), never in spendable.
    expect(v.session).toMatchObject({ pendingCents: 100, availableCents: 900 })
    expect(v.readerActivity.page[0]).toMatchObject({
      state: 'not-paid',
      notPaidReason: 'shortfall',
      unpaidCents: 100,
    })
    // The writer: neither on its way nor ready; on hold, with its count.
    expect(v.earnings).toMatchObject({
      pendingCents: 0,
      availableCents: 0,
      onHoldCents: 97.5,
      onHoldCount: 1,
    })
    expect(v.writerActivity.page[0]).toMatchObject({
      state: 'not-paid',
      notPaidReason: 'shortfall',
      unpaidNetCents: 97.5,
    })
  })

  it('offers a signed-out visitor public tip terms only', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const terms = await t.query(api.balance.publicTipTerms, {})
    // The same terms a signed-in reader's limits use, without an account.
    const limits = (await as(t, s.readerId).query(api.balance.session, {}))!
      .limits!
    expect(terms).toEqual({
      perTipCents: limits.perTipCents,
      minTipCents: limits.minTipCents,
      quickTipMaxCents: limits.quickTipMaxCents,
      defaultTipCents: limits.defaultTipCents,
      priceUsd: expect.any(Number),
      priceAt: expect.any(Number),
      priceMaxAgeMs: 30 * 60 * 1000,
    })
    expect(Object.keys(terms!)).not.toContain('availableCents')
  })

  it('gives the oldest pending tip’s acceptance time, and none once paid', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const writer = as(t, s.authorId)
    expect((await writer.query(api.earnings.mine, {}))!.oldestPendingAt).toBe(
      null
    )
    await tip(t, s, { cents: 100 })
    await tip(t, s, { cents: 100 })
    const first = (await receipts(t)).reduce((a, r) =>
      r.acceptedAt < a.acceptedAt ? r : a
    )
    expect((await writer.query(api.earnings.mine, {}))!.oldestPendingAt).toBe(
      first.acceptedAt
    )
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(20_000_000),
        paidAfter: BigInt(20_000_000),
        gross: BigInt(20_000_000),
      })
    )
    expect((await writer.query(api.earnings.mine, {}))!.oldestPendingAt).toBe(
      null
    )
  })

  it('tells someone who never published or received a tip that they are not a writer', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = await as(t, s.readerId).query(api.earnings.mine, {})
    expect(reader!.isWriter).toBe(false)
    const writer = await as(t, s.authorId).query(api.earnings.mine, {})
    expect(writer!.isWriter).toBe(true)
  })
})

describe("a reader's own tips on one article", () => {
  it('lists only the caller’s accepted and settled tips there, with the passage, bounded', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, requestId: 'line-1', highlight: HIGHLIGHT })
    await tip(t, s, { cents: 25, requestId: 'article-1' })
    // Another article: not listed.
    await tip(t, s, { cents: 10, articleId: s.otherArticleId })
    // A rejected receipt on this article: not listed.
    await t.run(async (ctx) => {
      const first = (await ctx.db.query('tabReceipts').first())!
      await ctx.db.insert('tabReceipts', {
        ...(({ _id: _i, _creationTime: _c, ...rest }) => rest)(first),
        clientRef: 'f'.repeat(32),
        leafHash: 'f'.repeat(64),
        requestId: 'rejected-1',
        status: 'REJECTED',
        acceptedAt: first.acceptedAt + 1,
      })
    })

    const mine = await as(t, s.readerId).query(api.activity.mineOnArticle, {
      articleId: s.articleId,
    })
    expect(mine.complete).toBe(true)
    expect(mine.tips.map((x) => x.requestId).sort()).toEqual([
      'article-1',
      'line-1',
    ])
    const line = mine.tips.find((x) => x.requestId === 'line-1')!
    expect(line).toMatchObject({
      passage: HIGHLIGHT,
      amountCents: 10,
      state: 'accepted',
    })
    expect(
      mine.tips.find((x) => x.requestId === 'article-1')!.passage
    ).toBeNull()

    // The writer and a signed-out visitor see none of the reader's tips.
    for (const query of [
      as(t, s.authorId).query(api.activity.mineOnArticle, {
        articleId: s.articleId,
      }),
      t.query(api.activity.mineOnArticle, { articleId: s.articleId }),
    ])
      expect(await query).toEqual({ tips: [], complete: true })
  })

  it('says when there are more than it returns', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, requestId: 'seed' })
    await t.run(async (ctx) => {
      const first = (await ctx.db.query('tabReceipts').first())!
      const { _id: _i, _creationTime: _c, ...rest } = first
      for (let i = 0; i < OWN_TIPS_ON_ARTICLE_LIMIT; i++)
        await ctx.db.insert('tabReceipts', {
          ...rest,
          clientRef: i.toString(16).padStart(32, '0'),
          leafHash: i.toString(16).padStart(64, '0'),
          requestId: `more-${i}`,
          acceptedAt: first.acceptedAt + i + 1,
        })
    })
    const mine = await as(t, s.readerId).query(api.activity.mineOnArticle, {
      articleId: s.articleId,
    })
    expect(mine.tips).toHaveLength(OWN_TIPS_ON_ARTICLE_LIMIT)
    expect(mine.complete).toBe(false)
    // Newest first.
    expect(mine.tips[0]!.requestId).toBe(
      `more-${OWN_TIPS_ON_ARTICLE_LIMIT - 1}`
    )
  })

  it('fills its page past rows it leaves out, and never shows one reader another’s tips', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, requestId: 'kept-1' })
    await t.run(async (ctx) => {
      const first = (await ctx.db.query('tabReceipts').first())!
      const { _id: _i, _creationTime: _c, ...rest } = first
      // More refused rows, newer than the accepted one, than a page holds.
      for (let i = 0; i < OWN_TIPS_ON_ARTICLE_LIMIT + 5; i++)
        await ctx.db.insert('tabReceipts', {
          ...rest,
          clientRef: i.toString(16).padStart(32, '0'),
          leafHash: i.toString(16).padStart(64, '0'),
          requestId: `refused-${i}`,
          status: 'REJECTED',
          acceptedAt: first.acceptedAt + i + 1,
        })
    })
    const mine = await as(t, s.readerId).query(api.activity.mineOnArticle, {
      articleId: s.articleId,
    })
    expect(mine.tips.map((x) => x.requestId)).toEqual(['kept-1'])
    expect(mine.complete).toBe(true)

    // Another account that has verified the same wallet sees none of the
    // tips: the tab account belongs to the first reader.
    const other = await t.run((ctx) =>
      ctx.db.insert('users', {
        email: 'other-reader@example.test',
        username: 'other_reader',
        usernameLower: 'other_reader',
        stellarAddress: READER,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
        createdAt: 1,
        updatedAt: 1,
      })
    )
    expect(
      await as(t, other).query(api.activity.mineOnArticle, {
        articleId: s.articleId,
      })
    ).toEqual({ tips: [], complete: true })
    const list = await as(t, other).query(api.activity.mine, {
      role: 'reader',
      paginationOpts: { numItems: 10, cursor: null },
    })
    expect(list.page).toEqual([])
  })

  it('puts the article id on every activity entry', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10 })
    const page = await as(t, s.readerId).query(api.activity.mine, {
      role: 'reader',
      paginationOpts: { numItems: 10, cursor: null },
    })
    expect(page.page[0]!.article.id).toBe(s.articleId)
  })
})

describe('a device asks about its own tips by request id', () => {
  it('answers for a tip older than the newest accepted ids, and only to its reader', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10, requestId: 'mine-oldest' })
    for (let i = 0; i < RECENT_REQUESTS; i++) await tip(t, s, { cents: 10 })
    const reader = as(t, s.readerId)
    const session = await reader.query(api.balance.session, {})
    expect(session!.recentRequestIds).toHaveLength(RECENT_REQUESTS)
    expect(session!.recentRequestIds).not.toContain('mine-oldest')
    expect(
      await reader.query(api.balance.acceptedRequests, {
        requestIds: ['mine-oldest', 'never-sent'],
      })
    ).toEqual(['mine-oldest'])
    // The writer is another user: it learns nothing about the reader's ids.
    expect(
      await as(t, s.authorId).query(api.balance.acceptedRequests, {
        requestIds: ['mine-oldest'],
      })
    ).toEqual([])
  })
})

describe('money states across settlement', () => {
  it('moves a tip from pending to available on settlement, once, without changing spendable', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const before = (await views(t, s)).session
    expect(before.availableCents).toBe(1000) // 10 XLM at $1
    await tip(t, s, {
      cents: 100,
      highlight: HIGHLIGHT,
      requestId: 'line-sent',
    })
    const accepted = await checkInvariants(t, s)
    const gross = BigInt(10_000_000) // $1 at $1 per XLM
    expect(accepted.views.session).toMatchObject({
      availableCents: 900,
      pendingCents: 100,
    })
    expect(accepted.views.earnings).toMatchObject({
      pendingCents: 97.5, // $1 less 2.5%
      availableCents: 0,
    })
    expect(accepted.views.readerActivity.page[0]!.passage).toBe(HIGHLIGHT.text)

    await ingest(
      t,
      ev.tabSettled({ cumulative: gross, paidAfter: gross, gross })
    )
    const settled = await checkInvariants(t, s)
    expect(settled.views.session).toMatchObject({
      // The debit and the release of the reservation cancel out.
      availableCents: 900,
      pendingCents: 0,
    })
    expect(settled.views.earnings).toMatchObject({
      pendingCents: 0,
      availableCents: 97.5,
      collectedCents: 0,
      settledCount: 1,
    })
    expect(settled.views.earnings.baseUnits.available).toBe(
      netOf(gross).toString()
    )
    expect(settled.views.writerActivity.page[0]).toMatchObject({
      state: 'on-chain',
      passage: HIGHLIGHT.text,
      netCents: 97.5,
      feeCents: 2.5,
      counterparty: { name: 'A reader', username: null },
      requestId: null,
      txHash: null,
    })
    expect(settled.views.readerActivity.page[0]).toMatchObject({
      state: 'on-chain',
      requestId: 'line-sent',
      txHash: 'ab'.repeat(32),
    })
    expect(settled.views.readerActivity.page).toHaveLength(1)
    // A replayed event changes nothing.
    await ingest(
      t,
      ev.tabSettled({ cumulative: gross, paidAfter: gross, gross })
    )
    expect((await checkInvariants(t, s)).views.earnings).toEqual(
      settled.views.earnings
    )
  })

  it('holds a tip skipped for shortfall apart from pending and available until it is paid', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 100 })
    const { available: was } = await checkInvariants(t, s)
    await ingest(t, ev.voucherSkipped(BigInt(10_000_000), 4))
    const held = await checkInvariants(t, s)
    expect(held.available).toBe(was)
    expect(held.views.earnings).toMatchObject({
      pendingCents: 0,
      availableCents: 0,
      onHoldCents: 97.5,
      onHoldCount: 1,
      settledCount: 0,
    })
    expect(held.views.writerActivity.page[0]).toMatchObject({
      state: 'not-paid',
      notPaidReason: 'shortfall',
    })
    // The reader's money stays reserved: it can still be paid.
    expect(held.views.session).toMatchObject({
      availableCents: 900,
      pendingCents: 100,
    })
    expect(held.views.readerActivity.page[0]).toMatchObject({
      state: 'not-paid',
      notPaidReason: 'shortfall',
    })
    // The reader adds funds and the payout goes through: available once.
    await ingest(t, ev.deposited(READER, XLM, BigInt(11) * XLM))
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(10_000_000),
        paidAfter: BigInt(10_000_000),
        gross: BigInt(10_000_000),
      })
    )
    const paid = await checkInvariants(t, s)
    expect(paid.views.earnings).toMatchObject({
      onHoldCents: 0,
      availableCents: 97.5,
      settledCount: 1,
    })
  })

  it('returns an unpaid tip to the reader and never makes it available', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 100 })
    const { available: was } = await checkInvariants(t, s)
    await setLedger(t, VALID_UNTIL + SETTLE_GRACE_LEDGERS + 1)
    await t.mutation(internal.tabs.sweepUnpaid, {})
    const unpaid = await checkInvariants(t, s)
    expect(unpaid.available).toBe(was)
    expect(unpaid.views.earnings).toMatchObject({
      pendingCents: 0,
      availableCents: 0,
      notPaidCents: 97.5,
      notPaidCount: 1,
    })
    expect(unpaid.views.session).toMatchObject({
      availableCents: 1000,
      pendingCents: 0,
    })
    expect(unpaid.views.readerActivity.page[0]).toMatchObject({
      state: 'not-paid',
      notPaidReason: 'expired',
    })
  })

  it('returns a rejected tip to the reader and never makes it available', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 100 })
    await tip(t, s, { cents: 25 })
    const pair = await t.run(async (ctx) => ctx.db.query('tabVouchers').first())
    await t.mutation(internal.tabSettlement.rejectSettlementVouchers, {
      items: [{ voucherId: pair!._id, reason: 'simulation:test' }],
    })
    const rejected = await checkInvariants(t, s)
    expect(rejected.available).toBe(0)
    expect(rejected.views.earnings).toMatchObject({
      pendingCents: 0,
      availableCents: 0,
      notPaidCount: 2,
    })
    expect(rejected.views.session.availableCents).toBe(1000)
    expect(
      rejected.views.writerActivity.page.map((e) => e.notPaidReason)
    ).toEqual(['rejected', 'rejected'])
  })

  it('counts the paid part of a short payment as ready and holds the rest, one tip each', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10 }) // 1.0 M base units
    await tip(t, s, { cents: 25 }) // 2.5 M
    await tip(t, s, { cents: 4 }) // 0.4 M
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(3_900_000),
        paidAfter: BigInt(1_500_000),
        gross: BigInt(1_500_000),
      })
    )
    const partial = await checkInvariants(t, s)
    // The 10 cent tip is paid; the 25 cent tip is paid for 0.5 M of 2.5 M.
    // Ready: 9.75 + 24.375 x 1/5 = 14.625 cents, netOf(1.5 M) base units.
    // On hold: the rest of the 25 cent tip (19.5) and the 4 cent tip (3.9).
    expect(partial.views.earnings).toMatchObject({
      availableCents: 14.625,
      onHoldCents: 23.4,
      onHoldCount: 2,
      pendingCents: 0,
      settledCount: 2,
    })
    expect(partial.views.earnings.baseUnits.available).toBe(
      netOf(BigInt(1_500_000)).toString()
    )
    // The reader: the unpaid parts stay reserved (25 cents x 4/5, and 4).
    expect(partial.views.session!.pendingCents).toBe(24)
    // Paid in full later: all of it ready, nothing on hold, still two tips
    // plus the third.
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(3_900_000),
        paidAfter: BigInt(3_900_000),
        gross: BigInt(2_400_000),
      })
    )
    const full = await checkInvariants(t, s)
    expect(full.views.earnings).toMatchObject({
      onHoldCents: 0,
      onHoldCount: 0,
      pendingCents: 0,
      settledCount: 3,
      baseUnits: { available: netOf(BigInt(3_900_000)).toString() },
    })
    expectCents(full.views.earnings.availableCents, 9.75 + 24.375 + 3.9)
    expect(full.views.session!.pendingCents).toBe(0)
  })

  it('matches a collect seen before the last payment of a partly paid tip against what that payment paid', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 100 }) // 10 M
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(10_000_000),
        paidAfter: BigInt(4_000_000),
        gross: BigInt(4_000_000),
      })
    )
    // The writer collects everything settled and more (the rest, early).
    await ingest(t, ev.claimed(WRITER, netOf(BigInt(10_000_000))))
    let e = (await checkInvariants(t, s)).views.earnings
    expect(e).toMatchObject({ availableCents: 0, collectedCents: 39 })
    expect(e.baseUnits.available).toBe('0')
    // The last payment settles the rest; the early collect covers exactly it.
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(10_000_000),
        paidAfter: BigInt(10_000_000),
        gross: BigInt(6_000_000),
      })
    )
    e = (await checkInvariants(t, s)).views.earnings
    expect(e).toMatchObject({
      availableCents: 0,
      collectedCents: 97.5,
      onHoldCents: 0,
      pendingCents: 0,
    })
    expect(e.baseUnits.available).toBe('0')
  })

  it('keeps every invariant through a mixed sequence of tips and outcomes', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    let last = 0
    const step = async (failure: boolean) => {
      const r = await checkInvariants(t, s)
      if (failure) expect(r.available).toBe(last)
      else expect(r.available >= last).toBe(true)
      last = r.available
    }
    await tip(t, s, { cents: 100 }) // 10 M base units
    await step(false)
    await tip(t, s, { cents: 300, highlight: HIGHLIGHT }) // 30 M
    await step(false)
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(10_000_000),
        paidAfter: BigInt(10_000_000),
        gross: BigInt(10_000_000),
      })
    )
    await step(false)
    await ingest(t, ev.voucherSkipped(BigInt(40_000_000), 4))
    await step(true)
    await tip(t, s, { cents: 100, articleId: s.otherArticleId })
    await step(false)
    await ingest(t, ev.deposited(READER, XLM, BigInt(10) * XLM))
    await step(false)
    await ingest(
      t,
      ev.tabSettled({
        cumulative: BigInt(40_000_000),
        paidAfter: BigInt(40_000_000),
        gross: BigInt(30_000_000),
      })
    )
    await step(false)
    await setLedger(t, VALID_UNTIL + SETTLE_GRACE_LEDGERS + 1)
    await t.mutation(internal.tabs.sweepUnpaid, {})
    await step(true)
    const final = await views(t, s)
    expect(final.earnings).toMatchObject({ settledCount: 2, notPaidCount: 0 })
    expect(final.readerActivity.page).toHaveLength(3)
  })
})

describe('totals at any history length and across collects', () => {
  /**
   * 5,000 accepted tips over 20 pairs, written at the table level as
   * receipts accepted before the running figures existed, then brought in
   * by the backfill: the totals must be exact, with no cap.
   */
  async function longHistory(
    t: T,
    s: Seeded,
    { keys: KEYS = 20, perPair: PER_PAIR = 250 } = {}
  ) {
    await ingest(t, ev.deposited(READER, BigInt(990) * XLM, BigInt(1000) * XLM))
    for (let k = 1; k < KEYS; k++) await ingest(t, ev.keyRegistered(READER, k))
    // One real tip gives a tip row to point the rows at.
    await tip(t, s, { cents: 1, requestId: 'anchor' })
    return t.run(async (ctx) => {
      const account = (await ctx.db.query('tabAccounts').first())!
      const anchor = (await ctx.db.query('tabReceipts').first())!
      const anchorRow = (await ctx.db.get(anchor.tipRowId as Id<'tips'>))!
      // Each tip has its own row, as acceptance makes it.
      const tipRow = async (
        requestId: string,
        cents: number,
        amount: bigint
      ) => {
        const {
          _id: _ignoredId,
          _creationTime: _ignoredTime,
          earningsAppliedAt: _ignoredApplied,
          netBaseUnits: _ignoredNet,
          feeBaseUnits: _ignoredFee,
          ...rest
        } = anchorRow
        return ctx.db.insert('tips', {
          ...rest,
          requestId,
          clientRef: requestId.slice(0, 32),
          amountCents: cents,
          amountUsd: cents / 100,
          grossBaseUnits: amount.toString(),
          status: 'ACCEPTED',
        })
      }
      const now = Date.now()
      let outstanding = BigInt(account.outstanding)
      let expectedCents = 0
      let expectedShare = 0
      for (let k = 1; k < KEYS; k++) {
        let cumulative = BigInt(0)
        const leafHashes: string[] = []
        for (let seq = 1; seq <= PER_PAIR; seq++) {
          const cents = 1 + ((k + seq) % 5)
          const amount = BigInt(cents) * BigInt(100_000) // at $1 per XLM
          cumulative += amount
          outstanding += amount
          expectedCents += cents
          const leaf = (k * 1000 + seq).toString(16).padStart(64, '0')
          leafHashes.push(leaf)
          const r = {
            amount: amount.toString(),
            cumulativeAfter: cumulative.toString(),
          }
          expectedShare += receiptShareCents(r, cents)
          await ctx.db.insert('tabReceipts', {
            network: 'TESTNET',
            chainEpoch: EPOCH,
            tabAccountId: account._id,
            keyId: k,
            writerAddress: WRITER,
            authorId: s.authorId,
            articleId: s.articleId,
            articleKey: anchor.articleKey,
            seq,
            ...r,
            clientRef: leaf.slice(0, 32),
            contentHash: anchor.contentHash,
            leafHash: leaf,
            tipRowId: await tipRow(leaf, cents, amount),
            status: 'ACCEPTED',
            receiptsRoot: leaf,
            voucherSignature: anchor.voucherSignature,
            acceptorPublicKey: ACCEPTOR_PUBLIC,
            acceptanceSignature: anchor.acceptanceSignature,
            acceptedAt: now - k * 1000 - seq,
            amountCents: cents,
            createdAt: now,
            updatedAt: now,
          })
        }
        await ctx.db.insert('tabVouchers', {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          tabAccountId: account._id,
          tabContractId: TAB,
          tokenContractId: TOKEN,
          readerAddress: READER,
          keyId: k,
          writerAddress: WRITER,
          authorId: s.authorId,
          cumulative: cumulative.toString(),
          receiptsRoot: leafHashes[leafHashes.length - 1]!,
          leafHashes,
          signature: anchor.voucherSignature,
          acceptance: {
            acceptor: ACCEPTOR_PUBLIC,
            signature: anchor.acceptanceSignature,
          },
          seq: PER_PAIR,
          paidOnChain: '0',
          unsettled: true,
          oldestUnsettledAt: now - k * 1000 - PER_PAIR,
          state: 'ACTIVE',
          settleBy: VALID_UNTIL + SETTLE_GRACE_LEDGERS,
          settleQueue: 'ready',
          earnedNet: '0',
          pendingNet: '0',
          acceptedAt: now,
          updatedAt: now,
        })
      }
      await ctx.db.patch(account._id, { outstanding: outstanding.toString() })
      return {
        keys: KEYS,
        perPair: PER_PAIR,
        // Plus the anchor tip of 1 cent.
        reservedCents: expectedCents + 1,
        share: expectedShare,
      }
    })
  }

  it('keeps exact totals for 5,000 tips on both sides, after a backfill', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const h = await longHistory(t, s)
    await t.mutation(internal.balanceBackfill.start, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    // Running the backfill again changes nothing.
    const once = await views(t, s)
    await t.mutation(internal.balanceBackfill.start, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const twice = await views(t, s)
    expect(twice.earnings).toEqual(once.earnings)
    expect(twice.session.pendingCents).toBe(once.session.pendingCents)

    const anchorShare = tabShareCents(1, BigInt(100_000), BigInt(100_000))
    expect(once.session.pendingCents).toBe(h.reservedCents)
    expect(once.earnings.pendingCount).toBe((h.keys - 1) * h.perPair + 1)
    expectCents(once.earnings.pendingCents, h.share + anchorShare)

    // Settle half the pairs: the totals move exactly, once.
    let settledShare = 0
    const rows = await receipts(t)
    for (let k = 1; k <= 10; k++) {
      const pair = rows.filter((r) => r.keyId === k)
      const cumulative = BigInt(pair[pair.length - 1]!.cumulativeAfter)
      settledShare += pair.reduce(
        (sum, r) => sum + receiptShareCents(r, r.amountCents!),
        0
      )
      await ingest(
        t,
        ev.tabSettled({
          keyId: k,
          cumulative,
          paidAfter: cumulative,
          gross: cumulative,
        })
      )
    }
    const after = await views(t, s)
    expectCents(after.earnings.availableCents, settledShare)
    expectCents(
      after.earnings.pendingCents + after.earnings.availableCents,
      h.share + anchorShare
    )
    expect(after.earnings.settledCount).toBe(10 * h.perPair)

    // The writer's list pages through every tip, once each.
    const seen = new Set<string>()
    let cursor: string | null = null
    for (;;) {
      const p: {
        page: { id: string }[]
        isDone: boolean
        continueCursor: string
      } = await as(t, s.authorId).query(api.activity.mine, {
        role: 'writer',
        paginationOpts: { numItems: 50, cursor },
      })
      for (const e of p.page) seen.add(e.id)
      if (p.isDone) break
      cursor = p.continueCursor
    }
    expect(seen.size).toBe((h.keys - 1) * h.perPair + 1)
  }, 120_000)

  it('pages a reader and a writer with many receipts, one mutation at a time, with settlements between pages', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // Two pairs of 150 tips and the anchor: more than one page on each side.
    const h = await longHistory(t, s, { keys: 3, perPair: 150 })
    expect((h.keys - 1) * h.perPair + 1).toBeGreaterThan(RECOUNT_PAGE)
    const rows = await receipts(t)
    const shareOf = (k: number) =>
      rows
        .filter((r) => r.keyId === k)
        .reduce((sum, r) => sum + receiptShareCents(r, r.amountCents!), 0)
    const settle = (k: number) => {
      const pair = rows.filter((r) => r.keyId === k)
      const cumulative = BigInt(pair[pair.length - 1]!.cumulativeAfter)
      return ingest(
        t,
        ev.tabSettled({
          keyId: k,
          cumulative,
          paidAfter: cumulative,
          gross: cumulative,
        })
      )
    }
    const marked = () =>
      t.run(
        async (ctx) =>
          (await ctx.db.query('tabReceipts').collect()).filter(
            (r) => r.moneyAppliedStatus !== undefined
          ).length
      )
    const reservedMarked = () =>
      t.run(
        async (ctx) =>
          (await ctx.db.query('tabReceipts').collect()).filter(
            (r) => r.moneyReservedCents !== undefined
          ).length
      )
    // One scheduled mutation at a time, until `done` (bounded).
    const stepUntil = async (done: () => Promise<boolean>) => {
      for (let i = 0; !(await done()); i++) {
        if (i > 20) throw new Error('the backfill made no progress')
        vi.runOnlyPendingTimers()
        await t.finishInProgressScheduledFunctions()
      }
    }

    await t.mutation(internal.balanceBackfill.start, {})
    // The reader's first page of receipts, then a settlement of pair 2.
    await stepUntil(async () => (await reservedMarked()) > 1)
    // One page, plus the anchor tip that acceptance marked.
    expect(await reservedMarked()).toBe(RECOUNT_PAGE + 1)
    await settle(2)
    // The writer's first page, then a settlement of pair 1.
    await stepUntil(async () => (await marked()) > 1 + h.perPair)
    expect(await marked()).toBeLessThan(rows.length)
    await settle(1)
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const anchorShare = tabShareCents(1, BigInt(100_000), BigInt(100_000))
    const once = await views(t, s)
    // Only the anchor tip is still on its way, on both sides.
    expect(once.session.pendingCents).toBe(1)
    expect(once.earnings.pendingCount).toBe(1)
    expectCents(once.earnings.pendingCents, anchorShare)
    expect(once.earnings.settledCount).toBe(2 * h.perPair)
    expectCents(once.earnings.availableCents, shareOf(1) + shareOf(2))
    expect(
      (await receipts(t)).every((r) => r.moneyAppliedStatus === r.status)
    ).toBe(true)

    // Again, start to end: the same figures.
    await t.mutation(internal.balanceBackfill.start, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const twice = await views(t, s)
    expect(twice.earnings).toEqual(once.earnings)
    expect(twice.session.pendingCents).toBe(once.session.pendingCents)
  }, 120_000)

  it('leaves no reserve behind when a settlement lands between the reader and writer passes, in one run', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // Five unmarked receipts on one pair and the anchor: one page each side.
    const h = await longHistory(t, s, { keys: 2, perPair: 5 })
    expect((h.keys - 1) * h.perPair + 1).toBeLessThan(RECOUNT_PAGE)
    const rows = await receipts(t)
    const pair = rows.filter((r) => r.keyId === 1)
    const cumulative = BigInt(pair[pair.length - 1]!.cumulativeAfter)

    await t.mutation(internal.balanceBackfill.start, {})
    // The reader's one-page recount, alone.
    vi.runOnlyPendingTimers()
    await t.finishInProgressScheduledFunctions()
    const afterReader = await t.run(
      async (ctx) => (await ctx.db.query('tabAccounts').first())!.reservedCents
    )
    expect(afterReader).toBe(h.reservedCents)
    // A settlement of the five lands before the writer pass.
    await ingest(
      t,
      ev.tabSettled({
        keyId: 1,
        cumulative,
        paidAfter: cumulative,
        gross: cumulative,
      })
    )
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // One run is enough: only the anchor tip is still reserved, as a
    // recount from the receipts says.
    const once = await views(t, s)
    expect(once.session.pendingCents).toBe(1)
    const fromReceipts = (await receipts(t))
      .filter((r) => r.status === 'ACCEPTED' || r.status === 'SHORTFALL')
      .reduce((sum, r) => sum + r.amountCents!, 0)
    expect(once.session.pendingCents).toBe(fromReceipts)
    expect(
      (await receipts(t)).every((r) => r.moneyReservedCents !== undefined)
    ).toBe(true)
  })

  /**
   * The rehearsal's case: two pairs of 50 receipts from before the running
   * figures (150 cents each) and the 1-cent anchor, 301 cents reserved.
   * Pair 1 settles between the backfill's reader and writer steps. The
   * truth is 151 cents, after the first run and after a second one.
   */
  async function settleBetweenSteps(
    settle: (t: T, cumulative: bigint) => Promise<void>
  ) {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const h = await longHistory(t, s, { keys: 3, perPair: 50 })
    expect(h.reservedCents).toBe(301)
    expect((h.keys - 1) * h.perPair + 1).toBeLessThan(RECOUNT_PAGE)
    const pair1 = (await receipts(t))
      .filter((r) => r.keyId === 1)
      .sort((a, b) => a.seq - b.seq)
    const cumulative = BigInt(pair1[pair1.length - 1]!.cumulativeAfter)
    const reserved = () =>
      t.run(
        async (ctx) =>
          (await ctx.db.query('tabAccounts').first())!.reservedCents
      )

    await t.mutation(internal.balanceBackfill.start, {})
    // The reader step alone.
    vi.runOnlyPendingTimers()
    await t.finishInProgressScheduledFunctions()
    expect(await reserved()).toBe(301)
    // Pair 1 settles before the writer step.
    await settle(t, cumulative)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await reserved()).toBe(151)
    expect((await views(t, s)).session.pendingCents).toBe(151)

    // A retry of the backfill does not change a correct figure.
    await t.mutation(internal.balanceBackfill.start, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await reserved()).toBe(151)
    expect((await views(t, s)).session.pendingCents).toBe(151)
    const markers = (await receipts(t)).reduce(
      (sum, r) => sum + (r.moneyReservedCents ?? 0),
      0
    )
    expect(markers).toBe(151)
  }

  it('reserves 151 cents, not 301, when pair 1 of two pairs of 50 settles by event between the reader and writer steps, and again on a second backfill', async () => {
    await settleBetweenSteps(async (t, cumulative) => {
      await ingest(
        t,
        ev.tabSettled({
          keyId: 1,
          cumulative,
          paidAfter: cumulative,
          gross: cumulative,
        })
      )
    })
  }, 60_000)

  it('reserves 151 cents, not 301, when pair 1 of two pairs of 50 settles by reconcile between the reader and writer steps, and again on a second backfill', async () => {
    await settleBetweenSteps(async (t, cumulative) => {
      const account = await t.run(
        async (ctx) => (await ctx.db.query('tabAccounts').first())!
      )
      const ledger = account.balanceLedger + 10
      await t.run(async (ctx) => {
        const cursor = (await ctx.db.query('chainCursor').first())!
        if (cursor.lastLedger < ledger)
          await ctx.db.patch(cursor._id, { lastLedger: ledger })
      })
      const snap = await t.query(internal.chain.tabReconcile.snapshot, {
        reader: READER,
      })
      if (!snap) throw new Error('no snapshot')
      const result = await t.mutation(internal.chain.tabReconcile.reconcile, {
        tabAccountId: snap.tabAccountId,
        digest: snap.digest,
        pairs: snap.pairs,
        chain: {
          ledger,
          balance: (BigInt(account.confirmedBalance) - cumulative).toString(),
          paid: snap.pairs.map((p) => ({
            ...p,
            paid: (p.keyId === 1 ? cumulative : BigInt(0)).toString(),
          })),
        },
        apply: true,
      })
      expect(result).toMatchObject({ status: 'applied' })
    })
  }, 60_000)

  it('leaves no reserve behind when an on-hold receipt is partly paid between the reader and writer passes', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await longHistory(t, s, { keys: 2, perPair: 5 })
    // As left before the running figures existed: five tips skipped for
    // shortfall, never applied (no moneyAppliedStatus).
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query('tabReceipts').collect())
        if (r.keyId === 1) await ctx.db.patch(r._id, { status: 'SHORTFALL' })
    })
    const pair = (await receipts(t))
      .filter((r) => r.keyId === 1)
      .sort((a, b) => a.seq - b.seq)
    const cumulative = BigInt(pair[pair.length - 1]!.cumulativeAfter)
    await t.mutation(internal.balanceBackfill.start, {})
    // The reader pass alone, then half of the first tip is paid.
    vi.runOnlyPendingTimers()
    await t.finishInProgressScheduledFunctions()
    const half = BigInt(pair[0]!.amount) / BigInt(2)
    await ingest(
      t,
      ev.tabSettled({ keyId: 1, cumulative, paidAfter: half, gross: half })
    )
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // One run is enough: the account, the receipts' markers and a count
    // from the receipts agree.
    const rows = await receipts(t)
    const fromReceipts = rows
      .filter((r) => r.status === 'ACCEPTED' || r.status === 'SHORTFALL')
      .reduce((sum, r) => {
        const paid = r.keyId === 1 ? paidPartOf(r, half).gross : BigInt(0)
        return sum + unpaidCents(r.amountCents!, BigInt(r.amount), paid)
      }, 0)
    const markers = rows.reduce(
      (sum, r) => sum + (r.moneyReservedCents ?? 0),
      0
    )
    const once = await views(t, s)
    expectCents(once.session.pendingCents, fromReceipts)
    expectCents(markers, fromReceipts)
  })

  it('treats an unmarked, partly paid receipt as holding its whole cents on every path', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 100 }) // 10 M base units
    // As left by code that reserved before the markers existed: applied as
    // accepted, the whole tip reserved, no reserve marker, though the pair
    // had already paid 40% of it.
    const amount = BigInt(10_000_000)
    const paid = (gross: bigint) => ({ gross, net: netOf(gross) })
    const before = paid(BigInt(4_000_000))
    const after = paid(BigInt(6_000_000))
    const unmark = () =>
      t.run(async (ctx) => {
        const r = (await ctx.db.query('tabReceipts').first())!
        const { moneyReservedCents: _dropped, ...rest } = r
        await ctx.db.replace(r._id, { ...rest, moneyAppliedStatus: 'ACCEPTED' })
        await ctx.db.patch(r.tabAccountId, { reservedCents: 100 })
        return (await ctx.db.get(r._id))!
      })

    // The one rule, stated once.
    const unmarked = await unmark()
    expect(unmarked.moneyReservedCents).toBeUndefined()
    expect(reservedHeld(unmarked, 100)).toBe(100)

    // A further payment: what is left reserved is the unpaid part after it.
    await t.run(async (ctx) => {
      await syncPaidPart(ctx, unmarked, {
        amountCents: 100,
        before,
        after,
        token: TOKEN,
        now: Date.now(),
      })
    })
    const reservedAfterPayment = await t.run(
      async (ctx) => (await ctx.db.query('tabAccounts').first())!.reservedCents
    )
    expect(reservedAfterPayment).toBe(unpaidCents(100, amount, after.gross))

    // The paged recount reads the same receipt the same way: from the
    // whole cents to its unpaid part now.
    const again = await unmark()
    await t.run(async (ctx) => {
      await ctx.db.patch(again._id, { status: 'ACCEPTED' })
      const pair = (await ctx.db.query('tabVouchers').first())!
      await ctx.db.patch(pair._id, { paidOnChain: after.gross.toString() })
      await resyncReaderPage(ctx, again.tabAccountId, null, Date.now())
    })
    const reservedAfterPage = await t.run(
      async (ctx) => (await ctx.db.query('tabAccounts').first())!.reservedCents
    )
    expect(reservedAfterPage).toBe(reservedAfterPayment)
  })

  async function settleTwo(t: T, s: Seeded) {
    await tip(t, s, { cents: 100 }) // 10 M base units, 97.5 cents to the writer
    await tip(t, s, { cents: 300 }) // 30 M, 292.5 cents
    const gross = BigInt(40_000_000)
    await ingest(
      t,
      ev.tabSettled({ cumulative: gross, paidAfter: gross, gross })
    )
    return netOf(gross)
  }

  it('moves a collect from available to collected once, and shows the same after reopen', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const net = await settleTwo(t, s)
    const before = (await checkInvariants(t, s)).views.earnings
    expect(before).toMatchObject({ availableCents: 390, collectedCents: 0 })
    const claim = ev.claimed(WRITER, net)
    await ingest(t, claim)
    const after = (await checkInvariants(t, s)).views.earnings
    expect(after).toMatchObject({
      pendingCents: 0,
      availableCents: 0,
      collectedCents: 390,
      totalCents: 390,
      baseUnits: { available: '0', collected: net.toString() },
    })
    // A replayed event and a reopened screen show the same three figures.
    await ingest(t, claim)
    const reopened = await as(t, s.authorId).query(api.earnings.mine, {})
    expect(reopened).toEqual(after)
  })

  it('a corrected collected total also corrects the collected bookkeeping, so the next settled tip is ready', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const net = await settleTwo(t, s)
    await ingest(t, ev.claimed(WRITER, net))
    // A total counted twice before claim records existed, with the collected
    // bookkeeping built from that doubled total.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('authorEarnings')
        .withIndex('by_user', (q) => q.eq('userId', s.authorId))
        .first()
      await ctx.db.patch(row!._id, {
        collectedBaseUnits: {
          ...row!.collectedBaseUnits,
          [TOKEN]: (net * BigInt(2)).toString(),
        },
      })
      await rebuildCollected(ctx, s.authorId, TOKEN, Date.now())
    })
    const corrected = await t.mutation(
      internal.chain.tabClaims.recomputeCollected,
      { apply: true }
    )
    expect(corrected.differences).toHaveLength(1)

    // One more tip settles: its share is ready, not swallowed.
    await tip(t, s, { cents: 100 })
    const tipGross = BigInt(10_000_000)
    const cumulative = BigInt(50_000_000)
    await ingest(
      t,
      ev.tabSettled({ cumulative, paidAfter: cumulative, gross: tipGross })
    )
    const after = (await checkInvariants(t, s)).views.earnings
    expect(after.collectedCents).toBe(390)
    expectCents(after.availableCents, 97.5)
    expect(after.baseUnits).toMatchObject({
      available: netOf(tipGross).toString(),
      collected: net.toString(),
    })
  })

  // A stored `Claimed` event processed a second time (a restore re-queues
  // it) must not add to `collectedBaseUnits` again. Collected and ready
  // figures are derived from that field (issue 584, fixed).
  it('a stored Claimed event processed twice collects once (issue 584)', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const net = await settleTwo(t, s)
    const quarter = net / BigInt(4)
    await ingest(t, ev.claimed(WRITER, quarter))
    const once = await as(t, s.authorId).query(api.earnings.mine, {})
    expect(once).toMatchObject({
      collectedCents: 97.5,
      availableCents: 292.5,
    })
    // As after a restore: the stored event is queued and dispatched again.
    await t.run(async (ctx) => {
      const stored = (await ctx.db.query('chainEvents').collect()).filter(
        (e) => e.type.toLowerCase() === 'claimed'
      )
      expect(stored).toHaveLength(1)
      for (const e of stored) await ctx.db.patch(e._id, { handled: 'pending' })
    })
    await t.mutation(internal.chain.indexer.redispatch, {})
    const twice = await as(t, s.authorId).query(api.earnings.mine, {})
    expect(twice).toEqual(once)
  })

  it('values a partial collect at the average cost of what is available', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const net = await settleTwo(t, s) // 39 M base units, 390 cents available
    const quarter = net / BigInt(4)
    await ingest(t, ev.claimed(WRITER, quarter))
    let e = (await checkInvariants(t, s)).views.earnings
    expect(e.collectedCents).toBe(97.5) // round(390 x 1/4)
    expect(e.availableCents).toBe(292.5)
    // The rest empties the base units and moves all remaining cents.
    await ingest(t, ev.claimed(WRITER, net - quarter))
    e = (await checkInvariants(t, s)).views.earnings
    expect(e).toMatchObject({ availableCents: 0, collectedCents: 390 })
  })

  // The running fields as on a deployment that predates them: settled
  // receipts and indexed collects, with neither the lifetime totals nor
  // the running figures of the balance screens yet.
  async function clearRunningFigures(t: T) {
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('authorEarnings').collect())
        await ctx.db.patch(row._id, {
          tabTipCount: undefined,
          tabEarnedCents: undefined,
          tabSettledBaseUnits: undefined,
          walletEarnedBaseUnits: undefined,
          lifetimeTotalsAt: undefined,
          lifetimeRebuild: undefined,
          lifetimeRebuildTurnAt: undefined,
          tabPendingCents: undefined,
          tabPendingCount: undefined,
          tabOnHoldCents: undefined,
          tabOnHoldCount: undefined,
          tabNotPaidCents: undefined,
          tabNotPaidCount: undefined,
          tabCollectedCents: undefined,
          tabMatchedBaseUnits: undefined,
          tabAheadBaseUnits: undefined,
          tabCollectedAppliedBaseUnits: undefined,
        })
      for (const r of await ctx.db.query('tabReceipts').collect())
        await ctx.db.patch(r._id, {
          moneyAppliedStatus: undefined,
          moneyAppliedCents: undefined,
          moneyReservedCents: undefined,
        })
      for (const a of await ctx.db.query('tabAccounts').collect())
        await ctx.db.patch(a._id, { reservedCents: undefined })
    })
  }

  /** The lifetime totals' rebuild (#552), to its end. */
  async function lifetimeRebuild(t: T) {
    // Only this switch: the tab kit's own environment stays as it is.
    process.env.EARNINGS_TOTALS_REBUILD_ENABLED = 'true'
    try {
      for (let i = 0; i < 100; i += 1) {
        const pending = await t.query(
          internal.earningsTotalsBackfill.pendingRows,
          { limit: 1 }
        )
        if (pending.length === 0) return
        await t.action(internal.earningsTotalsBackfill.run, {})
      }
      throw new Error('the lifetime rebuild did not finish')
    } finally {
      delete process.env.EARNINGS_TOTALS_REBUILD_ENABLED
    }
  }

  async function backfill(t: T) {
    await t.mutation(internal.balanceBackfill.start, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
  }

  /** The order the backfills run in: the lifetime totals, then this one. */
  async function backfillInOrder(t: T) {
    await lifetimeRebuild(t)
    await backfill(t)
  }

  it('backfills settled and collected history, twice, and a later tip is ready, not collected', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const net = await settleTwo(t, s) // 400 cents, 39 M base units net
    await ingest(t, ev.claimed(WRITER, net))
    const live = await as(t, s.authorId).query(api.earnings.mine, {})
    expect(live).toMatchObject({ availableCents: 0, collectedCents: 390 })

    await clearRunningFigures(t)
    await backfillInOrder(t)
    const once = (await checkInvariants(t, s)).views.earnings
    expect(once).toEqual(live)
    // Either backfill again, in either order: the same figures.
    await backfill(t)
    await lifetimeRebuild(t)
    expect(await as(t, s.authorId).query(api.earnings.mine, {})).toEqual(live)

    // A new tip after the backfill: ready to withdraw, not collected.
    await tip(t, s, { cents: 100 })
    const before = BigInt(40_000_000)
    const after = BigInt(50_000_000)
    await ingest(
      t,
      ev.tabSettled({
        cumulative: after,
        paidAfter: after,
        gross: after - before,
      })
    )
    const e = (await checkInvariants(t, s)).views.earnings
    expect(e).toMatchObject({
      pendingCents: 0,
      availableCents: 97.5,
      collectedCents: 390,
      totalCents: 487.5,
      baseUnits: {
        available: (netOf(after) - netOf(before)).toString(),
        collected: net.toString(),
      },
    })
  })

  it('repairs collected figures a backfill without settled history left wrong', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const net = await settleTwo(t, s)
    await ingest(t, ev.claimed(WRITER, net))
    const live = await as(t, s.authorId).query(api.earnings.mine, {})
    // As left by the earlier backfill: settled history missing, the whole
    // collect held as ahead of it.
    await clearRunningFigures(t)
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query('tabReceipts').collect())
        await ctx.db.patch(r._id, { moneyAppliedStatus: r.status })
      const row = (await ctx.db.query('authorEarnings').collect()).find(
        (e) => e.userId === s.authorId
      )!
      await ctx.db.patch(row._id, {
        tabAheadBaseUnits: { [TOKEN]: net.toString() },
        tabMatchedBaseUnits: { [TOKEN]: '0' },
        tabCollectedAppliedBaseUnits: { [TOKEN]: net.toString() },
        tabCollectedCents: 0,
      })
    })
    await backfillInOrder(t)
    expect(await as(t, s.authorId).query(api.earnings.mine, {})).toEqual(live)
    await backfill(t)
    expect(await as(t, s.authorId).query(api.earnings.mine, {})).toEqual(live)
  })

  it('moves the same indexed collect once when its sync runs twice', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const net = await settleTwo(t, s)
    await ingest(t, ev.claimed(WRITER, net / BigInt(4)))
    const once = await as(t, s.authorId).query(api.earnings.mine, {})
    expect(once).toMatchObject({ collectedCents: 97.5, availableCents: 292.5 })
    // The same `Claimed` total applied again, past the indexer's event check.
    await t.run(async (ctx) => {
      await syncCollectedCents(ctx, s.authorId, TOKEN, Date.now())
      await syncCollectedCents(ctx, s.authorId, TOKEN, Date.now())
    })
    expect(await as(t, s.authorId).query(api.earnings.mine, {})).toEqual(once)
  })

  it('matches a collect indexed before the settlement that funded it', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 100 })
    const gross = BigInt(10_000_000)
    // The claim is indexed first: nothing is available to collect yet.
    await ingest(t, ev.claimed(WRITER, netOf(gross)))
    let e = (await checkInvariants(t, s)).views.earnings
    expect(e).toMatchObject({
      pendingCents: 97.5,
      availableCents: 0,
      collectedCents: 0,
    })
    await ingest(
      t,
      ev.tabSettled({ cumulative: gross, paidAfter: gross, gross })
    )
    e = (await checkInvariants(t, s)).views.earnings
    expect(e).toMatchObject({
      pendingCents: 0,
      availableCents: 0,
      collectedCents: 97.5,
      totalCents: 97.5,
    })
  })
})

describe('balance session', () => {
  it('is null signed out and empty without a balance', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    expect(await t.query(api.balance.session, {})).toBeNull()
    const none = await as(t, s.readerId).query(api.balance.session, {})
    expect(none).toMatchObject({
      status: 'none',
      accountAddress: READER,
      network: 'testnet',
      availableCents: 0,
      devices: [],
      settlement: { enabled: true },
    })
  })

  it('gives the limits, devices and ledger clock the tip control needs', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const session = await as(t, s.readerId).query(api.balance.session, {})
    expect(session).toMatchObject({
      status: 'open',
      onChain: true,
      availableCents: 1000,
      pendingCents: 0,
      limits: {
        perTipCents: 500, // TAB_TIP_MAX_CENTS, $5
        dailyCents: 2000,
        minTipCents: 1,
        defaultTipCents: 100,
        quickTipMaxCents: 500,
      },
      devices: [{ keyId: 0, revoked: false, validUntilLedger: VALID_UNTIL }],
      prices: [{ token: 'xlm', usd: 1 }],
    })
    expect(session!.ledger?.sequence).toBeGreaterThan(0)
  })

  it('gives a closing balance its unlock ledger, and an open one none', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    const open = await reader.query(api.balance.session, {})
    expect(open).toMatchObject({ status: 'open' })
    // An open answer is unchanged: no unlock field at all.
    expect(open).not.toHaveProperty('withdrawUnlockLedger')
    const unlock = LEDGER + 3 * DAY_LEDGERS
    await ingest(t, ev.withdrawStarted(BigInt(10) * XLM, unlock))
    const closing = await reader.query(api.balance.session, {})
    expect(closing).toMatchObject({
      status: 'closing',
      withdrawUnlockLedger: unlock,
    })
    // The same value the legacy tab read gives.
    expect(
      (await reader.query(api.tabs.getMyTab, {}))?.withdrawUnlockLedger
    ).toBe(unlock)
    // With the ledger clock the client estimates the day from.
    expect(closing!.ledger?.sequence).toBeGreaterThan(0)
    // A deposit cancels the withdrawal: the field goes with it.
    await ingest(
      t,
      ev.withdrawCancelled(BigInt(10) * XLM),
      ev.deposited(READER, XLM, BigInt(11) * XLM)
    )
    const reopened = await reader.query(api.balance.session, {})
    expect(reopened).toMatchObject({ status: 'open' })
    expect(reopened).not.toHaveProperty('withdrawUnlockLedger')
  })

  it('gives both reads the same unspent practice money', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    const both = async () => {
      const session = await reader.query(api.balance.session, {})
      const tab = await reader.query(api.tabs.getMyTab, {})
      return [session!.tokens[0]!.gift, tab!.gift]
    }
    // An account that never had practice money has no such field stored.
    expect(await both()).toEqual(['0', '0'])
    const gift = (BigInt(5) * XLM).toString()
    await t.run(async (ctx) => {
      const account = (await ctx.db.query('tabAccounts').first())!
      await ctx.db.patch(account._id, { gift })
    })
    expect(await both()).toEqual([gift, gift])
  })

  it('says whether an article can take a balance tip', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    expect(
      await reader.query(api.balance.tipContext, { articleId: s.articleId })
    ).toEqual({ tippable: true, reason: null, ownArticle: false })
    expect(
      await reader.query(api.balance.tipContext, {
        articleId: s.unregisteredId,
      })
    ).toMatchObject({ tippable: false, reason: 'not-tippable' })
    expect(
      await as(t, s.authorId).query(api.balance.tipContext, {
        articleId: s.articleId,
      })
    ).toMatchObject({ tippable: false, ownArticle: true })
  })

  it('says that an article registered with co-authors takes no balance tip, and prepare refuses it', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const context = () =>
      as(t, s.readerId).query(api.balance.tipContext, {
        articleId: s.articleId,
      })
    const pays = (splits: { recipient: string; bps: number }[]) =>
      t.run((ctx) => ctx.db.patch(s.chainArticleId, { splits }))
    await pays([
      { recipient: WRITER, bps: 6000 },
      { recipient: OTHER_WRITER, bps: 4000 },
    ])
    expect(await context()).toEqual({
      tippable: false,
      reason: 'splits',
      ownArticle: false,
    })
    expect(await errorCode(prepare(t, s))).toBe('TAB_ARTICLE_HAS_SPLITS')
    // One recipient who is not the writer is no tip to the writer either.
    await pays([{ recipient: OTHER_WRITER, bps: 10_000 }])
    expect(await context()).toMatchObject({
      tippable: false,
      reason: 'splits',
    })
    expect(await errorCode(prepare(t, s))).toBe('TAB_ARTICLE_HAS_SPLITS')
    // The writer alone, written as a share of everything, is the writer.
    await pays([{ recipient: WRITER, bps: 10_000 }])
    expect(await context()).toMatchObject({ tippable: true, reason: null })
    await tip(t, s)
  })

  it('answers a signed-out visitor with public facts only', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    expect(
      await t.query(api.balance.tipContext, { articleId: s.unregisteredId })
    ).toEqual({ tippable: false, reason: 'not-tippable', ownArticle: false })
    expect(
      await t.query(api.balance.tipContext, { articleId: s.articleId })
    ).toEqual({ tippable: true, reason: null, ownArticle: false })
  })
})

describe('settlement soon after acceptance', () => {
  async function scheduled(t: T) {
    return t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.name.includes('tabSettler')
      )
    )
  }

  it('schedules one settler run a second after a quiet minute, then 15 seconds out, one per window', async () => {
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '')
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10 })
    await tip(t, s, { cents: 10 })
    const runs = await scheduled(t)
    expect(runs).toHaveLength(1)
    expect(runs[0]!.args[0]).toEqual({ requested: true, followUp: 0 })
    const first = runs[0]!.scheduledTime - Date.now()
    expect(first > 0 && first <= 1_001).toBe(true)
    // After the window another acceptance schedules the next run.
    vi.advanceTimersByTime(1_001)
    await tip(t, s, { cents: 10 })
    await tip(t, s, { cents: 10 })
    const later = await scheduled(t)
    expect(later).toHaveLength(2)
    const delay = later[1]!.scheduledTime - Date.now()
    expect(delay > 14_000 && delay <= 15_001).toBe(true)
    const lease = await t.run(async (ctx) =>
      ctx.db
        .query('chainLeases')
        .withIndex('by_name', (q) => q.eq('name', SETTLE_REQUEST_LEASE))
        .unique()
    )
    expect(lease!.expiresAt > Date.now() + 14_000).toBe(true)
  })

  it('uses the delay a deployment sets', async () => {
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '20000')
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await tip(t, s, { cents: 10 })
    const [run] = await scheduled(t)
    const delay = run!.scheduledTime - Date.now()
    expect(delay > 19_000 && delay <= 20_001).toBe(true)
  })

  it('schedules nothing while held, or while settlement is off', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', 'off')
    await tip(t, s, { cents: 10 })
    expect(await scheduled(t)).toHaveLength(0)
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '')
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    expect(
      await t.mutation(internal.tabSettlement.requestFollowUp, { followUp: 1 })
    ).toBe(false)
    expect(await scheduled(t)).toHaveLength(0)
  })

  it('schedules nothing for a refused tip or a repeated submit', async () => {
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '')
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // A tip the server refuses is not accepted, so no run follows it.
    const p = await prepare(t, s, { cents: 10 })
    expect(
      await errorCode(submit(t, s, p, { signature: '00'.repeat(64) }))
    ).not.toBe('no error')
    expect(await scheduled(t)).toHaveLength(0)
    // The original prepare is still open. Only its valid submit schedules work.
    expect(await errorCode(prepare(t, s, { cents: 10 }))).toBe(
      'TAB_TIP_PENDING'
    )
    await submit(t, s, p)
    expect(await scheduled(t)).toHaveLength(1)
    // The same submit again returns the same acceptance and schedules nothing,
    // also after the window.
    vi.advanceTimersByTime(15_001)
    await submit(t, s, p)
    expect(await scheduled(t)).toHaveLength(1)
  })

  it('accepts no tip and no top-up while the Tab holds another token than the settings name', async () => {
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '')
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const prepared = await prepare(t, s, { cents: 10 })
    const setTabToken = (token: string | undefined) =>
      t.run(async (ctx) => {
        const config = (await ctx.db.query('chainConfig').first())!
        await ctx.db.patch(config._id, { tabTokenContractId: token })
      })
    // A Tab read as holding another token: the reader is told tips are
    // unavailable, at prepare and at acceptance, and nothing is scheduled.
    await setTabToken(
      'CDBOP4A7OWAYJZ7LTPG6BEDTRFZ5RDPXEEYIOTKSAAGZIJ6JE5Q5OPUW'
    )
    expect(await errorCode(prepare(t, s, { cents: 10 }))).toBe('TAB_NOT_READY')
    expect(await errorCode(submit(t, s, prepared))).toBe('TAB_NOT_READY')
    expect(await scheduled(t)).toHaveLength(0)
    expect((await t.query(api.tabActivity.getTabSettlement, {})).tabReady).toBe(
      false
    )
    // A read of the token the settings name: accepted again.
    await setTabToken(process.env.TOKEN_CONTRACT_ID)
    await submit(t, s, prepared)
    expect(await scheduled(t)).toHaveLength(1)
  })

  it('schedules nothing while quick tips are not ready', async () => {
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '')
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const prepared = await prepare(t, s, { cents: 10 })
    // Without the settler key the deployment cannot settle, so it accepts
    // nothing, and no run is scheduled for a tip it did not accept.
    vi.stubEnv('TAB_SETTLER_SECRET', '')
    expect(await errorCode(submit(t, s, prepared))).toBe('TAB_NOT_READY')
    expect(await errorCode(prepare(t, s, { cents: 10 }))).toBe('TAB_NOT_READY')
    expect(await scheduled(t)).toHaveLength(0)
    // The same holds while the contract is paused.
    vi.stubEnv('TAB_SETTLER_SECRET', SETTLER.secret())
    const setPaused = (tab: boolean) =>
      t.run(async (ctx) => {
        const config = (await ctx.db.query('chainConfig').first())!
        await ctx.db.patch(config._id, { paused: { ...config.paused, tab } })
      })
    await setPaused(true)
    expect(await errorCode(submit(t, s, prepared))).toBe('TAB_NOT_READY')
    expect(await scheduled(t)).toHaveLength(0)
    // Ready again: the prepared tip is accepted and its run is scheduled.
    await setPaused(false)
    await submit(t, s, prepared)
    expect(await scheduled(t)).toHaveLength(1)
  })

  it('prepares and accepts no tab tip once the Tab state has not been read for too long', async () => {
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '')
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // Sign in before advancing to the exact freshness boundary.
    await signedInFixture(t, s.readerId)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const stale = () =>
      errors.mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.includes(TAB_STATE_STALE_LOG_CODE))
    const readAt = Date.now()
    // The reads still say ready however old the state is.
    const reads = async () =>
      (await t.query(api.chain.config.getChainConfig, {})).tabReady
    // The price keeps being refreshed; only the Tab's state does not.
    const freshPrice = () =>
      t.run(async (ctx) => {
        const price = (await ctx.db.query('xlmPriceCache').first())!
        await ctx.db.patch(price._id, { fetchedAt: Date.now() })
      })
    // At the limit a tip is still prepared; nothing is logged.
    vi.setSystemTime(readAt + TAB_STATE_MAX_SILENCE_MS)
    await freshPrice()
    const prepared = await prepare(t, s, { cents: 10 })
    expect(stale()).toEqual([])
    // 1 ms past it: no tip is prepared, and the one prepared a moment
    // earlier is not accepted. No run is scheduled for a tip not accepted.
    vi.setSystemTime(readAt + TAB_STATE_MAX_SILENCE_MS + 1)
    await freshPrice()
    expect(await errorCode(prepare(t, s, { cents: 10 }))).toBe('TAB_NOT_READY')
    expect(await errorCode(submit(t, s, prepared))).toBe('TAB_NOT_READY')
    expect(await scheduled(t)).toHaveLength(0)
    expect(await reads()).toBe(true)
    // Each refusal logs the stale state line once, with no secret.
    expect(stale()).toHaveLength(2)
    expect(JSON.parse(stale()[0]!)).toMatchObject({
      code: 'TAB_NOT_READY_STATE_STALE',
      tabStateReadAt: readAt,
      ageMs: TAB_STATE_MAX_SILENCE_MS + 1,
      limitMs: TAB_STATE_MAX_SILENCE_MS,
    })
    expect(errors.mock.calls.flat().map(String).join('\n')).not.toContain(
      SETTLER.secret()
    )
    // A refresh that reads the Tab whole brings tab tips back.
    await t.run(async (ctx) => {
      const config = (await ctx.db.query('chainConfig').first())!
      await ctx.db.patch(config._id, {
        tabStateReadAt: Date.now(),
        refreshedAt: Date.now(),
      })
    })
    expect(await errorCode(prepare(t, s, { cents: 10 }))).toBe(
      'TAB_TIP_PENDING'
    )
    await submit(t, s, prepared)
    expect(await errorCode(prepare(t, s, { cents: 10 }))).toBe('no error')
    errors.mockRestore()
  })

  it('reports how long settlement normally takes, for the lag notice', async () => {
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '')
    const t = convexTest(schema, modules)
    const s = await seed(t)
    // The default: the 15 second window plus a minute for the transaction.
    const fast = await as(t, s.authorId).query(api.earnings.mine, {})
    expect(fast!.settlement).toEqual({
      enabled: true,
      expectedWithinMs: 75_000,
    })
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', '20000')
    const set = await as(t, s.readerId).query(api.balance.session, {})
    expect(set!.settlement.expectedWithinMs).toBe(80_000)
    // Held: the fallback's age plus its interval, so a held tip reads as late.
    vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', 'off')
    const held = await as(t, s.readerId).query(api.balance.session, {})
    expect(held!.settlement.expectedWithinMs).toBe(30_000 + 60_000)
  })

  it('states the same figure on the tab reads, so every screen shares one delay rule', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    for (const [setting, expected] of [
      ['', 75_000],
      ['20000', 80_000],
      ['600000', 660_000],
      ['off', 90_000],
    ] as const) {
      vi.stubEnv('TAB_SETTLE_AFTER_ACCEPT_MS', setting)
      const balance = await as(t, s.readerId).query(api.balance.session, {})
      const tips = await as(t, s.readerId).query(
        api.tabActivity.getMyTabTips,
        {}
      )
      const earnings = await as(t, s.authorId).query(
        api.tabActivity.getMyTabEarnings,
        {}
      )
      expect(balance!.settlement.expectedWithinMs, setting).toBe(expected)
      expect(tips!.settlementExpectedWithinMs, setting).toBe(expected)
      expect(earnings!.settlementExpectedWithinMs, setting).toBe(expected)
    }
  })
})

describe('spendable between a settlement result and its indexed event', () => {
  it('never rises when the indexed TabSettled arrives before the settler result', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t) // 10 XLM on chain
    await tip(t, s, { cents: 500 })
    await tip(t, s, { cents: 500 })
    const pair = await t.run(async (ctx) => ctx.db.query('tabVouchers').first())
    const settlementId = await t.mutation(internal.tabSettlement.begin, {
      voucherIds: [pair!._id],
      cumulatives: [pair!.cumulative],
      submitter: 'localKey',
      maxTime: Math.floor(Date.now() / 1000) + 300,
    })
    const gross = BigInt(pair!.cumulative)
    // The indexer sees the event first and debits the balance.
    await ingest(
      t,
      ev.tabSettled({ cumulative: gross, paidAfter: gross, gross })
    )
    const mid = await as(t, s.readerId).query(api.balance.session, {})
    expect(mid!.tokens[0]!.available).toBe('0')
    await t.mutation(internal.tabSettlement.finish, {
      settlementId,
      result: {
        status: 'CONFIRMED',
        txHash: 'cd'.repeat(32),
        ledger: 7_000_010,
        outcomes: [
          {
            kind: 'settled',
            reader: READER,
            writer: pair!.writerAddress,
            keyId: 0,
            cumulative: pair!.cumulative,
            paidAfter: pair!.cumulative,
            gross: pair!.cumulative,
            fee: '0',
          },
        ],
      },
    })
    const after = await as(t, s.readerId).query(api.balance.session, {})
    expect(after!.tokens[0]!.available).toBe('0')
    expect(await errorCode(tip(t, s, { cents: 100 }))).toBe('TAB_OVER_BALANCE')
  })

  // The ledger fix (settled amounts reserved until the balance event is
  // indexed) is merged: this now holds.
  it('never rises before the indexed TabSettled debits the balance', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t) // 10 XLM on chain
    await tip(t, s, { cents: 500 })
    await tip(t, s, { cents: 500 })
    const before = await as(t, s.readerId).query(api.balance.session, {})
    expect(before!.tokens[0]!.available).toBe('0')
    const pair = await t.run(async (ctx) => ctx.db.query('tabVouchers').first())
    const settlementId = await t.mutation(internal.tabSettlement.begin, {
      voucherIds: [pair!._id],
      cumulatives: [pair!.cumulative],
      submitter: 'localKey',
      maxTime: Math.floor(Date.now() / 1000) + 300,
    })
    // The settler's own confirmed result, before the indexer sees the event.
    await t.mutation(internal.tabSettlement.finish, {
      settlementId,
      result: {
        status: 'CONFIRMED',
        txHash: 'cd'.repeat(32),
        ledger: 7_000_010,
        outcomes: [
          {
            kind: 'settled',
            reader: READER,
            writer: pair!.writerAddress,
            keyId: 0,
            cumulative: pair!.cumulative,
            paidAfter: pair!.cumulative,
            gross: pair!.cumulative,
            fee: '0',
          },
        ],
      },
    })
    // On chain the reader now holds 0: spendable must not rise.
    const after = await as(t, s.readerId).query(api.balance.session, {})
    expect(after!.tokens[0]!.available).toBe('0')
    expect(after!.availableCents).toBe(0)
    // A tip above the real on-chain balance is refused.
    expect(await errorCode(tip(t, s, { cents: 100 }))).toBe('TAB_OVER_BALANCE')
  })
})

describe('ready to collect counts balance tips only, in both units', () => {
  const WALLET_SHARE = BigInt(48_007_262_8) // a wallet tip's net, paid to the wallet
  const WALLET_CENTS = 536

  /** A wallet tip credited as the v2 earnings sync credits it. */
  async function walletTip(t: T, s: Seeded, with567: boolean) {
    await t.run(async (ctx) => {
      const row = await (
        await ctx.db.query('authorEarnings').collect()
      ).find((r) => r.userId === s.authorId)
      const base = {
        earnedBaseUnits: {
          ...row?.earnedBaseUnits,
          [TOKEN]: (
            BigInt(row?.earnedBaseUnits?.[TOKEN] ?? '0') + WALLET_SHARE
          ).toString(),
        },
        v2EarnedCents: (row?.v2EarnedCents ?? 0) + WALLET_CENTS,
        v2TipCount: (row?.v2TipCount ?? 0) + 1,
        totalEarnedCents: (row?.totalEarnedCents ?? 0) + WALLET_CENTS,
        ...(with567
          ? { walletEarnedBaseUnits: { [TOKEN]: WALLET_SHARE.toString() } }
          : {}),
      }
      if (row) await ctx.db.patch(row._id, base)
      else
        await ctx.db.insert('authorEarnings', {
          userId: s.authorId,
          totalEarnedUsd: 0,
          availableBalanceUsd: 0,
          availableBalanceCents: 0,
          pendingBalanceUsd: 0,
          pendingBalanceCents: 0,
          withdrawnUsd: 0,
          withdrawnCents: 0,
          tipCount: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          ...base,
        })
    })
  }
  async function balanceTips(t: T, s: Seeded) {
    await tip(t, s, { cents: 100 })
    await tip(t, s, { cents: 300 })
    const gross = BigInt(40_000_000)
    return { gross, net: netOf(gross) }
  }
  async function settle(t: T, gross: bigint) {
    await ingest(
      t,
      ev.tabSettled({ cumulative: gross, paidAfter: gross, gross })
    )
  }

  async function check(
    t: T,
    s: Seeded,
    expected: { readyBase: bigint; readyCents: number; with567?: boolean }
  ) {
    const e = (await as(t, s.authorId).query(api.earnings.mine, {}))!
    expect(BigInt(e.baseUnits.available)).toBe(expected.readyBase)
    expect(e.availableCents).toBe(expected.readyCents)
    // The same tips in both units: no token units means no cents, and
    // cents mean token units (a few units may round below a cent).
    if (e.baseUnits.available === '0') expect(e.availableCents).toBe(0)
    if (e.availableCents > 0)
      expect(BigInt(e.baseUnits.available) > BigInt(0)).toBe(true)
    // Lifetime = pending + ready + paid to the wallet.
    expectCents(
      e.totalCents,
      e.pendingCents + e.availableCents + e.collectedCents
    )
    // On a row that keeps the lifetime totals' wallet part, their formula
    // agrees. (On a row that predates them, the totals' live credit writes an
    // empty wallet part until the rebuild fills it: their formula does not
    // apply there yet, and ready above does not depend on it.)
    const row = await t.run(async (ctx) =>
      (await ctx.db.query('authorEarnings').collect()).find(
        (r) => r.userId === s.authorId
      )
    )
    if (expected.with567 && row?.walletEarnedBaseUnits) {
      const u = (r?: Record<string, string>) => BigInt(r?.[TOKEN] ?? '0')
      expect(
        u(row.earnedBaseUnits) -
          u(row.walletEarnedBaseUnits) -
          u(row.collectedBaseUnits)
      ).toBe(expected.readyBase)
    }
    return e
  }

  it('leaves one base unit after a claim: token amount shown, cents below one', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await walletTip(t, s, false)
    const { gross, net } = await balanceTips(t, s)
    await settle(t, gross)
    await ingest(t, ev.claimed(WRITER, net - BigInt(1)))
    const e = await check(t, s, { readyBase: BigInt(1), readyCents: 0 })
    expect(e.baseUnits.available).toBe('1')
  })

  for (const with567 of [false, true]) {
    const label = with567
      ? 'with the lifetime totals fields'
      : 'on a row that predates them'
    it(`wallet tips only: nothing ready (${label})`, async () => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      await walletTip(t, s, with567)
      const e = await check(t, s, {
        readyBase: BigInt(0),
        readyCents: 0,
        with567,
      })
      expect(e.collectedCents).toBe(WALLET_CENTS)
    })
    it(`balance tips only (${label})`, async () => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const { gross, net } = await balanceTips(t, s)
      await settle(t, gross)
      if (with567)
        await t.run(async (ctx) => {
          const row = (await (
            await ctx.db.query('authorEarnings').collect()
          ).find((r) => r.userId === s.authorId))!
          await ctx.db.patch(row._id, { walletEarnedBaseUnits: {} })
        })
      await check(t, s, { readyBase: net, readyCents: 390, with567 })
    })
    it(`wallet and balance tips (${label})`, async () => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      await walletTip(t, s, with567)
      const { gross, net } = await balanceTips(t, s)
      await settle(t, gross)
      const e = await check(t, s, { readyBase: net, readyCents: 390, with567 })
      expect(e.collectedCents).toBe(WALLET_CENTS)
    })
    it(`wallet and balance tips with a partial claim (${label})`, async () => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      await walletTip(t, s, with567)
      const { gross, net } = await balanceTips(t, s)
      await settle(t, gross)
      await ingest(t, ev.claimed(WRITER, net / BigInt(4)))
      const e = await check(t, s, {
        readyBase: net - net / BigInt(4),
        readyCents: 292.5,
      })
      expectCents(e.collectedCents, WALLET_CENTS + 97.5)
    })
    it(`wallet and balance tips with a claim before the settlement (${label})`, async () => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      await walletTip(t, s, with567)
      const { gross, net } = await balanceTips(t, s)
      await ingest(t, ev.claimed(WRITER, net))
      await settle(t, gross)
      const e = await check(t, s, {
        readyBase: BigInt(0),
        readyCents: 0,
        with567,
      })
      expectCents(e.collectedCents, WALLET_CENTS + 390)
    })
  }
})
