/// <reference types="vite/client" />
/**
 * The public line and article reads (`convex/passages.ts`, `counts.article`)
 * and the daily copy they read (`counts.startSnapshot`): figures move only
 * when the copy runs, a line shows only from two tips, nothing returned says
 * when a tip was made or who made it, a line shows only where its text is in
 * the published article now, an article has a figure only from two
 * contributors, and "readers" is offered only when every counted tip there
 * is from a known reader.
 */
import { testReader } from '../chain/fixtures/liveCaller'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { MAX_PAID_LINES_PAGE, paidLinesPageSize } from '../../convex/passages'
import {
  SENTENCES,
  addTip,
  doc,
  replay,
  setState,
  world,
  type TipSpec,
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
): Promise<TipSpec> {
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

/** Runs today's daily copy to the end, as the cron does. */
async function publish(w: World) {
  const started = await w.t.mutation(internal.counts.startSnapshot, {})
  await w.t.finishAllScheduledFunctions(vi.runAllTimers)
  return started
}

/** The next day, so the cron starts a new copy. */
function nextDay() {
  vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000)
}

const lines = (w: World, articleId: Id<'articles'> = w.articles[0]!) =>
  w.t.query(api.passages.forArticle, { articleId })
const articleFigures = (w: World, articleId = w.articles[0]!) =>
  w.t.query(api.counts.article, { articleId })

describe('the daily copy', () => {
  test('nothing public moves at the moment of a tip, only when the copy runs', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1)
    await tipLine(w, w.readers[1]!, 1)
    expect(await lines(w)).toEqual({ lines: [] })
    expect(await articleFigures(w)).toBeNull()
    expect(await publish(w)).toBe('started')
    expect((await lines(w)).lines).toEqual([
      expect.objectContaining({ count: 2 }),
    ])
    expect(await articleFigures(w)).toMatchObject({ count: 2 })

    // A third tip today: the public figures stay as copied.
    await tipLine(w, w.readers[2]!, 1)
    expect((await lines(w)).lines).toEqual([
      expect.objectContaining({ count: 2 }),
    ])
    // The copy runs once a day: a second start today does nothing.
    expect(await publish(w)).toBe('done')
    expect(await articleFigures(w)).toMatchObject({ count: 2 })
    nextDay()
    expect(await publish(w)).toBe('started')
    expect((await lines(w)).lines).toEqual([
      expect.objectContaining({ count: 3 }),
    ])
    expect(await articleFigures(w)).toMatchObject({ count: 3 })
  })

  test('a run writes only figures that changed, and carries only its day', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 2)
    await tipLine(w, w.readers[1]!, 2)
    await publish(w)
    const first = await w.t.run((ctx) =>
      ctx.db.query('countsSnapshotRuns').unique()
    )
    expect(first).toMatchObject({ day: '2026-11-28', rows: 2, changed: 2 })
    const copies = await w.t.run(async (ctx) => ({
      articles: await ctx.db.query('articleTipSnapshots').collect(),
      passages: await ctx.db.query('passageTipSnapshots').collect(),
    }))
    // Day granularity only: no copy keeps a time.
    for (const copy of [...copies.articles, ...copies.passages])
      expect(copy.day).toBe('2026-11-28')
    nextDay()
    await publish(w)
    expect(
      await w.t.run((ctx) => ctx.db.query('countsSnapshotRuns').unique())
    ).toMatchObject({ day: '2026-11-29', rows: 2, changed: 0 })
  })

  test('no public read returns a time or names a tipper', async () => {
    const w = await world()
    for (const reader of w.readers) await tipLine(w, reader, 0)
    await tipLine(w, w.readers[0]!, null)
    await publish(w)
    const answers = JSON.stringify([
      await lines(w),
      await articleFigures(w),
      await w.t.query(api.passages.paidLines, {
        paginationOpts: { numItems: 5, cursor: null },
      }),
      await w.t.query(api.passages.byWriter, { userId: w.writer }),
    ])
    expect(answers).not.toMatch(/At"|"day"|_creationTime/)
    for (const reader of w.readers) expect(answers).not.toContain(reader)
  })
})

