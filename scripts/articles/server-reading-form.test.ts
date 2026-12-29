/// <reference types="vite/client" />
/**
 * Every server count of a reader's line is taken on the stored document's
 * reading form (`convex/lib/readingForm.ts`), the document the page cuts
 * lines from: a share snaps to the line the reader chose, a line tip
 * resolves to it, and Today's Read more names the page's own sentence. The
 * cases are the reading-form vectors, where the stored document's own text
 * differs from what a reader sees; the page side is proven equal to
 * `readingCanonicalText` in scripts/read/page-server-lines.test.ts.
 */
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { canonicalPassage } from '../../convex/lib/chain/tipPrepare'
import { readingForm } from '../../convex/lib/readingForm'
import { readAnchor, openingOf } from '../../convex/lib/todayOpening'
import { resolveCanonicalHighlightPassage } from '../../convex/lib/tiptapContent'
import { SHARE_CODE_SECRET_ENV } from '../../convex/shares'
import { readingCanonicalText } from '../../lib/passages/readingText'
import { sentencesOf } from '../../lib/passages/sentences'
import { readingCases } from '../../lib/passages/vectors/reading-cases'
import { renderReadingHtml } from '../../lib/tiptap/renderReadingHtml'
import {
  READING_LIMITS,
  sanitizeReadingDoc,
} from '../../lib/tiptap/sanitizeReadingDoc'

const modules = import.meta.glob('../../convex/**/*.ts')

beforeEach(() => {
  vi.stubEnv(SHARE_CODE_SECRET_ENV, 'test-share-secret-0123456789abcdef')
})
afterEach(() => vi.unstubAllEnvs())
// No CONVEX_CLOUD_URL here: the server's sources are the page's in the
// page-side test (`storageOrigin: null`).
const SOURCES = { storageOrigin: null }

/** The reader's sentences on the reading form, with their offsets. */
const readerSentences = (content: unknown) =>
  sentencesOf(readingCanonicalText(content, SOURCES))

async function world(content: unknown) {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const writer = await ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'writer',
      createdAt: 1,
      updatedAt: 1,
    })
    const sharer = await ctx.db.insert('users', {
      email: 'sharer@example.test',
      username: 'sharer',
      createdAt: 1,
      updatedAt: 1,
    })
    const articleId = await ctx.db.insert('articles', {
      title: 'Lines',
      slug: 'lines',
      content,
      authorId: writer,
      authorUsername: 'writer',
      published: true,
      publishedAt: 1,
      contentVersion: 1,
      createdAt: 1,
      updatedAt: 1,
    } as never)
    return { writer, sharer, articleId }
  })
  return { t, ...ids }
}

describe('a share snaps to the line the reader chose', () => {
  for (const reading of readingCases) {
    it(reading.name, async () => {
      const sentences = readerSentences(reading.content)
      expect(sentences.map((s) => s.text)).toEqual(reading.sentences)
      const w = await world(reading.content)
      const as = testReader(w.t, w.sharer)
      for (const s of sentences) {
        const { code } = await as.mutation(api.shares.create, {
          articleId: w.articleId,
          passage: { startOffset: s.start, endOffset: s.end },
        })
        const resolved = await w.t.query(api.shares.resolve, { code })
        expect(resolved?.status, s.text).toBe('exact')
        // The page compares this with the body it renders.
        expect(typeof resolved?.article.contentVersion).toBe('number')
        expect(resolved?.passage?.text, reading.name).toBe(s.text)
      }
    })
  }
})

describe('a line tip resolves to the line the reader chose', () => {
  for (const reading of readingCases) {
    it(reading.name, () => {
      const article = { content: reading.content } as never
      for (const s of readerSentences(reading.content)) {
        const passage = canonicalPassage(article, {
          text: s.text,
          startOffset: s.start,
          endOffset: s.end,
        } as never)
        expect(passage.highlightText, reading.name).toBe(s.text)
        expect([passage.startOffset, passage.endOffset]).toEqual([
          s.start,
          s.end,
        ])
      }
    })
  }

  it('on the stored document itself, the reader cases do not resolve', () => {
    let refused = 0
    for (const reading of readingCases) {
      const s = readerSentences(reading.content).at(-1)!
      try {
        const raw = resolveCanonicalHighlightPassage(reading.content, {
          highlightText: s.text,
          startOffset: s.start,
          endOffset: s.end,
        })
        if (raw.highlightText !== s.text) refused++
      } catch {
        refused++
      }
    }
    expect(refused).toBeGreaterThanOrEqual(3)
  })
})

