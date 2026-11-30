/**
 * The address of the line (or the article) for a browser that can tip:
 * the article with the line's anchor, on this site's origin only.
 * (`/p/<code>` replaces it once the line's own address ships.) Loaded with
 * the choices sheet, never with the page.
 */
export function lineAddress(
  origin: string,
  articleHref: string,
  anchor: string | null
): string {
  let home: URL
  try {
    home = new URL('/', origin)
  } catch {
    // No origin to build on (an opaque origin, "null"): only this site's
    // root, as a path.
    return '/'
  }
  let url: URL
  try {
    url = new URL(articleHref, origin)
  } catch {
    return home.toString()
  }
  // Checked after parsing: the parser drops tabs and line breaks, so a
  // path can only be judged by where it lands.
  if (url.origin !== home.origin || !articleHref.startsWith('/'))
    return home.toString()
  url.hash = anchor ?? ''
  return url.toString()
}
