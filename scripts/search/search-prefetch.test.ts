// @vitest-environment node
/**
 * Search never prefetches an article on render (its results open articles,
 * old pages or pages behind the route check): its links go through the
 * shell's AppLink. A results page is rendered against the real route tree
 * and its article link is checked; scripts/system/legacy-routes.test.ts
 * holds every surface to AppLink.
 */
import path from 'node:path'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, expect, test, vi } from 'vitest'
import { legacyRouteTree } from '@/lib/routing/legacyRouteTree'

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
vi.mock('next/form', () => ({
  default: ({ children, ...rest }: { children: ReactNode }) =>
    createElement('form', rest, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: () => {}, push: () => {}, prefetch: () => {} }),
  usePathname: () => '/search',
  useSearchParams: () => new URLSearchParams('q=lamp'),
}))

const root = path.resolve(__dirname, '../..')
const tree = legacyRouteTree(path.join(root, 'app/(legacy)'))

let markup = ''
beforeAll(async () => {
  vi.stubEnv('NEXT_PUBLIC_LEGACY_ROUTES', JSON.stringify(tree))
  vi.resetModules()
  const { SearchView } = await import('@/components/search/SearchView')
  markup = renderToStaticMarkup(
    createElement(SearchView, {
      data: {
        status: 'ready',
        q: 'lamp',
        found: {
          writers: [{ name: 'Tomás Reyes', username: 'tomas', href: '/tomas' }],
          articles: [
            {
              articleId: 'k57d0z3h2q8n4m6r9t1v5w7x2y3z4a6b',
              title: 'The lamp on Orchard Street',
              href: '/tomas/the-lamp-on-orchard-street',
              first: 'The lamp came on at six.',
              writer: { name: 'Tomás Reyes', username: 'tomas' },
              readMinutes: 4,
            },
          ],
        },
      } as never,
    })
  )
})

test('a results page prefetches no article and no writer page', () => {
  const link = (href: string) =>
    [...markup.matchAll(/<a\b[^>]*>/g)]
      .map((m) => m[0])
      .find((tag) => tag.includes(`href="${href}"`))
  // Either a plain link (a page an old layout serves: no prefetch at all)
  // or next/link with prefetch off (prefetched only on intent).
  for (const href of ['/tomas/the-lamp-on-orchard-street', '/tomas']) {
    const tag = link(href)
    expect(tag, href).toBeDefined()
    const prefetch = /data-prefetch="([^"]*)"/.exec(tag!)?.[1] ?? 'none'
    expect(['false', 'none'], href).toContain(prefetch)
  }
})
