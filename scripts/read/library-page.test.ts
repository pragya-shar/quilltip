// The Quilltip Library: its page, its row on Today and its rows in search.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('@/components/read/read.css', () => ({}))
vi.mock('@/components/texts/texts.css', () => ({}))
// The reader's own rows read the server; this file asks about the page's rows.
vi.mock('@/components/today/ResumeRows', () => ({ ResumeRows: () => null }))
vi.mock('next/link', () => import('../../e2e/fixtures/system/link'))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: () => {}, push: () => {}, prefetch: () => {} }),
  usePathname: () => '/library',
}))

import { SearchResults } from '@/components/search/SearchResults'
import { LibraryTexts } from '@/components/texts/LibraryTexts'
import { TodayView } from '@/components/today/TodayView'
import { LIBRARY_TEXTS } from '@/lib/library/texts'
import { PRIVATE_PATH_PREFIXES, buildSitemap } from '@/lib/seo/sitemapEntries'
import { REDIRECTS } from '@/lib/routing/redirects'

const words = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')

it('lists every text with its author and year, and one link to each', () => {
  const html = renderToStaticMarkup(
    createElement(LibraryTexts, { texts: LIBRARY_TEXTS })
  )
  const text = words(html)
  expect(text).toContain('26 texts in the public domain, chosen by Quilltip.')
  expect(text).toContain('Tips here go to Quilltip, not to the authors.')
  for (const { title, author, year, handle, slug } of LIBRARY_TEXTS) {
    expect(text).toContain(`${title} ${author} · ${year} Read more`)
    expect(html.split(`href="/${handle}/${slug}"`)).toHaveLength(2)
  }
})

it('says how many it lists', () => {
  const html = renderToStaticMarkup(
    createElement(LibraryTexts, { texts: LIBRARY_TEXTS.slice(3) })
  )
  expect(words(html)).toContain('23 texts in the public domain')
  expect(html.match(/Read more: /g)).toHaveLength(23)
})

it('its address is open to all, in the sitemap while it is open, and leads nowhere else', () => {
  expect(PRIVATE_PATH_PREFIXES).not.toContain('/library')
  const listed = (open: boolean) =>
    buildSitemap(null, open).map(({ url }) => new URL(url).pathname)
  expect(listed(true)).toContain('/library')
  expect(listed(false)).not.toContain('/library')
  expect(REDIRECTS.map(({ from }) => from)).not.toContain('/library')
})

const todayPage = (result: object | null) =>
  renderToStaticMarkup(
    createElement(TodayView, {
      data: (result
        ? { status: 'ready', result }
        : { status: 'unreachable' }) as never,
    })
  )
const opening = {
  articleId: 'hello',
  title: 'Hello',
  href: '/ama/hello',
  readMoreHref: '/ama/hello',
  author: { name: 'Ama', username: 'ama' },
  publishedAt: Date.UTC(2026, 11, 20),
  readMinutes: 1,
  minutesLeft: 0,
  paragraphs: ['What is this?'],
  continues: false,
  peek: '',
}
const other = {
  articleId: 'other',
  title: 'Another one',
  first: 'It rained.',
  href: '/noor/another-one',
  author: { name: 'Noor', username: 'noor' },
  readMinutes: 2,
}
const END = 'You are up to date.'
const MORE_COMES = 'New writing arrives through the day.'
const ROW = 'Read more from the Quilltip Library 26 texts in the public domain'
/** The parts of the page, in the order they are read. */
const inOrder = (html: string, ...parts: string[]) => {
  const at = parts.map((part) => words(html).indexOf(part))
  expect(at, parts.join(' | ')).not.toContain(-1)
  expect(at).toEqual([...at].sort((a, b) => a - b))
}

it('Today with one article leads to the Library right under it, and promises nothing', () => {
  const html = todayPage({ opening, more: [], library: true })
  expect(html.match(/href="\/library"/g)).toHaveLength(1)
  inOrder(html, 'What is this?', 'Read more', ROW, END, 'Volunteer')
  expect(words(html)).not.toContain(MORE_COMES)
})

it('Today with more to read leads to the Library after all of it', () => {
  const html = todayPage({ opening, more: [other], library: true })
  expect(html.match(/href="\/library"/g)).toHaveLength(1)
  inOrder(html, 'What is this?', 'It rained.', `${END} ${MORE_COMES}`, ROW)
})

it('Today with no article leads to it after the way to write one', () => {
  const html = todayPage({ opening: null, more: [], library: true })
  expect(html.match(/href="\/library"/g)).toHaveLength(1)
  inOrder(html, 'Write the first article', ROW)
  expect(words(html)).not.toContain(END)
})

it('Today says nothing of a Library that is closed, or that it could not read', () => {
  for (const more of [[], [other]])
    // Closed, or an older backend, which does not say.
    for (const state of [{ library: false }, {}]) {
      const html = todayPage({ opening, more, ...state })
      expect(html).not.toContain('Library')
      expect(words(html)).toContain(`${END} ${MORE_COMES}`)
    }
  for (const result of [
    { opening: null, more: [], library: false },
    { opening: null, more: [] },
    null,
  ])
    expect(todayPage(result)).not.toContain('Library')
})

const found = (part: object) =>
  renderToStaticMarkup(
    createElement(SearchResults, {
      q: 'conrad',
      found: { writers: [], articles: [], incomplete: false, ...part } as never,
    })
  )
const conrad = {
  title: 'Landfalls and Departures',
  author: 'Joseph Conrad',
  href: '/nakamura_camila/landfalls-and-departures',
}

it('search shows a Library text under a heading of its own', () => {
  const html = found({ library: [conrad] })
  expect(words(html).trim()).toBe(
    'From the Quilltip Library Landfalls and Departures Joseph Conrad Read more'
  )
  expect(html).toContain(`href="${conrad.href}"`)
})

it('search that found nothing offers the Library only while it is open', () => {
  const nothing = (library?: [] | null) => {
    const html = found({ library })
    expect(words(html)).toContain('Nothing for “ conrad ”.')
    return html
  }
  expect(nothing([])).toContain('href="/library"')
  // Not open, or an older backend, which does not say.
  expect(nothing(null)).not.toContain('Library')
  expect(nothing()).not.toContain('Library')
})
