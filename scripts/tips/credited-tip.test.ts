/// <reference types="vite/client" />
/**
 * A tip on a text that Quilltip put up itself. The reader's list, their one
 * receipt and the thanks say who is paid (Quilltip) apart from who wrote it
 * (the credit), and never name the account the text stands under. With no
 * credit nothing changes. The two old account pages say the same.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { WalletTipHistory } from '../../components/account/WalletTipHistory'
import { TabTipHistory } from '../../components/tab/TabTipHistory'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { QueryCtx } from '../../convex/_generated/server'
import type { ArticleCredit } from '../../convex/lib/articleCredit'
import { creditsOnce } from '../../convex/lib/creditedPayee'
import { normalizeTipActivity } from '../../lib/account/tipActivity'
import { TIPPER } from '../chain/fixtures'
import { TAB } from '../chain/tab-kit'
import { EPOCH, as, loopWorld, tip, type LoopWorld } from './loop-kit'

vi.mock('@/components/payments/payments.css', () => ({}))
vi.mock('@/components/payments/testnet-label.css', () => ({}))

beforeEach(() => {
  vi.stubEnv('CHAIN_EPOCH', EPOCH)
  vi.stubEnv('TAB_CONTRACT_ID', TAB)
  return () => vi.unstubAllEnvs()
})

const library: ArticleCredit = {
  kind: 'library',
  author: 'Joseph Conrad',
  work: 'Landfalls and Departures',
  book: 'The Mirror of the Sea',
  year: 1905,
  shortened: true,
  sourceName: 'Wikisource',
  sourceUrl: 'https://en.wikisource.org/wiki/The_Mirror_of_the_Sea/Chapter_I',
}
const PAID_TO_QUILLTIP = { name: 'Quilltip', username: null }
const PAID_TO_TOMAS = { name: 'Tomás Reyes', username: 'tomas' }

/** One reader whose list the server gives, and their three tips: a line and
 * the whole of the first article, and the second one. */
async function world() {
  const w = await loopWorld(1)
  await w.t.run(async (ctx) => {
    await ctx.db.patch(w.readers[0]!, {
      stellarAddress: TIPPER,
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
    })
    await ctx.db.patch(w.accounts[0]!, {
      readerAddress: TIPPER,
      tabContractId: TAB,
    })
  })
  const line = await tip(w, { reader: 0, sentence: 0 })
  const whole = await tip(w, { reader: 0 })
  const second = await tip(w, { reader: 0, articleId: w.articles[1]! })
  return { ...w, line, whole, second }
}
type World = Awaited<ReturnType<typeof world>>

const credit = (w: LoopWorld, articleId: Id<'articles'>, of: ArticleCredit) =>
  w.t.run((ctx) => ctx.db.insert('articleCredits', { ...of, articleId }))
const uncredit = (w: LoopWorld) =>
  w.t.run(async (ctx) => {
    for (const row of await ctx.db.query('articleCredits').collect())
      await ctx.db.delete(row._id)
  })
const listed = async (
  w: LoopWorld,
  role: 'reader' | 'writer',
  who = role === 'reader' ? w.readers[0]! : w.writer
) =>
  (
    await as(w.t, who).query(api.activity.mine, {
      role,
      paginationOpts: { numItems: 20, cursor: null },
    })
  ).page
const thank = (w: LoopWorld, receiptId: Id<'tabReceipts'>) =>
  as(w.t, w.writer).mutation(api.thanks.say, { receiptId })
/** Every answer the reader's receipts and thanks are drawn from. */
const everything = async (w: World) => ({
  list: await listed(w, 'reader'),
  one: await as(w.t, w.readers[0]!).query(api.activity.sent, {
    receiptId: w.line.receiptId,
  }),
  thanks: await as(w.t, w.readers[0]!).query(api.thanks.forReceipts, {
    receiptIds: [w.line, w.whole, w.second].map((each) => each.receiptId),
  }),
  notice: await as(w.t, w.readers[0]!).query(api.thanks.received, {}),
})

