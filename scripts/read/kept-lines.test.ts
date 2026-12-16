// @vitest-environment happy-dom
// Kept lines on an article that changed after they were kept: marked only
// where the text still reads them, and never outside the article's body.
import { beforeEach, describe, expect, it } from 'vitest'
import {
  linesStillRead,
  rangeAt,
  textBetween,
  textNodes,
} from '@/hooks/read/passageOffsets'
import { paintPassages } from '@/components/read/paintPassages'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'

function mount(html: string) {
  document.head.innerHTML =
    '<title>Article title</title><style>body{color:red}</style>'
  document.body.innerHTML =
    '<header id="hdr"><a href="/">Back to Today</a></header>' +
    '<h1 id="read-title">The title</h1>' +
    `<div id="read-body">${html}</div>` +
    '<footer id="end">Read more from Ana</footer>'
  return document.getElementById('read-body')!
}

const body = (sentence = 'She kept a ledger of every peso. ') =>
  renderReadingHtml(
    {
      type: 'doc',
      content: Array.from({ length: 3 }, (_, i) => ({
        type: 'paragraph',
        content: [
          { type: 'text', text: `${i}. ${sentence}` },
          { type: 'text', text: 'It was green', marks: [{ type: 'italic' }] },
          { type: 'text', text: ' cloth. Every evening she wrote.' },
        ],
      })),
    } as never,
    { storageOrigin: null }
  ).html!

let root: HTMLElement
beforeEach(() => {
  root = mount(body())
})

describe('a line stored past the end of the text', () => {
  it('is a range inside the body, and paints nothing outside it', () => {
    const length = textNodes(root).reduce((n, t) => n + t.length, 0)
    const past = { startOffset: length + 40, endOffset: length + 90 }
    const range = rangeAt(root, past.startOffset, past.endOffset)
    expect(root.contains(range.startContainer)).toBe(true)
    expect(range.collapsed).toBe(true)
    const cleanup = paintPassages(root, {
      chosen: null,
      kept: [past],
      tipped: [past],
    })
    const marks = Array.from(document.querySelectorAll('mark'))
    expect(marks.filter((m) => !root.contains(m))).toEqual([])
    expect(document.title).toBe('Article title')
    expect(document.querySelector('style')!.textContent).toBe('body{color:red}')
    cleanup()
    expect(document.querySelectorAll('mark')).toHaveLength(0)
  })
})

describe('a kept line after an edit', () => {
  it('is kept only where the article still reads its text', () => {
    const kept = {
      startOffset: 0,
      endOffset: 40,
      text: textBetween(root, 0, 40),
    }
    expect(linesStillRead(root, [kept])).toEqual([kept])
    root = mount(
      body('A new opening sentence, much longer than the first one was. ')
    )
    expect(linesStillRead(root, [kept])).toEqual([])
    const length = textNodes(root).reduce((n, t) => n + t.length, 0)
    expect(
      linesStillRead(root, [
        { startOffset: length + 1, endOffset: length + 9, text: 'anything' },
      ])
    ).toEqual([])
  })
})
