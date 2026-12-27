import { cleanEventProperties, type AnalyticsEvent } from './config'
import { analyticsId } from './consent'
import { resolveAnalyticsEventPath } from './paths'
import { hasAuthToken } from '@/shell/prePaint'

// Set by the consent prompt, which renders only when the deployment has both
// the public flag and the server key. Until then nothing is sent.
// - 'unknown': who is here is not known yet; nothing is sent or stored.
// - 'signed-out': counts while this browser holds no session. Somebody who
//   signs in is unknown again at once, before any page hears of it.
// - 'reader': signed in, and not one of our test accounts.
export type AnalyticsVisitor = 'unknown' | 'signed-out' | 'reader'
let visitor: AnalyticsVisitor = 'unknown'
export function setAnalyticsVisitor(next: AnalyticsVisitor) {
  visitor = next
}

function mayCount(): boolean {
  if (visitor !== 'signed-out') return visitor === 'reader'
  try {
    return !hasAuthToken(window.localStorage)
  } catch {
    return false
  }
}

/**
 * Request options used for same-origin analytics POSTs. Explicit `mode: 'cors'`
 * keeps `Origin` set to the page's real origin under `referrerPolicy: 'no-referrer'`
 * per the Fetch standard; `credentials: 'omit'` keeps account cookies off the
 * request; `keepalive: true` preserves best-effort delivery on navigation.
 */
export const ANALYTICS_FETCH_INIT: Readonly<RequestInit> = {
  method: 'POST',
  mode: 'cors',
  keepalive: true,
  credentials: 'omit',
  referrerPolicy: 'no-referrer',
  headers: { 'content-type': 'application/json' },
}

/**
 * Records one product event when analytics is enabled and the visitor has
 * allowed it. Sends only the event name, the kind of public page (never a
 * private route, article link, writer handle, query string, or fragment), and
 * allowlisted properties, using `fetch` with `mode: 'cors'`,
 * `credentials: 'omit'`, and `referrerPolicy: 'no-referrer'` so no account
 * cookies or `Referer` header leave the browser. Skips analytics when `fetch`
 * is unavailable. Never throws.
 */
export function track(
  event: AnalyticsEvent,
  properties: Record<string, string | number | boolean> = {}
) {
  // Read here, not through a constant of another file, so a build with
  // analytics off leaves the rest out.
  if (process.env.NEXT_PUBLIC_ANALYTICS_ENABLED !== 'true') return
  if (
    typeof window === 'undefined' ||
    !mayCount() ||
    typeof fetch !== 'function'
  ) {
    return
  }
  const distinctId = analyticsId()
  if (!distinctId) return
  const resolved = resolveAnalyticsEventPath(event, window.location.pathname)
  if (!resolved.ok) return
  const cleanProperties = cleanEventProperties(event, properties)
  const payload: {
    event: AnalyticsEvent
    distinctId: string
    path?: string
    properties: Record<string, string>
  } = {
    event,
    distinctId,
    properties: cleanProperties,
  }
  if (resolved.path !== null) payload.path = resolved.path
  const body = JSON.stringify(payload)
  try {
    void fetch('/api/analytics', {
      ...ANALYTICS_FETCH_INIT,
      body,
    }).catch(() => undefined)
  } catch {
    // Analytics must never break the page.
  }
}
