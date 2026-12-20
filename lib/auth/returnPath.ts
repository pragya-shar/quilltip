import { getSafeReturnPath } from './safeReturnPath'

const BASE = 'https://quilltip.invalid'

/**
 * Where a person goes back to after signing in: a path on this site and
 * nothing else. Refused, with the fallback returned instead: anything that
 * is not a string, longer than RETURN_PATH_MAX, with control characters,
 * not starting with one "/", starting "//" or "/\" (another host to a
 * browser), carrying a scheme ("https:", "javascript:"), any backslash, a
 * path that resolves, as a browser resolves it, off this site or to a
 * pathname starting "//" ("/..//evil.example", "/%2e%2e//evil.example"),
 * or any of these once its path part is percent-decoded (up to three
 * times, as browsers and servers may decode again; a query or hash is not
 * decoded).
 */
export const RETURN_PATH_MAX = 512

function safeOnce(path: string): boolean {
  if (path.length === 0 || path.length > RETURN_PATH_MAX) return false
  for (const char of path) {
    const code = char.charCodeAt(0)
    if (code < 32 || code === 127) return false
  }
  if (!path.startsWith('/')) return false
  if (path.startsWith('//')) return false
  if (path.includes('\\')) return false
  if (/^\/*[a-z][a-z0-9+.-]*:/i.test(path)) return false
  // Also once resolved: "/..//evil.example" resolves to "//evil.example".
  try {
    const url = new URL(path, BASE)
    return url.origin === BASE && !url.pathname.startsWith('//')
  } catch {
    return false
  }
}

export function sameSitePath(raw: unknown, fallback = '/'): string {
  if (typeof raw !== 'string') return fallback
  const path = raw.trim()
  if (!safeOnce(path)) return fallback
  // Only the path part is decoded again: a query or hash may hold any
  // encoded character ("?q=100%25") without changing where it leads.
  const cut = path.search(/[?#]/)
  let current = cut === -1 ? path : path.slice(0, cut)
  for (let round = 0; round < 4; round += 1) {
    if (!safeOnce(current)) return fallback
    let decoded: string
    try {
      decoded = decodeURIComponent(current)
    } catch {
      return fallback
    }
    if (decoded === current) return path
    current = decoded
  }
  // Still changing after three decodings: refuse rather than guess.
  return fallback
}

/**
 * `path` with the page's fragment (`location.hash`) added, so a sign-in
 * comes back to the linked section. The fragment never decides where the
 * path leads: it is added only to a path both return-path checks accept
 * unchanged and that has no fragment yet, and kept only when the result is
 * still accepted unchanged (no control character or backslash, no space at
 * its end, and within RETURN_PATH_MAX). Otherwise `path` comes back as it
 * was.
 */
export function withFragment(path: string, hash: unknown): string {
  if (typeof hash !== 'string' || hash.length < 2 || !hash.startsWith('#'))
    return path
  const accepted = (value: string) =>
    sameSitePath(getSafeReturnPath(value, ''), '') === value
  if (path.includes('#') || !accepted(path)) return path
  const joined = `${path}${hash}`
  return accepted(joined) ? joined : path
}

/** Whether a same-site path is the sign-in page or below it, judged on
 * the path the browser reaches ("/./signin" is the sign-in page). */
function isSignInPage(path: string): boolean {
  let resolved: string
  try {
    resolved = new URL(path, BASE).pathname
  } catch {
    return true
  }
  const page = resolved.toLowerCase().replace(/\/+$/, '')
  return page === '/signin' || page.startsWith('/signin/')
}

/** The way back from `/signin` and `/signin/reset`: their `returnTo`, as
 * `signInHref` (shell/signIn.ts) writes it, checked again on read by the
 * same function and then by `sameSitePath`; `/` otherwise. A way back to
 * the sign-in pages themselves is refused too: a signed-in arrival there
 * goes back at once, so it would never stop. */
export function returnPathFrom(params: {
  get(name: string): string | null
}): string {
  const path = sameSitePath(getSafeReturnPath(params.get('returnTo')))
  // The path part only: it decodes (sameSitePath checked it); a query
  // may not.
  const cut = path.search(/[?#]/)
  const page = cut === -1 ? path : path.slice(0, cut)
  return isSignInPage(decodeURIComponent(page)) ? '/' : path
}

/** The return path on a link to an older sign-in page (`/login`,
 * `/register`, `/forgot-password`, `/reset-password`): `returnTo`, `next`
 * or `redirect`, the three names the older pages read and wrote. Only the
 * redirects to `/signin` read these; they write `returnTo`. */
export function legacyReturnPathFrom(params: {
  get(name: string): string | null
}): string {
  for (const name of ['returnTo', 'next', 'redirect']) {
    const value = params.get(name)
    const safe = sameSitePath(getSafeReturnPath(value, ''), '')
    if (safe !== '') return safe
  }
  return '/'
}
