import { NextResponse } from 'next/server'
import {
  analyticsServerConfig,
  cleanEventProperties,
  isAnalyticsEvent,
} from '@/lib/analytics/config'
import { resolveAnalyticsEventPath } from '@/lib/analytics/paths'

// Same-origin relay to PostHog. The provider sees this server, not the
// visitor, so no visitor IP address is shared. Disabled (204) unless both the
// public flag and the server key are set, and fails closed (503) when the
// region and host disagree. The upstream host is allowlisted, the body is
// small and capped, and only known events and properties are forwarded.

const MAX_BODY = 2_048
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function empty(status: number) {
  return new NextResponse(null, { status })
}

/** Honours Do Not Track and Global Privacy Control headers on the server. */
function requestOptsOut(request: Request): boolean {
  return (
    request.headers.get('sec-gpc') === '1' || request.headers.get('dnt') === '1'
  )
}

/**
 * Requires proof that a browser sent the request from this site.
 * Browser `fetch` POSTs and `navigator.sendBeacon` POSTs send `Origin`
 * (and modern browsers also send `Sec-Fetch-Site: same-origin`). Requests
 * missing both headers, carrying a non-same-origin `Sec-Fetch-Site`, or
 * carrying a mismatched/invalid `Origin` are refused with 403.
 * The address compared is the `Host` the browser asked for: `request.url` may
 * hold the server's own name instead (`next start` says `localhost`).
 */
function isCrossSite(request: Request): boolean {
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite !== null && fetchSite !== 'same-origin') {
    return true
  }
  const origin = request.headers.get('origin')
  if (origin !== null) {
    try {
      const originUrl = new URL(origin)
      if (originUrl.protocol !== 'https:' && originUrl.protocol !== 'http:') {
        return true
      }
      const host = request.headers.get('host') ?? new URL(request.url).host
      return originUrl.host !== host
    } catch {
      return true
    }
  }
  return fetchSite !== 'same-origin'
}

/** Reads at most `limit` bytes; returns null when the body is larger. */
async function readLimited(
  request: Request,
  limit: number
): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > limit) return null
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

export async function POST(request: Request) {
  const config = analyticsServerConfig()
  if (config.status === 'disabled') return empty(204)
  if (config.status === 'misconfigured') {
    console.warn('[analytics] misconfigured relay; refusing to send', {
      reason: config.reason,
      region: config.region,
    })
    return empty(503)
  }
  if (isCrossSite(request)) return empty(403)
  if (requestOptsOut(request)) return empty(204)

  const text = await readLimited(request, MAX_BODY)
  if (text === null) return empty(413)
  let payload: {
    event?: unknown
    distinctId?: unknown
    path?: unknown
    properties?: unknown
  }
  try {
    payload = JSON.parse(text)
  } catch {
    return empty(400)
  }
  if (
    !payload ||
    typeof payload !== 'object' ||
    !isAnalyticsEvent(payload.event) ||
    typeof payload.distinctId !== 'string' ||
    !UUID.test(payload.distinctId)
  ) {
    return empty(400)
  }
  const resolvedPath = resolveAnalyticsEventPath(payload.event, payload.path)
  if (!resolvedPath.ok) return empty(400)

  const properties: Record<string, string | boolean | null> = {
    ...cleanEventProperties(payload.event, payload.properties),
    // Anonymous events: no person profiles, no IP stored.
    $process_person_profile: false,
    $ip: null,
  }
  if (resolvedPath.path !== null) {
    properties.$current_url = resolvedPath.path
    properties.$pathname = resolvedPath.path
  }

  try {
    const upstream = await fetch(`${config.host}/i/v0/e/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        api_key: config.key,
        event: payload.event,
        distinct_id: payload.distinctId,
        properties,
      }),
      signal: AbortSignal.timeout(3_000),
    })
    if (!upstream.ok) {
      console.warn('[analytics] upstream rejected event', {
        status: upstream.status,
        region: config.region,
      })
      return empty(502)
    }
  } catch {
    console.warn('[analytics] upstream request failed', {
      region: config.region,
    })
    return empty(502)
  }
  return empty(204)
}
