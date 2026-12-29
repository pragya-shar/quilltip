/// <reference types="vite/client" />
/**
 * A writer's own tips by the words they were given for
 * (`activity.tippedWords`, `lib/pocket/tippedWords.ts`) against the figures
 * Balance shows (`earnings.mine`) and the list of tips (`activity.mine`), in
 * every state a tip can be in; where the words stand now
 * (`activity.wordsNow`); who may read both, and what one opening reads.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { SETTLE_GRACE_LEDGERS, netOf } from '../../convex/lib/chain/tabLedger'
import { parseWordsAnchor, textVersion } from '../../lib/passages/textVersion'
import { rangeOfSentences } from '../../lib/passages/sentences'
import { readShareable } from '../../convex/shares'
import { activityItemOf } from '../../lib/payments/views'
import {
  figuresOf,
  wordsByArticle,
  type FigureKind,
  type WordsEntry,
} from '../../lib/pocket/tippedWords'
import {
  EPOCH,
  HIGHLIGHT,
  HIGHLIGHT_PREFIX,
  LEDGER,
  OTHER_WRITER,
  READER,
  TOKEN,
  UNICODE_PASSAGE,
  VALID_UNTIL,
  WRITER,
  as,
  ev,
  eventId,
  ingest,
  modules,
  prepare,
  seed,
  setLedger,
  submit,
  tip,
  withTabEnv,
  type Seeded,
  type T,
} from './tab-kit'

withTabEnv()

const big = BigInt
/** Words inside the sentence the kit tips. */
const PART = {
  text: 'quick brown',
  startOffset: HIGHLIGHT.startOffset + 4,
  endOffset: HIGHLIGHT.startOffset + 15,
}
const MINUTE = 60_000
const HOUR = 60 * MINUTE

type Where = { articleId?: Id<'articles'>; userId?: Id<'users'> }

const read = (
  t: T,
  s: Seeded,
  cursor: string | null,
  numItems: number,
  { articleId, userId }: Where = {}
) =>
  as(t, userId ?? s.authorId).query(api.activity.tippedWords, {
    articleId: articleId ?? null,
    paginationOpts: { numItems, cursor },
  })

/** Every page, one after the other. */
async function all(t: T, s: Seeded, size = 50, where: Where = {}) {
  const entries: WordsEntry[] = []
  let cursor: string | null = null
  for (;;) {
    const r: Awaited<ReturnType<typeof read>> = await read(
      t,
      s,
      cursor,
      size,
      where
    )
    entries.push(...r.page)
    if (r.isDone) return entries
    cursor = r.continueCursor
  }
}

const mine = async (t: T, s: Seeded) =>
  (
    await as(t, s.authorId).query(api.activity.mine, {
      role: 'writer',
      paginationOpts: { numItems: 50, cursor: null },
    })
  ).page

const earnings = async (t: T, s: Seeded) =>
  (await as(t, s.authorId).query(api.earnings.mine, {}))!

function figures(entries: readonly WordsEntry[]) {
  const by: Record<FigureKind, number> = {
    arrived: 0,
    either: 0,
    paid: 0,
    coming: 0,
    waiting: 0,
  }
  const units: Record<FigureKind, string> = {
    arrived: '0',
    either: '0',
    paid: '0',
    coming: '0',
    waiting: '0',
  }
  for (const f of figuresOf(entries)) {
    by[f.kind] = f.cents
    expect(f.token).toBe('XLM')
    units[f.kind] = f.units
  }
  return { ...by, units }
}

/**
 * The same tips whatever the page size, each as `mine` gives it, and their
 * sums what Balance shows. Returns the entries, newest first.
 */
async function check(t: T, s: Seeded): Promise<WordsEntry[]> {
  const entries = await all(t, s)
  for (const size of [1, 2, 3]) expect(await all(t, s, size)).toEqual(entries)
  const expected = (await mine(t, s)).filter(
    (e) =>
      e.state !== 'not-paid' ||
      e.notPaidReason === 'shortfall' ||
      e.paidNetCents > 0
  )
  expect(
    entries.map((entry) => {
      const { on, line, start, out, paidNetUnits, ...rest } = entry
      expect(on).toBe(rest.passage === null ? 'article' : 'words')
      expect(line === null).toBe(rest.passage === null)
      expect(start === null).toBe(rest.passage === null)
      expect([true, false, null]).toContain(out)
      expect(paidNetUnits).toMatch(/^\d+$/)
      return rest
    })
  ).toEqual(
    expected.map((e) => ({
      ...e,
      article: { ...e.article, authorUsername: null },
    }))
  )
  // By article: the same tips, each once.
  const byArticle = []
  for (const articleId of [s.articleId, s.unregisteredId, s.otherArticleId])
    byArticle.push(...(await all(t, s, 2, { articleId })))
  expect(byArticle.map((e) => e.id).sort()).toEqual(
    entries.map((e) => e.id).sort()
  )

  const e = await earnings(t, s)
  const sum = figures(entries)
  expect(sum.coming).toBe(e.pendingCents)
  expect(sum.waiting).toBe(e.onHoldCents)
  const grid = (cents: number) => Math.round(cents * 10_000)
  expect(grid(sum.arrived) + grid(sum.either) + grid(sum.paid)).toBe(
    grid(e.availableCents) + grid(e.collectedCents)
  )
  expect(
    big(sum.units.arrived) + big(sum.units.either) + big(sum.units.paid)
  ).toBe(big(e.baseUnits.available) + big(e.baseUnits.collected))
  expect(big(sum.units.coming) + big(sum.units.waiting)).toBe(
    big(e.baseUnits.pendingAndOnHold)
  )
  if (sum.either === 0) {
    expect(sum.arrived).toBe(e.availableCents)
    expect(sum.paid).toBe(e.collectedCents)
    expect(sum.units.arrived).toBe(e.baseUnits.available)
    expect(sum.units.paid).toBe(e.baseUnits.collected)
  }
  return entries
}

const settle = (to: number, gross: number, o = {}) =>
  ev.tabSettled(
    { cumulative: big(to), paidAfter: big(to), gross: big(gross) },
    o
  )

const newWorld = () => convexTest(schema, modules)

