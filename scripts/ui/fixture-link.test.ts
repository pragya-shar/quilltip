// @vitest-environment happy-dom
/**
 * The `next/link` stand-in of the fixture bundles and unit tests
 * (e2e/fixtures/nft/link.tsx). Link's own options, such as #630's
 * `prefetch={false}`, must not reach the `<a>`: in the fixtures' development
 * build React logs an error for each one, and the presentation suite fails
 * on any console error. Every place that stands in for `next/link` uses this
 * one stub.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { format } from 'node:util'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FixtureLink, { NEXT_LINK_ONLY_PROPS } from '../../e2e/fixtures/nft/link'

const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
g.IS_REACT_ACT_ENVIRONMENT = true

const repo = path.resolve(import.meta.dirname, '../..')
const STUB = 'e2e/fixtures/nft/link.tsx'

/** Link props that are also anchor props; the stub passes these on. */
const ANCHOR_PROPS = new Set([
  'href',
  'onClick',
  'onMouseEnter',
  'onTouchStart',
])

/** Link's own props, read from the installed Next's type declarations. */
function nextLinkOnlyProps() {
  const names = new Set<string>()
  for (const file of ['client/link.d.ts', 'client/app-dir/link.d.ts']) {
    const source = readFileSync(
      path.join(repo, 'node_modules/next/dist', file),
      'utf8'
    )
    const block = source.match(/type InternalLinkProps = \{\n([\s\S]*?)\n\};/)
    if (!block) throw new Error(`No InternalLinkProps in next/dist/${file}`)
    for (const [, name] of block[1]!.matchAll(/^ {4}(\w+)\??:/gm))
      if (name && !ANCHOR_PROPS.has(name)) names.add(name)
  }
  return [...names].sort()
}

/** A value of each Link option, as a page would pass it. */
const VALUES: Record<string, unknown> = {
  as: '/writer',
  replace: true,
  scroll: false,
  shallow: true,
  passHref: true,
  prefetch: false,
  unstable_dynamicOnHover: true,
  locale: false,
  legacyBehavior: false,
  onNavigate: () => {},
  transitionTypes: ['slide'],
}

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('the fixture next/link stub', () => {
  it('takes every Link option off before the <a>, without a React error', () => {
    const options = nextLinkOnlyProps()
    expect(options.length).toBeGreaterThan(0)
    const missing = options.filter((name) => !(name in VALUES))
    expect(missing, 'give each new Link option a value here').toEqual([])

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    act(() => {
      root!.render(
        createElement(
          FixtureLink,
          {
            href: '/writer/article',
            className: 'card-link',
            'aria-label': 'Read more',
            ...Object.fromEntries(options.map((name) => [name, VALUES[name]])),
          },
          'Read more'
        )
      )
    })

    expect(errors.mock.calls.map((call) => format(...call))).toEqual([])
    const anchor = container.querySelector('a')!
    const attributes = anchor.getAttributeNames()
    for (const name of options)
      expect(attributes, name).not.toContain(name.toLowerCase())
    // Anchor props still reach the <a>.
    expect(anchor.getAttribute('href')).toBe('/writer/article')
    expect(anchor.className).toBe('card-link')
    expect(anchor.getAttribute('aria-label')).toBe('Read more')
  })

  it("lists exactly Link's own props in the installed Next", () => {
    expect([...NEXT_LINK_ONLY_PROPS].sort()).toEqual(nextLinkOnlyProps())
  })
})

/** Every file under e2e/ and scripts/ (no dependencies). */
function sources(dir: string): string[] {
  return readdirSync(path.join(repo, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      const relative = path.join(dir, entry.name)
      if (entry.isDirectory())
        return entry.name === 'node_modules' ? [] : sources(relative)
      return /\.(m?[jt]sx?)$/.test(entry.name) ? [relative] : []
    }
  )
}

/**
 * The file a stand-in resolves next/link to, from its text:
 * `path.join(import.meta.dirname, '<relative>')`, `path.join(root, '<path>')`
 * or `import('<relative>')`.
 */
function resolvedTarget(file: string, target: string) {
  const here = target.match(/import\.meta\.dirname,\s*['"]([^'"]+)['"]/)
  if (here) return path.join(path.dirname(file), here[1]!)
  const fromRoot = target.match(/\(root,\s*['"]([^'"]+)['"]/)
  if (fromRoot) return path.normalize(fromRoot[1]!)
  const imported = target.match(/import\(\s*['"]([^'"]+)['"]\s*\)/)
  if (imported) {
    const resolved = path.join(path.dirname(file), imported[1]!)
    return /\.[jt]sx?$/.test(resolved) ? resolved : `${resolved}.tsx`
  }
  return `(not a path: ${target.trim()})`
}

const standIns = [...sources('e2e'), ...sources('scripts')].flatMap((file) => {
  const source = readFileSync(path.join(repo, file), 'utf8')
  const found: [string, string][] = []
  // A Bun.build resolve hook for next/link in a fixture server.
  for (const match of source.matchAll(
    /filter:\s*\/\^next\\\/link\$\/\s*\}\s*,\s*\(\)\s*=>\s*\(\{\s*path:\s*([^\n]+)/g
  ))
    found.push([file, resolvedTarget(file, match[1]!)])
  // A vitest module mock of next/link.
  for (const match of source.matchAll(
    /vi\.mock\(\s*['"]next\/link['"]\s*,([^\n]+)/g
  ))
    found.push([file, resolvedTarget(file, match[1]!)])
  return found
})

describe('every next/link stand-in', () => {
  it('finds the fixture servers and unit mocks', () => {
    const files = new Set(standIns.map(([file]) => file))
    expect(files).toContain('e2e/fixtures/nft/server.mjs')
    expect(files).toContain('e2e/fixtures/recovery/server.mjs')
    expect(files).toContain('scripts/article-content/article-covers.test.tsx')
  })

  it.each(standIns)('%s resolves next/link to the shared stub', (_, target) => {
    expect(target).toBe(STUB)
  })

  it('finds no other next/link stub file', () => {
    const stubs = sources('e2e').filter((file) => {
      if (file === STUB) return false
      const source = readFileSync(path.join(repo, file), 'utf8')
      return /export default function \w*Link\b/.test(source)
    })
    expect(stubs).toEqual([])
  })
})
