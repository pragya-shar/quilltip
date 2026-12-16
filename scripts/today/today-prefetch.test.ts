// @vitest-environment node
/**
 * Today never prefetches a page the old layout still serves, or a writer or
 * an article behind the route check, on render: its links go through the
 * shell's AppLink (lib/routing/legacyRoutes.ts decides), which draws a plain
 * link to a page the old layout serves, so a click is one document load and
 * nothing is prefetched. Here Today is
 * rendered against the real route tree and every link it draws is checked;
 * scripts/system/legacy-routes.test.ts holds every surface to AppLink.
 */
import path from 'node:path'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, expect, test, vi } from 'vitest'
import { legacyRouteTree } from '@/lib/routing/legacyRouteTree'

// next/link as a plain link that writes down the prefetch it was given.
vi.mock('next/link', () => ({
  default: ({
    href,
    prefetch,
    children,
    ...rest
  }: {
    href: string
    prefetch?: boolean
    children: ReactNode
  }) =>
    createElement(
      'a',
      { ...rest, href, 'data-prefetch': String(prefetch) },
      children
    ),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ prefetch: () => {} }),
}))

const root = path.resolve(__dirname, '../..')
const tree = legacyRouteTree(path.join(root, 'app/(legacy)'))

let markup = ''
beforeAll(async () => {
  // The shell reads the route tree from the build's environment.
  vi.stubEnv('NEXT_PUBLIC_LEGACY_ROUTES', JSON.stringify(tree))
  vi.resetModules()
  const { TodayOpening } = await import('@/components/today/TodayOpening')
  const { MoreToday } = await import('@/components/today/MoreToday')
  const author = { name: 'Tomás Reyes', username: 'tomas' }
  markup = renderToStaticMarkup(
    createElement('div', null, [
      createElement(TodayOpening, {
        key: 'opening',
        article: {
          articleId: 'k57d0z3h2q8n4m6r9t1v5w7x2y3z4a6b',
          title: 'What the ledger kept',
          href: '/tomas/what-the-ledger-kept',
          readMoreHref: '/tomas/what-the-ledger-kept#s-7-0',
          author,
          publishedAt: Date.UTC(2026, 10, 26),
          readMinutes: 6,
          paragraphs: ['One.', 'Two.'],
          continues: true,
          peek: 'Three.',
          minutesLeft: 4,
          shorter: [
            {
              words: 0,
              readMoreHref: '/tomas/what-the-ledger-kept#s-0-0',
              minutesLeft: 6,
              peek: 'One.',
            },
          ],
        } as never,
      }),
      createElement(MoreToday, {
        key: 'more',
        items: [
          {
            articleId: 'k97x8w7v6t5s4r3q2p1n0m9j8h7g6f5e',
            title: 'Noon',
            href: '/ama/noon',
            first: 'A city that sleeps at noon.',
            author: { name: 'Ama', username: 'ama' },
            readMinutes: 3,
          },
        ] as never,
      }),
    ])
  )
})

test('an earlier opening still renders its paragraphs, and its Read more opens the article at the top', async () => {
  const { TodayOpening } = await import('@/components/today/TodayOpening')
  const html = renderToStaticMarkup(
    createElement(TodayOpening, {
      article: {
        articleId: 'test-article',
        title: 'Morning at the station',
        href: '/ada/morning',
        readMoreHref: '/ada/morning#s-2-0',
        author: { name: 'Ada', username: 'ada' },
        publishedAt: Date.UTC(2026, 10, 28),
        readMinutes: 4,
        paragraphs: ['The train came early.'],
        continues: true,
        peek: 'At the platform',
        minutesLeft: 3,
      },
    })
  )
  expect(html).toContain('The train came early.')
  expect(html).toContain('At the platform')
  expect(html).toContain('href="/ada/morning"')
  expect(html).not.toContain('#s-')
  expect(html).toContain('Read more: Morning at the station')
  expect(html).not.toContain('data-fits=')
})