/** One recorded payout, of the writer's address and to them unless `over`
 * says otherwise. */
const recordPayout = (
  t: T,
  s: Seeded,
  {
    ledger = LEDGER + 100,
    ...over
  }: Record<string, unknown> & {
    ledger?: number
  } = {}
) =>
  t.run((ctx) =>
    ctx.db.insert('tabClaims', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      eventId: eventId(ledger),
      txHash: 'ef'.repeat(32),
      ledger,
      recipient: WRITER,
      userId: s.authorId,
      token: TOKEN,
      amount: '1',
      source: 'applied',
      createdAt: Date.now(),
      ...over,
    })
  )
const OTHER_TOKEN = `C${'A'.repeat(55)}`

/** The account proves it holds this wallet, now, and lets go of the one it
 * had; null: it holds none. */
const holds = (t: T, userId: Id<'users'>, stellarAddress: string | null) =>
  t.run((ctx) =>
    ctx.db.patch(
      userId,
      stellarAddress
        ? { stellarAddress, stellarAddressVerifiedAt: Date.now() }
        : { stellarAddress: undefined, stellarAddressVerifiedAt: undefined }
    )
  )

describe('the writer’s tips by their words', () => {
  it('every state apart, and together what Balance shows', async () => {
    const t = newWorld()
    const s = await seed(t)
    expect(await check(t, s)).toEqual([])

    await tip(t, s, { cents: 100, highlight: HIGHLIGHT }) // to 10 M
    vi.advanceTimersByTime(1_000)
    await tip(t, s, { cents: 25 }) // the whole article, to 12.5 M
    vi.advanceTimersByTime(1_000)
    await tip(t, s, { cents: 50, highlight: PART }) // to 17.5 M
    vi.advanceTimersByTime(1_000)
    // Another writer's tip is in nobody else's list.
    await tip(t, s, { cents: 10, articleId: s.otherArticleId })
    let entries = await check(t, s)
    expect(entries.map((e) => [e.amountCents, e.passage, e.start])).toEqual([
      [50, 'quick brown', 124],
      [25, null, null],
      [100, HIGHLIGHT.text, 120],
    ])
    expect(figures(entries)).toMatchObject({ coming: 170.625, arrived: 0 })
    // One sentence, two choices of words in it.
    expect(entries[0]!.line).toBe(entries[2]!.line)
    expect(wordsByArticle(entries)[0]!.lines).toHaveLength(3)

    // The first two are paid on chain.
    await ingest(t, settle(12_500_000, 12_500_000))
    entries = await check(t, s)
    expect(figures(entries)).toMatchObject({
      arrived: 121.875,
      coming: 48.75,
      paid: 0,
    })
    // Paid out: the same tips, in the writer's wallet.
    await ingest(t, ev.claimed(WRITER, netOf(big(12_500_000))))
    entries = await check(t, s)
    expect(figures(entries)).toMatchObject({
      arrived: 0,
      paid: 121.875,
      coming: 48.75,
    })
    // The next one arrives after the payout, so it is not paid out.
    await ingest(t, settle(17_500_000, 5_000_000))
    entries = await check(t, s)
    expect(entries.map((e) => e.out)).toEqual([false, true, true])
    // The next payout takes it too.
    await ingest(
      t,
      ev.claimed(WRITER, netOf(big(17_500_000)) - netOf(big(12_500_000)))
    )
    expect((await check(t, s)).map((e) => e.out)).toEqual([true, true, true])
  })

  it('a tip on hold, one paid in part, and what is left when it ends', async () => {
    const t = newWorld()
    const s = await seed(t)
    await tip(t, s, { cents: 100, highlight: HIGHLIGHT }) // to 10 M
    vi.advanceTimersByTime(1_000)
    await tip(t, s, { cents: 300 }) // to 40 M
    vi.advanceTimersByTime(1_000)
    await tip(t, s, { cents: 25, highlight: PART }) // to 42.5 M
    // The balance covered 15 M of 42.5: the second is part paid.
    await ingest(
      t,
      ev.tabSettled({
        cumulative: big(42_500_000),
        paidAfter: big(15_000_000),
        gross: big(15_000_000),
      }),
      ev.voucherSkipped(big(42_500_000), 4)
    )
    let entries = await check(t, s)
    expect(entries.map((e) => [e.state, e.notPaidReason, e.out])).toEqual([
      ['not-paid', 'shortfall', false],
      ['not-paid', 'shortfall', false],
      ['on-chain', null, false],
    ])
    expect(figures(entries)).toMatchObject({
      arrived: 146.25,
      waiting: 268.125,
      coming: 0,
    })
    expect(figures(entries).units.arrived).toBe(
      netOf(big(15_000_000)).toString()
    )
    // Paid out: no event is kept for a part, so of it only one of two is
    // known, and it is said for neither.
    await ingest(t, ev.claimed(WRITER, netOf(big(15_000_000))))
    entries = await check(t, s)
    expect(entries.map((e) => e.out)).toEqual([false, null, true])
    expect(figures(entries)).toMatchObject({
      arrived: 0,
      either: 48.75,
      paid: 97.5,
      waiting: 268.125,
    })
    // The window ends: the part stays, the rest and the third are nothing.
    await setLedger(t, VALID_UNTIL + SETTLE_GRACE_LEDGERS + 1)
    await t.mutation(internal.tabs.sweepUnpaid, {})
    entries = await check(t, s)
    expect(entries.map((e) => [e.amountCents, e.notPaidReason])).toEqual([
      [300, 'expired'],
      [100, null],
    ])
    expect(figures(entries)).toMatchObject({ waiting: 0, either: 48.75 })
    expect(await mine(t, s)).toHaveLength(3)
  })

  it('a tip that arrives between two pages is listed once, with its state then', async () => {
    const t = newWorld()
    const s = await seed(t)
    for (const cents of [100, 25, 50]) {
      await tip(t, s, { cents, highlight: HIGHLIGHT })
      vi.advanceTimersByTime(1_000)
    }
    const first = await read(t, s, null, 2)
    expect(first.page.map((e) => e.state)).toEqual(['accepted', 'accepted'])
    await ingest(t, settle(17_500_000, 17_500_000))
    const second = await read(t, s, first.continueCursor, 2)
    expect(second.page.map((e) => [e.amountCents, e.state])).toEqual([
      [100, 'on-chain'],
    ])
    // The first page is read again when its tips change.
    const again = await read(t, s, null, 2)
    const ids = [...again.page, ...second.page].map((e) => e.id)
    expect(new Set(ids).size).toBe(3)
    expect(figures([...again.page, ...second.page])).toMatchObject({
      arrived: 170.625,
      coming: 0,
    })
  })

  it('two payouts in one ledger: the later one counts', async () => {
    const t = newWorld()
    const s = await seed(t)
    await tip(t, s, { cents: 100 })
    vi.advanceTimersByTime(1_000)
    await tip(t, s, { cents: 50 })
    const one = { ledger: LEDGER + 5 }
    await ingest(
      t,
      settle(10_000_000, 10_000_000, one),
      ev.claimed(WRITER, netOf(big(10_000_000)), one),
      settle(15_000_000, 5_000_000, one),
      ev.claimed(WRITER, netOf(big(15_000_000)) - netOf(big(10_000_000)), one)
    )
    const entries = await check(t, s)
    expect(entries.map((e) => e.out)).toEqual([true, true])
    // The same rows, found in the other order.
    await t.run(async (ctx) => {
      const claims = await ctx.db.query('tabClaims').collect()
      expect(claims).toHaveLength(2)
      for (const { _id, _creationTime, ...claim } of claims.reverse()) {
        await ctx.db.delete(_id)
        await ctx.db.insert('tabClaims', claim)
      }
    })
    expect((await all(t, s)).map((e) => e.out)).toEqual([true, true])
  })

  it('payouts of another address, another token or another test period say nothing', async () => {
    const t = newWorld()
    const s = await seed(t)
    await tip(t, s, { cents: 100 })
    await ingest(t, settle(10_000_000, 10_000_000))
    await recordPayout(t, s, { recipient: READER })
    await recordPayout(t, s, { token: OTHER_TOKEN })
    await recordPayout(t, s, { chainEpoch: 'testnet-earlier' })
    await recordPayout(t, s, { network: 'MAINNET' })
    await recordPayout(t, s, { amount: '0' })
    // Nor does one from before the tip arrived.
    await recordPayout(t, s, { ledger: LEDGER - 100 })
    expect((await all(t, s)).map((e) => e.out)).toEqual([false])
    await recordPayout(t, s, { ledger: LEDGER + 101 })
    expect((await all(t, s)).map((e) => e.out)).toEqual([true])
  })

  it('a search that ends before the payout says that it is not known', async () => {
    for (const [others, out] of [
      [49, true],
      [50, null],
    ] as const) {
      const t = newWorld()
      const s = await seed(t)
      await tip(t, s, { cents: 100 })
      await ingest(t, settle(10_000_000, 10_000_000))
      // Its own payout is the 50th that is looked at, or the 51st.
      for (let i = 0; i < others; i++)
        await recordPayout(t, s, {
          token: OTHER_TOKEN,
          ledger: LEDGER + 10 + i,
        })
      await recordPayout(t, s)
      expect((await all(t, s)).map((e) => e.out)).toEqual([out])
    }
  })

  it('however many payouts came later, the first one after the tip counts', async () => {
    const t = newWorld()
    const s = await seed(t)
    await tip(t, s, { cents: 100 })
    await ingest(t, settle(10_000_000, 10_000_000))
    for (let i = 0; i < 60; i++)
      await recordPayout(t, s, { ledger: LEDGER + 10 + i })
    expect((await all(t, s)).map((e) => e.out)).toEqual([true])
  })

  it('a wallet that went to another account: what that one is paid is never “Paid to you”', async () => {
    const t = newWorld()
    const s = await seed(t)
    const net = (gross: number) => netOf(big(gross))
    const outs = async (userId: Id<'users'>) =>
      (await all(t, s, 50, { userId })).map((e) => e.out)
    const paid = async (userId: Id<'users'>) =>
      figures(await all(t, s, 50, { userId })).paid

    // Paid out while it was theirs, then a tip that was not.
    await tip(t, s, { cents: 100 })
    await ingest(t, settle(10_000_000, 10_000_000))
    await ingest(t, ev.claimed(WRITER, net(10_000_000)))
    await tip(t, s, { cents: 50 })
    await ingest(t, settle(15_000_000, 5_000_000))
    expect(await outs(s.authorId)).toEqual([false, true])

    // The other writer has a tip too, not paid out from their first wallet.
    await tip(t, s, { cents: 10, articleId: s.otherArticleId })
    await ingest(
      t,
      ev.tabSettled({
        cumulative: big(1_000_000),
        paidAfter: big(1_000_000),
        gross: big(1_000_000),
        writer: OTHER_WRITER,
      })
    )
    expect(await outs(s.otherAuthorId)).toEqual([false])

    // They change wallets with each other, and each is paid what the other's
    // tips had brought to it.
    vi.advanceTimersByTime(MINUTE)
    await holds(t, s.authorId, null)
    await holds(t, s.otherAuthorId, WRITER)
    await holds(t, s.authorId, OTHER_WRITER)
    expect(await outs(s.authorId)).toEqual([null, true])
    expect(await outs(s.otherAuthorId)).toEqual([null])
    await ingest(
      t,
      ev.claimed(WRITER, net(15_000_000) - net(10_000_000)),
      ev.claimed(OTHER_WRITER, net(1_000_000))
    )
    expect(
      await t.run(async (ctx) =>
        (await ctx.db.query('tabClaims').collect()).map((c) => [
          c.recipient,
          c.userId,
        ])
      )
    ).toEqual([
      [WRITER, s.authorId],
      [WRITER, s.otherAuthorId],
      [OTHER_WRITER, s.authorId],
    ])
    expect(await outs(s.authorId)).toEqual([null, true])
    expect(await paid(s.authorId)).toBe(97.5)
    expect(await outs(s.otherAuthorId)).toEqual([null])
    expect(await paid(s.otherAuthorId)).toBe(0)

    // Changed back: the next tip is theirs again, and so is its payout. That
    // one did not take the tip before.
    vi.advanceTimersByTime(MINUTE)
    await holds(t, s.otherAuthorId, null)
    await holds(t, s.authorId, WRITER)
    vi.advanceTimersByTime(MINUTE)
    await tip(t, s, { cents: 25 })
    await ingest(t, settle(17_500_000, 2_500_000))
    expect(await outs(s.authorId)).toEqual([false, null, true])
    await ingest(t, ev.claimed(WRITER, net(17_500_000) - net(15_000_000)))
    expect(await outs(s.authorId)).toEqual([true, null, true])
  })

  it('two payouts in one ledger, of two accounts: the earlier one took the tip', async () => {
    const t = newWorld()
    const s = await seed(t)
    await tip(t, s, { cents: 100 })
    await ingest(t, settle(10_000_000, 10_000_000))
    const [first, second] = [eventId(LEDGER + 100), eventId(LEDGER + 100)]
    const { authorId, otherAuthorId } = s
    for (const [mine, theirs, out] of [
      [first, second, true],
      [second, first, null],
    ] as const)
      // Found in one order, and in the other.
      for (const swap of [false, true]) {
        const rows = [
          { eventId: mine, userId: authorId },
          { eventId: theirs, userId: otherAuthorId },
        ]
        if (swap) rows.reverse()
        const ids: Id<'tabClaims'>[] = []
        for (const row of rows) ids.push(await recordPayout(t, s, row))
        expect((await all(t, s)).map((e) => e.out)).toEqual([out])
        await t.run(async (ctx) => {
          for (const id of ids) await ctx.db.delete(id)
        })
      }
  })

  it('tips of one page that arrived in another order, or at two wallets', async () => {
    const t = newWorld()
    const s = await seed(t)
    const older = await tip(t, s, { cents: 100 })
    vi.advanceTimersByTime(1_000)
    const newer = await tip(t, s, { cents: 50 })
    await ingest(t, settle(15_000_000, 15_000_000))
    const outs = async () => (await all(t, s)).map((e) => e.out)
    // The newer one arrived first, and another account was paid after it.
    const arrived = (id: Id<'tabReceipts'>, ledger: number) =>
      t.run((ctx) => ctx.db.patch(id, { settledEventId: eventId(ledger) }))
    await arrived(newer.receiptId, LEDGER + 10)
    await recordPayout(t, s, { ledger: LEDGER + 20, userId: s.otherAuthorId })
    await arrived(older.receiptId, LEDGER + 30)
    await recordPayout(t, s, { ledger: LEDGER + 40 })
    expect(await outs()).toEqual([null, true])
    // The newer one was given to another wallet, which was paid nothing, and
    // arrived there between the older one and its payout.
    vi.advanceTimersByTime(2 * HOUR)
    await arrived(newer.receiptId, LEDGER + 35)
    await t.run((ctx) =>
      ctx.db.patch(newer.receiptId, { writerAddress: OTHER_WRITER })
    )
    expect(await outs()).toEqual([null, true])
    await recordPayout(t, s, {
      ledger: LEDGER + 50,
      recipient: OTHER_WRITER,
    })
    expect(await outs()).toEqual([true, true])
  })

  it('a tip to a wallet that is not the writer’s now: it is not said that there was no payout', async () => {
    const t = newWorld()
    const s = await seed(t)
    await tip(t, s, { cents: 100 })
    await ingest(t, settle(10_000_000, 10_000_000))
    expect((await all(t, s)).map((e) => e.out)).toEqual([false])
    // However long ago the one of now was proved.
    await t.run((ctx) =>
      ctx.db.patch(s.authorId, { stellarAddress: `G${'B'.repeat(55)}` })
    )
    expect((await all(t, s)).map((e) => [e.state, e.out])).toEqual([
      ['on-chain', null],
    ])
  })

  it('a payout while no account holds the wallet leaves no record: it is not said that there was none', async () => {
    const t = newWorld()
    const s = await seed(t)
    const outs = async () => (await all(t, s)).map((e) => e.out)
    await tip(t, s, { cents: 100 })
    await ingest(t, settle(10_000_000, 10_000_000))
    expect(await outs()).toEqual([false])
    vi.advanceTimersByTime(MINUTE)
    await holds(t, s.authorId, null)
    expect(await outs()).toEqual([null])
    await ingest(t, ev.claimed(WRITER, netOf(big(10_000_000))))
    expect(await t.run((ctx) => ctx.db.query('tabClaims').collect())).toEqual(
      []
    )
    expect(await outs()).toEqual([null])
    // Theirs again: known for a tip from now on, and not for the one before.
    await holds(t, s.authorId, WRITER)
    vi.advanceTimersByTime(MINUTE)
    await tip(t, s, { cents: 50 })
    await ingest(t, settle(15_000_000, 5_000_000))
    expect(await outs()).toEqual([false, null])
  })

  it('a changed payout address: each tip by the address it was paid to', async () => {
    const t = newWorld()
    const s = await seed(t)
    await tip(t, s, { cents: 100 })
    await ingest(t, settle(10_000_000, 10_000_000))
    await ingest(t, ev.claimed(WRITER, netOf(big(10_000_000))))
    await t.run((ctx) =>
      ctx.db.patch(s.authorId, {
        stellarAddress: READER,
        stellarAddressVerifiedAt: undefined,
      })
    )
    // Still theirs to read, with no verified address at all.
    expect((await all(t, s)).map((e) => [e.state, e.out])).toEqual([
      ['on-chain', true],
    ])
  })

  it('paid with its event not here yet: on its way for an hour, then arrived', async () => {
    const t = newWorld()
    const s = await seed(t)
    await tip(t, s, { cents: 100, highlight: HIGHLIGHT })
    await ingest(t, settle(10_000_000, 10_000_000))
    await ingest(t, ev.claimed(WRITER, netOf(big(10_000_000))))
    // As after a confirmed payment that the indexer has not reached.
    await t.run(async (ctx) => {
      const pair = (await ctx.db.query('tabVouchers').first())!
      await ctx.db.patch(pair._id, { indexedPaid: [] })
      const receipt = (await ctx.db.query('tabReceipts').first())!
      await ctx.db.patch(receipt._id, { settledEventId: undefined })
    })
    const strip = (entry: WordsEntry) => {
      const { on, line, start, out, paidNetUnits, ...rest } = entry
      void [on, line, start, out, paidNetUnits]
      return rest
    }
    const same = async () => {
      const [entry] = await all(t, s)
      const [own] = await mine(t, s)
      expect(strip(entry!)).toEqual({
        ...own!,
        article: { ...own!.article, authorUsername: null },
      })
      return entry!
    }
    vi.advanceTimersByTime(HOUR - 60_000)
    expect(await same()).toMatchObject({ state: 'accepted', out: false })
    expect(figures(await all(t, s))).toMatchObject({ coming: 97.5, paid: 0 })
    vi.advanceTimersByTime(2 * 60_000)
    // With no event of its own it cannot be said which side of the payout.
    expect(await same()).toMatchObject({ state: 'on-chain', out: null })
    expect(figures(await all(t, s))).toMatchObject({ coming: 0, either: 97.5 })
  })

  it('names no reader, and gives only what is the writer’s to see', async () => {
    const t = newWorld()
    const s = await seed(t)
    await t.run((ctx) =>
      ctx.db.patch(s.readerId, { name: 'Rosalind Reader', email: 'r@x.test' })
    )
    const { receiptId } = await tip(t, s, { cents: 100, highlight: HIGHLIGHT })
    await tip(t, s, { cents: 10, articleId: s.otherArticleId })
    await ingest(t, settle(10_000_000, 10_000_000))
    const seen = JSON.stringify([
      await all(t, s),
      await as(t, s.authorId).query(api.activity.wordsNow, { receiptId }),
    ])
    const account = await t.run(async (ctx) =>
      (await ctx.db.query('tabAccounts').collect()).map((a) => a._id)
    )
    for (const secret of [
      'Rosalind',
      'r@x.test',
      '"reader"',
      READER,
      s.readerId,
      ...account,
      'req-',
    ])
      expect(seen).not.toContain(secret)

    // Nobody else's question about this article is answered, and the answer
    // does not tell that there are tips, or how many.
    const nothing = { page: [], isDone: true, continueCursor: '' }
    for (const userId of [s.readerId, s.otherAuthorId]) {
      for (const size of [1, 50])
        expect(
          await read(t, s, null, size, { articleId: s.articleId, userId })
        ).toEqual(nothing)
      expect(
        await as(t, userId).query(api.activity.wordsNow, { receiptId })
      ).toBeNull()
    }
    expect(
      await t.query(api.activity.tippedWords, {
        articleId: s.articleId,
        paginationOpts: { numItems: 50, cursor: null },
      })
    ).toEqual(nothing)
    expect(await t.query(api.activity.wordsNow, { receiptId })).toBeNull()

    // A tip on this article that was given to another writer.
    await t.run((ctx) => ctx.db.patch(receiptId, { authorId: s.otherAuthorId }))
    expect(await all(t, s, 50, { articleId: s.articleId })).toEqual([])
    expect(
      await as(t, s.authorId).query(api.activity.wordsNow, { receiptId })
    ).toBeNull()
  })

  it('of all that is stored about a tip and its reader, gives only the fields named here', async () => {
    const t = newWorld()
    const s = await seed(t)
    // A name that is no other word of the answer.
    await t.run((ctx) => ctx.db.patch(s.authorId, { name: 'Wanda Writer' }))
    const { receiptId } = await tip(t, s, { cents: 100, highlight: HIGHLIGHT })
    vi.advanceTimersByTime(1_000)
    const whole = await tip(t, s, { cents: 25 })
    vi.advanceTimersByTime(1_000)
    await tip(t, s, { cents: 50, highlight: PART })
    await ingest(t, settle(12_500_000, 12_500_000))
    await ingest(t, ev.claimed(WRITER, netOf(big(12_500_000))))

    // Every text a row can hold and does not is set to a mark, so a field
    // that is empty here, or added later, is looked for too.
    const tables = [
      'users',
      'tabAccounts',
      'tabVouchers',
      'tabReceipts',
      'tips',
      'highlightTips',
      'tipCountEntries',
    ] as const
    const texts = await t.run(async ({ db }) => {
      const found: { field: string; text: string }[] = []
      const collect = (field: string, value: unknown) => {
        if (typeof value === 'string' && value.length > 3)
          found.push({ field, text: value })
        else if (value && typeof value === 'object')
          for (const [key, inner] of Object.entries(value))
            collect(Array.isArray(value) ? field : `${field}.${key}`, inner)
      }
      for (const table of tables) {
        const fields = schema.tables[table].validator.fields as Record<
          string,
          { kind: string }
        >
        for (const row of await db.query(table).collect()) {
          if (table === 'users' && row._id !== s.readerId) continue
          const marks = Object.fromEntries(
            Object.entries(fields)
              .filter(([key, { kind }]) => kind === 'string' && !(key in row))
              .map(([key]) => [key, `mark-${table}-${key}`])
          )
          await db.patch(row._id, marks as never)
          collect(table, await db.get(row._id))
        }
      }
      return found
    })
    expect(texts.length).toBeGreaterThan(100)

    const answer = [
      await all(t, s),
      await as(t, s.authorId).query(api.activity.wordsNow, { receiptId }),
      await as(t, s.authorId).query(api.activity.wordsNow, {
        receiptId: whole.receiptId,
      }),
    ]
    expect(answer[0]).toHaveLength(3)
    // Each text of the answer by itself: a short one is no part of a longer.
    const given = new Set<string>()
    const walk = (value: unknown) => {
      if (typeof value === 'string') given.add(value)
      else if (value && typeof value === 'object')
        Object.values(value).forEach(walk)
    }
    walk(answer)
    const joined = [...given].join('\n')
    const out = texts.filter(({ text }) =>
      text.startsWith('mark-') || text.length > 20
        ? joined.includes(text)
        : given.has(text)
    )
    // The tip as the writer's own receipt has it: which one, its article, its
    // words and its amount. No row of the reader's is in this list.
    const named = new Set([
      'highlightTips.articleId',
      'highlightTips.articleSlug',
      'highlightTips.articleTitle',
      'highlightTips.grossBaseUnits',
      'highlightTips.highlightText',
      'highlightTips.netBaseUnits',
      'highlightTips.tabReceiptId',
      'tabReceipts._id',
      'tabReceipts.amount',
      'tabReceipts.articleId',
      'tipCountEntries.articleId',
      'tipCountEntries.passageId',
      'tips.articleId',
      'tips.articleSlug',
      'tips.articleTitle',
      'tips.grossBaseUnits',
      'tips.netBaseUnits',
      'tips.tabReceiptId',
    ])
    expect(
      [...named].filter((name) => !out.some(({ field }) => field === name))
    ).toEqual([])
    // Another field can hold the same number (a running sum that is one tip):
    // it tells no more than the field named above, or than the writer's share.
    const known = new Set([
      ...out.filter(({ field }) => named.has(field)).map(({ text }) => text),
      ...[10_000_000, 2_500_000, 5_000_000].map((gross) =>
        String(netOf(big(gross)))
      ),
    ])
    expect(out.filter(({ text }) => !known.has(text))).toEqual([])
  })

  it('words that are not known are not a tip on the whole article', async () => {
    const t = newWorld()
    const s = await seed(t)
    const words = await tip(t, s, { cents: 100, highlight: HIGHLIGHT })
    vi.advanceTimersByTime(1_000)
    const whole = await tip(t, s, { cents: 50 })
    const look = async () => {
      const [ofWhole, ofWords] = await all(t, s)
      return { ofWhole: ofWhole!, ofWords: ofWords! }
    }
    const where = (receiptId: string) =>
      as(t, s.authorId).query(api.activity.wordsNow, { receiptId })
    expect(await look()).toMatchObject({
      ofWhole: { on: 'article', passage: null },
      ofWords: { on: 'words', passage: HIGHLIGHT.text },
    })

    const rowOf = async (id: Id<'tabReceipts'>) =>
      t.run(async (ctx) => (await ctx.db.get(id))!.tipRowId)
    const wordsRow = (await rowOf(words.receiptId)) as Id<'highlightTips'>
    const wholeRow = (await rowOf(whole.receiptId)) as Id<'tips'>
    const stored = (await t.run((ctx) => ctx.db.get(wordsRow)))!
    const unknown = async (title = 'on-writing-well') => {
      const { ofWhole, ofWords } = await look()
      expect(ofWords).toMatchObject({
        on: 'unknown',
        passage: null,
        line: null,
        start: null,
        article: { id: s.articleId, title },
        amountCents: 100,
        netCents: 97.5,
      })
      expect(ofWords).not.toHaveProperty('passageWhole')
      expect(await where(words.receiptId)).toMatchObject({ at: 'unknown' })
      expect(ofWhole).toMatchObject({ on: 'article', passage: null })
      expect(await where(whole.receiptId)).toMatchObject({ at: 'whole' })
    }
    // The row is of other words, of another article or writer, or is empty.
    for (const [over, title] of [
      [{ chainHighlightKey: 'ab'.repeat(32) }],
      [{ chainHighlightKey: undefined }],
      [{ chainHighlightKey: undefined, highlightText: 'words '.repeat(99) }],
      [{ articleId: s.otherArticleId, articleTitle: 'Another' }, 'Article'],
      [{ authorId: s.otherAuthorId }],
      [{ highlightText: ' ' }],
      [{ highlightText: '' }],
    ] as const) {
      await t.run((ctx) => ctx.db.patch(wordsRow, over))
      await unknown(title)
      await t.run((ctx) => ctx.db.replace(wordsRow, stored))
    }
    expect((await look()).ofWords.on).toBe('words')

    // The receipt of one tip with the row of the other.
    const point = (id: Id<'tabReceipts'>, tipRowId: typeof stored._id) =>
      t.run((ctx) => ctx.db.patch(id, { tipRowId }))
    await t.run((ctx) => ctx.db.patch(words.receiptId, { tipRowId: wholeRow }))
    await unknown()
    await point(words.receiptId, wordsRow)
    await point(whole.receiptId, wordsRow)
    expect((await look()).ofWhole).toMatchObject({
      on: 'unknown',
      passage: null,
    })
    await t.run((ctx) => ctx.db.patch(whole.receiptId, { tipRowId: wholeRow }))

    // No row at all: the receipt itself says whether there were words.
    await t.run(async (ctx) => {
      await ctx.db.delete(wordsRow)
      await ctx.db.delete(wholeRow)
    })
    await unknown('Article')
  })

  it('leaves out wallet tips, earlier test periods and tips that did not complete', async () => {
    const t = newWorld()
    const s = await seed(t)
    const old = await tip(t, s, { cents: 25, highlight: HIGHLIGHT })
    vi.advanceTimersByTime(1_000)
    const kept = await tip(t, s, { cents: 100, highlight: HIGHLIGHT })
    vi.advanceTimersByTime(1_000)
    const failed = await tip(t, s, { cents: 50, highlight: HIGHLIGHT })
    await t.run(async (ctx) => {
      await ctx.db.patch(old.receiptId, { chainEpoch: 'testnet-earlier' })
      await ctx.db.patch(failed.receiptId, { status: 'REJECTED' })
      const row = (await ctx.db.query('highlightTips').first())!
      const { _id, _creationTime, ...rest } = row
      void [_id, _creationTime]
      const tipId = await ctx.db.insert('highlightTips', {
        ...rest,
        channel: undefined,
        tabReceiptId: undefined,
        requestId: 'direct',
      })
      await ctx.db.insert('directTipCredits', {
        userId: s.authorId,
        chainEpoch: EPOCH,
        at: Date.now(),
        table: 'highlightTips',
        tipId,
        shareBaseUnits: '39000000',
        token: TOKEN,
        shareCents: 97.5,
      })
    })
    for (const where of [{}, { articleId: s.articleId }])
      expect((await all(t, s, 50, where)).map((e) => e.id)).toEqual([
        kept.receiptId,
      ])
    expect(
      await as(t, s.authorId).query(api.activity.wordsNow, {
        receiptId: old.receiptId,
      })
    ).toBeNull()
  })

  it('the entries are the rows the lists and the receipt already draw', async () => {
    const t = newWorld()
    const s = await seed(t)
    await tip(t, s, { cents: 100, highlight: HIGHLIGHT })
    const [entry] = await all(t, s)
    const [own] = await mine(t, s)
    const item = activityItemOf(entry!, Date.now())
    expect(item).toEqual({
      ...activityItemOf(own!, Date.now()),
      article: { ...activityItemOf(own!, Date.now()).article, href: null },
    })
  })
})

