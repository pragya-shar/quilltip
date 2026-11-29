/**
 * The first part of a document readers would not see, named in words: the
 * account's refusal and the Publish sheet say it, so a writer knows what to
 * remove. Normalising is no loss.
 */
import { describe, expect, it } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import { firstUnseenPart, showsEverything } from '@/lib/tiptap/readingAtoms'
import { sanitizeReadingDoc } from '@/lib/tiptap/sanitizeReadingDoc'

const sources = { storageOrigin: 'https://quiet-otter-123.convex.cloud' }
const of = (...content: unknown[]) => ({ type: 'doc', content }) as JSONContent
const part = (doc: JSONContent) =>
  firstUnseenPart(doc, sanitizeReadingDoc(doc, sources))
const para = (...content: unknown[]) => ({ type: 'paragraph', content })

describe('firstUnseenPart', () => {
  it('is null when readers see everything, normalised or not', () => {
    const doc = of(
      {
        type: 'heading',
        attrs: { level: 6 },
        content: [{ type: 'text', text: 'Title' }],
      },
      {
        ...para({ type: 'text', text: 'Two\r\nlines' }),
        attrs: { class: 'x' },
      },
      {
        type: 'image',
        attrs: { src: `${sources.storageOrigin}/api/storage/a` },
      }
    )
    expect(part(doc)).toBeNull()
  })

  it.each([
    [
      'a table',
      of(para({ type: 'text', text: 'Before.' }), {
        type: 'table',
        content: [
          { type: 'tableRow', content: [para({ type: 'text', text: 'x' })] },
        ],
      }),
    ],
    [
      'a mention',
      of(para({ type: 'text', text: 'Hi ' }), {
        type: 'mention',
        attrs: { id: 'u1' },
      }),
    ],
    [
      'a video readers cannot play',
      of({ type: 'youtube', attrs: { src: 'https://example.org/embed/x' } }),
    ],
    [
      'highlighted text (“Bright”)',
      of(
        para({ type: 'text', text: 'Bright', marks: [{ type: 'highlight' }] })
      ),
    ],
    [
      'a link to an address readers cannot open (“Click”)',
      of(
        para({
          type: 'text',
          text: 'Click',
          marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
        })
      ),
    ],
    [
      'styling inside code (“leave()”)',
      of({
        type: 'codeBlock',
        content: [{ type: 'text', text: 'leave()', marks: [{ type: 'bold' }] }],
      }),
    ],
    ['a part readers are not shown (“poll”)', of({ type: 'poll' })],
  ])('names %s', (words, doc) => {
    expect(part(doc)).toBe(words)
    expect(showsEverything(doc, sanitizeReadingDoc(doc, sources))).toBe(false)
  })

  it('cuts long words in what it quotes', () => {
    const long = 'A sentence that runs on for well past forty characters.'
    expect(
      part(
        of(para({ type: 'text', text: long, marks: [{ type: 'highlight' }] }))
      )
    ).toBe('highlighted text (“A sentence that runs on for well past…”)')
  })
})
