// @vitest-environment happy-dom
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NftCard } from '../../components/nft/NftCard'
import { readCover } from '../../components/read/readModel'
import { CoverThumb } from '../../components/write/sheets/CoverThumb'
import { shownExtras } from '../../lib/drafts/publishExtras'
import { shownCoverImage } from '../../lib/tiptap/articleImage'
import {
  deploymentSources,
  safeImageSrc,
} from '../../lib/tiptap/sanitizeReadingDoc'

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

  it.each([
    own,
    `${OWN}/api/storage/a?w=200`,
    otherConvex,
    'https://someone-else-456.convex.site/cover.png',
    'https://images.unsplash.com/photo-1?w=800',
    'https://tracker.example/cover.png',
    'data:image/png;base64,AAAA',
    '',
    '   ',
  ])(
    'the Publish sheet shows the cover %j exactly as the article page would',
    (cover) => {
      // The sheet's rule (components/write/sheets/PublishSheet): the shown
      // cover (`shownExtras`), then the reading image rule.
      const shown = shownExtras({ coverImage: cover }).cover
      const sheet = shown ? safeImageSrc(shown, deploymentSources()) : null
      expect(sheet).toBe(readCover(cover))
      const html = renderToStaticMarkup(
        createElement(CoverThumb, { src: sheet })
      )
      if (sheet) expect(html).toContain(`src="${sheet.replace(/&/g, '&amp;')}"`)
      else expect(html).not.toContain('<img')
      expect(html).not.toContain('someone-else-456')
    }
  )

  it('the Publish sheet takes its cover through that rule', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const sheet = readFileSync(
      join(__dirname, '../../components/write/sheets/PublishSheet.tsx'),
      'utf8'
    )
    expect(sheet).toContain('safeImageSrc(publish.cover, deploymentSources())')
    expect(sheet).toContain('<CoverThumb src={coverShown} />')
    const hook = readFileSync(
      join(__dirname, '../../hooks/write/usePublish.ts'),
      'utf8'
    )
    expect(hook).toContain('shownExtras(')
  })
})
