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

/**
 * A path segment read as a share code the way the backend reads one
 * (`shareCodeOf` in `convex/shares.ts`): trimmed and lowercased. The page
 * sends any other spelling of a code to this one; null when it cannot be a
 * code.
 */
export function shareCodeOfSegment(segment: string): string | null {
  if (segment.length > 64) return null
  const code = segment.trim().toLowerCase()
  return isShareCode(code) ? code : null
}

/** What `shares.resolve` returns (its `resolvedValidator`). */
export type ResolvedShare = {
  status: 'exact' | 'moved' | 'changed'
  article: {
    id: string
    slug: string
    title: string
    /** Who wrote it. */
    writerName: string
    /** A text of the Quilltip Library. */
    library?: boolean
    href: string
    /** The text version the line was found in (absent from an older
     * deployment). */
    contentVersion?: number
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
 * What the article view gets on a shared line's page. `line`: the line is
 * drawn as the chosen line in the server HTML and placed at the reading
 * line before paint, and the line engine adopts it; `changed`: open at the
 * top with nothing chosen and the notice above the title. `code` is kept
 * for a tip made here to carry later; no tip carries it yet, and it is
 * never shown, logged or counted on the device.
 */
export type SharedLanding =
  | {
      kind: 'line'
      code: string
      passage: { startOffset: number; endOffset: number; text: string }
    }
  | { kind: 'changed'; code: string }
  /** The body is another text version than the line was found in: the
   * article at the top, nothing chosen, no notice (the line itself may not
   * have changed). Only `landingForBody` makes it. */
  | { kind: 'plain'; code: string }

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

/**
 * The landing the article view gets for the body it renders. A line is
 * chosen only where that body is the text version the line was found in
 * (`found`, absent from an older deployment, is then trusted); otherwise
 * it is `plain`. Any other landing is kept.
 */
export function landingForBody(
  landing: SharedLanding,
  found: number | undefined,
  rendered: number | undefined
): SharedLanding {
  if (landing.kind !== 'line' || found === undefined) return landing
  return found === (rendered ?? 0)
    ? landing
    : { kind: 'plain', code: landing.code }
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
