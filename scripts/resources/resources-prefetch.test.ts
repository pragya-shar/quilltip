// @vitest-environment node
/**
 * The resource pages never prefetch a page the old layout still serves:
 * their links are rendered against the real route tree, and every link in
 * components/resources and the resource routes decides its prefetch by the
 * shell's rule (lib/routing/legacyRoutes.ts).
 */
import { readFileSync, readdirSync } from 'node:fs'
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
  expect(render('/wallet/practice')).toContain('data-prefetch="false"')
  expect(render('/tomas')).toContain('data-prefetch="false"')
})

test('a link to a page of the application keeps the default', () => {
  for (const href of ['/', '/privacy', '/terms', '/support', '/shelf'])
    expect(render(href), href).toContain('data-prefetch="undefined"')
})

test('every resources link decides its prefetch by the shell’s rule', () => {
  const files = [
    ...readdirSync(path.join(root, 'components/resources'))
      .filter((f) => f.endsWith('.tsx'))
      .map((f) => path.join(root, 'components/resources', f)),
    ...['support', 'contact', 'privacy', 'terms'].map((page) =>
      path.join(root, 'app/(app)/(public)', page, 'page.tsx')
    ),
  ]
  const missing: string[] = []
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    if (!text.includes("from 'next/link'")) continue
    const links = text.match(/<Link\b/g)?.length ?? 0
    const decided = text.match(/prefetch=\{prefetchFor\(/g)?.length ?? 0
    if (decided < links)
      missing.push(
        `${path.relative(root, file)}: ${links - decided} of ${links}`
      )
  }
  expect(missing).toEqual([])
})
