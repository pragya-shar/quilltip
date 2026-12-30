// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { readShareable, showsWords } from '@/convex/shares'
import {
  choosePassage,
  lineSentences,
  textNodes,
  type Passage,
} from '@/hooks/read/passageOffsets'
import {
  passageText,
  sentenceRange,
  sentenceRangeText,
} from '@/lib/passages/sentences'
import { identityVectors as vectors } from '@/lib/passages/vectors'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'

// A shared line is the line the reader chose. The page sends the chosen
// line's offsets (the same ones the tip's prepare sends) to `shares.create`,
// which snaps them to whole sentences of the stored article. Here every line
// the page cuts, from the reading HTML the server renders, goes through
// create's own steps (`readShareable`, then `sentenceRange`): for the
// documents below the server's sentences are exactly the page's line, never
// a neighbour or a part: the same offsets, and the same words once both are
// written the rule's way (the stored quote is NFC with one space per run of
// white space; the page keeps the text as the reader sees it).
//
// The page also sends the words themselves, and `create` refuses a line whose
// words are not the ones at its place (`showsWords`): every line, and a run
// over everything a page can choose, has to pass that comparison unedited.
//
// Not covered: `identifyRange`, the 500-character cap and the signed-out
// one-sentence rule. The cases below also cover documents whose reading
// form omits or rewrites part of the stored content.

type Doc = { type: 'doc'; content?: unknown[] }

const words = (text: string) =>
  text.normalize('NFC').replace(/\s+/g, ' ').trim()

function mount(content: Doc): HTMLElement | null {
  const { html } = renderReadingHtml(content as never, { storageOrigin: null })
  if (!html) return null
  document.body.innerHTML = `<div id="read-body">${html}</div>`
  return document.getElementById('read-body')!
}

/** What `shares.create` stores for these offsets: the sentence range and
 * its text, or null where it would refuse them (`INVALID_PASSAGE`). */
function created(
  content: Doc,
  line: Pick<Passage, 'startOffset' | 'endOffset'>
) {
  const text = readShareable(content)
  if (!text) return null
  const range = sentenceRange(text.sentences, line.startOffset, line.endOffset)
  if (!range) return null
  return {
    sentences: range.sentenceEnd - range.sentenceStart + 1,
    startOffset: range.startOffset,
    endOffset: range.endOffset,
    text: words(
      sentenceRangeText(text.sentences, range.sentenceStart, range.sentenceEnd)
    ),
  }
}

/** Whether `shares.create` takes the page's words for this unedited text. */
function taken(content: Doc, line: Passage) {
  const { canonical, sentences } = readShareable(content)!
  const range = sentenceRange(sentences, line.startOffset, line.endOffset)!
  return showsWords(
    line.text,
    sentenceRangeText(sentences, range.sentenceStart, range.sentenceEnd),
    passageText(canonical, range.startOffset, range.endOffset)
  )
}

/** Everything from the first word a reader can choose to the last. */
function everything(root: HTMLElement) {
  const lines = lineSentences(root)
  const nodes = textNodes(root)
  let seen = 0
  const pointAt = (offset: number) => {
    seen = 0
    for (const node of nodes) {
      if (offset <= seen + node.data.length)
        return { node, offset: offset - seen }
      seen += node.data.length
    }
    throw new Error('past the end')
  }
  const first = lines[0]
  const last = lines.at(-1)
  return first && last
    ? choosePassage(
        root,
        pointAt(first.startOffset + 1),
        pointAt(last.endOffset)
      )
    : null
}

/** What `created` gives back for a line the page cut. */
const same = (line: Passage, sentences: number) => ({
  sentences,
  startOffset: line.startOffset,
  endOffset: line.endOffset,
  text: words(line.text),
})

const ARTICLE: Doc = {
  type: 'doc',
  content: [
    {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'The ledger' }],
    },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'She kept a ledger. It was ' },
        { type: 'text', text: 'green', marks: [{ type: 'italic' }] },
        { type: 'text', text: ' cloth. Dr. Reyes said so at 3 p.m. Monday.' },
      ],
    },
    {
      type: 'bulletList',
      content: [
        {
          type: 'listItem',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Two pesos to the boy.' }],
            },
          ],
        },
        {
          type: 'listItem',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'A peso for the bus. One more.' },
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'blockquote',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '“Money moves faster,” she wrote. ' },
            { type: 'text', text: 'It rarely', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' remembers anyone.' },
          ],
        },
      ],
    },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'A line with a break' },
        { type: 'hardBreak' },
        { type: 'text', text: 'inside it. Then an end.' },
      ],
    },
  ],
}

