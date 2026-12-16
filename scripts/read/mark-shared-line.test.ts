// @vitest-environment happy-dom
// A shared line drawn in the server HTML: the mark covers exactly the text
// the page's text index gives for the line's offsets, nothing moves, every
// element keeps exactly its attributes (a writer's alt or title can hold
// `>`, quotes and the line's own words), and a line the text does not read
// is not drawn.
import type { JSONContent } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { markSharedLine } from '@/lib/share/markSharedLine'
import {
  SHARED_LINE_ATTR,
  SHARED_LINE_ID,
  SHARED_LINE_PLACE_SCRIPT,
} from '@/lib/share/sharedLinePlace'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'
import { normalizePassageText } from '@/lib/passages/sentences'
import { textBetween, textNodes } from '@/hooks/read/passageOffsets'
import { READING_LINE } from '@/hooks/read/readingPosition'

const text = (value: string, marks?: { type: string }[]): JSONContent => ({
  type: 'text',
  text: value,
  ...(marks ? { marks } : {}),
})
const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: 'paragraph',
  content,
})
const doc = (...content: JSONContent[]): JSONContent => ({
  type: 'doc',
  content,
})

/** The body as the page holds it. */
function bodyOf(html: string): HTMLElement {
  const root = document.createElement('div')
  root.id = 'read-body'
  root.innerHTML = html
  return root
}

/** Every element but the shared line's marks, with its attributes, as a
 * page parses the HTML. */
function elementsOf(html: string) {
  return [...bodyOf(html).querySelectorAll('*')]
    .filter(
      (e) => !(e.localName === 'mark' && e.hasAttribute(SHARED_LINE_ATTR))
    )
    .map((e) => [
      e.localName,
      Object.fromEntries([...e.attributes].map((a) => [a.name, a.value])),
    ])
}

/** The line's offsets where the page reads `raw`; the line as the server
 * gives it (normalised). */
function lineAt(html: string, raw: string) {
  const all = textNodes(bodyOf(html))
    .map((node) => node.data)
    .join('')
  const startOffset = all.indexOf(raw)
  expect(startOffset).toBeGreaterThanOrEqual(0)
  return {
    startOffset,
    endOffset: startOffset + raw.length,
    text: normalizePassageText(raw),
  }
}

function check(html: string, raw: string) {
  const line = lineAt(html, raw)
  const marked = markSharedLine(html, line)
  expect(marked).not.toBeNull()
  // Every element keeps exactly its attributes: nothing of the mark is in
  // a tag, and no attribute is cut or added.
  expect(elementsOf(marked!)).toEqual(elementsOf(html))
  const before = bodyOf(html)
  const root = bodyOf(marked!)
  // Nothing moves: the same text, so every offset still means the same.
  expect(
    textNodes(root)
      .map((n) => n.data)
      .join('')
  ).toBe(
    textNodes(before)
      .map((n) => n.data)
      .join('')
  )
  expect(textBetween(root, line.startOffset, line.endOffset)).toBe(raw)
  const marks = [...root.querySelectorAll(`mark[${SHARED_LINE_ATTR}]`)]
  expect(marks.map((m) => m.textContent).join('')).toBe(raw)
  expect(marks[0]!.id).toBe(SHARED_LINE_ID)
  expect(root.querySelectorAll(`#${SHARED_LINE_ID}`)).toHaveLength(1)
  for (const mark of marks) {
    expect([...mark.attributes].map((a) => a.name).sort()).toEqual(
      [
        'class',
        'data-state',
        SHARED_LINE_ATTR,
        ...(mark === marks[0] ? ['id'] : []),
      ].sort()
    )
    expect(mark.className).toBe('qt-mark')
    expect(mark.getAttribute('data-state')).toBe('chosen')
  }
  return marks
}

