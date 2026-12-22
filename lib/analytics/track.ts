import {
  ANALYTICS_ENABLED,
  cleanEventProperties,
  type AnalyticsEvent,
} from './config'
import { analyticsId } from './consent'
import { resolveAnalyticsEventPath } from './paths'

// Set by the consent prompt, which renders only when the deployment has both
// the public flag and the server key. Until then nothing is sent.
let active = false
export function activateAnalytics() {
  active = true
}

/**
 * Records one product event when analytics is enabled and the visitor has
 * allowed it. Sends only the event name, a safe public page path (never a
 * private route, query string, or fragment), and allowlisted properties.
 * Never throws.
 */
export function track(
  event: AnalyticsEvent,
  properties: Record<string, string | number | boolean> = {}
) {
  if (!ANALYTICS_ENABLED || !active || typeof window === 'undefined') return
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
    if (navigator.sendBeacon?.('/api/analytics', body)) return
    void fetch('/api/analytics', {
      method: 'POST',
      body,
      keepalive: true,
      headers: { 'content-type': 'application/json' },
    }).catch(() => undefined)
  } catch {
    // Analytics must never break the page.
  }
}
