/// <reference types="vite/client" />
/**
 * A writer's own tipped lines (`convex/writerLines.ts`): every tipped line
 * shows to its writer from one tip, and to nobody else; the figure is the
 * one the public reads use, with no floor; nothing returned names a reader,
 * a time or an amount; a figure moves only with the daily copy; the order
 * does not follow time; and the public reads stay as they are.
 */
import { testReader } from '../chain/fixtures/liveCaller'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { MAX_ARTICLE_LINES } from '../../convex/passages'
import {
  MAX_OWN_LINES_PAGE,
  inReadingOrder,
  ownLinesPageSize,
} from '../../convex/writerLines'
import {
  CONTENT,
  SENTENCES,
  addTip,
  doc,
  replay,
  setState,
  world,
} from './fixtures'

type World = Awaited<ReturnType<typeof world>>

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-28T12:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

let nextAt = 1
async function tipLine(
  w: World,
  tipper: Id<'users'>,
  sentence: number | null,
  articleId = w.articles[0]!,
  cents = 50
) {
  const tip = await addTip(w, {
    kind: 'tab',
    tipper,
    articleId,
    sentence,
    cents,
    at: nextAt++,
  })
  await replay(w, tip)
  return tip
}

async function publish(w: World) {
  const started = await w.t.mutation(internal.counts.startSnapshot, {})
  await w.t.finishAllScheduledFunctions(vi.runAllTimers)
  return started
}
function nextDay() {
  vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000)
}

const as = (w: World, userId: Id<'users'>) => testReader(w.t, userId)
const own = (w: World, articleId = w.articles[0]!, userId = w.writer) =>
  as(w, userId).query(api.writerLines.forArticle, { articleId })
const mine = (
  w: World,
  userId = w.writer,
  paginationOpts: {
    numItems: number
    cursor: string | null
    endCursor?: string | null
  } = {
    numItems: MAX_OWN_LINES_PAGE,
    cursor: null,
  }
) => as(w, userId).query(api.writerLines.mine, { paginationOpts })
const keyOf = (line: { articleId: string; passageId: string }) =>
  `${line.articleId}:${line.passageId}`
/** One more published article of the writer, with content of its own. */
const articleOf = (w: World, slug: string, content: unknown = CONTENT) =>
  w.t.run((ctx) =>
    ctx.db.insert('articles', {
      title: slug,
      slug,
      content,
      authorId: w.writer,
      authorUsername: 'writer',
      published: true,
      publishedAt: 1,
      contentVersion: 1,
      createdAt: 1,
      updatedAt: 1,
    })
  )
/** Three articles with four tipped lines each: twelve lines of the writer. */
async function twelveLines(w: World) {
  const third = await articleOf(w, 'third')
  for (const articleId of [...w.articles, third]) {
    for (const sentence of [0, 1, 2, 3]) {
      await tipLine(w, w.readers[0]!, sentence, articleId)
    }
  }
  await publish(w)
}
const publicLines = (w: World, articleId = w.articles[0]!) =>
  w.t.query(api.passages.forArticle, { articleId })

describe('a line one reader tipped', () => {
  test('shows to its writer with its figure, and not to the public', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1)
    await publish(w)
    expect((await own(w)).lines).toEqual([
      {
        passageId: expect.any(String),
        startOffset: expect.any(Number),
        endOffset: expect.any(Number),
        label: 'readers',
        count: 1,
      },
    ])
    expect((await mine(w)).page).toEqual([
      expect.objectContaining({
        text: SENTENCES[1]!.text,
        label: 'readers',
        count: 1,
        article: { title: 'first', slug: 'first', href: '/writer/first' },
      }),
    ])
    expect(await publicLines(w)).toEqual({ lines: [] })
    expect(
      await w.t.query(api.passages.byWriter, { userId: w.writer })
    ).toEqual([])
  })

  test('uses the one figure of the public reads: readers, or tips when a tipper is not known', async () => {
    const w = await world()
    // One reader, twice: one reader, never "2 tips" beside it.
    await tipLine(w, w.readers[0]!, 0)
    await tipLine(w, w.readers[0]!, 0)
    // A tipper who is no longer a known reader: tips.
    await tipLine(w, w.gone, 3)
    await publish(w)
    const lines = (await own(w)).lines
    expect(lines.map((l) => [l.label, l.count])).toEqual([
      ['readers', 1],
      ['tips', 1],
    ])
    for (const line of lines) {
      expect(Object.keys(line).sort()).toEqual(
        ['count', 'endOffset', 'label', 'passageId', 'startOffset'].sort()
      )
    }
  })

  test('a line with a known reader and a tipper who is not known counts tips, not readers', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1)
    await tipLine(w, w.gone, 1)
    // Two known readers beside it: readers.
    await tipLine(w, w.readers[0]!, 2)
    await tipLine(w, w.readers[1]!, 2)
    await publish(w)
    expect((await own(w)).lines.map((l) => [l.label, l.count])).toEqual([
      ['tips', 2],
      ['readers', 2],
    ])
    const page = (await mine(w)).page
    expect(page.find((l) => l.text === SENTENCES[1]!.text)).toMatchObject({
      label: 'tips',
      count: 2,
    })
    expect(page.find((l) => l.text === SENTENCES[2]!.text)).toMatchObject({
      label: 'readers',
      count: 2,
    })
  })
})

