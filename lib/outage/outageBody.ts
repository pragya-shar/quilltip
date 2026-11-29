import { publicContentPath } from '@/lib/routing/publicContentPath'
import { legacyOutageBody } from '@/lib/outage/legacyOutageBody'
import { shellOutageBody } from '@/lib/outage/shellOutageBody'
import type { OutageBody, OutagePathKind } from '@/lib/outage/outageHtml'

export type { OutageBody, OutagePathKind } from '@/lib/outage/outageHtml'

/**
 * The outage response for public reading (#609). When the backend cannot be
 * reached, the proxy answers 503 with `Retry-After: 30` and `no-store`, and
 * the body comes from the module of the path's root layout. A body module is
 * pure and synchronous, and imports nothing the proxy's runtime cannot
 * bundle: no React, no Node-only module, no app CSS file.
 */

/**
 * The path kind of a public reading path, or null. `/` is not one: its page
 * makes no server read, so it keeps 200 with its own content.
 */
export function outagePathKind(pathname: string): OutagePathKind | null {
  if (pathname === '/articles') return 'articles'
  const target = publicContentPath(pathname)
  if (!target) return null
  return target.slug === undefined ? 'writer' : 'article'
}

/**
 * Whether a legacy page still serves a path kind, from the route tree at
 * build (next.config.ts, lib/routing/legacyWriterPage.ts). Unset counts as
 * served (tests and fixtures). The old article list (`/articles`) redirects
 * before any check, so its kind never reaches an outage.
 */
function legacyServes(kind: OutagePathKind): boolean {
  if (kind === 'writer') return process.env.QUILLTIP_LEGACY_WRITER_PAGE !== '0'
  if (kind === 'article')
    return process.env.QUILLTIP_LEGACY_ARTICLE_PAGE !== '0'
  return true
}

/**
 * The seam between a path and its root layout's outage body. Null means no
 * outage response: the request goes on to the page, which shows its own
 * readable fallback (200, `noindex`). A path a legacy page serves gets the
 * legacy body; an article the shell's page serves gets the shell's body
 * (#609: 503, `Retry-After`, no script, as the legacy page had). A writer
 * page the shell serves still gets null: its page shows its own state.
 */
export function outageBodyFor(
  pathname: string
): { kind: OutagePathKind; body: OutageBody } | null {
  const kind = outagePathKind(pathname)
  if (!kind) return null
  if (legacyServes(kind)) return { kind, body: legacyOutageBody }
  return kind === 'article' ? { kind, body: shellOutageBody } : null
}
