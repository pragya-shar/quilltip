import { readFileSync } from 'fs'
import { join } from 'path'

/**
 * The article route's own static script and style files, as this build
 * emitted them: read once on the server from the route's client-reference
 * manifest, which `next build` writes. Today and the Shelf hand the list to
 * `ArticleRouteWarmup`, which fetches the files when the page is idle, so a
 * tap on an article waits only for the article's payload.
 *
 * The manifest is a build file Next.js does not document. Anything missing
 * or shaped otherwise gives an empty list: nothing is fetched and the page
 * is as before. The production-build check
 * (scripts/perf/article-route-files-check.ts) fails when the list is empty,
 * so a Next.js upgrade that changes the file is seen at once.
 */

/** The route's entry, as the manifest names it. */
export const ARTICLE_ROUTE_ENTRY =
  '[project]/app/(app)/(public)/[username]/[slug]/page'

/** The manifest's place under the build directory. */
export const ARTICLE_ROUTE_MANIFEST = join(
  'server',
  'app',
  '(app)',
  '(public)',
  '[username]',
  '[slug]',
  'page_client-reference-manifest.js'
)

/** At most this many files. */
export const ARTICLE_ROUTE_FILES_MAX = 12

/** A static chunk of this app: same origin, script or style only. */
const STATIC_FILE = /^static\/chunks\/[A-Za-z0-9_-]+\.(js|css)$/

/** The files, as same-origin paths (`/_next/static/chunks/…`), from the
 * manifest's text. Empty when the text is not the expected shape. Pure. */
export function articleRouteFilesFrom(source: string): string[] {
  try {
    // The key is a quoted route path, which has brackets of its own.
    const at = source.search(/__RSC_MANIFEST\["(?:[^"\\]|\\.)*"\]\s*=\s*\{/)
    if (at === -1) return []
    const json = source
      .slice(source.indexOf('{', at))
      .trim()
      .replace(/;\s*$/, '')
    const manifest = JSON.parse(json) as {
      entryJSFiles?: Record<string, unknown>
      entryCSSFiles?: Record<string, unknown>
    }
    const js = manifest.entryJSFiles?.[ARTICLE_ROUTE_ENTRY]
    const css = manifest.entryCSSFiles?.[ARTICLE_ROUTE_ENTRY]
    if (!Array.isArray(js) || !Array.isArray(css)) return []
    const paths = [
      ...css.map((entry: unknown) =>
        entry && typeof entry === 'object'
          ? (entry as { path?: unknown }).path
          : undefined
      ),
      ...js,
    ]
    const files: string[] = []
    for (const path of paths) {
      if (typeof path !== 'string' || !STATIC_FILE.test(path)) continue
      const url = `/_next/${path}`
      if (!files.includes(url)) files.push(url)
    }
    return files.slice(0, ARTICLE_ROUTE_FILES_MAX)
  } catch {
    return []
  }
}

let cached: string[] | null = null

/** The files for this build, read once per server process. Empty when the
 * manifest cannot be read. */
export function articleRouteFiles(
  buildDir: string = join(process.cwd(), '.next')
): string[] {
  if (cached) return cached
  let files: string[] = []
  // `next dev` builds elsewhere (.next/dev); a production build left in
  // .next would name files the dev server does not serve.
  if (process.env.NODE_ENV !== 'production') {
    cached = files
    console.log('article route files: 0')
    return files
  }
  try {
    files = articleRouteFilesFrom(
      readFileSync(join(buildDir, ARTICLE_ROUTE_MANIFEST), 'utf8')
    )
  } catch {
    files = []
  }
  cached = files
  // Once per server process, the count only: on a hosted build the log
  // shows whether the manifest shipped with this route (0: it did not, and
  // nothing is prefetched).
  console.log(`article route files: ${files.length}`)
  return files
}