describe('passages.forArticle', () => {
  test('tipped lines in reading order, with the copy label', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 3)
    await tipLine(w, w.readers[0]!, 1)
    await tipLine(w, w.readers[1]!, 1)
    await tipLine(w, w.gone, 3)
    await publish(w)
    const { lines: got } = await lines(w)
    expect(got).toEqual([
      {
        passageId: expect.any(String),
        startOffset: SENTENCES[1]!.start,
        endOffset: SENTENCES[1]!.end,
        label: 'readers',
        count: 2,
      },
      {
        passageId: expect.any(String),
        startOffset: SENTENCES[3]!.start,
        endOffset: SENTENCES[3]!.end,
        label: 'tips',
        count: 2,
      },
    ])
    // The text kept to find the line is never part of the answer.
    expect(JSON.stringify(got)).not.toContain('The tide')
  })

  test('a line shows only from two contributors, never for one reader tipping twice', async () => {
    const w = await world()
    // One reader, twice, on one line: not public.
    await tipLine(w, w.readers[1]!, 2, w.articles[0]!, 40)
    await tipLine(w, w.readers[1]!, 2, w.articles[0]!, 60)
    // Two readers on another line: public.
    await tipLine(w, w.readers[0]!, 0)
    await tipLine(w, w.readers[2]!, 0)
    await publish(w)
    expect((await lines(w)).lines).toEqual([
      {
        passageId: expect.any(String),
        startOffset: SENTENCES[0]!.start,
        endOffset: SENTENCES[0]!.end,
        label: 'readers',
        count: 2,
      },
    ])
    // The article's own figure counts every reader once two have tipped,
    // with no amount.
    expect(await articleFigures(w)).toEqual({
      label: 'readers',
      count: 3,
    })
  })

  test('current text only: a moved line follows, a gone or repeated line is left out', async () => {
    const w = await world()
    for (const [sentence, a, b] of [
      [1, 0, 1],
      [2, 1, 2],
      [3, 2, 0],
    ] as const) {
      await tipLine(w, w.readers[a]!, sentence)
      await tipLine(w, w.readers[b]!, sentence)
    }
    await publish(w)
    const moved = doc(
      'A new opening paragraph.',
      'The ferry leaves at seven. The tide decides the rest.',
      'People read on the crossing. People read on the crossing.'
    )
    await w.t.run((ctx) => ctx.db.patch(w.articles[0]!, { content: moved }))
    const { lines: got } = await lines(w)
    const text = 'A new opening paragraph.The ferry leaves at seven. '
    expect(got).toEqual([
      expect.objectContaining({
        startOffset: text.length,
        endOffset: text.length + 'The tide decides the rest.'.length,
        count: 2,
      }),
    ])
  })

  test('a line whose tips all left the counts is not shown after the next copy', async () => {
    const w = await world()
    const a = await tipLine(w, w.readers[0]!, 0)
    const b = await tipLine(w, w.readers[1]!, 0)
    await publish(w)
    expect((await lines(w)).lines).toHaveLength(1)
    await setState(w, a, 'UNPAID')
    await setState(w, b, 'UNPAID')
    nextDay()
    await publish(w)
    expect(await lines(w)).toEqual({ lines: [] })
    expect(await articleFigures(w)).toBeNull()
  })

  test('an unpublished or deleted article has no lines and no figures', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 0)
    await tipLine(w, w.readers[1]!, 0)
    await publish(w)
    await w.t.run((ctx) => ctx.db.patch(w.articles[0]!, { published: false }))
    expect(await lines(w)).toEqual({ lines: [] })
    expect(await articleFigures(w)).toBeNull()
    await w.t.run((ctx) => ctx.db.delete(w.articles[0]!))
    expect(await lines(w)).toEqual({ lines: [] })
  })
})

const articleCopies = (w: World) =>
  w.t.run((ctx) => ctx.db.query('articleTipSnapshots').collect())

