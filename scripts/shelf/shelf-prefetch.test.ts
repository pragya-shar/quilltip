// @vitest-environment node
/**
 * The Shelf never prefetches an article on render (its rows open articles,
 * old pages or pages behind the route check): its links go through the
 * shell's AppLink, which draws a plain link to a page the old layout
 * serves, so a click is one document load and nothing is prefetched. Each
 * row is rendered against the real route tree and
 * every link is checked; scripts/system/legacy-routes.test.ts holds every
 * surface to AppLink.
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

vi.mock('next/navigation', () => ({
  useRouter: () => ({ prefetch: () => {} }),
}))

const root = path.resolve(__dirname, '../..')
const tree = legacyRouteTree(path.join(root, 'app/(legacy)'))

let markup = ''
beforeAll(async () => {
  vi.stubEnv('NEXT_PUBLIC_LEGACY_ROUTES', JSON.stringify(tree))
  vi.resetModules()
  const { ReadingSection } = await import('@/components/shelf/ReadingSection')
  const { KeptSection } = await import('@/components/shelf/KeptSection')
  const now = Date.UTC(2026, 10, 28)
  markup = renderToStaticMarkup(
    createElement('div', null, [
      createElement(ReadingSection, {
        key: 'reading',
        now,
        onRemove: () => {},
        places: [
          {
            articleId: 'placefixture0001',
            href: '/priya/notes-on-a-borrowed-kitchen',
            title: 'Notes on a borrowed kitchen',
            sentence: 'She said a recipe was a rumour about a dish.',
            percent: 0.46,
            updatedAt: now - 1000,
            finished: false,
          },
        ] as never,
      }),
      createElement(KeptSection, {
        key: 'kept',
        now,
        onRemove: () => {},
        view: {
          status: 'ready',
          canLoadMore: false,
          loadingMore: false,
          loadMore: () => {},
          items: [
            {
              id: 'keptfixture0001',
              text: 'He kept it so the dark would know someone was awake.',
              href: '/noor/ras-al-hadd?highlight=keptfixture0001',
              articleTitle: 'The last keeper',
              writer: 'Noor',
              at: now - 1000,
            },
          ],
        } as never,
      }),
    ])
  )
})

test('a rendered Shelf prefetches none of the pages it links', () => {
  const pages = [...markup.matchAll(/<a\b[^>]*>/g)]
    .map((m) => ({
      href: /href="([^"]*)"/.exec(m[0])?.[1] ?? '',
      prefetch: /data-prefetch="([^"]*)"/.exec(m[0])?.[1] ?? 'none',
    }))
    .filter((link) => link.href.startsWith('/'))
  expect(pages.map((p) => p.href)).toEqual([
    '/priya/notes-on-a-borrowed-kitchen',
    '/noor/ras-al-hadd?highlight=keptfixture0001',
  ])
  // A plain link (a page the old layout serves) or next/link with
  // prefetch off (a page in this shell): nothing is prefetched on render.
  for (const link of pages)
    expect(['none', 'false'], link.href).toContain(link.prefetch)
})
