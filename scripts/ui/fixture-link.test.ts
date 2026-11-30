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
import ShellFixtureLink from '../../e2e/fixtures/system/link'

const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
g.IS_REACT_ACT_ENVIRONMENT = true

const repo = path.resolve(import.meta.dirname, '../..')
const STUB = 'e2e/fixtures/nft/link.tsx'
/**
 * The shell's fixtures (the new app's pages) share their own stand-in,
 * which also gives `ref` and `useLinkStatus`; it takes Link's options off
 * with the same list (`anchorProps`).
 */
const SHELL_STUB = 'e2e/fixtures/system/link.tsx'
const STUBS = new Set([STUB, SHELL_STUB])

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

describe.each([
  [STUB, FixtureLink],
  [SHELL_STUB, ShellFixtureLink],
] as const)('the fixture next/link stub %s', (_stub, Stub) => {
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
          Stub as typeof FixtureLink,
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
  // The shell's fixture servers: `here` is the server's folder, `system`
  // the system fixture's (e2e/fixtures/system).
  const fromHere = target.match(/\(here,\s*['"]([^'"]+)['"]/)
  if (fromHere) return path.join(path.dirname(file), fromHere[1]!)
  const fromSystem = target.match(/\(system,\s*['"]([^'"]+)['"]/)
  if (fromSystem) return path.join('e2e/fixtures/system', fromSystem[1]!)
  const imported = target.match(/import\(\s*['"]([^'"]+)['"]/)
  if (imported) {
    const resolved = path.join(path.dirname(file), imported[1]!)
    return /\.[jt]sx?$/.test(resolved) ? resolved : `${resolved}.tsx`
  }
  return `(not a path: ${target.trim()})`
}

/** `next/link`, also as a regular expression writes it (`next\/link`). */
const MENTION = /next\\?\/link/

/** Files that mention next/link without standing in for it, and why. */
const NOT_STAND_INS: Record<string, string> = {
  [STUB]: 'the shared stub itself',
  [SHELL_STUB]: "the shell's shared stub itself",
  'e2e/fixtures/you/page.tsx':
    'a comment that points at the stand-ins in its server.mjs',
  'e2e/system-gallery.spec.ts':
    "a comment on the gallery's links, which the system server.mjs stands in for",
  'scripts/ui/fixture-link.test.ts': 'this test',
  'scripts/perf/link-prefetch-guard.ts':
    "the #630 source guard: it reads the app's own next/link imports",
  'scripts/system/legacy-routes.test.ts':
    'reads which pages import next/link, as a source check',
  'scripts/perf/link-prefetch-guard.test.ts':
    'app source text that the #630 guard reads',
}

/**
 * Unit tests that keep their own next/link mock because they read the
 * props Link was given (`prefetch`), which both shared stubs take off.
 */
const OWN_MOCKS: Record<string, string> = {
  'scripts/resources/resources-prefetch.test.ts':
    "reads each Link's prefetch prop",
  'scripts/shelf/shelf-prefetch.test.ts': "reads each Link's prefetch prop",
  'scripts/search/search-prefetch.test.ts': "reads each Link's prefetch prop",
  'scripts/system/app-link.test.ts': "reads AppLink's prefetch prop",
  'scripts/today/today-prefetch.test.ts': "reads each Link's prefetch prop",
}

/** What a file wires next/link to: one target per resolve hook or mock. */
function wiredTargets(file: string, source: string) {
  const targets: string[] = []
  // A Bun.build resolve hook whose filter matches next/link, in any form
  // (`/^next\/link$/`, `/^(next\/link)$/`), over any line breaks.
  for (const match of source.matchAll(
    /filter:\s*\/((?:\\.|[^/\\\n])*)\/[a-z]*\s*\}\s*,\s*\(\)\s*=>\s*\(\{\s*path:\s*([^\n]+)/g
  ))
    if (MENTION.test(match[1]!)) targets.push(resolvedTarget(file, match[2]!))
  // A vitest module mock of next/link, on one line or over several.
  for (const match of source.matchAll(
    /vi\.(?:do)?[mM]ock\(\s*['"]next\/link['"]\s*,\s*([\s\S]*?)\)\s*(?:\n|$)/g
  ))
    targets.push(resolvedTarget(file, match[1]!))
  return targets
}

/**
 * Why a file breaks the rule, or undefined. A file that mentions next/link
 * must wire it to the shared stub, in a form this test reads, or be listed
 * in NOT_STAND_INS. A wiring it cannot read fails, so a new form is caught.
 */
function problem(file: string, source: string) {
  if (!MENTION.test(source) || file in NOT_STAND_INS || file in OWN_MOCKS)
    return undefined
  const targets = wiredTargets(file, source)
  if (targets.length === 0)
    return `${file} mentions next/link, but no resolve hook or vi.mock in it points at ${STUB}`
  const wrong = targets.filter((target) => !STUBS.has(target))
  if (wrong.length)
    return `${file} resolves next/link to ${wrong.join(', ')}, not ${STUB}`
  return undefined
}

const files = [...sources('e2e'), ...sources('scripts')]
const text = (file: string) => readFileSync(path.join(repo, file), 'utf8')

describe('every next/link stand-in', () => {
  it('finds the fixture servers and unit mocks', () => {
    const wired = files.filter((file) => wiredTargets(file, text(file)).length)
    expect(wired).toContain('e2e/fixtures/system/server.mjs')
    expect(wired).toContain('e2e/fixtures/recovery/server.mjs')
    expect(wired).toContain('scripts/article-content/article-covers.test.tsx')
    expect(wired).toContain('scripts/beta/analytics-consent.test.ts')
  })

  it('every file that mentions next/link resolves it to the shared stub', () => {
    const problems = files
      .map((file) => problem(file, text(file)))
      .filter(Boolean)
    expect(problems).toEqual([])
  })

  it('lists only files that still mention next/link', () => {
    for (const file of [
      ...Object.keys(NOT_STAND_INS),
      ...Object.keys(OWN_MOCKS),
    ])
      expect(MENTION.test(text(file)), file).toBe(true)
  })

  it('catches a grouped resolve filter that points at another stub', () => {
    const server = `build.onResolve({ filter: /^(next\\/link)$/ }, () => ({
      path: path.join(import.meta.dirname, 'anchor.tsx'),
    }))`
    expect(problem('e2e/fixtures/new/server.mjs', server)).toContain(
      'e2e/fixtures/new/anchor.tsx'
    )
  })

  it('catches a vi.mock over several lines that is not the stub', () => {
    const test = `vi.mock(
  'next/link',
  () => ({ default: (props) => createElement('a', props) })
)
`
    expect(problem('scripts/new/card.test.ts', test)).toContain(
      'resolves next/link to (not a path'
    )
  })

  it('accepts a vi.mock over several lines that is the stub', () => {
    const test = `vi.mock(
  'next/link',
  () => import('../../e2e/fixtures/nft/link')
)
`
    expect(problem('scripts/new/card.test.ts', test)).toBeUndefined()
  })

  it('catches a mention with no wiring this test can read', () => {
    const server = `build.onResolve({ filter: /^next\\/link$/ }, (args) => {
      return { path: anchorFor(args) }
    })`
    expect(problem('e2e/fixtures/new/server.mjs', server)).toContain(
      'no resolve hook or vi.mock in it points at'
    )
  })

  it('finds no other next/link stub file', () => {
    const stubs = sources('e2e').filter((file) => {
      if (STUBS.has(file)) return false
      return /export default function \w*Link\b/.test(text(file))
    })
    expect(stubs).toEqual([])
  })
})
