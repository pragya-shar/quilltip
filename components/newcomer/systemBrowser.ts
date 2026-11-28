/**
 * A link that leaves an app's own browser for the system's: Android's
 * intent link opens the default browser; on iOS, Safari's own scheme.
 * Elsewhere the page itself.
 */
export function systemBrowserUrl(
  href: string,
  agent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent
): string {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return href
  }
  if (url.protocol !== 'https:') return href
  if (/Android/i.test(agent))
    return `intent://${url.host}${url.pathname}${url.search}${url.hash}#Intent;scheme=https;end`
  if (/iPhone|iPad|iPod/i.test(agent))
    return `x-safari-https://${url.host}${url.pathname}${url.search}${url.hash}`
  return href
}
