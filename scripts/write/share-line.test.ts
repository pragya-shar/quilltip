import { describe, expect, it } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import { firstFullSentence, hasSentence } from '../../lib/drafts/shareLine'

const doc = (...paragraphs: string[]): JSONContent => ({
  type: 'doc',
  content: paragraphs.map((text) => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  })),
})

describe('the share line', () => {
  const line = 'Most of them, it turned out, I had kept for one sentence.'

  it('is found by its words after edits elsewhere', () => {
    const before = doc('I stopped buying books.', line)
    const after = doc(
      'I stopped buying books the year I moved.',
      'A new paragraph.',
      line
    )
    expect(hasSentence(before, line)).toBe(true)
    expect(hasSentence(after, line)).toBe(true)
  })

  it('is found across marks and spacing changes', () => {
    const marked: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Most of them, ' },
            {
              type: 'text',
              text: 'it turned out',
              marks: [{ type: 'italic' }],
            },
            { type: 'text', text: ', I had kept for one sentence.' },
          ],
        },
      ],
    }
    expect(hasSentence(marked, line)).toBe(true)
    expect(hasSentence(doc(line.replace(' ', '  ')), line)).toBe(true)
  })

  it('is gone when its sentence changes or goes', () => {
    expect(hasSentence(doc('I stopped buying books.'), line)).toBe(false)
    expect(hasSentence(doc(line.replace('one', 'a single')), line)).toBe(false)
    expect(hasSentence(doc(line), '')).toBe(false)
  })

  it('defaults to the first full sentence', () => {
    expect(
      firstFullSentence(doc('A title-like line', 'It was a good shelf. Oak.'))
    ).toBe('It was a good shelf.')
    expect(firstFullSentence(doc('No stop at all'))).toBe('No stop at all')
    expect(firstFullSentence(doc())).toBeNull()
  })
})
