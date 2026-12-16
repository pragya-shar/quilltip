/**
 * The first part of a document readers would not see, named in the
 * writer's words, and what the reader would quietly change,
 * in its own sentence: the account's refusal and the Publish sheet say
 * them, so a writer knows what to remove. Normalising is no loss, and no
 * internal name of a part is ever shown.
 */
import { describe, expect, it } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import {
  firstUnseen,
  firstUnseenPart,
  readingProblem,
  showsEverything,
} from '@/lib/tiptap/readingAtoms'
import { sanitizeReadingDoc } from '@/lib/tiptap/sanitizeReadingDoc'

const sources = { storageOrigin: 'https://quiet-otter-123.convex.cloud' }
const of = (...content: unknown[]) => ({ type: 'doc', content }) as JSONContent
const read = (doc: JSONContent) => sanitizeReadingDoc(doc, sources)
const part = (doc: JSONContent) => firstUnseenPart(doc, read(doc))
const para = (...content: unknown[]) => ({ type: 'paragraph', content })
const text = (value: string, marks?: unknown[]) =>
  marks ? { type: 'text', text: value, marks } : { type: 'text', text: value }
const upload = (id: string) => `${sources.storageOrigin}/api/storage/${id}`

describe('what readers see whole', () => {
  it('is null when readers see everything, normalised or not', () => {
    const doc = of(
      { type: 'heading', attrs: { level: 6 }, content: [text('Title')] },
      { ...para(text('Two\r\nlines')), attrs: { class: 'x' } },
      { type: 'image', attrs: { src: upload('a') } }
    )
    expect(part(doc)).toBeNull()
  })

  it('an empty quote, a paragraph of controls only and a lone CR publish', () => {
    for (const doc of [
      of(para(text('Words.')), { type: 'blockquote', content: [para()] }),
      of(para(text('Words.')), para(text('\u0001\u0002'))),
      of(para(text('Words.')), para(text('\r'))),
    ])
      expect(part(doc), JSON.stringify(doc)).toBeNull()
  })
})

describe('the part readers would not see, in words', () => {
  it.each([
    [
      'a table',
      of(para(text('Before.')), {
        type: 'table',
        content: [{ type: 'tableRow', content: [para(text('x'))] }],
      }),
    ],
    [
      'a mention',
      of(para(text('Hi ')), { type: 'mention', attrs: { id: 'u1' } }),
    ],
    [
      'a video readers cannot play',
      of({ type: 'youtube', attrs: { src: 'https://example.org/embed/x' } }),
    ],
    [
      'the highlight on “Bright”',
      of(para(text('Bright', [{ type: 'highlight' }]))),
    ],
    [
      'the link on “Click”, which readers cannot open',
      of(
        para(
          text('Click', [
            { type: 'link', attrs: { href: 'javascript:alert(1)' } },
          ])
        )
      ),
    ],
    [
      'the bold on “leave()” inside code',
      of({
        type: 'codeBlock',
        content: [text('leave()', [{ type: 'bold' }])],
      }),
    ],
    [
      'the bold on “go” inside code',
      of(para(text('go', [{ type: 'bold' }, { type: 'code' }]))),
    ],
    [
      'the link on “go” inside code',
      of(
        para(
          text('go', [
            { type: 'link', attrs: { href: 'https://example.org/' } },
            { type: 'code' },
          ])
        )
      ),
    ],
    [
      'a quote inside a heading',
      of({
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'blockquote', content: [para(text('q'))] }],
      }),
    ],
    [
      'a line break inside a code block',
      of({
        type: 'codeBlock',
        content: [text('a'), { type: 'hardBreak' }, text('b')],
      }),
    ],
    [
      'a divider inside a paragraph',
      of(para(text('a'), { type: 'horizontalRule' }, text('b'))),
    ],
    [
      'a list item outside a list',
      of({ type: 'listItem', content: [para(text('Loose'))] }),
    ],
    [
      'a table',
      // A picture inside a table goes with the table: named as the table.
      of(para(text('Before.')), {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [{ type: 'resizableImage', attrs: { src: upload('a') } }],
          },
        ],
      }),
    ],
    [
      'a part readers cannot show (“Yes”)',
      of({ type: 'poll', content: [para(text('Yes'))] }),
    ],
    ['a part readers cannot show', of({ type: 'poll' })],
  ])('names %s', (words, doc) => {
    expect(part(doc)).toBe(words)
    expect(showsEverything(doc, read(doc))).toBe(false)
  })

  it('a refused picture is a picture (its own refusals apply), also inside a quote', () => {
    const foreign = {
      type: 'resizableImage',
      attrs: { src: 'https://elsewhere.example/p.png' },
    }
    for (const doc of [
      of(para(text('Words.')), foreign),
      of(para(text('Words.')), { type: 'blockquote', content: [foreign] }),
    ])
      expect(firstUnseen(doc, read(doc))?.picture).toBe(true)
  })

  it('never a function or an internal name, whatever a type is called', () => {
    for (const type of [
      'constructor',
      'toString',
      '__proto__',
      'hasOwnProperty',
    ])
      for (const doc of [
        of(para(text('Before.')), { type }),
        of(para(text('Inside', [{ type }]))),
      ]) {
        const words = part(doc)
        expect(typeof words, type).toBe('string')
        expect(words, type).not.toContain(type)
        expect(words, type).not.toMatch(/function|native code/)
      }
  })

  it('quotes at most 40 characters, cut at a space, and never a kind name however long', () => {
    const long = 'A sentence that runs on for well past forty characters.'
    expect(part(of(para(text(long, [{ type: 'highlight' }]))))).toBe(
      'the highlight on “A sentence that runs on for well past…”'
    )
    const longType = 'x'.repeat(5_000)
    expect(part(of(para(text('Before.')), { type: longType }))).toBe(
      'a part readers cannot show'
    )
  })
})

