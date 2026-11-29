// @vitest-environment happy-dom
// A heading or a code block inside a list item is its own block on the
// page, as in the document: never part of the item's line, and never
// offered as a line itself.
import { describe, expect, it } from 'vitest'
import { lineSentences } from '@/hooks/read/passageOffsets'
import { canonicalText, sentencesOf } from '@/lib/passages/sentences'
import { identityVectors } from '@/lib/passages/vectors'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'

const CASES = [
  'a heading inside a list item',
  'a code block inside a list item',
]

describe('blocks inside a list item', () => {
  for (const name of CASES)
    it(name, () => {
      const vector = identityVectors.cases.find((c) => c.name === name)!
      const { html } = renderReadingHtml(vector.content as never, {
        storageOrigin: null,
      })
      document.body.innerHTML = `<div id="read-body">${html}</div>`
      const lines = lineSentences(document.getElementById('read-body')!)
      const sentences = sentencesOf(canonicalText(vector.content))
      // Every page line is one server sentence, at its offsets, once.
      for (const line of lines)
        expect(
          sentences.filter(
            (s) => s.start === line.startOffset && s.end === line.endOffset
          ),
          line.text
        ).toHaveLength(1)
      expect(new Set(lines.map((l) => l.startOffset)).size).toBe(lines.length)
      // Headings and code are not lines; the paragraphs' sentences are.
      expect(lines.map((l) => l.text)).toEqual(
        name.includes('heading')
          ? ['Item one.', 'Item two.', 'After list.', 'End.']
          : ['Step one.', 'Done here.', 'Last.']
      )
    })
})