describe("Today's opening is the page's text, and its Read more the page's sentence", () => {
  it('shows no control the page drops, and anchors a paragraph the page has', () => {
    const words = (n: number, w: string) =>
      Array.from({ length: n }, () => w).join(' ')
    const RLE = String.fromCharCode(0x202b)
    const PDF = String.fromCharCode(0x202c)
    const para = (i: number) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: `${words(70, `p${i}`)}.` }],
    })
    // Pasted right-to-left text in a link: the reading view drops the
    // embedding controls, so the page never shows them.
    const content = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: `Go ${RLE}here${PDF}`,
              marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
            },
            { type: 'text', text: ` ${words(70, 'first')}.` },
          ],
        },
        para(1),
        para(2),
        para(3),
      ],
    }
    const opening = openingOf(readingForm(content))
    expect(opening).not.toBeNull()
    expect(opening!.paragraphs.join(' ')).not.toMatch(/[\u202a-\u202e]/)
    expect(opening!.paragraphs[0]).toContain('Go here first')
    const anchor = readAnchor(opening!.nextParagraph)
    const { html } = renderReadingHtml(
      sanitizeReadingDoc(content as never, SOURCES),
      SOURCES
    )
    expect(html, `${anchor} is on the page`).toContain(`id="${anchor}"`)
  })
})

describe('the storage origin never moves a line', () => {
  it('an image kept on one side and dropped on the other leaves the same text', () => {
    // The server reads its origin from CONVEX_CLOUD_URL, the page from
    // NEXT_PUBLIC_CONVEX_URL. If they ever differ, an image is drawn on one
    // side only; images carry no text, so every line keeps its offsets.
    const origin = 'https://example-123.convex.cloud'
    const image = (src: string) => ({ type: 'image', attrs: { src } })
    const content = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Before the pictures. One more.' }],
        },
        image(`${origin}/api/storage/a`),
        image('https://elsewhere.example/b.png'),
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Inline ' },
            image(`${origin}/api/storage/c`),
            { type: 'text', text: 'and after. The end.' },
          ],
        },
      ],
    }
    const withOrigin = readingCanonicalText(content, { storageOrigin: origin })
    const without = readingCanonicalText(content, { storageOrigin: null })
    expect(withOrigin.text).toBe(without.text)
    expect(sentencesOf(withOrigin)).toEqual(sentencesOf(without))
  })
})

/** One text node past the reading limit on a text node's characters. */
const tooLarge = (extra = 1) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: `${'A line. '.repeat(10)}${'a'.repeat(READING_LIMITS.textLength - 80 + extra)}`,
        },
      ],
    },
  ],
})

describe('past the reading limits: no reading form, at every site', () => {
  it('the limit is exact: 50,000 characters read, 50,001 do not', () => {
    expect(readingForm(tooLarge(0))).not.toBeNull()
    expect(readingForm(tooLarge(1))).toBeNull()
  })

  it('only the too-large error is taken as "no reading form"', () => {
    const broken = {
      type: 'doc',
      get content(): unknown {
        throw new TypeError('not a document')
      },
    }
    expect(() => readingForm(broken)).toThrow(TypeError)
  })

  it('a share is refused, and an existing link answers null', async () => {
    const w = await world(tooLarge(0))
    const as = testReader(w.t, w.sharer)
    const { code } = await as.mutation(api.shares.create, {
      articleId: w.articleId,
      passage: { startOffset: 0, endOffset: 7 },
    })
    await w.t.run((ctx) =>
      ctx.db.patch(w.articleId, { content: tooLarge(1) } as never)
    )
    expect(await w.t.query(api.shares.resolve, { code })).toBeNull()
    const refused = await as
      .mutation(api.shares.create, {
        articleId: w.articleId,
        passage: { startOffset: 0, endOffset: 7 },
      })
      .then(
        () => null,
        (error: unknown) => (error as { data?: unknown }).data
      )
    expect(refused).toMatchObject({
      code: 'ARTICLE_TOO_LONG',
      reason: 'reading-limits',
    })
  })

  it('a line tip is refused with its own words', () => {
    const refused = (() => {
      try {
        canonicalPassage(
          { content: tooLarge(1) } as never,
          {
            text: 'A line.',
            startOffset: 0,
            endOffset: 7,
          } as never
        )
        return null
      } catch (error) {
        return (error as { data?: unknown }).data
      }
    })()
    expect(refused).toMatchObject({
      code: 'HIGHLIGHT_INVALID',
      message:
        'This article is too large to show, so a line in it cannot be tipped.',
    })
  })
})