test('a malformed list of shorter openings renders the full opening alone', async () => {
  const { TodayOpening } = await import('@/components/today/TodayOpening')
  const article = {
    articleId: 'test-article',
    title: 'Morning at the station',
    href: '/ada/morning',
    readMoreHref: '/ada/morning#s-2-0',
    author: { name: 'Ada', username: 'ada' },
    publishedAt: Date.UTC(2026, 10, 28),
    readMinutes: 4,
    paragraphs: ['The train came early.'],
    continues: true,
    peek: 'At the platform',
    minutesLeft: 3,
  }
  for (const shorter of ['level', { words: 3 }, 7]) {
    const html = renderToStaticMarkup(
      createElement(TodayOpening, { article: { ...article, shorter } as never })
    )
    expect(html).toContain('The train came early.')
    expect(html).not.toContain('data-fits=')
  }
  // A level whose link leaves this article is dropped; the others stay.
  const html = renderToStaticMarkup(
    createElement(TodayOpening, {
      article: {
        ...article,
        shorter: [
          {
            words: 3,
            readMoreHref: '/eve/other#s-1-0',
            minutesLeft: 3,
            peek: '',
          },
          {
            words: 2,
            readMoreHref: '/ada/morning#s-1-0',
            minutesLeft: 3,
            peek: '',
          },
        ],
      } as never,
    })
  )
  expect(html).not.toContain('/eve/other')
  expect(html).toContain('data-fits="1"')
  expect(html).toContain('href="/ada/morning"')
  expect(html).not.toContain('#s-')
})

test('a level that links to the article itself is kept; one from another site or with a broken field is not', async () => {
  const { TodayOpening } = await import('@/components/today/TodayOpening')
  const article = {
    articleId: 'test-article',
    title: 'Morning at the station',
    href: '/ada/morning',
    readMoreHref: '/ada/morning',
    author: { name: 'Ada', username: 'ada' },
    publishedAt: Date.UTC(2026, 10, 28),
    readMinutes: 4,
    paragraphs: ['The train came early and the platform was empty.'],
    continues: true,
    peek: 'At the platform',
    minutesLeft: 3,
  }
  const level = {
    words: 4,
    ellipsis: true,
    readMoreHref: '/ada/morning',
    minutesLeft: 3,
    peek: 'early and the',
  }
  const render = (over: object) =>
    renderToStaticMarkup(
      createElement(TodayOpening, { article: { ...article, ...over } as never })
    )
  // The one-paragraph opening: every level goes to the article's top.
  expect(render({ shorter: [level] })).toContain('data-fits="1"')
  // A protocol-relative article link keeps no level.
  const offSite = render({
    href: '//elsewhere.example',
    shorter: [{ ...level, readMoreHref: '//elsewhere.example#s-0-0' }],
  })
  expect(offSite).not.toContain('data-fits=')
  expect(offSite).not.toContain('//elsewhere.example#s-0-0')
  // A field of the wrong kind drops the level and throws nothing.
  for (const broken of [{ peek: { a: 1 } }, { words: '2' }, { words: 0 }])
    expect(render({ shorter: [{ ...level, ...broken }] })).not.toContain(
      'data-fits='
    )
})

test('the old layout serves the dashboard, and writers moved to the new app', () => {
  expect(tree.writer).toBe(false)
  expect(tree.segments).toContain('dashboard')
})

test('a rendered Today links the writer page and articles through next/link, never prefetched', () => {
  const links = [...markup.matchAll(/<a\b[^>]*>/g)].map((m) => m[0])
  const pages = links
    .map((tag) => ({
      href: /href="([^"]*)"/.exec(tag)?.[1] ?? '',
      prefetch: /data-prefetch="([^"]*)"/.exec(tag)?.[1] ?? 'none',
    }))
    .filter((link) => link.href.startsWith('/'))
  const by = (href: string) => pages.find((p) => p.href === href)
  // The writer's page is the new app's: next/link, never prefetched.
  expect(by('/tomas')?.prefetch).toBe('false')
  // Read more and the article in More to read are the new app's article
  // view: next/link, so no full page load, and never prefetched.
  for (const href of ['/tomas/what-the-ledger-kept', '/ama/noon'])
    expect(by(href)?.prefetch, href).toBe('false')
})

test('the opening’s Read more is named after its article, in one hidden span', () => {
  // Screen readers hear "Read more: {title}", like the list's links; the
  // visible "Read more" is hidden from them, so no space slips in before
  // the colon.
  expect(markup).toContain(
    '<span aria-hidden="true">Read more</span><span class="qt-visually-hidden">Read more: What the ledger kept</span>'
  )
})
