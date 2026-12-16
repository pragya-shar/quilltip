/**
 * Which paths the legacy pages (app/(legacy)) still serve, so a link from
 * the new shell to one of them never prefetches: crossing root layouts is
 * a full page load, and a prefetch would only pull the legacy layout's
 * fonts and scripts onto the new page. next.config.ts reads the route tree
 * at build (`legacyRouteTree`) and passes it as NEXT_PUBLIC_LEGACY_ROUTES;
 * `prefetchFor` reads that. With no value (fixtures, tests), nothing is
 * legacy.
 */

import { APP_ROUTE_SEGMENTS, publicContentPath } from './publicContentPath'

export type LegacyRouteTree = {
  /** app/(legacy)/page.tsx serves `/`. */
  home: boolean
  /** Top-level segments with pages under app/(legacy). */
  segments: string[]
  /** app/(legacy)/[username] serves writer pages. */
  writer: boolean
}

const EMPTY: LegacyRouteTree = { home: false, segments: [], writer: false }

/** Whether a path is served by a legacy page. Pure. */
export function servedByLegacy(href: string, tree: LegacyRouteTree): boolean {
  if (!href.startsWith('/') || href.startsWith('//')) return false
  const pathname = href.split(/[?#]/)[0] ?? '/'
  const parts = pathname.split('/').filter(Boolean)
  const first = parts[0]?.toLowerCase()
  if (!first) return tree.home
  if (tree.segments.some((segment) => segment.toLowerCase() === first))
    return true
  // Anything else is a writer's page (`/{handle}`, one segment), or the
  // shell's: a segment the registry reserves (lib/routing/segments) is never
  // a writer, and a deeper path (`/{handle}/{slug}`, an article) is the
  // shell's own. Read as a writer's page, an article link would be a plain
  // link and every Read more a full page load.
  return (
    tree.writer &&
    parts.length === 1 &&
    !first.includes('.') &&
    !APP_ROUTE_SEGMENTS.has(first)
  )
}

/**
 * The shell's own first segments for a tree: every reserved segment the
 * tree does not serve. Derived, so a package that adds a route reserves
 * its segment in its own file and nothing here changes.
 */
export function shellSegments(tree: LegacyRouteTree): ReadonlySet<string> {
  const legacy = new Set(tree.segments.map((segment) => segment.toLowerCase()))
  return new Set([...APP_ROUTE_SEGMENTS].filter((s) => !legacy.has(s)))
}

const RESOLVE_BASE = 'https://shell.invalid'

/**
 * A same-site path as the browser will resolve it: dot segments, encoded
 * dots and doubled slashes resolved, as pathname, search and hash. Null for
 * anything that is not a path on this site, holds a control character, or
 * resolves to a pathname starting "//".
 */
export function resolvedPath(href: string): string | null {
  if (!href.startsWith('/')) return null
  // The URL parser drops tabs and line breaks before it resolves: refused
  // here, so "/.\t./" is never read as "/../".
  for (const char of href) {
    const code = char.charCodeAt(0)
    if (code < 32 || code === 127) return null
  }
  try {
    const url = new URL(href, RESOLVE_BASE)
    if (url.origin !== RESOLVE_BASE) return null
    // "/..//evil.example" resolves to the pathname "//evil.example": as a
    // link, another site.
    if (url.pathname.startsWith('//')) return null
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return null
  }
}

/**
 * Whether the shell itself serves `href`, judged on the path the browser
 * will reach (`resolvedPath`), as the router matches it (case kept): `/`
 * when no legacy page does, or one first segment the registry reserves and
 * the tree does not serve, with nothing below it. A deeper path, an encoded
 * character, a writer's page, an unknown segment or another site is not
 * known to be the shell's, since a path below a shell segment can still be
 * matched by a legacy route. With no tree known (`null`), nothing is.
 */
export function servedByShell(
  href: string,
  tree: LegacyRouteTree | null
): boolean {
  const path = tree ? resolvedPath(href) : null
  if (!tree || !path) return false
  const pathname = path.split(/[?#]/)[0] ?? '/'
  if (pathname.includes('%')) return false
  const parts = pathname.split('/').filter(Boolean)
  if (parts.length === 0) return !tree.home
  if (parts.length > 1) return false
  return shellSegments(tree).has(parts[0]!)
}

/** The build's tree, or null when the build did not pass one. */
export function treeFromEnv(
  raw: string | undefined = process.env.NEXT_PUBLIC_LEGACY_ROUTES
): LegacyRouteTree | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<LegacyRouteTree>
    return {
      home: value.home === true,
      segments: Array.isArray(value.segments) ? value.segments : [],
      writer: value.writer === true,
    }
  } catch {
    return null
  }
}

const KNOWN = treeFromEnv()
const TREE = KNOWN ?? EMPTY

/**
 * Whether this build's shell serves `href`, so a navigation inside the app
 * reaches it with the session the page holds. False for anything the
 * build's tree does not name as the shell's, and for every path when the
 * build passed no tree: those take a full page load.
 */
export function servedByShellHere(href: string): boolean {
  return servedByShell(href, KNOWN)
}

/**
 * Whether a legacy page serves `href` in this build: a link to it from the
 * shell crosses root layouts, so it is a full page load whatever the link
 * does. AppLink then draws a plain link, so the click is one document
 * request and not a client navigation that Next.js turns into one.
 */
export function crossesRootLayout(href: string): boolean {
  return servedByLegacy(href, TREE)
}

/**
 * How a link from the shell prefetches its target (system/components/AppLink):
 * - `never`: a legacy page. Crossing root layouts is a full page load, and a
 *   prefetch would only pull the legacy layout's fonts and scripts here.
 * - `never` too: a page behind the proxy's route check (a writer's page or
 *   an article). A prefetch runs that check and reads the page like a full
 *   load, so a list of them under the pointer would cost a read each: the
 *   click is one client navigation, one route check and one read
 *   (scripts/perf/prefetch-reads.ts).
 * - `default`: the shell's own places (Today, Shelf, Write, the balance),
 *   prefetched as Next.js does.
 */
export type PrefetchPolicy = 'never' | 'default'

export function linkPrefetch(
  href: string,
  tree: LegacyRouteTree = TREE
): PrefetchPolicy {
  if (servedByLegacy(href, tree)) return 'never'
  if (!href.startsWith('/') || href.startsWith('//')) return 'default'
  const pathname = href.split(/[?#]/)[0] ?? '/'
  return publicContentPath(pathname) ? 'never' : 'default'
}

/**
 * The `prefetch` value for a link from the shell: false when a legacy page
 * serves `href` or the route check stands in front of it, otherwise
 * undefined (Next.js's default).
 */
export function prefetchFor(href: string, tree: LegacyRouteTree = TREE) {
  return linkPrefetch(href, tree) === 'default' ? undefined : false
}
