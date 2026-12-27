/// <reference types="vite/client" />
/**
 * The cost of share paths on the worst article shapes: every path that reads
 * an article's text (`create`, `resolve`, `sweep`, `reconcileArticle`) does
 * work linear in the article, or refuses or skips the article before any
 * sentence work. The work is counted (`passageWork`), not timed, so a loaded
 * machine cannot fail it.
 */
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import { READING_LIMITS } from '../../lib/tiptap/sanitizeReadingDoc'
import type { Id } from '../../convex/_generated/dataModel'
import { SHARE_CODE_SECRET_ENV } from '../../convex/shares'
import {
  canonicalText,
  passageWork,
  resetPassageWork,
  sentencesOf,
} from '../../lib/passages/sentences'

const modules = import.meta.glob('../../convex/**/*.ts')

beforeEach(() => {
  vi.stubEnv(SHARE_CODE_SECRET_ENV, 'test-share-secret-0123456789abcdef')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const paragraph = (text: string) => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
})
const doc = (...blocks: unknown[]) => ({ type: 'doc', content: blocks })

/** One paragraph of `count` "中." text nodes joined by hard breaks. */
const brokenParagraph = (count: number) => ({
  type: 'paragraph',
  content: Array.from({ length: count }, (_, i) =>
    i
      ? [{ type: 'hardBreak' }, { type: 'text', text: '中.' }]
      : [{ type: 'text', text: '中.' }]
  ).flat(),
})

async function setup(content: unknown) {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const author = await ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'tomas',
      name: 'Tomas',
      createdAt: 1,
      updatedAt: 1,
    })
    const reader = await ctx.db.insert('users', {
      email: 'reader@example.test',
      username: 'june',
      createdAt: 1,
      updatedAt: 1,
    })
    const article = await ctx.db.insert('articles', {
      title: 'T',
      slug: 'a',
      content,
      authorId: author,
      authorUsername: 'tomas',
      published: true,
      publishedAt: 1,
      contentVersion: 1,
      createdAt: 1,
      updatedAt: 1,
    })
    return { reader, article }
  })
  return {
    t,
    ids,
    reader: testReader(t, ids.reader),
  }
}

type World = Awaited<ReturnType<typeof setup>>

type Work = typeof passageWork

/** Runs one path and returns the passage work it did, and its answer. */
async function measured<T>(run: () => Promise<T>): Promise<[Work, T | string]> {
  resetPassageWork()
  let out: T | string
  try {
    out = await run()
  } catch (error) {
    out =
      error instanceof ConvexError
        ? String((error.data as { code: string }).code)
        : String(error)
  }
  return [{ ...passageWork }, out]
}

/** The size of an article's text and its number of sentences. */
function sizeOf(content: unknown) {
  const canonical = canonicalText(content)
  return {
    text: canonical.text.length,
    sentences: sentencesOf(canonical).length,
  }
}

/**
 * Linear work for a path that checks `quotes` stored quotes of at most
 * `quoteLength` characters: the article split and indexed once, and for each
 * quote at most two searches, each trying every sentence start once and
 * confirming at most three placements character by character.
 */
function expectLinear(
  work: Work,
  size: { text: number; sentences: number },
  quotes: number,
  quoteLength: number
) {
  expect(work.split).toBeLessThanOrEqual(size.text)
  expect(work.indexed).toBeLessThanOrEqual(2 * size.text)
  expect(work.tried).toBeLessThanOrEqual(2 * quotes * (size.sentences + 1))
  expect(work.compared).toBeLessThanOrEqual(2 * quotes * 3 * quoteLength)
}

/** No sentence was split, indexed or searched. */
function expectNoSentenceWork(work: Work) {
  expect(work).toEqual({ split: 0, indexed: 0, tried: 0, compared: 0 })
}

async function replace(w: World, articleId: Id<'articles'>, content: unknown) {
  await w.t.run((ctx) =>
    ctx.db.patch(articleId, {
      content,
      contentVersion: 2,
      updatedAt: Date.now() + 10,
    })
  )
}

const sweepStep = (w: World) =>
  w.t.mutation(internal.shares.sweep, { steps: 1 })
const reconcile = (w: World) =>
  w.t.mutation(internal.shares.reconcileArticle, { articleId: w.ids.article })

