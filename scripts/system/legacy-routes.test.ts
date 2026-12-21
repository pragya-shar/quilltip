import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  linkPrefetch,
  prefetchFor,
  servedByLegacy,
  resolvedPath,
  servedByShell,
  shellSegments,
  treeFromEnv,
  type LegacyRouteTree,
} from '@/lib/routing/legacyRoutes'
import { legacyRouteTree } from '@/lib/routing/legacyRouteTree'
import { SURFACE_PACKAGES } from '../eslint/surface-packages.mjs'
import { RESERVED_SEGMENTS } from '@/lib/routing/segments'

const root = path.resolve(__dirname, '../..')

/** Top-level URL segments with pages under a route tree: groups walked
 * through; dynamic, private and parallel segments are not names. */
function topSegments(dir: string): string[] {
  const serves = (at: string): boolean =>
    readdirSync(at).some((name) => {
      const full = path.join(at, name)
      return statSync(full).isDirectory()
        ? serves(full)
        : /^(page|route)\.(tsx?|jsx?)$/.test(name)
    })
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (!statSync(full).isDirectory()) return []
    if (/^\(.*\)$/.test(name)) return topSegments(full)
    if (/^[[_@]/.test(name)) return []
    return serves(full) ? [name] : []
  })
}

describe('links from the shell to legacy pages never prefetch', () => {
  // The rule, against a tree built here: it holds whichever surfaces have
  // replaced which legacy routes.
  const built: LegacyRouteTree = {
    home: true,
    segments: ['articles', 'guide', 'login'],
    writer: true,
  }

  it('turns prefetch off for legacy paths, and only for them', () => {
    for (const href of [
      '/',
      '/articles',
      '/login?returnTo=%2F',
      '/guide#start',
      '/tomas',
      '/tomas/ledger',
      // A handle that starts like a reserved word is still a writer.
      '/apiary',
    ])
      expect(prefetchFor(href, built), href).toBe(false)
    for (const href of [
      '/shelf',
      '/pocket',
      '/system/reading#fn-1',
      '/signin',
      'https://example.org',
      '//x.org',
      '/robots.txt',
    ])
      expect(prefetchFor(href, built), href).toBeUndefined()
  })

  it('lets the shell prefetch what it took over', () => {
    const taken: LegacyRouteTree = { home: false, segments: [], writer: false }
    expect(prefetchFor('/', taken)).toBeUndefined()
    expect(prefetchFor('/articles', taken)).toBeUndefined()
    expect(servedByLegacy('/tomas', taken)).toBe(false)
  })

  it('reads the real tree: every legacy route in it, no shell route', () => {
    const tree = legacyRouteTree(path.join(root, 'app/(legacy)'))
    expect([...tree.segments].sort()).toEqual(
      topSegments(path.join(root, 'app/(legacy)')).sort()
    )
    for (const segment of topSegments(path.join(root, 'app/(app)')))
      expect(tree.segments, segment).not.toContain(segment)
  })

  it("knows every top-level route of the shell as the shell's", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name)
        if (!statSync(full).isDirectory()) return []
        if (/^\(.*\)$/.test(name)) return walk(full)
        return /^[[_@]/.test(name) ? [] : [name]
      })
    const shell = walk(path.join(root, 'app/(app)'))
    const tree = legacyRouteTree(path.join(root, 'app/(legacy)'))
    const own = shellSegments(tree)
    expect(shell.filter((segment) => !own.has(segment))).toEqual([])
    // Never read as a writer's page or as legacy, in any case.
    for (const segment of shell) {
      expect(servedByLegacy(`/${segment}`, tree), segment).toBe(false)
      expect(servedByLegacy(`/${segment.toUpperCase()}`, tree), segment).toBe(
        false
      )
    }
  })

  it('derives the shell segments from the registry', () => {
    const tree: LegacyRouteTree = {
      home: true,
      segments: ['write', 'Settings'],
      writer: true,
    }
    const own = shellSegments(tree)
    for (const segment of RESERVED_SEGMENTS) {
      const legacy = segment === 'write' || segment === 'settings'
      expect(own.has(segment), segment).toBe(!legacy)
      expect(servedByLegacy(`/${segment}`, tree), segment).toBe(legacy)
    }
    expect(servedByLegacy('/Shelf', tree)).toBe(false)
    expect(servedByLegacy('/SETTINGS/x', tree)).toBe(true)
    expect(servedByLegacy('/tomas', tree)).toBe(true)
  })

  // Starts git and reads each file it lists, which a busy machine slows down.
  it(
    'sends every link of the shell and its surfaces through AppLink',
    { timeout: 30_000 },
    () => {
      // The same places as the lint rule in eslint.config.mjs.
      const surfaces = SURFACE_PACKAGES.map((name) => `components/${name}`)
      const files = execFileSync(
        'git',
        ['ls-files', 'system', 'shell', 'app/(app)', ...surfaces],
        {
          cwd: root,
        }
      )
        .toString()
        .split('\n')
        .filter((file) => /\.tsx?$/.test(file))
      const direct = files.filter(
        (file) =>
          file !== 'system/components/AppLink.tsx' &&
          /import\s+Link\b[^;]*from\s+'next\/link'/.test(
            readFileSync(path.join(root, file), 'utf8')
          )
      )
      expect(direct).toEqual([])
    }
  )
})