describe('a shared line drawn in the server HTML', () => {
  it('wraps a sentence of a paragraph', () => {
    const { html } = renderReadingHtml(
      doc(
        paragraph(text('One line here. It rarely remembers anyone. Then more.'))
      )
    )
    expect(check(html!, 'It rarely remembers anyone.')).toHaveLength(1)
  })

  it('crosses inline marks in pieces, the id on the first', () => {
    const { html } = renderReadingHtml(
      doc(
        paragraph(
          text('Before. It '),
          text('rarely', [{ type: 'italic' }]),
          text(' remembers & keeps <anyone>. After.')
        )
      )
    )
    expect(
      check(html!, 'It rarely remembers & keeps <anyone>.').length
    ).toBeGreaterThan(1)
  })

  it('reads a no-break space, a decomposed accent and two spaces as the line', () => {
    const raw = 'Café at noon,  rarely full.'
    const { html } = renderReadingHtml(doc(paragraph(text(`Start. ${raw}`))))
    check(html!, raw)
  })

  it('skips a caption and text the page skips', () => {
    const html =
      '<figure><img src="/x.png" alt=""><figcaption>A caption.</figcaption></figure>' +
      '<p data-read-skip="">Not counted.</p><p>Counted line here.</p>'
    const marks = check(html, 'Counted line here.')
    expect(marks).toHaveLength(1)
  })

  it('draws nothing where the text does not read the line', () => {
    const { html } = renderReadingHtml(
      doc(paragraph(text('One line here. It rarely remembers anyone.')))
    )
    const line = lineAt(html!, 'It rarely remembers anyone.')
    expect(
      markSharedLine(html!, { ...line, text: 'It seldom remembers anyone.' })
    ).toBeNull()
    expect(
      markSharedLine(html!, { ...line, endOffset: line.endOffset + 999 })
    ).toBeNull()
    expect(
      markSharedLine(html!, { ...line, endOffset: line.startOffset })
    ).toBeNull()
  })

  describe('an attribute holding `>`, quotes or the line', () => {
    const LINE = 'It rarely remembers anyone.'
    const sources = { storageOrigin: null }
    const image = (attrs: Record<string, string>): JSONContent => ({
      type: 'resizableImage',
      attrs: { src: 'https://images.unsplash.com/photo-1?w=800', ...attrs },
    })
    const withImage = (attrs: Record<string, string>) =>
      renderReadingHtml(
        doc(image(attrs), paragraph(text(`${LINE} Then more.`))),
        sources
      ).html!

    it('an alt with `>` before the line', () => {
      const html = withImage({ alt: 'Revenue > costs' })
      expect(html).toContain('alt="Revenue > costs"')
      check(html, LINE)
    })

    it('an alt of `>` and the line itself', () => {
      const html = withImage({ alt: `>${LINE}` })
      check(html, LINE)
    })

    it('an alt with a quote and onerror=', () => {
      const html = withImage({
        alt: `a > b" onerror="alert(1) ${LINE}`,
      })
      const marks = check(html, LINE)
      expect(marks[0]!.closest('p')).not.toBeNull()
      expect(bodyOf(html).querySelector('[onerror]')).toBeNull()
    })

    it('an image title with `>` (written as its caption)', () => {
      const html = withImage({ title: `x >${LINE}`, alt: 'A map' })
      expect(html).toContain('<figcaption>')
      check(html, LINE)
    })

    it('a title attribute with `>`', () => {
      check(
        `<p><img src="/x.png" alt="" title="x >${LINE}"></p><p>${LINE}</p>`,
        LINE
      )
    })

    it('a `>` in a data- attribute', () => {
      check(
        `<p data-note="a > b ${LINE}">Before. ${LINE}</p><p>After.</p>`,
        LINE
      )
    })

    it('a comment', () => {
      check(`<!-- a > b ${LINE} --><p>${LINE}</p>`, LINE)
    })

    it("an attribute holding the line's own text", () => {
      check(`<p title="${LINE}" data-x=">${LINE}">Start. ${LINE}</p>`, LINE)
    })
  })

  it('places the line at the reading line', () => {
    expect(READING_LINE).toBe(1 / 3)
    expect(SHARED_LINE_PLACE_SCRIPT).toContain('window.innerHeight/3')
    expect(SHARED_LINE_PLACE_SCRIPT).toContain(SHARED_LINE_ID)
  })
})
