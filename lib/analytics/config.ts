// Product analytics is off unless NEXT_PUBLIC_ANALYTICS_ENABLED is "true".
// The provider (PostHog) also needs ANALYTICS_POSTHOG_KEY on the server; see
// docs/SETUP.md. Events go through /api/analytics on this site, so visitor IP
// addresses never reach the provider and no third-party script is loaded.
import {
  WEB_VITAL_BANDS,
  WEB_VITAL_DEVICES,
  WEB_VITAL_METRICS,
  WEB_VITAL_RATINGS,
  WEB_VITAL_ROUTES,
} from './webVitals'

export const ANALYTICS_ENABLED =
  process.env.NEXT_PUBLIC_ANALYTICS_ENABLED === 'true'

/**
 * Single source of truth for PostHog hosting regions, their allowlisted
 * ingestion hosts, and the region wording used on the privacy page.
 */
export const ANALYTICS_REGIONS = {
  eu: {
    region: 'eu',
    host: 'https://eu.i.posthog.com',
    privacyLabel: 'the EU',
  },
  us: {
    region: 'us',
    host: 'https://us.i.posthog.com',
    privacyLabel: 'the United States',
  },
} as const

export type AnalyticsRegion = keyof typeof ANALYTICS_REGIONS

export const DEFAULT_ANALYTICS_REGION: AnalyticsRegion = 'eu'

export function parseAnalyticsRegion(
  value: string | undefined
): AnalyticsRegion | null {
  const normalized = value?.trim().toLowerCase() ?? ''
  if (!normalized) return DEFAULT_ANALYTICS_REGION
  if (normalized === 'eu' || normalized === 'us') return normalized
  return null
}

/** Configured PostHog region (defaults to "eu"), or null when invalid. */
export function analyticsRegion(): AnalyticsRegion | null {
  return parseAnalyticsRegion(process.env.ANALYTICS_REGION)
}

/** Human-readable region phrase for the privacy page, from the same table. */
export function analyticsPrivacyRegionLabel(
  region: AnalyticsRegion | null | undefined = analyticsRegion()
): string {
  return ANALYTICS_REGIONS[region ?? DEFAULT_ANALYTICS_REGION].privacyLabel
}

function normalizeAllowlistedHost(raw: string): string | null {
  try {
    const parsed = new URL(raw)
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash
    ) {
      return null
    }
    return parsed.origin
  } catch {
    return null
  }
}

function normalizeLoopbackHost(raw: string): string | null {
  try {
    const parsed = new URL(raw)
    if (
      parsed.protocol !== 'http:' ||
      (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') ||
      !parsed.port ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash
    ) {
      return null
    }
    return parsed.origin
  } catch {
    return null
  }
}

export type AnalyticsServerConfig =
  | { status: 'disabled' }
  | {
      status: 'misconfigured'
      reason: 'invalid_region' | 'host_region_mismatch'
      region: string
    }
  | {
      status: 'ready'
      key: string
      region: AnalyticsRegion
      host: string
      isLoopback: boolean
    }

/**
 * Server only: resolves the PostHog relay configuration and fails closed when
 * the region is invalid or the configured host disagrees with the region.
 * A local loopback sink (127.0.0.1 / localhost) is permitted only outside
 * Vercel when ANALYTICS_ALLOW_LOOPBACK_HOST=true is explicitly set.
 */
export function analyticsServerConfig(): AnalyticsServerConfig {
  if (process.env.NEXT_PUBLIC_ANALYTICS_ENABLED !== 'true') {
    return { status: 'disabled' }
  }
  const key = process.env.ANALYTICS_POSTHOG_KEY?.trim() ?? ''
  if (!key) return { status: 'disabled' }

  const rawRegion = process.env.ANALYTICS_REGION
  const region = parseAnalyticsRegion(rawRegion)
  if (!region) {
    return {
      status: 'misconfigured',
      reason: 'invalid_region',
      region: (rawRegion ?? '').trim().slice(0, 32) || 'unknown',
    }
  }

  const expectedHost = ANALYTICS_REGIONS[region].host
  const rawHost = process.env.ANALYTICS_POSTHOG_HOST?.trim() ?? ''
  if (!rawHost) {
    return {
      status: 'ready',
      key,
      region,
      host: expectedHost,
      isLoopback: false,
    }
  }

  const normalizedHttps = normalizeAllowlistedHost(rawHost)
  if (normalizedHttps === expectedHost) {
    return {
      status: 'ready',
      key,
      region,
      host: expectedHost,
      isLoopback: false,
    }
  }

  if (
    !process.env.VERCEL &&
    process.env.ANALYTICS_ALLOW_LOOPBACK_HOST === 'true'
  ) {
    const loopback = normalizeLoopbackHost(rawHost)
    if (loopback) {
      return { status: 'ready', key, region, host: loopback, isLoopback: true }
    }
  }

  return { status: 'misconfigured', reason: 'host_region_mismatch', region }
}

/**
 * Server only: the provider key when analytics is enabled and validly
 * configured, otherwise null. The consent prompt, privacy controls and relay
 * all stay off without it.
 */
export function analyticsServerKey(): string | null {
  const config = analyticsServerConfig()
  return config.status === 'ready' ? config.key : null
}

export const ANALYTICS_EVENTS = [
  '$pageview',
  'waitlist_joined',
  'feedback_sent',
  'web_vital',
] as const

export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number]

export function isAnalyticsEvent(value: unknown): value is AnalyticsEvent {
  return (
    typeof value === 'string' &&
    (ANALYTICS_EVENTS as readonly string[]).includes(value)
  )
}

// The only properties each event may carry, with their allowed values.
// Anything else is dropped, so free text never reaches the provider.
const EVENT_PROPERTIES: Record<
  AnalyticsEvent,
  Record<string, readonly string[]>
> = {
  $pageview: {},
  waitlist_joined: {},
  feedback_sent: { category: ['bug', 'idea', 'question', 'other'] },
  // Page speed from real visits (lib/analytics/webVitals.ts): fixed values
  // only, never the measured number itself.
  web_vital: {
    metric: WEB_VITAL_METRICS,
    rating: WEB_VITAL_RATINGS,
    band: WEB_VITAL_BANDS,
    route: WEB_VITAL_ROUTES,
    device: WEB_VITAL_DEVICES,
  },
}

export function cleanEventProperties(
  event: AnalyticsEvent,
  value: unknown
): Record<string, string> {
  const result: Record<string, string> = {}
  if (!value || typeof value !== 'object') return result
  const allowed = EVENT_PROPERTIES[event]
  for (const [key, values] of Object.entries(allowed)) {
    const raw = (value as Record<string, unknown>)[key]
    if (typeof raw === 'string' && values.includes(raw)) result[key] = raw
  }
  return result
}