describe('links to pages behind the route check', () => {
  const shellWriter: LegacyRouteTree = {
    home: false,
    segments: ['articles'],
    writer: false,
  }

  it('never prefetch, even on intent; the shell places as usual; legacy never', () => {
    for (const href of [
      '/tomas',
      '/tomas/ledger',
      '/Tomas',
      '/apiary',
      '/API/x',
    ])
      expect(linkPrefetch(href, shellWriter), href).toBe('never')
    for (const href of ['/', '/shelf', '/pocket', '/write', '/system/reading'])
      expect(linkPrefetch(href, { ...shellWriter, segments: [] }), href).toBe(
        'default'
      )
    expect(linkPrefetch('/articles', shellWriter)).toBe('never')
    expect(
      linkPrefetch('/tomas', { home: true, segments: [], writer: true })
    ).toBe('never')
  })
})

describe('going back after a sign-in: inside the app only to the shell', () => {
  const tree: LegacyRouteTree = {
    home: false,
    segments: ['dashboard', 'write'],
    writer: true,
  }

  it('the shell’s own paths, named by the build, go inside the app', () => {
    for (const href of ['/', '/pocket', '/pocket/', '/shelf?x=1', '/signin#a'])
      expect(servedByShell(href, tree), href).toBe(true)
  })

  it('legacy pages, writers and unknown paths take the full load', () => {
    for (const href of [
      '/dashboard/stats',
      '/write',
      '/tomas',
      '/tomas/an-article',
      '/not-a-reserved-segment',
      '/favicon.ico',
    ])
      expect(servedByShell(href, tree), href).toBe(false)
  })

  it('judges the path the browser will reach, not the text', () => {
    for (const href of [
      '/today/../dashboard/balance',
      '/./dashboard/balance',
      '/pocket/%2e%2e/dashboard/balance',
      '/pocket/%2E%2E/dashboard/balance',
      '/pocket/../tomas/an-article',
    ])
      expect(servedByShell(href, tree), href).toBe(false)
    expect(servedByShell('/dashboard/../pocket', tree)).toBe(true)
    expect(resolvedPath('/today/../dashboard/balance?x=1#y')).toBe(
      '/dashboard/balance?x=1#y'
    )
    expect(resolvedPath('/pocket/%2e%2e/write')).toBe('/write')
    expect(resolvedPath('//evil.example/x')).toBeNull()
    for (const href of [
      '/..//evil.example/x',
      '/%2e%2e//evil.example/x',
      '/a/..//evil.example',
      '/.//evil.example',
      '/.\t.//evil.example',
      '/x\ny',
    ])
      expect(resolvedPath(href), href).toBeNull()
    expect(resolvedPath('https://evil.example/')).toBeNull()
  })

  it('matches as the router does: case kept, one segment, nothing encoded', () => {
    for (const href of [
      '/POCKET',
      '/Shelf',
      '/pocket/x',
      '/pocket/..%2fdashboard',
      '/pocket/..%2Fdashboard',
      '/%70ocket',
    ])
      expect(servedByShell(href, tree), href).toBe(false)
  })

  it('a home the legacy tree serves is not the shell’s', () => {
    expect(servedByShell('/', { ...tree, home: true })).toBe(false)
  })

  it('another site, or no tree from the build, is never the shell’s', () => {
    for (const href of [
      '//evil.example/pocket',
      '/\\evil.example',
      'https://x/',
    ])
      expect(servedByShell(href, tree), href).toBe(false)
    expect(servedByShell('/pocket', null)).toBe(false)
    expect(servedByShell('/', null)).toBe(false)
    expect(treeFromEnv(undefined)).toBeNull()
    expect(treeFromEnv('not json')).toBeNull()
    expect(
      treeFromEnv('{"home":false,"segments":["write"],"writer":true}')
    ).toEqual({ home: false, segments: ['write'], writer: true })
  })
})

describe('the real route tree', () => {
  const tree = legacyRouteTree()

  it("serves a writer's page and an article from the new app", () => {
    // app/(app)/(public)/[username] serves /{handle} and /{handle}/{slug}.
    // Read as legacy, every such link would be a plain link and each one a
    // full page load.
    expect(tree.writer).toBe(false)
    expect(servedByLegacy('/tomas', tree)).toBe(false)
    expect(servedByLegacy('/tomas/', tree)).toBe(false)
    for (const href of [
      '/tomas/the-ledger',
      '/tomas/the-ledger#s-3-1',
      '/tomas/the-ledger?highlight=x',
    ])
      expect(servedByLegacy(href, tree), href).toBe(false)
  })
})