describe('10,000 copies of "5!" and 167-sentence quotes', () => {
  const fives = (n: number) => Array.from({ length: n }, () => '5!').join(' ')

  test('create, resolve, sweep and reconcile do linear work', async () => {
    const w = await setup(doc(paragraph(fives(10_000))))
    const sentences = sentencesOf(canonicalText(doc(paragraph(fives(10_000)))))
    const size = sizeOf(doc(paragraph(fives(10_000))))
    const quote = fives(167).length
    const codes: string[] = []
    for (let k = 0; k < 3; k++) {
      const [work, out] = await measured(() =>
        w.reader.mutation(api.shares.create, {
          articleId: w.ids.article,
          passage: {
            startOffset: sentences[k]!.start,
            endOffset: sentences[k + 166]!.end,
          },
        })
      )
      expect(out).toMatchObject({ code: expect.any(String) })
      expectLinear(work, size, 1, quote)
      codes.push((out as { code: string }).code)
    }
    const [resolveWork, resolved] = await measured(() =>
      w.t.query(api.shares.resolve, { code: codes[0]! })
    )
    expect(resolved).toMatchObject({ status: 'exact' })
    expectLinear(resolveWork, size, 1, quote)

    await replace(w, w.ids.article, doc(paragraph(fives(10_000))))
    const [sweepWork, swept] = await measured(() => sweepStep(w))
    expect(swept).toMatchObject({ rechecked: 3, cleared: 0 })
    expectLinear(sweepWork, size, 3, quote)
    const [reconcileWork, reconciled] = await measured(() => reconcile(w))
    expect(reconciled).toEqual({ cleared: 0, done: true })
    expectLinear(reconcileWork, size, 3, quote)

    // 9,853 sentences; every candidate now fails only at its last sentence.
    const lateMiss = Array.from({ length: 59 }, () => `${fives(166)} 6!`).join(
      ' '
    )
    await replace(w, w.ids.article, doc(paragraph(lateMiss)))
    const late = sizeOf(doc(paragraph(lateMiss)))
    const [missWork, missed] = await measured(() =>
      w.t.query(api.shares.resolve, { code: codes[1]! })
    )
    expect(missed).toMatchObject({ status: 'changed', passage: null })
    expectLinear(missWork, late, 1, quote)
    const [sweep2Work, swept2] = await measured(() => sweepStep(w))
    const { rechecked, cleared } = swept2 as {
      rechecked: number
      cleared: number
    }
    expect(cleared).toBe(rechecked)
    expect(cleared).toBeGreaterThanOrEqual(2)
    expectLinear(sweep2Work, late, 3, quote)
    const rows = await w.t.run((ctx) => ctx.db.query('shares').collect())
    expect(rows.every((r) => r.quote === null)).toBe(true)
  })

  test('reconcile of a full batch of long quotes does linear work per quote', async () => {
    const w = await setup(doc(paragraph(fives(10_000))))
    await w.t.run(async (ctx) => {
      for (let i = 0; i < 100; i++) {
        await ctx.db.insert('shares', {
          code: `c${String(i).padStart(7, '2')}`,
          kind: 'canonical',
          articleId: w.ids.article,
          passageId: `p${i}`,
          sentenceStart: i,
          sentenceEnd: i + 166,
          quote: `${fives(166)} 6!`,
          contentVersion: 1,
          createdAt: 1,
          checkedAt: 1,
        })
      }
    })
    const [work, out] = await measured(() => reconcile(w))
    expect(out).toEqual({ cleared: 100, done: true })
    expectLinear(
      work,
      sizeOf(doc(paragraph(fives(10_000)))),
      100,
      `${fives(166)} 6!`.length
    )
  })
})