describe('counts.article', () => {
  test('no figure at 0 or 1 contributors; a count and no amount from 2', async () => {
    const w = await world()
    const id = w.articles[1]!
    // 0 contributors.
    await publish(w)
    expect(await articleFigures(w, id)).toBeNull()
    expect(await articleCopies(w)).toEqual([])
    // 1 contributor, tipping twice.
    await tipLine(w, w.readers[0]!, null, id, 130)
    await tipLine(w, w.readers[0]!, 2, id, 20)
    nextDay()
    await publish(w)
    expect(await articleFigures(w, id)).toBeNull()
    expect(await articleCopies(w)).toEqual([])
    // 2 contributors: a tipper no longer known is the second.
    await tipLine(w, w.gone, null, id, 10)
    nextDay()
    await publish(w)
    expect(await articleFigures(w, id)).toEqual({
      label: 'tips',
      count: 3,
    })
    const copies = await articleCopies(w)
    expect(copies).toEqual([
      expect.objectContaining({ articleId: id, count: 3 }),
    ])
    expect(copies[0]).not.toHaveProperty('dollars')
  })

  test('a figure that falls below two contributors leaves the copy', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, null)
    const second = await tipLine(w, w.readers[1]!, null)
    await publish(w)
    expect(await articleFigures(w)).toMatchObject({ count: 2 })
    await setState(w, second, 'UNPAID')
    nextDay()
    await publish(w)
    expect(await articleFigures(w)).toBeNull()
    expect(await articleCopies(w)).toEqual([])
  })
})

describe('passages.paidLines', () => {
  test('most tipped first, with the current text, writer and link', async () => {
    const w = await world()
    for (const reader of w.readers) await tipLine(w, reader, 2)
    await tipLine(w, w.readers[0]!, 3)
    await tipLine(w, w.readers[1]!, 3)
    await tipLine(w, w.readers[2]!, 0, w.articles[1]!)
    await publish(w)
    const page = await w.t.query(api.passages.paidLines, {
      paginationOpts: { numItems: 5, cursor: null },
    })
    expect(page.page.map((l) => [l.text, l.count])).toEqual([
      ['People read on the crossing.', 3],
      ['A man folds his paper.', 2],
    ])
    expect(page.page[0]).toEqual({
      passageId: expect.any(String),
      articleId: w.articles[0],
      text: 'People read on the crossing.',
      startOffset: SENTENCES[2]!.start,
      endOffset: SENTENCES[2]!.end,
      article: { title: 'first', slug: 'first', href: '/writer/first' },
      writer: { name: 'writer', username: 'writer' },
      label: 'readers',
      count: 3,
    })
  })

  test('unpublished articles and changed lines are left out', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 0)
    await tipLine(w, w.readers[1]!, 0)
    await tipLine(w, w.readers[0]!, 1, w.articles[1]!)
    await tipLine(w, w.readers[1]!, 1, w.articles[1]!)
    await publish(w)
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.articles[1]!, { published: false })
      await ctx.db.patch(w.articles[0]!, {
        content: doc('The ferry leaves at eight.'),
      })
    })
    const page = await w.t.query(api.passages.paidLines, {
      paginationOpts: { numItems: 5, cursor: null },
    })
    expect(page.page).toEqual([])
  })

  test('a page reads at most a fixed number of rows', async () => {
    const w = await world()
    let count = 0
    for (const articleId of w.articles)
      for (let s = 0; s < SENTENCES.length; s++) {
        await tipLine(w, w.readers[0]!, s, articleId)
        await tipLine(w, w.readers[1]!, s, articleId)
        count++
      }
    await publish(w)
    const first = await w.t.query(api.passages.paidLines, {
      paginationOpts: { numItems: 100, cursor: null },
    })
    expect(first.page.length).toBe(Math.min(MAX_PAID_LINES_PAGE, count))
    const all = [...first.page]
    let cursor = first.continueCursor
    let done = first.isDone
    while (!done) {
      const next = await w.t.query(api.passages.paidLines, {
        paginationOpts: { numItems: 100, cursor },
      })
      expect(next.page.length).toBeLessThanOrEqual(MAX_PAID_LINES_PAGE)
      all.push(...next.page)
      cursor = next.continueCursor
      done = next.isDone
    }
    expect(all).toHaveLength(count)
    expect(new Set(all.map((l) => l.passageId)).size).toBe(count)
  })
})

