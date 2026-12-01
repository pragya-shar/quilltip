// @vitest-environment happy-dom
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LibraryView } from '../../components/library/LibraryView'
import { NftCard } from '../../components/nft/NftCard'
import { ProfileNftsTabContent } from '../../components/profile/ProfileNftsTabContent'
import { NO_LONGER_PUBLISHED } from '../../lib/copy/article-state'
import type { Id } from '../../types/convex'

// A row whose article is not published any more names no article (#972): no
// link, the words "No longer published", and what the row stored itself.

vi.mock('next/link', () => import('../../e2e/fixtures/nft/link'))
vi.mock('../../components/nft/nft-card.css', () => ({}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/reader',
  useSearchParams: () => new URLSearchParams(),
}))

const collectibles = vi.hoisted(() => ({
  owned: undefined as unknown,
  minted: undefined as unknown,
}))
vi.mock('@/hooks/convex', () => ({
  useNFTsByOwnerPaginated: () => collectibles.owned,
  useUserMintedNFTsPaginated: () => collectibles.minted,
}))

function render(element: ReactElement) {
  const root = document.createElement('div')
  root.innerHTML = renderToStaticMarkup(element)
  return root
}

/** The link around an element, if there is one. */
const linkAround = (el: Element) => el.closest('a')

describe('LibraryView highlights', () => {
  const view = render(
    createElement(LibraryView, {
      bookmarks: [],
      highlights: [
        {
          _id: 'h-live',
          text: 'A passage still read',
          articleTitle: 'Stored title',
          article: { title: 'Words', slug: 'words', authorUsername: 'writer' },
        },
        {
          _id: 'h-gone',
          text: 'A passage kept from before',
          articleTitle: 'Stored title',
          article: null,
        },
      ],
    })
  )
  const row = (text: string) =>
    [...view.querySelectorAll('.passage-row')].find((r) =>
      r.textContent?.includes(text)
    )!

  it('links a highlight whose article is published, with its current title', () => {
    const live = row('A passage still read')
    expect(live.tagName).toBe('A')
    expect(live.getAttribute('href')).toBe('/writer/words?highlight=h-live')
    expect(live.querySelector('small')?.textContent).toBe('Words')
  })

  it('shows a highlight whose article is not published with the stored title, the label and no link', () => {
    const gone = row('A passage kept from before')
    expect(gone.tagName).toBe('DIV')
    expect(linkAround(gone)).toBeNull()
    expect(gone.querySelector('a')).toBeNull()
    expect(gone.querySelector('small')?.textContent).toBe(
      `Stored title · ${NO_LONGER_PUBLISHED}`
    )
    expect(gone.querySelector('[aria-hidden="true"]')).toBeNull()
  })
})

// A cover the card shows: on this deployment's storage (#615).
const OWN = 'https://own-deployment-123.convex.cloud'
const cover = `${OWN}/api/storage/5c1e2f0a-cover`

const card = (noLongerPublished: boolean) =>
  render(
    createElement(NftCard, {
      title: 'Words',
      slug: 'words',
      authorUsername: 'writer',
      coverImage: cover,
      excerpt: 'An excerpt',
      tokenId: '7',
      footerLabel: 'Owner',
      footerUsername: 'reader',
      noLongerPublished,
    })
  )

describe('NftCard', () => {
  beforeEach(() => vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', OWN))
  afterEach(() => vi.unstubAllEnvs())

  it('links a published article with its title, cover, handle and excerpt', () => {
    const view = card(false)
    const article = view.querySelector('.nft-card-article')!
    expect(article.tagName).toBe('A')
    expect(article.getAttribute('href')).toBe('/writer/words')
    expect(view.querySelector('img')).not.toBeNull()
    expect(view.querySelector('h3')?.textContent).toBe('Words')
    expect(view.textContent).toContain('@writer')
    expect(view.textContent).toContain('An excerpt')
  })

  it('names no article when it is not published: no link, cover, handle or excerpt', () => {
    const view = card(true)
    const article = view.querySelector('.nft-card-article')!
    expect(article.tagName).toBe('DIV')
    expect(article.querySelector('a')).toBeNull()
    expect(view.querySelector('h3')?.textContent).toBe(NO_LONGER_PUBLISHED)
    expect(view.querySelector('img')).toBeNull()
    for (const text of ['Words', '@writer', 'An excerpt', 'Read more']) {
      expect(
        view.querySelector('.nft-card-article')?.textContent
      ).not.toContain(text)
    }
    // The token and its owner stay; the owner's profile link is not the article's.
    expect(view.querySelector('.nft-card-token')?.textContent).toContain('7')
    const owner = view.querySelector('.nft-card-owner a')
    expect(owner?.getAttribute('href')).toBe('/reader')
  })
})

describe('ProfileNftsTabContent', () => {
  const page = (nfts: unknown[]) => ({
    nfts,
    total: nfts.length,
    page: 1,
    limit: 9,
    totalPages: 1,
  })
  const row = (id: string, article: unknown) => ({
    _id: id,
    tokenId: id,
    recordLabel: 'v1 record',
    article,
    minter: { username: 'writer' },
    currentOwnerInfo: { username: 'reader' },
  })
  const published = {
    title: 'Words',
    slug: 'words',
    authorUsername: 'writer',
    excerpt: 'An excerpt',
  }

  it('renders a row the read named no article for as no longer published, in both lists', () => {
    collectibles.owned = page([row('1', published), row('2', null)])
    collectibles.minted = page([row('3', null)])
    const view = render(
      createElement(ProfileNftsTabContent, {
        userId: 'u1' as Id<'users'>,
        username: 'reader',
        nftOwnedPage: 1,
        nftMintedPage: 1,
        isOwnProfile: false,
        displayName: 'Reader',
      })
    )
    const titles = (list: string) =>
      [
        ...view.querySelectorAll(
          `section[aria-labelledby="${list}"] .nft-card`
        ),
      ].map((c) => ({
        title: c.querySelector('h3')?.textContent,
        linked: c.querySelector('.nft-card-article')?.tagName === 'A',
      }))
    expect(titles('owned-nfts')).toEqual([
      { title: 'Words', linked: true },
      { title: NO_LONGER_PUBLISHED, linked: false },
    ])
    expect(titles('minted-nfts')).toEqual([
      { title: NO_LONGER_PUBLISHED, linked: false },
    ])
  })
})
