import { describe, expect, it } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import { editorVersion, wouldLoseContent } from '../../lib/drafts/session'
import { documentSignature } from '../../lib/drafts/documentText'
import { checkLimits } from '../../lib/drafts/limits'

const sources = { storageOrigin: 'https://quiet-river-123.convex.cloud' }
const storage = `${sources.storageOrigin}/api/storage/abc-123`
const p = (text: string, extra: Partial<JSONContent> = {}): JSONContent => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
  ...extra,
})
const docOf = (...content: JSONContent[]): JSONContent => ({
  type: 'doc',
  content,
})

describe('opening a stored draft', () => {
  it('opens formatting the editor does not keep without holding the draft', () => {
    const old = docOf(
      {
        type: 'heading',
        attrs: { level: 1, textAlign: 'center' },
        content: [{ type: 'text', text: 'Title' }],
      },
      p('Centred words.', { attrs: { textAlign: 'center' } }),
      {
        type: 'codeBlock',
        attrs: { language: 'js' },
        content: [
          { type: 'text', text: 'let a = 1', marks: [{ type: 'bold' }] },
        ],
      },
      {
        type: 'heading',
        attrs: { level: 6 },
        content: [{ type: 'text', text: 'Small' }],
      }
    )
    expect(wouldLoseContent(old, sources)).toBe(false)
    const version = editorVersion(old, sources)!
    expect(version.content?.[0]).toMatchObject({ attrs: { level: 2 } })
  })

  it('does not count an image address written differently as lost', () => {
    const old = docOf({
      type: 'image',
      attrs: { src: `${storage}?v=2`, alt: 'A shelf' },
    })
    expect(wouldLoseContent(old, sources)).toBe(false)
  })

  it('does not count a video address written differently as lost', () => {
    const old = docOf({
      type: 'youtube',
      attrs: { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    })
    expect(wouldLoseContent(old, sources)).toBe(false)
    expect(editorVersion(old, sources)!.content?.[0]).toEqual({
      type: 'youtube',
      attrs: { src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ' },
    })
  })

  it('holds a draft with a node the editor does not have', () => {
    const old = docOf(p('Before.'), {
      type: 'footnote',
      content: [{ type: 'text', text: 'Note.' }],
    })
    expect(wouldLoseContent(old, sources)).toBe(true)
  })

  it('holds a draft with an image from elsewhere, or written into the document', () => {
    expect(
      wouldLoseContent(
        docOf({
          type: 'image',
          attrs: { src: 'https://elsewhere.example/a.jpg' },
        }),
        sources
      )
    ).toBe(true)
    expect(
      wouldLoseContent(
        docOf({ type: 'image', attrs: { src: 'data:image/png;base64,AAAA' } }),
        sources
      )
    ).toBe(true)
  })

  it('holds a draft past the reading limits (it cannot be opened)', () => {
    let deep: JSONContent = p('deep')
    for (let i = 0; i < 40; i++) deep = { type: 'blockquote', content: [deep] }
    const old = docOf(deep)
    expect(editorVersion(old, sources)).toBeNull()
    expect(wouldLoseContent(old, sources)).toBe(true)
  })

  it('reads spacing differences as the same words', () => {
    expect(documentSignature(docOf(p('a  b')))).toBe(
      documentSignature(docOf(p('a b')))
    )
    expect(documentSignature(docOf(p('a b')))).not.toBe(
      documentSignature(docOf(p('a c')))
    )
  })
})

describe('limits', () => {
  it('reports the limit used most, from 80% on', () => {
    const report = checkLimits('T', docOf(p('x'.repeat(41_000))), sources)
    expect(report.over).toBeNull()
    expect(report.closest.name).toBe('text')
    expect(report.closest.share).toBeGreaterThanOrEqual(0.8)
  })

  it('refuses more pictures than a reader is shown', () => {
    const images = Array.from({ length: 201 }, () => ({
      type: 'resizableImage',
      attrs: { src: storage },
    }))
    expect(checkLimits('T', docOf(...images), sources).over).toBe('images')
  })
})
