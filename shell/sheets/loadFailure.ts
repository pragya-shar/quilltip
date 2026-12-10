/**
 * Why a sheet's body is not on screen, as the reader needs to know it:
 * - `offline`: the code did not arrive and the browser has no connection;
 * - `gone`: the code is no longer on the server (404 or 410): this page is
 *   from an earlier version, and only a reload brings the current one;
 * - `network`: the code did not arrive, but the server still has it;
 * - `threw`: the code arrived and the body failed while it drew.
 */
export type FailureKind = 'offline' | 'gone' | 'network' | 'threw'

const CHUNK_MESSAGE =
  /Failed to load chunk|Loading chunk|dynamically imported module|Importing a module script failed|error loading dynamically imported module/i

/** A failure to fetch code: the bundler's own (Turbopack names it
 * ChunkLoadError) or the browser's for a module script. */
export function isChunkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === 'ChunkLoadError' || CHUNK_MESSAGE.test(error.message)
}

/** The code file a chunk error names, as a URL on this origin, or null. */
export function chunkUrl(error: unknown, origin: string): string | null {
  const message = error instanceof Error ? error.message : ''
  const found =
    /(https?:\/\/\S+?\.(?:js|css))\b/.exec(message)?.[1] ??
    /(\/?_next\/\S+?\.(?:js|css))\b/.exec(message)?.[1] ??
    /\b(static\/\S+?\.(?:js|css))\b/.exec(message)?.[1]
  if (!found) return null
  if (/^https?:/.test(found)) return found
  if (found.startsWith('/')) return origin + found
  return `${origin}/${found.startsWith('_next/') ? found : `_next/${found}`}`
}

type Probe = (url: string) => Promise<number>

/** The status a file answers now, uncached; rejects when nothing answers. */
const headStatus: Probe = async (url) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 4_000)
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      cache: 'no-store',
      signal: controller.signal,
    })
    return response.status
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Sorts a failure for the notice. `loadFailed`: the body's code never
 * arrived (its loader rejected), so the failure is the load's, not the
 * body's. Offline only when the browser says so. Otherwise a load failure
 * asks the server for the file the bundler named: gone (404, 410), or
 * anything else (another status, no answer: the connection). With no file
 * named, an online browser gets the connection sentence.
 */
export async function classifyFailure(
  error: unknown,
  {
    loadFailed,
    online = typeof navigator === 'undefined' ? true : navigator.onLine,
    origin = typeof location === 'undefined' ? '' : location.origin,
    probe = headStatus,
  }: {
    loadFailed: boolean
    online?: boolean
    origin?: string
    probe?: Probe
  }
): Promise<FailureKind> {
  if (!loadFailed) return 'threw'
  if (!online) return 'offline'
  const url = chunkUrl(error, origin)
  if (!url) return 'network'
  try {
    const status = await probe(url)
    return status === 404 || status === 410 ? 'gone' : 'network'
  } catch {
    // No answer while the browser says it is online (slow, blocked, a
    // captive portal, a name that does not resolve): not "offline", whose
    // try by itself waits for an `online` event that would not come.
    return 'network'
  }
}

/** A name for the failure that a test's notes can show: the kind (`retry`
 * for the one automatic second try), and the error's own name. */
export function failureName(
  kind: FailureKind | 'retry',
  error: unknown
): string {
  return `${kind}:${error instanceof Error ? error.name : typeof error}`
}

/** The wait before the one automatic second try of code that did not
 * arrive. The bundler has already tried each file twice within about a
 * second; this covers a passing fault a little longer. */
export const SHEET_RETRY_MS = 1_500