describe('what the reader would quietly change, said', () => {
  const picture = (attrs: Record<string, unknown>) =>
    of(para(text('Words.')), {
      type: 'resizableImage',
      attrs: { src: upload('a'), ...attrs },
    })
  const list = (start: unknown) =>
    of({
      type: 'orderedList',
      attrs: { start },
      content: [{ type: 'listItem', content: [para(text('One'))] }],
    })

  it('a caption or a description longer than 500 characters, measured without its spaces', () => {
    expect(readingProblem(picture({ title: 'c'.repeat(501) }))).toBe(
      'A caption is longer than 500 characters. Shorten it, then publish.'
    )
    expect(readingProblem(picture({ alt: 'd'.repeat(501) }))).toBe(
      "A picture's description is longer than 500 characters. Shorten it, then publish."
    )
    expect(readingProblem(picture({ title: 'c'.repeat(500) }))).toBeNull()
    // Spaces are not words: only spaces, or a caption padded past 500.
    expect(readingProblem(picture({ title: ' '.repeat(900) }))).toBeNull()
    expect(
      readingProblem(picture({ title: `${'c'.repeat(400)}${' '.repeat(400)}` }))
    ).toBeNull()
  })

  it('a numbered list from any start reads from 1 in the editor and on the page: not refused', () => {
    for (const start of [0, -3, 20_000, '20000', 1, 3, null, undefined]) {
      const doc = list(start)
      expect(readingProblem(doc), String(start)).toBeNull()
      expect(part(doc), String(start)).toBeNull()
    }
  })

  it('two links on the same words', () => {
    const link = (href: string) => ({ type: 'link', attrs: { href } })
    expect(
      readingProblem(
        of(
          para(
            text('Here', [link('javascript:x'), link('https://example.org/')])
          )
        )
      )
    ).toBe('“Here” has two links. Keep one, then publish.')
  })

  it('a link whose words hold direction controls: readers see them in another order, said in its own sentence, quoted without the controls', () => {
    const doc = of(
      para(
        text('\u202Eflipped\u202C', [
          { type: 'link', attrs: { href: 'https://example.org/' } },
        ])
      )
    )
    expect(firstUnseen(doc, read(doc))?.sentence).toBe(
      "Readers may see the words “flipped” in a different order. Type the link's words again, then publish."
    )
    // Link words of direction controls only: nothing to quote.
    const only = of(
      para(
        text('\u202E\u202C', [
          { type: 'link', attrs: { href: 'https://example.org/' } },
        ])
      )
    )
    expect(firstUnseen(only, read(only))?.sentence).toBe(
      'A link has no visible words. Type its words, then publish.'
    )
    // A control and a zero-width space: nothing to the eye, so no quote.
    const unseen = of(
      para(
        text('\u202E\u200B', [
          { type: 'link', attrs: { href: 'https://example.org/' } },
        ])
      )
    )
    expect(firstUnseen(unseen, read(unseen))?.sentence).toBe(
      'A link has no visible words. Type its words, then publish.'
    )
  })
})