describe('passages.paidLines read bound', () => {
  /** Copies the first article under another slug: the same text and lines. */
  const copyArticle = (w: World, slug: string) =>
    w.t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = (await ctx.db.get(
        w.articles[0]!
      ))!
      return ctx.db.insert('articles', { ...rest, slug, title: slug })
    })
  const page = (
    w: World,
    opts: { numItems: number; cursor: string | null; endCursor?: string }
  ) => w.t.query(api.passages.paidLines, { paginationOpts: opts })
  const keyOf = (l: { articleId: string; passageId: string }) =>
    `${l.articleId}:${l.passageId}`

  test('the page size is a whole number from 1 to the limit', () => {
    expect(
      [500, 9, 8.9, 8, 3.7, 1, 0.5, 0, -1, Infinity, -Infinity, NaN].map(
        paidLinesPageSize
      )
    ).toEqual([8, 8, 8, 8, 3, 1, 1, 1, 1, 8, 1, 1])
  })

  test('a range the caller names cannot lift the limit, and its two halves hold every line once', async () => {
    const w = await world()
    const articleIds = [
      ...w.articles,
      await copyArticle(w, 'third'),
      await copyArticle(w, 'fourth'),
    ]
    for (const articleId of articleIds)
      for (let s = 0; s < SENTENCES.length; s++) {
        await tipLine(w, w.readers[0]!, s, articleId)
        await tipLine(w, w.readers[1]!, s, articleId)
      }
    const total = articleIds.length * SENTENCES.length
    expect(total).toBeGreaterThan(MAX_PAID_LINES_PAGE)
    await publish(w)
    const first = await page(w, { numItems: 8, cursor: null })
    const second = await page(w, { numItems: 8, cursor: first.continueCursor })
    // One call over the whole range of both pages.
    const wide = await page(w, {
      numItems: 1,
      cursor: null,
      endCursor: second.continueCursor,
    })
    expect(wide.page).toHaveLength(MAX_PAID_LINES_PAGE)
    expect(wide.pageStatus).toBe('SplitRequired')
    expect(wide.splitCursor).toEqual(expect.any(String))
    const halves = [
      await page(w, {
        numItems: 1,
        cursor: null,
        endCursor: wide.splitCursor!,
      }),
      await page(w, {
        numItems: 1,
        cursor: wide.splitCursor!,
        endCursor: wide.continueCursor,
      }),
    ]
    for (const half of halves)
      expect(half.page.length).toBeLessThan(MAX_PAID_LINES_PAGE)
    expect(halves.flatMap((h) => h.page.map(keyOf)).sort()).toEqual(
      wide.page.map(keyOf).sort()
    )
    // After the cut page, the rest: every line once.
    const seen = wide.page.map(keyOf)
    let cursor = wide.continueCursor
    for (let done = false; !done; ) {
      const next = await page(w, { numItems: 8, cursor })
      expect(next.page.length).toBeLessThanOrEqual(MAX_PAID_LINES_PAGE)
      seen.push(...next.page.map(keyOf))
      cursor = next.continueCursor
      done = next.isDone
    }
    expect(seen).toHaveLength(total)
    expect(new Set(seen).size).toBe(total)
  })
})

describe('passages.byWriter', () => {
  test("a writer's most tipped lines, only that writer's, at most the limit", async () => {
    const w = await world()
    for (const reader of w.readers) await tipLine(w, reader, 1)
    await tipLine(w, w.readers[0]!, 0, w.articles[1]!)
    await tipLine(w, w.readers[1]!, 0, w.articles[1]!)
    // One tip: not shown.
    await tipLine(w, w.readers[2]!, 3)
    await publish(w)
    const got = await w.t.query(api.passages.byWriter, {
      userId: w.writer,
      limit: 1,
    })
    expect(got).toEqual([
      expect.objectContaining({
        text: 'The tide decides the rest.',
        count: 3,
        article: expect.objectContaining({ href: '/writer/first' }),
      }),
    ])
    expect(
      await w.t.query(api.passages.byWriter, { userId: w.writer })
    ).toHaveLength(2)
    expect(
      await w.t.query(api.passages.byWriter, { userId: w.readers[0]! })
    ).toEqual([])
  })
})

describe('tippers no longer known', () => {
  test('count as one contributor together: two such tips alone are not public', async () => {
    const w = await world()
    await tipLine(w, w.gone, 2)
    await tipLine(w, w.gone, 2)
    await publish(w)
    expect(await lines(w)).toEqual({ lines: [] })
    expect(await articleFigures(w)).toBeNull()
    expect(await articleCopies(w)).toEqual([])
  })
})