describe('one paragraph of "中." joined by hard breaks', () => {
  const plain = 'A plain line to share.'

  // The reading view takes at most READING_LIMITS.nodes entries, so a
  // document it can show holds fewer breaks than the share limit (10,000): the
  // largest such paragraph, beside the plain one.
  const READABLE_BREAKS = Math.floor((READING_LIMITS.nodes - 4) / 2)

  test('under the reading limits: every path does linear work', async () => {
    const w = await setup(doc(paragraph(plain)))
    const { code } = await w.t.mutation(api.shares.create, {
      articleId: w.ids.article,
      passage: { startOffset: 0, endOffset: 0 },
    })
    const heavy = doc(paragraph(plain), brokenParagraph(READABLE_BREAKS))
    await replace(w, w.ids.article, heavy)
    const size = sizeOf(heavy)
    const [resolveWork, resolved] = await measured(() =>
      w.t.query(api.shares.resolve, { code })
    )
    expect(resolved).toMatchObject({ status: 'exact' })
    expectLinear(resolveWork, size, 1, plain.length)
    const [createWork, created] = await measured(() =>
      w.t.mutation(api.shares.create, {
        articleId: w.ids.article,
        passage: { startOffset: 0, endOffset: 0 },
      })
    )
    expect(created).toEqual({ code })
    expectLinear(createWork, size, 1, plain.length)
    const [sweepWork, swept] = await measured(() => sweepStep(w))
    expect(swept).toMatchObject({ rechecked: 1, cleared: 0 })
    expectLinear(sweepWork, size, 1, plain.length)
    const [reconcileWork] = await measured(() => reconcile(w))
    expectLinear(reconcileWork, size, 1, plain.length)
  })

  test('past the break limit: refused or skipped before any sentence work', async () => {
    const w = await setup(doc(paragraph(plain)))
    const { code } = await w.t.mutation(api.shares.create, {
      articleId: w.ids.article,
      passage: { startOffset: 0, endOffset: 0 },
    })
    await replace(
      w,
      w.ids.article,
      doc(paragraph(plain), brokenParagraph(20_000))
    )
    const [resolveWork, resolved] = await measured(() =>
      w.t.query(api.shares.resolve, { code })
    )
    expect(resolved).toBeNull()
    expectNoSentenceWork(resolveWork)
    const [createWork, created] = await measured(() =>
      w.t.mutation(api.shares.create, {
        articleId: w.ids.article,
        passage: { startOffset: 0, endOffset: 0 },
      })
    )
    expect(created).toBe('ARTICLE_TOO_LONG')
    expectNoSentenceWork(createWork)
    const [sweepWork, swept] = await measured(() => sweepStep(w))
    expect(swept).toMatchObject({ skipped: 1, cleared: 0 })
    expectNoSentenceWork(sweepWork)
    const [reconcileWork, reconciled] = await measured(() => reconcile(w))
    expect(reconciled).toEqual({ cleared: 0, done: true })
    expectNoSentenceWork(reconcileWork)
  })
})

describe('one paragraph with a long run of combining marks', () => {
  const plain = 'A plain line to share.'
  // "a" and 99,988 pairs of marks: 199,977 characters, under the size limit.
  const marks = 'a' + '\u0315\u0300'.repeat(99_988)

  test('refused or skipped before any NFC, on every path', async () => {
    const w = await setup(doc(paragraph(plain)))
    const { code } = await w.t.mutation(api.shares.create, {
      articleId: w.ids.article,
      passage: { startOffset: 0, endOffset: 0 },
    })
    await replace(w, w.ids.article, doc(paragraph(plain), paragraph(marks)))
    const [resolveWork, resolved] = await measured(() =>
      w.t.query(api.shares.resolve, { code })
    )
    expect(resolved).toBeNull()
    expectNoSentenceWork(resolveWork)
    const [createWork, created] = await measured(() =>
      w.t.mutation(api.shares.create, {
        articleId: w.ids.article,
        passage: { startOffset: 0, endOffset: 0 },
      })
    )
    expect(created).toBe('ARTICLE_TOO_LONG')
    expectNoSentenceWork(createWork)
    const [sweepWork, swept] = await measured(() => sweepStep(w))
    expect(swept).toMatchObject({ skipped: 1, cleared: 0 })
    expectNoSentenceWork(sweepWork)
    const [reconcileWork, reconciled] = await measured(() => reconcile(w))
    expect(reconciled).toEqual({ cleared: 0, done: true })
    expectNoSentenceWork(reconcileWork)
  })

  test('runs of 32 marks are searched, with linear work', async () => {
    // 2,000 runs, in two paragraphs: one text node holds at most
    // READING_LIMITS.textLength characters.
    const run = Array.from(
      { length: 1_000 },
      () => 'a' + '\u0300'.repeat(32)
    ).join(' ')
    const heavy = doc(paragraph(plain), paragraph(run), paragraph(run))
    const w = await setup(heavy)
    const size = sizeOf(heavy)
    const [createWork, created] = await measured(() =>
      w.t.mutation(api.shares.create, {
        articleId: w.ids.article,
        passage: { startOffset: 0, endOffset: 0 },
      })
    )
    expect(created).toMatchObject({ code: expect.any(String) })
    expectLinear(createWork, size, 1, plain.length)
    const { code } = created as { code: string }
    const [resolveWork, resolved] = await measured(() =>
      w.t.query(api.shares.resolve, { code })
    )
    expect(resolved).toMatchObject({ status: 'exact' })
    expectLinear(resolveWork, size, 1, plain.length)
    await replace(w, w.ids.article, heavy)
    const [sweepWork, swept] = await measured(() => sweepStep(w))
    expect(swept).toMatchObject({ rechecked: 1, cleared: 0 })
    expectLinear(sweepWork, size, 1, plain.length)
    const [reconcileWork] = await measured(() => reconcile(w))
    expectLinear(reconcileWork, size, 1, plain.length)
  })
})
