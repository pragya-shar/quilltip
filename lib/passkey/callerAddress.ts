/**
 * Request checks for the passkey registration route
 * (`app/api/passkey/registration/route.ts`).
 *
 * The caller's network address as the hosting platform reports it, for the
 * per-caller passkey limit (`app/api/passkey/registration/route.ts`). The
 * platform's own header comes first: a client can add its own
 * `x-forwarded-for`. The address is only hashed, never stored or sent on.
 */
export function callerAddress(headers: Headers): string {
  const first = (value: string | null) => value?.split(',')[0]?.trim() || null
  return (
    first(headers.get('x-vercel-forwarded-for')) ??
    first(headers.get('x-real-ip')) ??
    first(headers.get('x-forwarded-for')) ??
    'unknown'
  )
}

/**
 * The page's own origin, or null for anything else: a browser sends
 * `Origin` on every POST, and it must name the host this request came to.
 * The `Host` header, not `request.url`, names that host behind every server
 * (`request.url` can carry the address the server is bound to).
 */
export function sameOrigin(request: Request): string | null {
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite && fetchSite !== 'same-origin') return null
  const origin = request.headers.get('origin')
  const host = request.headers.get('host')
  if (!origin || !host) return null
  try {
    const url = new URL(origin)
    return url.host === host ? url.origin : null
  } catch {
    return null
  }
}
