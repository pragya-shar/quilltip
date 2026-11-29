/**
 * What a publish stores for pictures: a picture the reading view would not
 * show is refused, in every address form and under either node name; an
 * allowed one passes wherever the editor can put it.
 */
import { describe, expect, it } from 'vitest'
import { publishedDocument } from '../../convex/lib/write/document'

describe('pictures at publish', () => {
  const ORIGIN = 'https://quilltip-test.convex.cloud'
  const sources = { storageOrigin: ORIGIN }
  const para = {
    type: 'paragraph',
    content: [{ type: 'text', text: 'Words.' }],
  }
  const img = (src: string, type = 'resizableImage') => ({
    type,
    attrs: { src },
  })
  const docOf = (...content: unknown[]) => ({ type: 'doc', content })
  const probe = (_label: string, content: unknown) => {
    const r = publishedDocument(content, sources)
    return r.ok ? 'ok' : r.code
  }

  it('a picture from another origin or in another form never passes', () => {
    const foreign = [
      ['another site', 'https://elsewhere.example/a.png'],
      ['another deployment', 'https://other.convex.cloud/api/storage/abc'],
      ['data URL', 'data:image/png;base64,iVBORw0KGgo='],
      ['blob URL', `blob:${ORIGIN}/0b8a2c4e`],
      [
        'upper-case origin',
        `HTTPS://QUILLTIP-TEST.CONVEX.CLOUD/api/storage/abc`,
      ],
      [
        'user info',
        `https://quilltip-test.convex.cloud@elsewhere.example/api/storage/abc`,
      ],
      ['dot segments', `${ORIGIN}/api/storage/../../evil.png`],
      ['encoded dot segments', `${ORIGIN}/api/storage/%2e%2e/%2e%2e/evil.png`],
      ['encoded slash', `${ORIGIN}/api/storage/a%2F..%2F..%2Fevil`],
      [
        'port written',
        `https://quilltip-test.convex.cloud:443/api/storage/abc`,
      ],
      ['protocol-relative', `//quilltip-test.convex.cloud/api/storage/abc`],
      ['not a storage path', `${ORIGIN}/api/other/abc`],
    ] as const
    for (const [label, src] of foreign) {
      expect(probe(label, docOf(para, img(src)))).toBe('image-not-allowed')
      // The same with the older node name, and nested.
      expect(probe(`${label} (image)`, docOf(para, img(src, 'image')))).toBe(
        'image-not-allowed'
      )
      expect(
        probe(
          `${label} (in a quote)`,
          docOf(para, { type: 'blockquote', content: [img(src)] })
        )
      ).toBe('image-not-allowed')
    }
  })

  it('keeps a listed image and its sizing query when publishing an older draft', () => {
    const src = 'https://images.unsplash.com/photo-test?w=800&fit=crop'
    const result = publishedDocument(docOf(para, img(src, 'image')), sources)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.content.content?.[1]?.attrs?.src).toBe(src)
    }
  })

  it('an allowed picture passes in each place the editor can put it', () => {
    const src = `${ORIGIN}/api/storage/abc`
    expect(probe('top level', docOf(para, img(src)))).toBe('ok')
    expect(probe('older node name', docOf(para, img(src, 'image')))).toBe('ok')
    expect(
      probe(
        'in a quote',
        docOf(para, { type: 'blockquote', content: [img(src)] })
      )
    ).toBe('ok')
    expect(
      probe(
        'in a list item',
        docOf(para, {
          type: 'bulletList',
          content: [{ type: 'listItem', content: [para, img(src)] }],
        })
      )
    ).toBe('ok')
    expect(probe('with a query', docOf(para, img(`${src}?w=10`)))).toBe('ok')
  })
})
