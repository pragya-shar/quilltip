import { describe, expect, it } from 'vitest'
import {
  publishedReport,
  readExport,
  readingVerdictFor,
  report,
  verdictFor,
} from './check-old-drafts'

const sources = { storageOrigin: 'https://quiet-river-123.convex.cloud' }
const p = (text: string, attrs?: object) => ({
  type: 'paragraph',
  ...(attrs ? { attrs } : {}),
  content: [{ type: 'text', text }],
})
const doc = (...content: object[]) => ({ type: 'doc', content })

describe('the old-drafts check', () => {
  it('sorts drafts into unchanged, formatting only, and held, with reasons', () => {
    expect(verdictFor(doc(p('Words.')), sources)).toEqual({ kind: 'unchanged' })
    expect(
      verdictFor(doc(p('Centred.', { textAlign: 'center' })), sources)
    ).toEqual({
      kind: 'formatting-only',
    })
    expect(
      verdictFor(
        doc(p('Before.'), {
          type: 'footnote',
          content: [{ type: 'text', text: 'n' }],
        }),
        sources
      )
    ).toEqual({ kind: 'held', reasons: ['node "footnote"'] })
    expect(
      verdictFor(
        doc({ type: 'image', attrs: { src: 'data:image/png;base64,AA' } }),
        sources
      )
    ).toEqual({ kind: 'held', reasons: ['picture stored as data'] })
    expect(
      verdictFor(
        doc({
          type: 'image',
          attrs: { src: 'https://elsewhere.example/a.jpg' },
        }),
        sources
      )
    ).toEqual({ kind: 'held', reasons: ['picture from another host'] })
  })

  it('reads JSON lines and arrays, skips published rows, and prints no text', () => {
    const lines = [
      JSON.stringify({ _id: 'a1', published: false, content: doc(p('Fine.')) }),
      JSON.stringify({ _id: 'a2', published: true, content: doc(p('Live.')) }),
      JSON.stringify({
        _id: 'a3',
        published: false,
        content: doc(
          { type: 'mention', attrs: { label: 'x' } },
          p('Secret words')
        ),
      }),
    ].join('\n')
    const rows = readExport(lines)
    expect(readExport(JSON.stringify(rows))).toEqual(rows)
    const result = report(rows, sources)
    expect(result).toMatchObject({
      drafts: 2,
      publishedSkipped: 1,
      unchanged: 1,
      held: 1,
      byReason: { 'node "mention"': 1 },
      heldIds: [{ id: 'a3', reasons: ['node "mention"'] }],
    })
    expect(JSON.stringify(result)).not.toContain('Secret words')
  })
})

describe('the published-articles check', () => {
  it('sorts articles by what the reading view does with them, by id only', () => {
    const rows = [
      { _id: 'p1', published: true, content: doc(p('Fine.')) },
      {
        _id: 'p2',
        published: true,
        content: doc(p('Centred.', { textAlign: 'center' })),
      },
      {
        _id: 'p3',
        published: true,
        content: doc(p('With a picture.'), {
          type: 'image',
          attrs: { src: 'https://elsewhere.example/a.jpg' },
        }),
      },
      {
        _id: 'p4',
        published: true,
        content: doc({
          type: 'youtube',
          attrs: { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
        }),
      },
      {
        _id: 'p5',
        published: true,
        content: doc({ type: 'table', content: [p('Private words')] }),
      },
      { _id: 'd1', published: false, content: doc(p('A draft.')) },
    ]
    const result = publishedReport(rows, sources)
    expect(result).toMatchObject({
      published: 5,
      unchanged: 1,
      formattingOnly: 2,
      loses: 1,
      refused: 1,
      byNote: { 'video address rebuilt from its id': 1 },
      byReason: {
        'picture from another host': 1,
        'nothing left to show': 1,
        'node "table"': 1,
      },
    })
    expect(result.ids.map((i) => [i.id, i.verdict])).toEqual([
      ['p3', 'loses'],
      ['p5', 'refused'],
    ])
    expect(JSON.stringify(result)).not.toContain('Private words')
    expect(readingVerdictFor(doc(p('Fine.')), sources)).toEqual({
      kind: 'unchanged',
    })
  })
})
