import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { Id } from '../../types/convex'

// "Top tipped passages" on the article page: each line prints a dollar
// figure, so each line carries the testnet wording the writer's earnings
// use (#691, #676 item 5).
const stats = {
  totalTips: 3,
  totalAmountUsd: 0.35,
  uniqueTippers: 2,
  topHighlights: [
    {
      highlightId: 'h1',
      text: 'The quick brown fox',
      tipCount: 1,
      totalAmountCents: 10,
    },
    {
      highlightId: 'h2',
      text: 'jumps over the lazy dog',
      tipCount: 2,
      totalAmountCents: 25,
    },
  ],
}

vi.mock('@/hooks/convex', () => ({
  useArticleHighlightTipStats: () => stats,
}))
vi.mock('@/components/highlights/highlights.css', () => ({}))

const { HighlightHeatmap } =
  await import('../../components/highlights/HighlightHeatmap')

const html = renderToStaticMarkup(
  createElement(HighlightHeatmap, {
    articleId: 'article1' as Id<'articles'>,
  })
)
const lines = [
  ...html.matchAll(/<li class="highlight-heatmap-passage">(.*?)<blockquote>/g),
].map((match) => match[1]!.replace(/<[^>]+>/g, ' '))

test('every top tipped passage line says its dollars are testnet', () => {
  expect(lines).toHaveLength(2)
  expect(lines[0]).toContain('≈ $0.10, testnet, no real value')
  expect(lines[1]).toContain('≈ $0.25, testnet, no real value')
})

test('no line prints a dollar figure without the testnet wording', () => {
  for (const line of lines) {
    for (const figure of line.match(/\$\d[\d,]*\.\d\d.*/g) ?? []) {
      expect(figure).toMatch(/^\$\d[\d,]*\.\d\d, testnet, no real value/)
    }
  }
})
