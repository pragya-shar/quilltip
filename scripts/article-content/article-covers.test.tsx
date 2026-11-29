// @vitest-environment happy-dom
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NftCard } from '../../components/nft/NftCard'
import { shownCoverImage } from '../../lib/tiptap/articleImage'

// Cards render outside a Next app here, with a plain link.
vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    prefetch,
    ...props
  }: {
    children: ReactNode
    href: string
    prefetch?: boolean | null
  }) => (void prefetch, createElement('a', { href, ...props }, children)),
}))
// Styles play no part here; the unit config has no CSS pipeline.
vi.mock('../../components/nft/nft-card.css', () => ({}))

const OWN = 'https://own-deployment-123.convex.cloud'
const own = `${OWN}/api/storage/5c1e2f0a-cover`
const otherConvex = 'https://someone-else-456.convex.cloud/api/storage/cover'

beforeEach(() => vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', OWN))
afterEach(() => vi.unstubAllEnvs())

const cards: [string, (cover: string) => ReturnType<typeof createElement>][] = [
  [
    'NftCard',
    (cover) =>
      createElement(NftCard, {
        title: 'Covers of words',
        coverImage: cover,
        tokenId: '1',
        footerLabel: 'Owner',
      }),
  ],
]

describe('article covers (#615)', () => {
  it('a cover from another host counts as no cover', () => {
    expect(shownCoverImage(own)).toBe(own)
    expect(shownCoverImage(otherConvex)).toBeUndefined()
    expect(shownCoverImage('')).toBeUndefined()
    expect(shownCoverImage(null)).toBeUndefined()
  })

  it.each(cards)(
    '%s shows an own-storage cover and no cover from another host',
    (_, card) => {
      const ownHtml = renderToStaticMarkup(card(own))
      expect(ownHtml).toContain(encodeURIComponent(own))
      const otherHtml = renderToStaticMarkup(card(otherConvex))
      expect(otherHtml).not.toContain('someone-else-456')
      expect(otherHtml).not.toContain(encodeURIComponent(otherConvex))
    }
  )

  it('the article page metadata names no cover from another host', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const read = (path: string) =>
      readFileSync(join(__dirname, '../..', path), 'utf8')
    const page = read('app/(app)/(public)/[username]/[slug]/page.tsx')
    expect(page).toContain('const cover = readCover(article.coverImage)')
    expect(page).toContain(
      'const images = cover ? [{ url: cover }] : undefined'
    )
    // The article sent to the page carries no outside cover either, by the
    // same rule (`readCover` starts with `shownCoverImage`).
    const model = read('components/read/readModel.ts')
    expect(model).toContain(
      'coverImage: readCover(article.coverImage, sources),'
    )
    expect(model).toContain('safeImageSrc(shownCoverImage(cover), sources)')
  })

  it('the writing workspace uses the same check', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const workspace = readFileSync(
      join(__dirname, '../../components/editor/WritingWorkspaceView.tsx'),
      'utf8'
    )
    expect(workspace).toContain('if (shownCoverImage(w.coverImage)) {')
    expect(workspace).toContain('{shownCoverImage(w.coverImage) ? (')
  })
})
