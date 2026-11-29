/**
 * A shared line's page, `/p/<code>`: what `shares.resolve` answered, put in
 * the form the article view and the page's metadata read. Pure, so the
 * rules are tested without a backend (scripts/read/share-landing.test.ts).
 *
 * - `exact` and `moved` land on the article with the line chosen at its
 *   current place.
 * - `changed` lands on the article at the top with nothing chosen and one
 *   notice; the line is quoted nowhere, the metadata included.
 * - Everything else (an unknown code, a removed article, a cleared row) is
 *   the standard not-found page. No answer says who shared.
 */
import { toMetaDescription } from '@/lib/seo/siteMetadata'

/** The share code alphabet and length of `convex/shares.ts`
 * (`SHARE_CODE_ALPHABET`, `SHARE_CODE_LENGTH`), tested equal there. */
export const SHARE_CODE_PATTERN = /^[abcdefghijkmnpqrstuvwxyz23456789]{8}$/

/** Whether a path segment can be a share code; anything else is not found
 * without a read. */
export function isShareCode(code: string): boolean {
  return SHARE_CODE_PATTERN.test(code)
}

/** What `shares.resolve` returns (its `resolvedValidator`). */
export type ResolvedShare = {
  status: 'exact' | 'moved' | 'changed'
  article: {
    id: string
    slug: string
    title: string
    writerName: string
    href: string
  }
  passage: {
    passageId: string
    sentenceStart: number
    sentenceEnd: number
    startOffset: number
    endOffset: number
    text: string
  } | null
} | null

/**
 * What the article view gets on a shared line's page. `line`: choose this
 * line before paint and place it at the reading line; `changed`: open at the
 * top with nothing chosen and the notice above the title. `code` goes with
 * a tip made here (it is never shown, logged or counted on the device).
 */
export type SharedLanding =
  | {
      kind: 'line'
      code: string
      passage: { startOffset: number; endOffset: number; text: string }
    }
  | { kind: 'changed'; code: string }

/** The one notice of a `changed` landing. */
export const SHARE_CHANGED_NOTICE = 'This line has changed since it was shared.'

/** The article's own path from the resolve answer's `href`. */
export function articleParts(
  href: string
): { username: string; slug: string } | null {
  const match = /^\/([^/?#]+)\/([^/?#]+)$/.exec(href)
  if (!match) return null
  try {
    return {
      username: decodeURIComponent(match[1]!),
      slug: decodeURIComponent(match[2]!),
    }
  } catch {
    return null
  }
}

/** The landing for a resolved share; null when the page is not found. */
export function landingOf(
  code: string,
  resolved: ResolvedShare
): SharedLanding | null {
  if (!resolved) return null
  if (resolved.status === 'changed' || !resolved.passage)
    return { kind: 'changed', code }
  const { startOffset, endOffset, text } = resolved.passage
  return { kind: 'line', code, passage: { startOffset, endOffset, text } }
}

/** Directional formatting controls (U+202A to U+202E, U+2066 to U+2069):
 * in a link preview they would reorder the text around them. */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g

/** The link preview's description: the line in curly quotes, or, when the
 * line changed, the article's own description. No directional controls. */
export function shareDescription(
  landing: SharedLanding,
  articleDescription: string
): string {
  if (landing.kind !== 'line')
    return articleDescription.replace(BIDI_CONTROLS, '')
  return `“${toMetaDescription(landing.passage.text.replace(BIDI_CONTROLS, ''))}”`
}

/** A same-site path: one leading slash, then no slash or backslash, and no
 * white space or control character anywhere. */
const SITE_PATH = /^\/(?![/\\])[^\s\\\u0000-\u001f\u007f]*$/

/**
 * The absolute address of a path on this site, or null when `path` would
 * leave it (`//host`, `/\\host`, a scheme such as `javascript:`, a tab or
 * other control character) or its address has another origin. Only this
 * goes to the share sheet or the clipboard.
 */
export function addressOnThisSite(path: string, origin: string): string | null {
  if (!SITE_PATH.test(path)) return null
  try {
    const url = new URL(path, origin)
    return url.origin === origin ? url.href : null
  } catch {
    return null
  }
}

/** A shared line's own address on this site. */
export function sharePath(code: string): string {
  return `/p/${code}`
}
