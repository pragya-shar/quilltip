// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGGREGATE_LIMIT } from '../../convex/lib/tipReads'
import { passageTipsByHighlight } from '../../lib/highlights/passageTips'
import type { Id } from '../../types/convex'

// The passage support figures on the article page come from
// highlightTips.getArticleStats, which reads at most AGGREGATE_LIMIT rows and
// returns `complete: false` beyond that. At the bound the figures are exact
// and read as before; one row past it they read as lower bounds, in the
// dashboard's "At least" form (#817).

vi.mock('../../components/highlights/highlights.css', () => ({}))
let stats: unknown
vi.mock('@/hooks/convex', () => ({
  useArticleHighlightTipStats: () => stats,
}))

const { HighlightHeatmap } =
  await import('../../components/highlights/HighlightHeatmap')
const { HighlightNotes } =
  await import('../../components/highlights/HighlightNotes')

/**
 * The stats read at the bound (`complete: true`) and one row past it: the
 * read stops at the bound, so the figures are the same and only `complete`
 * differs.
 */
const statsRead = (complete: boolean) => ({
  totalTips: AGGREGATE_LIMIT,
  totalAmountCents: 20_000,
  totalAmountUsd: 200,
  uniqueTippers: 37,
  topHighlights: [
    {
      highlightId: 'passage-1',
      text: 'The words we keep',
      startOffset: 0,
      endOffset: 17,
      totalAmountCents: 30,
      tipCount: 3,
      grossBaseUnits: {},
    },
  ],
  byVersion: { v1: 0, v2: AGGREGATE_LIMIT },
  grossBaseUnits: {},
  complete,
})

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function heatmap(complete: boolean) {
  stats = statsRead(complete)
  await act(async () =>
    root.render(
      createElement(HighlightHeatmap, {
        articleId: 'article-1' as Id<'articles'>,
        embedded: true,
      })
    )
  )
  const summary = [
    ...host.querySelectorAll('.highlight-heatmap-summary strong'),
  ]
  const passage = host.querySelector('.highlight-heatmap-passage')!
  const [count, amount] = [...passage.querySelectorAll(':scope > div > span')]
  return {
    totalTips: summary[0]?.textContent,
    totalTipped: summary[1]?.textContent,
    supporters: summary[2]?.textContent,
    passageCount: count?.textContent,
    passageAmount: amount?.textContent,
  }
}

async function noteTips(complete: boolean) {
  await act(async () =>
    root.render(
      createElement(HighlightNotes, {
        highlights: [
          {
            _id: 'note-1' as Id<'highlights'>,
            highlightId: 'passage-1',
            userId: 'reader-1' as Id<'users'>,
            userName: 'Reader One',
            text: 'The words we keep',
            note: 'A supported idea',
            isPublic: true,
            createdAt: Date.UTC(2026, 10, 1),
          },
        ],
        tipsByHighlight: passageTipsByHighlight(statsRead(complete)),
      })
    )
  )
  const tips = [...host.querySelectorAll('.highlight-note-item span')].find(
    (span) => /^(At least )?\d+ tips?\b/.test(span.textContent ?? '')
  )
  return tips?.textContent
}

describe('the passage support panel at its read bound (#817)', () => {
  it('at the bound: every figure reads as an exact figure, as before', async () => {
    expect(await heatmap(true)).toEqual({
      totalTips: '2000',
      totalTipped: '$200.00',
      supporters: '37',
      passageCount: 'Rank 1, 3 tips',
      passageAmount: '≈ $0.30, testnet, no real value',
    })
  })

  it('one row past the bound: every figure reads as a lower bound, in lower case inside a sentence', async () => {
    expect(await heatmap(false)).toEqual({
      totalTips: 'At least 2000',
      totalTipped: 'At least $200.00',
      supporters: 'At least 37',
      passageCount: 'Rank 1, at least 3 tips',
      passageAmount: 'at least $0.30, testnet, no real value',
    })
  })

  it("the notes' passage tips: exact at the bound, a lower bound past it", async () => {
    expect(await noteTips(true)).toBe('3 tips · $0.30 testnet')
    expect(await noteTips(false)).toBe(
      'At least 3 tips · at least $0.30 testnet'
    )
  })

  it('no paid tip in the rows read: "none" only when the read is complete', async () => {
    const emptyHeadline = async (complete: boolean) => {
      stats = {
        ...statsRead(complete),
        totalTips: 0,
        totalAmountCents: 0,
        totalAmountUsd: 0,
        uniqueTippers: 0,
        topHighlights: [],
      }
      await act(async () =>
        root.render(
          createElement(HighlightHeatmap, {
            articleId: 'article-1' as Id<'articles'>,
            embedded: true,
          })
        )
      )
      return host.querySelector('.highlight-empty p')?.textContent
    }
    expect(await emptyHeadline(true)).toBe(
      'No highlighted passages supported yet'
    )
    // The read stopped at its bound with only unpaid rows: older paid tips
    // may exist, so the panel does not say there are none.
    expect(await emptyHeadline(false)).toBe(
      'Some tips could not be counted right now.'
    )
  })

  it('the lower bound is text in the accessible content, not hidden', async () => {
    await heatmap(false)
    for (const strong of host.querySelectorAll(
      '.highlight-heatmap-summary strong'
    )) {
      expect(strong.closest('[aria-hidden="true"]')).toBeNull()
      expect(strong.textContent).toMatch(/^At least /)
    }
  })
})
