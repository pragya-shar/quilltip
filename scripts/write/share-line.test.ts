import { describe, expect, it } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import {
  canLinkLine,
  chooseSentence,
  LOST_SHARE_LINE,
  firstFullSentence,
  hasSentence,
  publishedSentence,
} from '../../lib/drafts/shareLine'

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

  it('only offers links for sentences the server accepts in full', () => {
    expect(canLinkLine(null)).toBe(false)
    expect(canLinkLine('a'.repeat(500))).toBe(true)
    expect(canLinkLine('a'.repeat(501))).toBe(false)
  })

  it('defaults to the first full sentence', () => {
    expect(
      firstFullSentence(doc('A title-like line', 'It was a good shelf. Oak.'))
    ).toBe('It was a good shelf.')
    expect(firstFullSentence(doc('No stop at all'))).toBe('No stop at all')
    expect(firstFullSentence(doc())).toBeNull()
  })
})

describe('the published sentence address', () => {
  const repeated = 'The rain stopped.'
  const pair = doc('The rain stopped. It was quiet. The rain stopped.')
  const saved = { text: repeated, startOffset: 32, occurrences: 2 }

  it('remembers the second occurrence, including its last character', () => {
    expect(publishedSentence(pair, saved)).toEqual({
      text: repeated,
      startOffset: 32,
      endOffset: 49,
      repeated: true,
    })
    expect(publishedSentence(pair, null)?.repeated).toBe(true)
    expect(publishedSentence(pair, null)?.startOffset).toBe(0)
  })

  it('cannot guess which occurrence survived an edit, or an old draft with only text', () => {
    expect(publishedSentence(pair, { text: repeated })).toBeNull()
    expect(publishedSentence(doc(repeated), saved)).toBeNull()
    expect(
      publishedSentence(
        doc('Now. The rain stopped. It was quiet. The rain stopped.'),
        saved
      )
    ).toBeNull()
    expect(publishedSentence(pair, { ...saved, occurrences: 1 })).toBeNull()
  })

  it('follows a unique sentence through a move and whitespace edits', () => {
    expect(
      publishedSentence(doc('Now. The rain   stopped.'), {
        text: repeated,
        startOffset: 0,
        occurrences: 1,
      })
    ).toEqual({ text: repeated, startOffset: 5, endOffset: 24 })
  })
})

it('counts identical headings and equivalent Unicode without changing source offsets', () => {
  const source = doc('Café.', 'Cafe\u0301.')
  source.content![0]!.type = 'heading'
  const sentence = { text: 'Café.', startOffset: 5, endOffset: 11 }
  const selected = chooseSentence(source, sentence)
  expect(selected).toEqual({
    text: sentence.text,
    startOffset: 5,
    occurrences: 2,
  })
  expect(publishedSentence(source, selected)).toEqual({
    ...sentence,
    repeated: true,
  })
  expect(publishedSentence(source, LOST_SHARE_LINE)).toBeNull()
  expect(chooseSentence(source, { ...sentence, startOffset: 6 })).toBe(
    LOST_SHARE_LINE
  )
})
