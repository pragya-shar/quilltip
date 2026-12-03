import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { Id } from '../../types/convex'

// A reader's passage stats carry counts and no amount (#1021): the heatmap
// and the notes show the counts, compare passages by count, and print no
// dollar figure.
const stats = {
  totalTips: 3,
  uniqueTippers: 2,
  byVersion: { v1: 0, v2: 3 },
  complete: true,
  totalAmountCents: null,
  totalAmountUsd: null,
  grossBaseUnits: null,
  topHighlights: [
    {
      highlightId: 'h2',
      text: 'jumps over the lazy dog',
      startOffset: 20,
      endOffset: 43,
      tipCount: 2,
      totalAmountCents: null,
      grossBaseUnits: null,
    },
    {
      highlightId: 'h1',
      text: 'The quick brown fox',
      startOffset: 0,
      endOffset: 19,
      tipCount: 1,
      totalAmountCents: null,
      grossBaseUnits: null,
    },
  ],
}

vi.mock('@/hooks/convex', () => ({
  useArticleHighlightTipStats: () => stats,
}))
vi.mock('@/components/highlights/highlights.css', () => ({}))

const { HighlightHeatmap } =
  await import('../../components/highlights/HighlightHeatmap')
const { HighlightNotes } =
  await import('../../components/highlights/HighlightNotes')
const { passageTipsByHighlight } =
  await import('../../lib/highlights/passageTips')

const heatmap = renderToStaticMarkup(
  createElement(HighlightHeatmap, {
    articleId: 'article1' as Id<'articles'>,
  })
)
const text = heatmap.replace(/<[^>]+>/g, ' ')

test('the reader heatmap shows the counts and no dollar figure', () => {
  expect(text).toContain('Total tips')
  expect(text).toContain('Supporters')
  expect(text).not.toContain('Total tipped')
  expect(text).not.toContain('$')
  expect(text).not.toContain('testnet, no real value')
})

test('the reader heatmap compares passages by tip count', () => {
  expect(text).toContain('Relative tip count')
  expect(heatmap).toContain(
    'aria-label="100% of the most supported passage&#x27;s tip count"'
  )
  expect(heatmap).toContain(
    'aria-label="50% of the most supported passage&#x27;s tip count"'
  )
})

test('a reader note shows the passage tip count without an amount', () => {
  const tips = passageTipsByHighlight(stats)
  expect(tips).toEqual({
    h1: { count: 1, totalUsd: null, complete: true },
    h2: { count: 2, totalUsd: null, complete: true },
  })
  const html = renderToStaticMarkup(
    createElement(HighlightNotes, {
      highlights: [
        {
          _id: 'note-1' as Id<'highlights'>,
          highlightId: 'h2',
          userId: 'reader-1' as Id<'users'>,
          userName: 'Reader One',
          text: 'jumps over the lazy dog',
          note: 'A supported idea',
          isPublic: true,
          createdAt: Date.UTC(2026, 9, 23),
        },
      ],
      tipsByHighlight: tips,
    })
  ).replace(/<[^>]+>/g, '')
  expect(html).toContain('2 tips')
  expect(html).not.toContain('$')
  expect(html).not.toContain('·')
})
