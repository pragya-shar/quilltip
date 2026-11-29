// @vitest-environment node
/**
 * The resource pages never prefetch a page the old layout still serves, or
 * a writer on render: their links go through the shell's AppLink, rendered
 * here against the real route tree. scripts/system/legacy-routes.test.ts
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
  }: {
    href: string
    prefetch?: boolean
    children: ReactNode
  }) =>
    createElement('a', { href, 'data-prefetch': String(prefetch) }, children),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ prefetch: () => {} }),
}))

const root = path.resolve(__dirname, '../..')
const tree = legacyRouteTree(path.join(root, 'app/(legacy)'))

let render: (href: string) => string
beforeAll(async () => {
  vi.stubEnv('NEXT_PUBLIC_LEGACY_ROUTES', JSON.stringify(tree))
  vi.resetModules()
  const { ResourceAnchor } =
    await import('@/components/resources/ResourceAnchor')
  render = (href) =>
    renderToStaticMarkup(
      createElement(ResourceAnchor, { link: { label: 'A link', href } })
    )
})

test('a link to a page the old layout serves never prefetches', () => {
  expect(tree.segments).toContain('wallet')
  // A plain link (no next/link, so no prefetch at all).
  for (const href of ['/wallet/practice', '/tomas']) {
    const html = render(href)
    expect(html, href).toContain(`href="${href}"`)
    expect(html, href).not.toContain('data-prefetch')
  }
})

test('a link to a page of the application keeps the default', () => {
  for (const href of ['/', '/privacy', '/terms', '/support', '/shelf'])
    expect(render(href), href).toContain('data-prefetch="undefined"')
})
