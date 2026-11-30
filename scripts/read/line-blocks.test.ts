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

describe('each half of the rule on its own', () => {
  it("the item's line starts at its own words when a heading comes first", async () => {
    const { blockText, lineSentences } =
      await import('@/hooks/read/passageOffsets')
    document.body.innerHTML =
      '<div id="read-body"><ul><li><h3>A heading</h3>Item words.</li></ul></div>'
    const root = document.getElementById('read-body')!
    const item = root.querySelector('li')!
    const { start, text } = blockText(root, item)
    expect(text).toBe('Item words.')
    // The heading's 9 characters come first in the body's text.
    expect(start).toBe('A heading'.length)
    expect(lineSentences(root).map((l) => l.startOffset)).toEqual([start])
  })

  const mountItem = (inner: string) => {
    document.body.innerHTML = `<div id="read-body"><ul><li>Item words. ${inner}</li></ul></div>`
    return document.getElementById('read-body')!
  }

  for (const [name, inner, nested] of [
    ['a heading', '<h3>A heading</h3>', 'h3'],
    ['a code block', '<pre>let x = 1</pre>', 'pre'],
  ] as const) {
    it(`the text of ${name} in a list item is no line (lineBlockOf)`, async () => {
      const { lineBlockOf } = await import('@/hooks/read/passageOffsets')
      const root = mountItem(inner)
      const text = root.querySelector(nested)!.firstChild!
      expect(lineBlockOf(root, text)).toBeNull()
      // The item's own words are its line.
      const own = root.querySelector('li')!.firstChild!
      expect(lineBlockOf(root, own)?.tagName).toBe('LI')
    })

    it(`the list item's line leaves out ${name} inside it (blockText)`, async () => {
      const { blockText } = await import('@/hooks/read/passageOffsets')
      const root = mountItem(inner)
      const item = root.querySelector('li')!
      const { text } = blockText(root, item)
      expect(text).toContain('Item words.')
      expect(text).not.toContain(root.querySelector(nested)!.textContent!)
    })
  }
})
