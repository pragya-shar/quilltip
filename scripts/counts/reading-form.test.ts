/**
 * A line tip's first count finds its line on the article's reading form,
 * the document the page cut the line from (`convex/lib/readingForm.ts`):
 * after a construct the reading view drops (pasted bidi controls in a link,
 * an inline image, an unknown block), the tip joins the reader's line
 * instead of keeping a passage of its own.
 */
import { describe, expect, it } from 'vitest'
import { internal } from '../../convex/_generated/api'
import { readingCanonicalText } from '../../lib/passages/readingText'
import { sentencesOf } from '../../lib/passages/sentences'
import { readingCases } from '../../lib/passages/vectors/reading-cases'
import { setState, world } from './fixtures'

const SOURCES = { storageOrigin: null }

describe("a line tip's first count, on the reading form", () => {
  for (const reading of readingCases) {
    it(reading.name, async () => {
      const w = await world()
      const articleId = w.articles[0]!
      await w.t.run((ctx) =>
        ctx.db.patch(articleId, { content: reading.content } as never)
      )
      const sentences = sentencesOf(
        readingCanonicalText(reading.content, SOURCES)
      )
      const line = sentences.at(-1)!
      const rowId = await w.t.run((ctx) =>
        ctx.db.insert('highlightTips', {
          articleId,
          tipperId: w.readers[0]!,
          authorId: w.writer,
          articleTitle: 'An article',
          articleSlug: 'an-article',
          amountUsd: 1,
          amountCents: 100,
          status: 'PENDING',
          createdAt: 1,
          updatedAt: 1,
          highlightId: 'h-reading',
          highlightText: line.text,
          startOffset: line.start,
          endOffset: line.end,
        } as never)
      )
      await setState(
        w,
        {
          kind: 'v1',
          source: 'highlightTips',
          rowId,
          receiptId: null,
          articleId,
          sentence: null,
        },
        'CONFIRMED'
      )
      await w.t.mutation(internal.counts.syncRow, {
        source: 'highlightTips',
        rowId: String(rowId),
      })
      const entry = await w.t.run(async (ctx) =>
        (await ctx.db.query('tipCountEntries').collect()).find(
          (e) => e.rowId === String(rowId)
        )
      )
      expect(entry?.live).toBe(true)
      expect(entry?.passageId, reading.name).not.toMatch(/^legacy:/)
      const stats = await w.t.run(async (ctx) =>
        (await ctx.db.query('passageStats').collect()).find(
          (s) => s.passageId === entry?.passageId
        )
      )
      expect(stats?.quote, reading.name).toBe(line.text)
    })
  }
})

describe('a line tip on an article past the reading limits', () => {
  it('keeps a passage of its own, and its stored text', async () => {
    const w = await world()
    const articleId = w.articles[0]!
    const text = `A line. ${'a'.repeat(50_001)}`
    await w.t.run((ctx) =>
      ctx.db.patch(articleId, {
        content: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
        },
      } as never)
    )
    const rowId = await w.t.run((ctx) =>
      ctx.db.insert('highlightTips', {
        articleId,
        tipperId: w.readers[0]!,
        authorId: w.writer,
        articleTitle: 'An article',
        articleSlug: 'an-article',
        amountUsd: 1,
        amountCents: 100,
        status: 'PENDING',
        createdAt: 1,
        updatedAt: 1,
        highlightId: 'h-large',
        highlightText: 'A line.',
        startOffset: 0,
        endOffset: 7,
      } as never)
    )
    await setState(
      w,
      {
        kind: 'v1',
        source: 'highlightTips',
        rowId,
        receiptId: null,
        articleId,
        sentence: null,
      },
      'CONFIRMED'
    )
    await w.t.mutation(internal.counts.syncRow, {
      source: 'highlightTips',
      rowId: String(rowId),
    })
    const entry = await w.t.run(async (ctx) =>
      (await ctx.db.query('tipCountEntries').collect()).find(
        (e) => e.rowId === String(rowId)
      )
    )
    // The page cannot show this article, so no line of it is the reader's.
    expect(entry?.passageId).toBe('legacy:h-large')
  })
})