describe('where the words stand now', () => {
  async function world() {
    const t = newWorld()
    const s = await seed(t)
    const where = (receiptId: string) =>
      as(t, s.authorId).query(api.activity.wordsNow, { receiptId })
    /** Another text, as publishing writes one: a public text is locked. */
    const write = (content: unknown, at = Date.now()) =>
      t.run((ctx) =>
        ctx.db.patch(s.articleId, { content, updatedAt: at, publishedAt: at })
      )
    return { t, s, where, write }
  }
  const doc = (...texts: string[]) => ({
    type: 'doc',
    content: texts.map((text) => ({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    })),
  })
  const TEXT = HIGHLIGHT_PREFIX + HIGHLIGHT.text + UNICODE_PASSAGE
  /** The end of one long word: 48 units, and what is left out. */
  const BEFORE_PART = `…${'a'.repeat(45)}The`

  it('opens the article at the exact words, and says when it cannot', async () => {
    const { t, s, where, write } = await world()
    vi.advanceTimersByTime(MINUTE)
    const { receiptId } = await tip(t, s, { highlight: PART })
    const href = '/writer/on-writing-well'
    const place = await where(receiptId)
    expect(place).toEqual({
      at: 'here',
      href: `${href}#w-${textVersion(TEXT)}-${PART.startOffset}-${PART.endOffset}`,
      after: BEFORE_PART,
    })
    // An edit before the sentence: the words are found where they are now.
    const after = doc('One line 🚢.', TEXT)
    await write(after)
    const moved = await where(receiptId)
    expect(moved).toMatchObject({ at: 'here', after: BEFORE_PART })
    const target = parseWordsAnchor(
      new URL((moved as { href: string }).href, 'https://x.test').hash
    )!
    const text = readShareable(after)!.canonical.text
    expect(target.version).toBe(textVersion(text))
    expect(text.slice(target.startOffset, target.endOffset)).toBe(PART.text)

    await write(doc('And quick brown again.', TEXT))
    expect(await where(receiptId)).toMatchObject({ at: 'here' })
    await write(doc('A quick brown dog.'))
    expect(await where(receiptId)).toEqual({ at: 'changed', href })
    await write(doc('A quick brown dog. A quick brown cat.'))
    expect(await where(receiptId)).toEqual({ at: 'twice', href })
    await write(doc('Nothing of it.'))
    expect(await where(receiptId)).toEqual({ at: 'gone', href })

    // The writer's name of now, and no address for a text taken down.
    await t.run((ctx) => ctx.db.patch(s.authorId, { username: 'renamed' }))
    expect(await where(receiptId)).toEqual({
      at: 'gone',
      href: '/renamed/on-writing-well',
    })
    await write(doc(TEXT))
    await t.run((ctx) => ctx.db.patch(s.articleId, { published: false }))
    expect(await where(receiptId)).toEqual({ at: 'unpublished' })
    await t.run((ctx) => ctx.db.delete(s.articleId))
    expect(await where(receiptId)).toEqual({ at: 'unpublished' })
  })

  it('of the same sentence twice, the one that was tipped', async () => {
    const { t, s, where, write } = await world()
    const content = doc('Row on. Rest.', 'Row on. Rest.')
    await write(content)
    vi.advanceTimersByTime(MINUTE)
    const { sentences } = readShareable(content)!
    const tips = []
    for (const index of [0, 2]) {
      const { startOffset, endOffset } = rangeOfSentences(
        sentences,
        index,
        index
      )!
      const { receiptId } = await tip(t, s, {
        highlight: { text: 'Row on.', startOffset, endOffset },
      })
      tips.push({ receiptId, startOffset, endOffset })
    }
    expect(tips[1]!.startOffset).toBeGreaterThan(tips[0]!.startOffset)
    for (const { receiptId, startOffset, endOffset } of tips)
      expect(((await where(receiptId)) as { href: string }).href).toMatch(
        new RegExp(`-${startOffset}-${endOffset}$`)
      )
    // And each place told apart by what stands before it.
    expect(await where(tips[0]!.receiptId)).toMatchObject({ after: null })
    expect(await where(tips[1]!.receiptId)).toMatchObject({
      after: 'Row on. Rest.',
    })
    // Two lines, each told apart from the other.
    const lines = wordsByArticle(await all(t, s), { inOrder: true })[0]!.lines
    expect(lines.map((l) => [l.words, l.again, l.tips[0]!.start])).toEqual(
      tips.map((x) => ['Row on.', true, x.startOffset])
    )
    // A tip in the first moments of a text is not taken for one after it.
    await write(content, Date.now() - 1_000)
    for (const { receiptId } of tips)
      expect(await where(receiptId)).toMatchObject({ at: 'twice' })
    await write(content, Date.now() - MINUTE)
    for (const { receiptId } of tips)
      expect(await where(receiptId)).toMatchObject({ at: 'here' })
    // A collectible or a permanent copy is no other text.
    vi.advanceTimersByTime(MINUTE)
    await t.run((ctx) =>
      ctx.db.patch(s.articleId, {
        hasNft: true,
        arweaveStatus: 'verified',
        updatedAt: Date.now(),
      })
    )
    for (const { receiptId } of tips)
      expect(await where(receiptId)).toMatchObject({ at: 'here' })
    // After an edit before them nobody can say which was which.
    await write(doc('New. Row on. Rest.', 'Row on. Rest.'))
    for (const { receiptId } of tips)
      expect(await where(receiptId)).toMatchObject({ at: 'twice' })
  })

  it('counts from the publishing of its own article, not of one with the same text', async () => {
    const { t, s, where, write } = await world()
    const content = doc('Row on. Rest.', 'Row on. Rest.')
    await write(content)
    vi.advanceTimersByTime(MINUTE)
    // The same text again, public only now: a new edition is an article too.
    await t.run((ctx) =>
      ctx.db.patch(s.otherArticleId, {
        content,
        updatedAt: Date.now(),
        publishedAt: Date.now(),
      })
    )
    const { startOffset, endOffset } = rangeOfSentences(
      readShareable(content)!.sentences,
      2,
      2
    )!
    const highlight = { text: 'Row on.', startOffset, endOffset }
    const first = await tip(t, s, { highlight })
    const second = await tip(t, s, { highlight, articleId: s.otherArticleId })
    expect(await where(first.receiptId)).toMatchObject({ at: 'here' })
    expect(
      await as(t, s.otherAuthorId).query(api.activity.wordsNow, {
        receiptId: second.receiptId,
      })
    ).toMatchObject({ at: 'twice' })
  })

  it('a tip on the whole article, an odd id, and a text too large to search', async () => {
    const { t, s, where, write } = await world()
    const whole = await tip(t, s, {})
    expect(await where(whole.receiptId)).toEqual({
      at: 'whole',
      href: '/writer/on-writing-well',
    })
    for (const id of ['', 'nope', s.articleId])
      expect(await where(id)).toBeNull()
    const { receiptId } = await tip(t, s, { highlight: HIGHLIGHT })
    await write(doc('e' + '\u0301'.repeat(200)))
    expect(await where(receiptId)).toEqual({
      at: 'unknown',
      href: '/writer/on-writing-well',
    })
  })
})

