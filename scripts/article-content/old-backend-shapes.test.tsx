// @vitest-environment happy-dom
// The reader screens against the responses of the backend before #1021,
// which sent amounts to every caller: the article stats `total`, the passage
// stats with numbers in every amount field, and the mint progress `total` and
// `remaining` to readers too. While a client ships before its backend, a
// reader sees the amounts that backend sends, as before, and nothing breaks.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

/** `highlightTips.getArticleStats` as the earlier backend returned it. */
const earlierPassageStats = {
  totalTips: 3,
  totalAmountCents: 125,
  totalAmountUsd: 1.25,
  uniqueTippers: 2,
  topHighlights: [
    {
      highlightId: 'h2',
      text: 'Every sentence should earn its place.',
      startOffset: 0,
      endOffset: 37,
      totalAmountCents: 100,
      tipCount: 1,
      grossBaseUnits: {},
    },
    {
      highlightId: 'h1',
      text: 'The words we keep.',
      startOffset: 0,
      endOffset: 18,
      totalAmountCents: 25,
      tipCount: 2,
      grossBaseUnits: {},
    },
  ],
  byVersion: { v1: 3, v2: 0 },
  grossBaseUnits: {},
  complete: true,
}

vi.mock('@/hooks/convex', () => ({
  useArticleHighlightTipStats: () => earlierPassageStats,
}))
vi.mock('@/components/highlights/highlights.css', () => ({}))
vi.mock('../../components/payments/payments.css', () => ({}))
vi.mock('../../components/payments/testnet-label.css', () => ({}))
vi.mock('../../components/nft/nft.css', () => ({}))
vi.mock('@/components/ui/accordion', () => {
  const pass = ({ children }: { children?: ReactNode }) =>
    createElement('div', null, children)
  return {
    Accordion: pass,
    AccordionItem: pass,
    AccordionTrigger: pass,
    AccordionContent: pass,
  }
})
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/articles/ShareButtons', () => ({ default: () => null }))
vi.mock('@/components/articles/ArticleTableOfContents', () => ({
  ArticleTableOfContents: () => null,
}))
vi.mock('@/components/nft/NFTIntegration', () => ({
  NFTIntegration: () => null,
}))
vi.mock('@/components/articles/ArticleStorageSection', () => ({
  ArticleStorageSection: () => null,
}))

const { ArticleDetailsPanel } =
  await import('../../components/articles/ArticleDetailsPanel')
const { passageTipsByHighlight } =
  await import('../../lib/highlights/passageTips')
const { deriveNftPanel } = await import('../../lib/nft/v2-flow')
const { ProgressView } = await import('../../components/nft/v2/ProgressView')

const text = (html: string) => html.replace(/<[^>]+>/g, ' ')

describe('the reader screens against the earlier backend (#1021)', () => {
  it('the article details show the figures that backend sends', () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'TESTNET')
    const html = renderToStaticMarkup(
      createElement(ArticleDetailsPanel, {
        articleId: 'a1' as never,
        articleTitle: 'Words',
        articleSlug: 'words',
        authorId: 'u1' as never,
        currentUserId: 'u2' as never,
        tocHeadings: [],
        highlights: [
          {
            _id: 'n1',
            highlightId: 'h1',
            userId: 'u3',
            userName: 'Reader One',
            text: 'The words we keep.',
            note: 'A note.',
            isPublic: true,
            createdAt: Date.UTC(2026, 10, 30),
          },
        ] as never,
        tipsByHighlight: passageTipsByHighlight(earlierPassageStats),
        // `articles.getArticleBySlug` `tipStats` from the earlier backend.
        tipStats: { count: 5, total: 7.5, complete: true },
      })
    )
    const shown = text(html)
    // Article stats: count and total.
    expect(shown).toContain('Total Tips')
    expect(shown).toContain('$7.50')
    // Heatmap: the total, each passage's amount, bars by amount.
    expect(shown).toContain('$1.25')
    expect(shown).toContain('≈ $1.00, testnet, no real value')
    expect(shown).toContain('Relative tip amount')
    expect(html).toContain(
      '100% of the most supported passage&#x27;s tip amount'
    )
    // Notes: the count and the amount.
    expect(shown).toMatch(/2 tips · \$\s*0\.25/)
    expect(shown).not.toContain('NaN')
    vi.unstubAllEnvs()
  })

  it('the NFT panel shows the figures that backend sends to a reader', () => {
    // `nftsV2.getMintProgress` from the earlier backend: total for everyone.
    const panel = deriveNftPanel({
      v2Enabled: true,
      progress: {
        state: 'NOT_MINTED',
        thresholdToken: 'CDLZ',
        threshold: '500000000',
        total: '187500000',
        remaining: '312500000',
        reached: false,
        paused: false,
        tokenId: null,
        nftId: null,
        ownerAddress: null,
      },
      record: { isMinted: false },
      viewer: {
        signedIn: false,
        isArticleAuthor: false,
        verifiedAddress: null,
      },
      eligibility: null,
    })
    expect(panel).toMatchObject({ kind: 'progress', reached: false })
    if (panel.kind !== 'progress') throw new Error(panel.kind)
    const shown = text(
      renderToStaticMarkup(
        createElement(ProgressView, {
          panel,
          busy: false,
          onMint: () => {},
          onCheckAgain: () => {},
        })
      )
    )
    expect(shown).toContain('18.75')
    expect(shown).toContain('50')
    expect(shown).not.toContain('hasn’t reached the mint threshold yet')
    expect(shown).not.toContain('NaN')
  })
})