describe('who may read', () => {
  test('only the article author: a reader, another writer and a signed-out caller get nothing', async () => {
    const w = await world()
    for (const reader of w.readers) await tipLine(w, reader, 1)
    await publish(w)
    expect((await own(w)).lines).toHaveLength(1)
    for (const other of w.readers) {
      expect(await own(w, w.articles[0]!, other)).toEqual({ lines: [] })
      expect(await mine(w, other)).toMatchObject({ page: [], isDone: true })
    }
    expect(
      await w.t.query(api.writerLines.forArticle, { articleId: w.articles[0]! })
    ).toEqual({ lines: [] })
    expect(
      await w.t.query(api.writerLines.mine, {
        paginationOpts: { numItems: 5, cursor: null },
      })
    ).toEqual({ page: [], isDone: true, continueCursor: '' })
  })

  test('an article that is no longer the caller’s shows them nothing', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1)
    await publish(w)
    // The article passes to another author.
    await w.t.run((ctx) =>
      ctx.db.patch(w.articles[0]!, { authorId: w.readers[2]! })
    )
    expect(await own(w)).toEqual({ lines: [] })
    expect((await mine(w)).page).toEqual([])
    // The new author did not write the tipped line's figures either: the
    // copy belongs to the writer the tips paid.
    expect((await mine(w, w.readers[2]!)).page).toEqual([])
    expect(await own(w, w.articles[0]!, w.readers[2]!)).toEqual({ lines: [] })
  })

  test('an article that passed to the caller shows only the lines whose tips paid them', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1)
    await tipLine(w, w.readers[1]!, 2)
    await publish(w)
    const newAuthor = w.readers[2]!
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.articles[0]!, { authorId: newAuthor })
      // One line's copy is the new author's own.
      const copy = (await ctx.db.query('writerLineSnapshots').collect()).find(
        (row) => row.quote === SENTENCES[2]!.text
      )!
      await ctx.db.patch(copy._id, { authorId: newAuthor })
    })
    const lines = (await own(w, w.articles[0]!, newAuthor)).lines
    expect(lines).toHaveLength(1)
    expect(lines[0]!.startOffset).toBe(SENTENCES[2]!.start)
    expect((await mine(w, newAuthor)).page.map((l) => l.text)).toEqual([
      SENTENCES[2]!.text,
    ])
  })

  test('an unpublished article shows no line, to its writer too', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1)
    await publish(w)
    await w.t.run((ctx) => ctx.db.patch(w.articles[0]!, { published: false }))
    expect(await own(w)).toEqual({ lines: [] })
    expect((await mine(w)).page).toEqual([])
  })
})

describe('what a read never returns', () => {
  test('no reader, no time, no amount, and no word on what the public sees', async () => {
    const w = await world()
    for (const reader of w.readers)
      await tipLine(w, reader, 0, w.articles[0]!, 137)
    await tipLine(w, w.readers[0]!, 2, w.articles[0]!, 250)
    await tipLine(w, w.gone, 3, w.articles[1]!, 75)
    await publish(w)
    const answers = JSON.stringify([
      await own(w),
      await own(w, w.articles[1]!),
      await mine(w),
    ])
    expect(answers).not.toMatch(
      /At"|"day"|_creationTime|[Cc]ents|dollars|amount/
    )
    expect(answers).not.toMatch(/137|250|"75"|tipCount|distinct|quote|public/)
    for (const reader of [...w.readers, w.gone]) {
      expect(answers).not.toContain(reader)
    }
    for (const name of ['ana', 'ben', 'cy', 'gone']) {
      expect(answers).not.toContain(`"${name}"`)
    }
  })
})