describe('what one opening reads', () => {
  /** As the server counts it. */
  const metered = async (
    t: T,
    s: Seeded,
    articleId: Id<'articles'> | null,
    userId = s.authorId
  ) =>
    as(t, userId).query(async (ctx) => {
      const { page, isDone } = await ctx.runQuery(api.activity.tippedWords, {
        articleId,
        paginationOpts: { numItems: 25, cursor: null },
      })
      const m = await ctx.meta.getTransactionMetrics()
      return {
        tips: page.length,
        isDone,
        documents: m.documentsRead.used,
        bytes: m.bytesRead.used,
        queries: m.databaseQueries.used,
      }
    })

  /** One real tip on a sentence, copied: receipt, tip and count each. */
  async function many(t: T, s: Seeded, count: number) {
    await submit(t, s, await prepare(t, s, { highlight: HIGHLIGHT }))
    await t.run(async (ctx) => {
      const receipt = (await ctx.db.query('tabReceipts').first())!
      const row = (await ctx.db.query('highlightTips').first())!
      const counted = (await ctx.db.query('tipCountEntries').first())!
      const bare = <D extends { _id: unknown; _creationTime: number }>(
        doc: D
      ) => {
        const { _id, _creationTime, ...rest } = doc
        void [_id, _creationTime]
        return rest
      }
      for (let i = 1; i < count; i++) {
        const tipRowId = await ctx.db.insert('highlightTips', {
          ...bare(row),
          requestId: `copy-${i}`,
        })
        await ctx.db.insert('tabReceipts', {
          ...bare(receipt),
          tipRowId,
          seq: i + 1,
          acceptedAt: receipt.acceptedAt - i,
        })
        await ctx.db.insert('tipCountEntries', {
          ...bare(counted),
          rowId: tipRowId,
        })
      }
    })
  }

  it.each([
    [1, 1],
    [25, 25],
    [600, 25],
  ])('with %i tips: %i of them', async (count, listed) => {
    const t = newWorld()
    const s = await seed(t)
    await many(t, s, count)
    for (const articleId of [null, s.articleId]) {
      const cost = await metered(t, s, articleId)
      expect(cost).toMatchObject({ tips: listed, isDone: count <= listed })
      // The session and the user, and three of each tip.
      expect(cost.documents).toBe(2 + 3 * listed)
    }
  })

  it('of payouts, no more than two for each that took a tip', async () => {
    const t = newWorld()
    const s = await seed(t)
    await many(t, s, 25)
    // All 25 arrived one after the other, with 60 payouts since.
    const settled = async (event: (i: number) => string) =>
      t.run(async (ctx) => {
        const rows = await ctx.db
          .query('tabReceipts')
          .withIndex('by_author_accepted')
          .collect()
        for (const [i, { _id, tipRowId }] of rows.entries()) {
          await ctx.db.patch(_id, {
            status: 'SETTLED',
            settledEventId: event(i),
          })
          await ctx.db.patch(tipRowId as Id<'highlightTips'>, {
            status: 'CONFIRMED',
          })
        }
      })
    await settled(() => eventId(LEDGER + 9))
    for (let i = 0; i < 60; i++)
      await recordPayout(t, s, { ledger: LEDGER + 10 + 2 * i })
    const base = 2 + 3 * 25
    for (const articleId of [null, s.articleId]) {
      const { documents } = await metered(t, s, articleId)
      expect(documents).toBe(base + 2)
    }
    // Each of them with a payout of its own.
    await settled((i) => eventId(LEDGER + 9 + 2 * i))
    expect((await all(t, s)).map((e) => e.out)).toEqual(Array(25).fill(true))
    const { documents } = await metered(t, s, null)
    expect(documents).toBe(base + 2 * 25)
  })

  it('someone else’s article, and tips of an earlier test period', async () => {
    const t = newWorld()
    const s = await seed(t)
    await many(t, s, 600)
    const other = await metered(t, s, s.articleId, s.readerId)
    expect(other).toMatchObject({ tips: 0, isDone: true })
    expect(other.documents).toBeLessThanOrEqual(2 + 25)
    // All but the newest two are from before.
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('tabReceipts').collect()
      rows.sort((a, b) => b.acceptedAt - a.acceptedAt)
      for (const { _id } of rows.slice(2))
        await ctx.db.patch(_id, { chainEpoch: 'testnet-earlier' })
    })
    for (const articleId of [null, s.articleId]) {
      const cost = await metered(t, s, articleId)
      expect(cost).toMatchObject({ tips: 2, isDone: true })
      expect(cost.documents).toBeLessThanOrEqual(2 + 25 + 2 * 2)
    }
  })
})