describe('who is paid, and who wrote it', () => {
  test('a library text: Quilltip is paid, and the author stands in the credit alone', async () => {
    const w = await world()
    await credit(w, w.articles[0]!, library)
    const rows = await listed(w, 'reader')
    expect(rows).toHaveLength(3)
    for (const { receiptId } of [w.line, w.whole]) {
      const row = rows.find((each) => each.id === receiptId)!
      expect(row.counterparty).toEqual(PAID_TO_QUILLTIP)
      expect(row.credit).toEqual({ kind: 'library', author: 'Joseph Conrad' })
      // Its link still leads to the article, under the account's address.
      expect(row.article.authorUsername).toBe('tomas')
      // Nowhere else is the author or the account named.
      const { credit: _, article: __, ...rest } = row
      expect(JSON.stringify(rest)).not.toMatch(/Conrad|Tomás|tomas/)
    }
    // The other article is its own account's, as before.
    const other = rows.find((each) => each.id === w.second.receiptId)!
    expect(other.counterparty).toEqual(PAID_TO_TOMAS)
    expect(other).not.toHaveProperty('credit')
  })

  test('a sample: Quilltip is paid, and nobody is named as its author', async () => {
    const w = await world()
    await credit(w, w.articles[0]!, { kind: 'sample' })
    const { one, list } = await everything(w)
    expect(one).toMatchObject({
      counterparty: PAID_TO_QUILLTIP,
      credit: { kind: 'sample' },
    })
    expect(list.find((each) => each.id === one!.id)).toEqual(one)
  })

  test('the money of the tip is the same with a credit and without', async () => {
    const w = await world()
    const before = await listed(w, 'reader')
    await credit(w, w.articles[0]!, library)
    const after = await listed(w, 'reader')
    const money = (rows: typeof before) =>
      rows.map(({ credit: _, counterparty: __, ...rest }) => rest)
    expect(money(after)).toEqual(money(before))
  })

  test('the writer’s own list says nothing of it', async () => {
    const w = await world()
    const before = await listed(w, 'writer')
    await credit(w, w.articles[0]!, library)
    expect(await listed(w, 'writer')).toEqual(before)
  })
})

describe('a thanks for a tip on a credited text', () => {
  test('is Quilltip’s, on the receipt and in the notice', async () => {
    const w = await world()
    for (const each of [w.line, w.second]) await thank(w, each.receiptId)
    await credit(w, w.articles[0]!, library)
    await credit(w, w.articles[1]!, { kind: 'sample' })
    const { thanks, notice } = await everything(w)
    expect(
      thanks.map(({ thanked, writerName }) => [thanked, writerName])
    ).toEqual([
      [true, 'Quilltip'],
      [false, null],
      [true, 'Quilltip'],
    ])
    expect(notice).toMatchObject({ writerName: 'Quilltip' })
    expect(JSON.stringify([thanks, notice!.writerName])).not.toMatch(
      /Conrad|Tomás/
    )
  })

  test('its writer still reads only whether it was said', async () => {
    const w = await world()
    await thank(w, w.line.receiptId)
    const asked = () =>
      as(w.t, w.writer).query(api.thanks.forReceipts, {
        receiptIds: [w.line.receiptId],
      })
    const before = await asked()
    await credit(w, w.articles[0]!, library)
    expect(await asked()).toEqual(before)
    expect(before[0]).toMatchObject({ role: 'writer', writerName: null })
  })
})

describe('with no credit', () => {
  test('every answer names the writer, and holds no word of a credit', async () => {
    const w = await world()
    await thank(w, w.line.receiptId)
    const { list, one, thanks, notice } = await everything(w)
    for (const row of [...list, one!]) {
      expect(row.counterparty).toEqual(PAID_TO_TOMAS)
      expect(row).not.toHaveProperty('credit')
    }
    expect(thanks[0]).toMatchObject({
      thanked: true,
      writerName: 'Tomás Reyes',
    })
    expect(notice).toMatchObject({ writerName: 'Tomás Reyes' })
  })

  test('a credit taken away leaves every answer as it was before it', async () => {
    const w = await world()
    await thank(w, w.line.receiptId)
    const before = await everything(w)
    await credit(w, w.articles[0]!, library)
    expect(await everything(w)).not.toEqual(before)
    await uncredit(w)
    expect(await everything(w)).toEqual(before)
  })
})

