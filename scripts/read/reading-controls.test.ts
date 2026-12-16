// @vitest-environment happy-dom
// CRLF, CR and NUL as the reading view shows them: the passage rule's shared
// case ("CRLF, CR and NUL as the reading view shows them"). The page's text
// offsets count what the stored document counts once normalised.
import { describe, expect, it } from 'vitest'
import {
  lineSentences,
  textBetween,
  textNodes,
} from '@/hooks/read/passageOffsets'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'

const p = (text: string) => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
})

describe('control characters in stored text', () => {
  it('reads as the shared case expects, offsets and sentences included', () => {
    const { html } = renderReadingHtml(
      {
        type: 'doc',
        content: [
          p('The ferry left.\r\nIt rained.\rWe\u0000 waited.'),
          p('\u0000\u0007'),
          p('Then\tthe sun came out.'),
        ],
      } as never,
      { storageOrigin: null }
    )
    expect(html).not.toMatch(/[\u0000-\u0008\u000B-\u001F]/)
    document.body.innerHTML = `<div id="read-body">${html}</div>`
    const root = document.getElementById('read-body')!
    const all = textNodes(root)
      .map((node) => node.data)
      .join('')
    expect(all).toBe(
      'The ferry left.\nIt rained.\nWe waited.Then\tthe sun came out.'
    )
    expect(
      lineSentences(root).map((s) => [s.startOffset, s.endOffset])
    ).toEqual([
      [0, 15],
      [16, 26],
      [27, 37],
      [37, 59],
    ])
    expect(textBetween(root, 27, 37)).toBe('We waited.')
  })
})
