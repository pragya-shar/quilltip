// @vitest-environment happy-dom
// The article panel's tip figures (#712): exact below the read bound, "At
// least" above it, and the money line labelled as tipped (gross), not earned.
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Only the Article Stats section is under test: the accordion shows its
// content, and the other sections render nothing.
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
vi.mock('@/components/highlights/HighlightHeatmap', () => ({
  HighlightHeatmap: () => null,
}))
vi.mock('@/components/highlights/HighlightNotes', () => ({
  HighlightNotes: () => null,
}))
vi.mock('@/components/articles/ArticleStorageSection', () => ({
  ArticleStorageSection: () => null,
}))
vi.mock('@/components/articles/ArticleEngagementSkeleton', () => ({
  NftSidebarSkeleton: () => null,
}))

const { ArticleDetailsPanel } =
  await import('../../components/articles/ArticleDetailsPanel')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'TESTNET')
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllEnvs()
})

function renderPanel(tipStats: {
  count: number
  total?: number
  complete: boolean
}) {
  act(() => {
    root.render(
      createElement(ArticleDetailsPanel, {
        articleId: 'a1' as never,
        articleTitle: 'Words',
        articleSlug: 'words',
        authorId: 'u1' as never,
        tocHeadings: [],
        highlights: [],
        tipsByHighlight: {},
        tipStats,
      })
    )
  })
}

/** The Article Stats rows as a screen reader reads them: label, then value. */
function statRows(): string[][] {
  const section = [...container.querySelectorAll('h4')].find((h) =>
    h.textContent?.includes('Article Stats')
  )
  expect(section).toBeDefined()
  const rows = section!.parentElement!.querySelectorAll('.reader-stats > div')
  return [...rows].map((row) =>
    [...row.querySelectorAll('span')].map((span) => span.textContent ?? '')
  )
}

describe('article panel tip figures (#712)', () => {
  it('shows exact figures when the read is complete', () => {
    renderPanel({ count: 5, total: 1.1, complete: true })
    expect(statRows()).toEqual([
      ['Total Tips', '5'],
      ['Total tipped (testnet)', '$1.10'],
    ])
    expect(container.textContent).not.toMatch(/earned/i)
    expect(container.textContent).not.toContain('At least')
  })

  it('shows both figures as a lower bound above the read bound', () => {
    renderPanel({ count: 2000, total: 20, complete: false })
    expect(statRows()).toEqual([
      ['Total Tips', 'At least 2000'],
      ['Total tipped (testnet)', 'At least $20.00'],
    ])
    // The words a screen reader reads, in order, with the bound before
    // each figure.
    const section = container.querySelector('.reader-stats')!
    expect(section.textContent).toBe(
      'Total TipsAt least 2000Total tipped (testnet)At least $20.00'
    )
  })

  it('shows a reader the count and no amount (#1021)', () => {
    // The article read sends `total` to the writer only.
    renderPanel({ count: 5, complete: true })
    expect(statRows()).toEqual([['Total Tips', '5']])
    expect(container.textContent).not.toContain('$')
    expect(container.textContent).not.toContain('Total tipped')
  })
})