describe('the old account pages', () => {
  /** The rows keep the account's name from when the tip was made, and one
   * more tip went straight from a wallet. */
  async function oldWorld() {
    const w = await world()
    await w.t.run(async (ctx) => {
      for (const row of [
        ...(await ctx.db.query('tips').collect()),
        ...(await ctx.db.query('highlightTips').collect()),
      ])
        await ctx.db.patch(row._id, { authorName: 'Tomás Reyes' })
      const row = (await ctx.db.query('tips').collect()).find(
        (each) => each.articleId === w.articles[0]
      )!
      const { _id, _creationTime, tabReceiptId, ...direct } = row
      await ctx.db.insert('tips', {
        ...direct,
        requestId: 'direct',
        channel: 'direct',
        status: 'CONFIRMED',
        verifiedAt: 1,
      })
    })
    return w
  }
  const rowsKept = (w: World) =>
    w.t.run(async (ctx) => [
      ...(await ctx.db.query('tips').collect()),
      ...(await ctx.db.query('highlightTips').collect()),
    ])
  const names = (html: string) =>
    [...html.matchAll(/<(?:h3|span)>(To [^<]+)</g)].map((each) => each[1])
  /** `/dashboard/wallet` and `/dashboard/tab`, as this reader sees them. */
  async function pages(w: World) {
    const me = as(w.t, w.readers[0]!)
    const items = normalizeTipActivity({
      sentArticles: await me.query(api.tips.getUserSentTips, {}),
      receivedArticles: await me.query(api.tips.getUserReceivedTips, {}),
      sentPassages: await me.query(api.highlightTips.getByTipper, {}),
      receivedPassages: await me.query(api.highlightTips.getByAuthor, {}),
    })
    const activity = await me.query(api.tabActivity.getMyTabTips, {})
    return {
      items,
      activity,
      wallet: renderToStaticMarkup(createElement(WalletTipHistory, { items })),
      tab: renderToStaticMarkup(createElement(TabTipHistory, { activity })),
    }
  }

  test('say that Quilltip is paid, and keep every other name and every row', async () => {
    const w = await oldWorld()
    const kept = await rowsKept(w)
    const before = await pages(w)
    expect(names(before.wallet)).toEqual(Array(4).fill('To Tomás Reyes'))
    expect(names(before.tab)).toEqual(Array(3).fill('To Tomás Reyes'))

    await credit(w, w.articles[0]!, library)
    const after = await pages(w)
    // The second article is its own account's. The line, the whole text and
    // the wallet's tip are on the credited one.
    const paid = (each: { counterpart: string }) => each.counterpart
    expect(after.items.map(paid).sort()).toEqual([
      'Quilltip',
      'Quilltip',
      'Quilltip',
      'Tomás Reyes',
    ])
    expect(names(after.wallet).sort()).toEqual([
      'To Quilltip',
      'To Quilltip',
      'To Quilltip',
      'To Tomás Reyes',
    ])
    expect(names(after.tab)).toEqual([
      'To Tomás Reyes',
      'To Quilltip',
      'To Quilltip',
    ])
    for (const html of [after.wallet, after.tab])
      expect(html).not.toContain('Conrad')

    // Only what is told changed: the names, and no stored tip.
    const nameless = ({ items, activity }: typeof before) => [
      items.map(({ counterpart: _, ...rest }) => rest),
      activity!.tips.map(({ authorName: _, ...rest }) => rest),
    ]
    expect(nameless(after)).toEqual(nameless(before))
    expect(await rowsKept(w)).toEqual(kept)
  })

  test('the writer’s side of them says nothing of it', async () => {
    const w = await oldWorld()
    const received = () =>
      as(w.t, w.writer).query(api.tips.getUserReceivedTips, {})
    const before = await received()
    expect(before).not.toEqual([])
    await credit(w, w.articles[0]!, library)
    expect(await received()).toEqual(before)
  })
})

test('the credit is read once for each different article', async () => {
  const w = await world()
  await credit(w, w.articles[0]!, library)
  const [first, second] = w.articles as [Id<'articles'>, Id<'articles'>]
  const { read, said } = await w.t.run(async (ctx) => {
    let read = 0
    const db = {
      query: (table: 'articleCredits') => {
        read += 1
        return ctx.db.query(table)
      },
    } as unknown as QueryCtx['db']
    const credits = creditsOnce({ db })
    const said = []
    for (const id of [first, first, second, first, second])
      said.push((await credits(id))?.kind ?? null)
    return { read, said }
  })
  expect(said).toEqual(['library', 'library', null, 'library', null])
  expect(read).toBe(2)
})
