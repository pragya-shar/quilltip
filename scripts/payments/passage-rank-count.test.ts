import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { Id } from '../../types/convex'

// "Top tipped passages": each item's rank and tip count are two numbers.
// Read or copied as plain text, rank 1 with 2 tips must not become "12 tips"
// or "1. 2 tips" (spoken "one point two") (#763).
let tipCounts: number[] = []

vi.mock('@/hooks/convex', () => ({
  useArticleHighlightTipStats: () => ({
    totalTips: tipCounts.reduce((sum, n) => sum + n, 0),
    totalAmountUsd: 1,
    uniqueTippers: 1,
    topHighlights: tipCounts.map((tipCount, i) => ({
      highlightId: `h${i + 1}`,
      text: `Passage ${i + 1}`,
      tipCount,
      totalAmountCents: 100 - i,
    })),
  }),
}))
vi.mock('@/components/highlights/highlights.css', () => ({}))

const { HighlightHeatmap } =
  await import('../../components/highlights/HighlightHeatmap')

/** Each item's text before its passage, as plain text with plain spaces. */
function itemLines(counts: number[]): string[] {
  tipCounts = counts
  const html = renderToStaticMarkup(
    createElement(HighlightHeatmap, {
      articleId: 'article1' as Id<'articles'>,
    })
  )
  return [
    ...html.matchAll(
      /<li class="highlight-heatmap-passage">(.*?)<blockquote>/g
    ),
  ].map((match) => match[1]!.replace(/<[^>]+>/g, '').replace(/ /g, ' '))
}

test('rank 1 with 1 tip reads "Rank 1, 1 tip"', () => {
  expect(itemLines([1])[0]).toMatch(/^Rank 1, 1 tip≈/)
})

test('rank 1 with 2 tips reads "Rank 1, 2 tips", not "12 tips"', () => {
  expect(itemLines([2])[0]).toMatch(/^Rank 1, 2 tips≈/)
})

test('rank 10 keeps its two digits apart from the count', () => {
  const lines = itemLines([5, 4, 4, 3, 3, 2, 2, 1, 1, 12])
  expect(lines).toHaveLength(10)
  expect(lines[9]).toMatch(/^Rank 10, 12 tips≈/)
})

test('the items are a real ordered list with list semantics kept', () => {
  tipCounts = [1, 2]
  const html = renderToStaticMarkup(
    createElement(HighlightHeatmap, {
      articleId: 'article1' as Id<'articles'>,
    })
  )
  expect(html).toMatch(
    /<ol [^>]*role="list"[^>]*aria-label="Top tipped passages"/
  )
  expect(html.match(/<li class="highlight-heatmap-passage">/g)).toHaveLength(2)
})