describe('when a figure moves', () => {
  test('only with the daily copy, never at the moment of a tip', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1)
    expect(await own(w)).toEqual({ lines: [] })
    expect((await mine(w)).page).toEqual([])
    await publish(w)
    expect((await own(w)).lines).toEqual([
      expect.objectContaining({ count: 1 }),
    ])
    // A second reader today: the writer's figure stays as copied.
    await tipLine(w, w.readers[1]!, 1)
    expect((await own(w)).lines).toEqual([
      expect.objectContaining({ count: 1 }),
    ])
    expect(await publish(w)).toBe('done')
    expect((await own(w)).lines).toEqual([
      expect.objectContaining({ count: 1 }),
    ])
    nextDay()
    await publish(w)
    expect((await own(w)).lines).toEqual([
      expect.objectContaining({ count: 2 }),
    ])
  })

  test('a tip that ends unpaid leaves the list at the next copy', async () => {
    const w = await world()
    const tip = await tipLine(w, w.readers[0]!, 1)
    await publish(w)
    expect((await mine(w)).page).toHaveLength(1)
    await setState(w, tip, 'UNPAID')
    // Not before the next copy.
    expect((await mine(w)).page).toHaveLength(1)
    nextDay()
    await publish(w)
    expect(await own(w)).toEqual({ lines: [] })
    expect((await mine(w)).page).toEqual([])
    // The line's row leaves the writer's copy; it is not kept at 0.
    expect(
      await w.t.run((ctx) => ctx.db.query('writerLineSnapshots').collect())
    ).toEqual([])
  })

  test('a line at 0 leaves only its own row, and a later tip writes it again', async () => {
    const w = await world()
    const tip = await tipLine(w, w.readers[0]!, 1)
    await tipLine(w, w.readers[1]!, 2)
    await publish(w)
    await setState(w, tip, 'UNPAID')
    nextDay()
    await publish(w)
    const rows = () =>
      w.t.run(async (ctx) =>
        (await ctx.db.query('writerLineSnapshots').collect()).map((row) => [
          row.quote,
          row.count,
        ])
      )
    expect(await rows()).toEqual([[SENTENCES[2]!.text, 1]])
    // A run with nothing to remove removes nothing.
    nextDay()
    await publish(w)
    expect(await rows()).toEqual([[SENTENCES[2]!.text, 1]])
    await tipLine(w, w.readers[2]!, 1)
    nextDay()
    await publish(w)
    expect((await rows()).sort()).toEqual(
      [
        [SENTENCES[1]!.text, 1],
        [SENTENCES[2]!.text, 1],
      ].sort()
    )
  })

  test('the daily run still counts only the public copies it wrote', async () => {
    const w = await world()
    // One tipper: a writer's copy is written, no public line copy.
    await tipLine(w, w.readers[0]!, 2)
    await publish(w)
    const copies = await w.t.run(async (ctx) => ({
      run: await ctx.db.query('countsSnapshotRuns').unique(),
      publicLines: await ctx.db.query('passageTipSnapshots').collect(),
      own: await ctx.db.query('writerLineSnapshots').collect(),
    }))
    expect(copies.publicLines).toEqual([])
    expect(copies.own).toEqual([
      expect.objectContaining({
        label: 'readers',
        count: 1,
        day: '2026-11-28',
        authorId: w.writer,
      }),
    ])
    // One contributor: neither the article nor the line has a public
    // figure yet, so the run wrote no public copy.
    expect(copies.run).toMatchObject({ rows: 2, changed: 0 })
    // Nothing is written twice.
    nextDay()
    await publish(w)
    expect(
      (await w.t.run((ctx) => ctx.db.query('writerLineSnapshots').collect()))[0]
    ).toMatchObject({ day: '2026-11-28' })
  })
})

describe('current text only', () => {
  test('a line the writer changed is left out', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1)
    await tipLine(w, w.readers[1]!, 2)
    await publish(w)
    expect((await own(w)).lines).toHaveLength(2)
    await w.t.run((ctx) =>
      ctx.db.patch(w.articles[0]!, {
        content: doc(
          'The ferry leaves at seven. The tide decides most of it.',
          'People read on the crossing. A man folds his paper.'
        ),
      })
    )
    const lines = (await own(w)).lines
    expect(lines).toHaveLength(1)
    expect((await mine(w)).page.map((l) => l.text)).toEqual([
      SENTENCES[2]!.text,
    ])
  })
})