describe('two daily copies', () => {
  test('below two contributors no figure, then one that already holds two; no cents', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1, w.articles[0]!, 120)
    await publish(w)
    const day1 = { lines: await lines(w), article: await articleFigures(w) }
    const copies1 = await articleCopies(w)
    nextDay()
    await tipLine(w, w.readers[1]!, 1, w.articles[0]!, 70)
    await publish(w)
    const day2 = { lines: await lines(w), article: await articleFigures(w) }
    // From 1 to 2 contributors: no figure, then a figure that already holds
    // two. Nothing on day 1 says one person tipped.
    expect(day1).toEqual({ lines: { lines: [] }, article: null })
    expect(copies1).toEqual([])
    expect(day2.article).toEqual({ label: 'readers', count: 2 })
    expect(await articleCopies(w)).toEqual([
      expect.objectContaining({ count: 2 }),
    ])
    expect(day2.lines.lines).toEqual([
      expect.objectContaining({ label: 'readers', count: 2 }),
    ])
    expect(JSON.stringify([day1, day2])).not.toMatch(/[Cc]ents|tipCount/)
  })
})

describe('equal counts are ordered by passage, not by time', () => {
  test.each([
    ['the earlier line tipped first', [1, 3]],
    ['the later line tipped first', [3, 1]],
  ] as const)('%s: the same order', async (_, order) => {
    const w = await world()
    for (const sentence of order) {
      await tipLine(w, w.readers[0]!, sentence)
      await tipLine(w, w.readers[1]!, sentence)
    }
    await publish(w)
    const page = await w.t.query(api.passages.paidLines, {
      paginationOpts: { numItems: 5, cursor: null },
    })
    const ids = page.page.map((l) => l.passageId)
    expect(ids).toHaveLength(2)
    expect(ids).toEqual([...ids].sort().reverse())
    const byWriter = await w.t.query(api.passages.byWriter, {
      userId: w.writer,
    })
    expect(byWriter.map((l) => l.passageId)).toEqual(ids)
  })
})

describe('a copy run that stops', () => {
  test('is replaced by a fresh run the next day, so the figures never freeze', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1)
    await tipLine(w, w.readers[1]!, 1)
    // A run that started and never finished (a step that failed).
    await w.t.run((ctx) =>
      ctx.db.insert('countsSnapshotRuns', {
        key: 'daily',
        day: '2026-11-27',
        phase: 'passages',
        cursor: null,
        rows: 0,
        changed: 0,
        startedAt: 1,
        updatedAt: 1,
      })
    )
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await publish(w)).toBe('started')
    expect((await lines(w)).lines).toEqual([
      expect.objectContaining({ count: 2 }),
    ])
    // The replacement is said once, with the stopped run's day.
    const said = warn.mock.calls.filter((c) =>
      String(c[0]).startsWith('counts: the daily copy')
    )
    expect(said).toEqual([
      [
        'counts: the daily copy of 2026-11-27 stopped in phase passages; replaced by 2026-11-28',
      ],
    ])
    // A finished run is replaced the next day without a word.
    warn.mockClear()
    nextDay()
    expect(await publish(w)).toBe('started')
    expect(
      warn.mock.calls.filter((c) =>
        String(c[0]).startsWith('counts: the daily copy')
      )
    ).toEqual([])
    warn.mockRestore()
    // A run started today and still going is left to finish.
    await w.t.run(async (ctx) => {
      const run = (await ctx.db.query('countsSnapshotRuns').unique())!
      await ctx.db.patch(run._id, { finishedAt: undefined })
    })
    expect(await w.t.mutation(internal.counts.startSnapshot, {})).toBe(
      'running'
    )
  })
})

describe('the copy follows every public change', () => {
  test('a change in the amount alone changes nothing public; a copy from before loses its dollars', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, null, w.articles[0]!, 100)
    await tipLine(w, w.readers[1]!, null, w.articles[0]!, 100)
    await publish(w)
    expect(await articleFigures(w)).toEqual({ label: 'readers', count: 2 })
    // A row copied under the earlier design, with whole dollars.
    await w.t.run(async (ctx) => {
      const copy = (await ctx.db.query('articleTipSnapshots').first())!
      await ctx.db.patch(copy._id, { dollars: 2 })
    })
    expect(await articleFigures(w)).toEqual({ label: 'readers', count: 2 })
    // A returning reader: the count stays and no amount is read.
    nextDay()
    await tipLine(w, w.readers[0]!, null, w.articles[0]!, 500)
    await publish(w)
    expect(await articleFigures(w)).toEqual({ label: 'readers', count: 2 })
    const copies = await articleCopies(w)
    expect(copies).toHaveLength(1)
    expect(copies[0]).not.toHaveProperty('dollars')
  })

  test('a line counts readers, not tips, in readers mode', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1)
    await tipLine(w, w.readers[0]!, 1)
    await tipLine(w, w.readers[1]!, 1)
    await publish(w)
    expect((await lines(w)).lines.map((l) => [l.label, l.count])).toEqual([
      ['readers', 2],
    ])
  })

  test('a label change at an equal count reaches the line copy', async () => {
    const w = await world()
    await tipLine(w, w.readers[0]!, 1)
    const b = await tipLine(w, w.readers[1]!, 1)
    await publish(w)
    expect((await lines(w)).lines.map((l) => [l.label, l.count])).toEqual([
      ['readers', 2],
    ])
    await setState(w, b, 'UNPAID')
    await tipLine(w, w.gone, 1)
    nextDay()
    await publish(w)
    expect((await lines(w)).lines.map((l) => [l.label, l.count])).toEqual([
      ['tips', 2],
    ])
  })
})

