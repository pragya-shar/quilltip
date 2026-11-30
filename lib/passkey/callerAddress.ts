/**
 * Request checks for the passkey registration route
 * (`app/api/passkey/registration/route.ts`).
 */

/**
 * The caller's network group, for the per-caller passkey limit, or null
 * when this request's address cannot be trusted. Only Vercel's own header
 * counts, and only when the site runs on Vercel (`VERCEL=1`), which sets
 * it itself: anywhere else a client could send any address, or every
 * caller would share one. An IPv6 address is grouped by its /64 (one
 * home or phone can use any address in it). The result is only hashed,
 * never stored or sent on.
 */
export function callerGroup(
  headers: Headers,
  env: Record<string, string | undefined> = process.env
): string | null {
  if (env.VERCEL !== '1') return null
  const address = headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
  return address ? networkGroup(address) : null
}

/** An IPv4 address as it is; an IPv6 address as its /64; else null. */
export function networkGroup(address: string): string | null {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
  const plain = address.replace(/^::ffff:/i, '')
  const m = v4.exec(plain)
  if (m) {
    const parts = m.slice(1).map(Number)
    return parts.every((n) => n <= 255) ? `v4:${parts.join('.')}` : null
  }
  const groups = expandV6(address)
  return groups ? `v6:${groups.slice(0, 4).join(':')}::/64` : null
}

/** The eight groups of an IPv6 address, lowercase with no leading zeros. */
function expandV6(address: string): string[] | null {
  const text = address.toLowerCase().split('%')[0]!
  if (!/^[0-9a-f:]+$/.test(text) || text.split('::').length > 2) return null
  const [head, tail] = text.includes('::') ? text.split('::') : [text, null]
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const missing = 8 - left.length - right.length
  if (tail === null ? missing !== 0 : missing < 1) return null
  const all = [...left, ...Array<string>(missing).fill('0'), ...right]
  if (!all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null
  return all.map((g) => g.replace(/^0+(?=.)/, ''))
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