describe('a shared line is the line the reader chose', () => {
  it('every line of an article snaps to itself on the server', () => {
    const root = mount(ARTICLE)!
    const lines = lineSentences(root)
    expect(lines.map((l) => l.text)).toContain('It was green cloth.')
    expect(lines.length).toBeGreaterThanOrEqual(9)
    for (const line of lines)
      expect(created(ARTICLE, line), line.text).toEqual(same(line, 1))
  })

  it('a chosen run of lines snaps to the same run', () => {
    const root = mount(ARTICLE)!
    const nodes = textNodes(root)
    const at = (needle: string, inside = 0) => {
      const node = nodes.find((n) => n.data.includes(needle))!
      return { node, offset: node.data.indexOf(needle) + inside }
    }
    const run = choosePassage(root, at('ledger', 2), at('green', 1))!
    expect(run.text).toBe('She kept a ledger. It was green cloth.')
    expect(created(ARTICLE, run)).toEqual(same(run, 2))
  })

  // The shared sentence rule's own documents (lib/passages/vectors), each
  // through the reading HTML and the page's line cutting.
  for (const vector of vectors.cases) {
    it(`snaps every line alike: ${vector.name}`, () => {
      const content = vector.content as Doc
      const root = mount(content)
      // Every vector renders: a refused one would pass without a check.
      expect(root, vector.name).not.toBeNull()
      if (!root) return
      // create refuses an article it will not search (ARTICLE_TOO_LONG):
      // the sheet then shares the article's own link, and no line can snap
      // to a wrong sentence.
      if (!readShareable(content)) {
        expect(vector.name).toMatch(/combining marks/)
        return
      }
      for (const line of lineSentences(root)) {
        expect(created(content, line), line.text).toEqual(same(line, 1))
        expect(taken(content, line), line.text).toBe(true)
      }
      const run = everything(root)
      if (run) expect(taken(content, run), run.text).toBe(true)
    })
  }

  it('a run of lines with full-width stops, which have no space between them', () => {
    const content: Doc = {
      type: 'doc',
      content: [p(t('船は七時に出る。潮が朝を決める。')), p(t('終わり。'))],
    }
    const run = everything(mount(content)!)!
    expect(run.text).toBe('船は七時に出る。潮が朝を決める。 終わり。')
    expect(taken(content, run)).toBe(true)
    expect(taken(content, { ...run, text: run.text.replace('朝', '夜') })).toBe(
      false
    )
  })
})

const p = (...content: unknown[]) => ({ type: 'paragraph', content })
const t = (text: string, marks?: unknown[]) =>
  marks ? { type: 'text', text, marks } : { type: 'text', text }

// The reader and server must count the same text after sanitisation.
const DIFFERING: [string, Doc][] = [
  [
    'link text holding directional controls',
    {
      type: 'doc',
      content: [
        p(
          t('Go \u202Bhere\u202C', [
            { type: 'link', attrs: { href: 'https://example.com' } },
          ]),
          t(' now. Second sentence. Third one.')
        ),
      ],
    },
  ],
  [
    'an image inside a paragraph',
    {
      type: 'doc',
      content: [
        p(
          t('First one.'),
          { type: 'image', attrs: { src: '/images/a.png' } },
          t('Second one.')
        ),
      ],
    },
  ],
  [
    'text directly inside a quote',
    {
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          content: [t('Loose text. '), p(t('Quoted line.'))],
        },
        p(t('Body line. Last.')),
      ],
    },
  ],
  [
    'a block the reading page does not draw',
    {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [p(t('Cell text. More.'))] },
              ],
            },
          ],
        },
        p(t('Real line. Next line.')),
      ],
    },
  ],
]

describe('shared lines in sanitised articles', () => {
  for (const [name, content] of DIFFERING) {
    it(`each visible line snaps to itself with ${name}`, () => {
      const root = mount(content)!
      const lines = lineSentences(root)
      expect(lines.length).toBeGreaterThan(0)
      for (const line of lines) {
        expect(created(content, line), line.text).toEqual(same(line, 1))
        expect(taken(content, line), line.text).toBe(true)
      }
    })
  }
})
