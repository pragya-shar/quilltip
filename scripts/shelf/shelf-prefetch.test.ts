// @vitest-environment node
/**
 * The Shelf never prefetches a page the old layout still serves (its rows
 * open articles): each row is rendered against the real route tree and
 * every link is checked, and every link in components/shelf decides its
 * prefetch by the shell's rule (lib/routing/legacyRoutes.ts).
 */
import { readdirSync, readFileSync } from 'node:fs'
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

test('a rendered Shelf prefetches no page the old layout serves', () => {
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
  for (const link of pages) expect(link.prefetch, link.href).toBe('false')
})

test('every link the Shelf draws decides its prefetch by the shell’s rule', () => {
  const dir = path.join(root, 'components/shelf')
  const missing: string[] = []
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.tsx'))) {
    const text = readFileSync(path.join(dir, file), 'utf8')
    if (!text.includes("from 'next/link'")) continue
    const links = text.match(/<Link\b/g)?.length ?? 0
    const decided = text.match(/prefetch=\{prefetchFor\(/g)?.length ?? 0
    if (decided < links) missing.push(`${file}: ${links - decided} of ${links}`)
  }
  expect(missing).toEqual([])
})
