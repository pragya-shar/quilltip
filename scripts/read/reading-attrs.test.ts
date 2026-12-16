// @vitest-environment happy-dom
// Two rules a stored document cannot move: an image's alt and title text is
// cut at 500 characters, and heading ids are unique however the headings
// read.
import { describe, expect, it } from 'vitest'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'

const SOURCES = { storageOrigin: 'https://deploy-1.convex.cloud' }
const render = (content: unknown) =>
  renderReadingHtml({ type: 'doc', content } as never, SOURCES)
const text = (t: string) => ({ type: 'text', text: t })
const heading = (t: string) => ({
  type: 'heading',
  attrs: { level: 2 },
  content: [text(t)],
})

function parse(html: string) {
  const root = document.createElement('div')
  root.innerHTML = html
  return root
}

describe("an image's words", () => {
  it('are cut at 500 characters: the alt text and the caption from its title', () => {
    const long = 'a'.repeat(501)
    for (const attrs of [
      { alt: long },
      { title: long },
      { alt: long, title: long },
    ]) {
      const { html } = render([
        { type: 'paragraph', content: [text('Before.')] },
        { type: 'resizableImage', attrs: { src: '/images/a.png', ...attrs } },
      ])
      expect(html, JSON.stringify(Object.keys(attrs))).toBeDefined()
      const root = parse(html!)
      if ('alt' in attrs)
        expect(root.querySelector('img')!.getAttribute('alt')).toHaveLength(500)
      if ('title' in attrs)
        expect(root.querySelector('figcaption')!.textContent).toHaveLength(500)
    }
  })
})

describe('heading ids', () => {
  it('stay unique for repeated headings and one that reads like a repeat', () => {
    const { html, headings } = render([
      heading('A'),
      heading('A'),
      heading('A 2'),
      { type: 'paragraph', content: [text('Text.')] },
    ])
    const ids = [...parse(html!).querySelectorAll('h2')].map((h) => h.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toHaveLength(3)
    expect(headings.map((h) => h.id)).toEqual(ids)
  })
})
