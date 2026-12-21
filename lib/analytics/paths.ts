import {
  isReservedFirstSegment,
  publicContentPath,
} from '@/lib/routing/publicContentPath'
import type { AnalyticsEvent } from './config'

/**
 * Fixed public routes whose path is safe to record after opt-in consent.
 * Private signed-in, writing, account, wallet, operator, reset, share-code
 * and internal routes are intentionally excluded.
 */
export const SAFE_PUBLIC_STATIC_PATHS: ReadonlySet<string> = new Set([
  '/',
  '/articles',
  '/waitlist',
  '/privacy',
  '/terms',
  '/support',
  '/contact',
  '/search',
  '/signin',
])

const SAFE_USERNAME_SEGMENT = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const SAFE_SLUG_SEGMENT = /^[a-z0-9][a-z0-9_-]{0,127}$/i
const STELLAR_STRKEY_LIKE = /^[GCSMXB][A-Z2-7]{55}$/
const UUID_LIKE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SECRET_PREFIX_LIKE = /^(?:ph[cx]_|re_|sk_|pk_)/i
const MAX_PATH_LENGTH = 200

function isSensitiveSegment(segment: string): boolean {
  return (
    STELLAR_STRKEY_LIKE.test(segment) ||
    UUID_LIKE.test(segment) ||
    SECRET_PREFIX_LIKE.test(segment)
  )
}

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/**
 * Returns a normalized safe public path (without query string or fragment),
 * or null for private, dynamic-token, malformed, or sensitive paths.
 */
export function safeAnalyticsPath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (!value.startsWith('/') || value.startsWith('//')) return null
  if (value.includes('\\') || value.includes('..') || hasControlChar(value)) {
    return null
  }
  const withoutQuery = value.split(/[?#]/)[0] ?? ''
  if (!withoutQuery || withoutQuery.length > MAX_PATH_LENGTH) return null
  const normalized =
    withoutQuery.length > 1 ? withoutQuery.replace(/\/+$/, '') : withoutQuery
  if (!normalized) return null

  if (SAFE_PUBLIC_STATIC_PATHS.has(normalized)) return normalized

  // Reject percent-encoded or multi-slash trickery before matching dynamic public pages.
  if (normalized.includes('%') || normalized.includes('//')) return null

  const target = publicContentPath(normalized)
  if (!target) return null
  if (isReservedFirstSegment(target.username)) return null
  if (
    !SAFE_USERNAME_SEGMENT.test(target.username) ||
    isSensitiveSegment(target.username)
  ) {
    return null
  }
  if (target.slug !== undefined) {
    if (
      !SAFE_SLUG_SEGMENT.test(target.slug) ||
      isSensitiveSegment(target.slug)
    ) {
      return null
    }
    return `/${target.username}/${target.slug}`
  }
  return `/${target.username}`
}

export type ResolvedEventPath =
  | { ok: true; path: string | null }
  | { ok: false }

/**
 * Resolves the safe path to attach to one analytics event, or refuses the
 * event when a route-bearing event occurs on a private or disallowed path.
 * `feedback_sent` never carries a page path (it originates from private `/you`).
 */
export function resolveAnalyticsEventPath(
  event: AnalyticsEvent,
  rawPath: unknown
): ResolvedEventPath {
  if (event === 'feedback_sent') {
    return { ok: true, path: null }
  }
  const safe = safeAnalyticsPath(rawPath)
  if (!safe) return { ok: false }
  if (event === 'waitlist_joined' && safe !== '/waitlist') {
    return { ok: false }
  }
  return { ok: true, path: safe }
}
