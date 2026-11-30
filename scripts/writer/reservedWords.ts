import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { REDIRECTS, makeRedirector } from '../../lib/routing/redirects'
import { RESERVED_SEGMENTS } from '../../lib/routing/segments'

const root = path.resolve(__dirname, '../..')

/** A directory that serves something: a page or a route handler below it. */
function serves(dir: string): boolean {
  return readdirSync(dir).some((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return serves(full)
    return /^(page|route)\.(tsx?|jsx?)$/.test(name)
  })
}

/** Top-level URL segments that serve a page or a route handler. */
function topSegments(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (!statSync(full).isDirectory()) return []
    if (/^\(.*\)$/.test(name)) return topSegments(full)
    if (/^[[_@]/.test(name)) return []
    return serves(full) ? [name] : []
  })
}

const redirected = makeRedirector(REDIRECTS)

/**
 * Reserved words with no page of their own and no redirect of their own,
 * read from the reserved list, the route tree and the redirect table: the
 * words that reach the writer page.
 */
export function reservedWordsWithoutPage(): string[] {
  const routes = new Set(topSegments(path.join(root, 'app')))
  return [...RESERVED_SEGMENTS]
    .filter((word) => !routes.has(word))
    .filter((word) => !redirected(new URL(`/${word}`, 'http://x')))
    .sort()
}