describe("a sharer's lines", () => {
  async function sharing(w: World, passageIds: string[]) {
    const sharer = await w.t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'sharer',
        email: 'sharer@example.test',
        createdAt: 1,
        updatedAt: 1,
      })
    )
    const links = new Map<string, Id<'shares'>>()
    for (const [i, passageId] of passageIds.entries())
      links.set(
        passageId,
        await w.t.run((ctx) =>
          ctx.db.insert('shares', {
            code: `abcdefg${'hjkmn'[i]}`,
            kind: 'personal',
            articleId: w.articles[0]!,
            passageId,
            sentenceStart: 0,
            sentenceEnd: 0,
            quote: 'A shared line.',
            contentVersion: 1,
            createdBy: sharer,
            createdAt: 1,
            checkedAt: 1,
          } as never)
        )
      )
    /** A whole-article tip opened from the sharer's link to `passageId`. */
    const through = async (tipper: Id<'users'>, passageId: string) => {
      const tip = await addTip(w, {
        kind: 'tab',
        tipper,
        articleId: w.articles[0]!,
        sentence: null,
        cents: 50,
        at: nextAt++,
      })
      await w.t.run((ctx) =>
        ctx.db.patch(tip.rowId, {
          sourceShareId: links.get(passageId)!,
        } as never)
      )
      await replay(w, tip)
      return tip
    }
    const shown = () =>
      testReader(w.t, sharer).query(api.counts.mySharedLines, {})
    const stored = () =>
      w.t.run(async (ctx) =>
        (await ctx.db.query('shareLineSnapshots').collect()).map((r) => [
          r.passageId,
          r.readers,
        ])
      )
    const running = () =>
      w.t.run(async (ctx) =>
        (await ctx.db.query('shareLineStats').collect()).map((r) => r.readers)
      )
    return { through, shown, stored, running }
  }

  test('the copy holds a line only from two readers, and drops one that falls below', async () => {
    const w = await world()
    const s = await sharing(w, ['p-shared-line'])
    // One reader, twice: no row.
    const first = await s.through(w.readers[0]!, 'p-shared-line')
    await s.through(w.readers[0]!, 'p-shared-line')
    await publish(w)
    expect(await s.stored()).toEqual([])
    // A second reader: a row with two.
    const second = await s.through(w.readers[1]!, 'p-shared-line')
    nextDay()
    await publish(w)
    expect(await s.stored()).toEqual([['p-shared-line', 2]])
    expect((await s.shown()).map((l) => l.readers)).toEqual([2])
    // A reversed tip takes its reader back only with the reader's last tip.
    await setState(w, first, 'UNPAID')
    expect(await s.running()).toEqual([2])
    await setState(w, second, 'REJECTED')
    expect(await s.running()).toEqual([1])
    nextDay()
    await publish(w)
    expect(await s.stored()).toEqual([])
    expect(await s.shown()).toEqual([])
  })

  test.each([
    ['the earlier line shared first', ['p-aaaa', 'p-bbbb']],
    ['the later line shared first', ['p-bbbb', 'p-aaaa']],
  ] as const)('equal counts are ordered by passage: %s', async (_, order) => {
    const w = await world()
    const s = await sharing(w, [...order])
    for (const passageId of order) {
      await s.through(w.readers[0]!, passageId)
      await s.through(w.readers[1]!, passageId)
    }
    await publish(w)
    expect((await s.shown()).map((l) => [l.passageId, l.readers])).toEqual([
      ['p-bbbb', 2],
      ['p-aaaa', 2],
    ])
  })
})