describe('order', () => {
  test('by the figure, high to low, in the list; reading order on the article', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 0)
    for (const reader of w.readers) await tipLine(w, reader, 3)
    await tipLine(w, w.readers[0]!, 1)
    await tipLine(w, w.readers[1]!, 1)
    await publish(w)
    expect((await mine(w)).page.map((l) => l.count)).toEqual([3, 2, 1])
    const onArticle = (await own(w)).lines
    expect(onArticle.map((l) => l.count)).toEqual([1, 2, 3])
    expect(onArticle.map((l) => l.startOffset)).toEqual(
      [...onArticle.map((l) => l.startOffset)].sort((a, b) => a - b)
    )
  })

  test.each([
    ['tipped in reading order', [0, 2, 3]],
    ['tipped in reverse', [3, 2, 0]],
    ['tipped from the middle', [2, 0, 3]],
  ] as const)(
    'equal figures do not follow time (%s): one article in reading order',
    async (_, order) => {
      const w = await world()
      for (const sentence of order) await tipLine(w, w.readers[0]!, sentence)
      await publish(w)
      const page = (await mine(w)).page
      expect(page.map((l) => l.text)).toEqual([
        SENTENCES[0]!.text,
        SENTENCES[2]!.text,
        SENTENCES[3]!.text,
      ])
    }
  )

  test.each([
    ['the first article tipped first', [0, 1]],
    ['the second article tipped first', [1, 0]],
  ] as const)(
    'equal figures across articles follow the passage id, not time (%s)',
    async (_, order) => {
      const w = await world()
      for (const index of order) {
        await tipLine(w, w.readers[0]!, 1, w.articles[index]!)
        await tipLine(w, w.readers[0]!, 2, w.articles[index]!)
      }
      await publish(w)
      const page = (await mine(w)).page
      // Each article's lines together and in reading order.
      expect(page).toHaveLength(4)
      expect(page[0]!.articleId).toBe(page[1]!.articleId)
      expect(page[2]!.articleId).toBe(page[3]!.articleId)
      expect(page[0]!.articleId).not.toBe(page[2]!.articleId)
      for (const pair of [page.slice(0, 2), page.slice(2)]) {
        expect(pair[0]!.startOffset).toBeLessThan(pair[1]!.startOffset)
      }
      // Which article comes first is decided by the passage ids alone: the
      // article that holds the highest id, whichever was tipped first.
      const highest = [...page].sort((x, y) =>
        x.passageId < y.passageId ? 1 : -1
      )[0]!
      expect(page[0]!.articleId).toBe(highest.articleId)
    }
  )

  test('the grouping is a pure rule', () => {
    const line = (count: number, articleId: string, startOffset: number) => ({
      count,
      articleId,
      startOffset,
    })
    expect(
      inReadingOrder([
        line(3, 'b', 9),
        line(2, 'a', 40),
        line(2, 'b', 5),
        line(2, 'a', 10),
        line(2, 'b', 1),
        line(1, 'a', 0),
      ])
    ).toEqual([
      line(3, 'b', 9),
      line(2, 'a', 10),
      line(2, 'a', 40),
      line(2, 'b', 1),
      line(2, 'b', 5),
      line(1, 'a', 0),
    ])
    expect(inReadingOrder([])).toEqual([])
  })
})

describe('bounds', () => {
  test('a page reads at most the fixed number of rows, and the next page continues', async () => {
    const w = await world()
    for (const sentence of [0, 1, 2, 3]) {
      await tipLine(w, w.readers[0]!, sentence)
      await tipLine(w, w.readers[0]!, sentence, w.articles[1]!)
    }
    await publish(w)
    // A large request is cut to the page limit.
    const all = await mine(w, w.writer, { numItems: 500, cursor: null })
    expect(all.page).toHaveLength(MAX_OWN_LINES_PAGE)
    // Pages of 3: every line once, none twice.
    const seen: string[] = []
    let cursor: string | null = null
    for (let i = 0; i < 6; i++) {
      const page = await mine(w, w.writer, { numItems: 3, cursor })
      expect(page.page.length).toBeLessThanOrEqual(3)
      seen.push(...page.page.map(keyOf))
      if (page.isDone) break
      cursor = page.continueCursor
    }
    expect(seen).toHaveLength(8)
    expect(new Set(seen).size).toBe(8)
  })

  test('with more lines than a page holds, no request size reads past the limit', async () => {
    const w = await world()
    await twelveLines(w)
    for (const numItems of [
      500,
      9,
      8.9,
      Number.MAX_SAFE_INTEGER,
      1e300,
      Number.POSITIVE_INFINITY,
    ]) {
      const page = await mine(w, w.writer, { numItems, cursor: null })
      expect(page.page, `numItems ${numItems}`).toHaveLength(MAX_OWN_LINES_PAGE)
      expect(page.isDone).toBe(false)
    }
    for (const numItems of [0, -1, -1e9, 0.5, Number.NaN]) {
      const page = await mine(w, w.writer, { numItems, cursor: null })
      expect(page.page, `numItems ${numItems}`).toHaveLength(1)
    }
    expect(
      (await mine(w, w.writer, { numItems: 3.7, cursor: null })).page
    ).toHaveLength(3)
    // Two pages hold all twelve, each once.
    const first = await mine(w, w.writer, { numItems: 500, cursor: null })
    const second = await mine(w, w.writer, {
      numItems: 500,
      cursor: first.continueCursor,
    })
    expect(second.page).toHaveLength(4)
    expect(new Set([...first.page, ...second.page].map(keyOf)).size).toBe(12)
  })

  test('the page size is a whole number from 1 to the limit', () => {
    expect(
      [500, 9, 8.9, 8, 3.7, 1, 0.5, 0, -1, Infinity, -Infinity, NaN].map(
        ownLinesPageSize
      )
    ).toEqual([8, 8, 8, 8, 3, 1, 1, 1, 1, 8, 1, 1])
  })

  test('a range the caller names cannot lift the limit, and its two halves hold every line once', async () => {
    const w = await world()
    await twelveLines(w)
    const first = await mine(w, w.writer, { numItems: 8, cursor: null })
    const second = await mine(w, w.writer, {
      numItems: 8,
      cursor: first.continueCursor,
    })
    expect(second.isDone).toBe(true)
    // One call over the whole range of both pages.
    const wide = await mine(w, w.writer, {
      numItems: 1,
      cursor: null,
      endCursor: second.continueCursor,
    })
    expect(wide.page).toHaveLength(MAX_OWN_LINES_PAGE)
    expect(wide.page.map(keyOf).sort()).toEqual(first.page.map(keyOf).sort())
    // The cut page says so, and names where to split it.
    expect(wide.pageStatus).toBe('SplitRequired')
    expect(wide.splitCursor).toEqual(expect.any(String))
    const halves = [
      await mine(w, w.writer, {
        numItems: 1,
        cursor: null,
        endCursor: wide.splitCursor,
      }),
      await mine(w, w.writer, {
        numItems: 1,
        cursor: wide.splitCursor!,
        endCursor: wide.continueCursor,
      }),
    ]
    for (const half of halves) {
      expect(half.page.length).toBeGreaterThan(0)
      expect(half.page.length).toBeLessThan(MAX_OWN_LINES_PAGE)
    }
    expect(halves.flatMap((half) => half.page.map(keyOf)).sort()).toEqual(
      wide.page.map(keyOf).sort()
    )
    // After the halves, the rest: all twelve lines, each once.
    const rest = await mine(w, w.writer, {
      numItems: 8,
      cursor: wide.continueCursor,
    })
    const seen = [...halves, rest].flatMap((part) => part.page.map(keyOf))
    expect(seen).toHaveLength(12)
    expect(new Set(seen).size).toBe(12)
  })

  test('an article shows at most the fixed number of lines, the most tipped', async () => {
    const w = await world()
    const sentences = Array.from(
      { length: MAX_ARTICLE_LINES + 30 },
      (_, i) => `Line number ${i + 1} stands alone here.`
    )
    const big = await articleOf(w, 'big', doc(sentences.join(' ')))
    await w.t.run(async (ctx) => {
      for (let i = 0; i < sentences.length; i++) {
        await ctx.db.insert('writerLineSnapshots', {
          articleId: big,
          passageId: `p${String(i).padStart(4, '0')}`,
          authorId: w.writer,
          label: 'readers',
          count: 1 + (i % 3),
          day: '2026-11-28',
          quote: sentences[i]!,
        })
      }
    })
    const lines = (await own(w, big)).lines
    expect(lines).toHaveLength(MAX_ARTICLE_LINES)
    // 130 lines: 43 at 3, 43 at 2 and 44 at 1. The 100 kept are the most
    // tipped, so 14 of the lines at 1.
    const at = (count: number) => lines.filter((l) => l.count === count).length
    expect([at(3), at(2), at(1)]).toEqual([43, 43, 14])
    expect(lines.map((l) => l.startOffset)).toEqual(
      [...lines.map((l) => l.startOffset)].sort((a, b) => a - b)
    )
  })
})
