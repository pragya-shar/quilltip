/**
 * The sign-in package's intent contract (`lib/auth/intent`), with the read
 * view's own helpers: the return path that keeps the line's anchor, for the
 * shell's `signInHref` (no script), and whether an intent waits for a page.
 * Build intents only with `tipIntent` and `keepIntent`; `saveIntent` keeps
 * them for this tab, and `useResumedIntent` (hooks/read) takes one back on
 * its own page once a sign-in, or a set-up by a reader already signed in,
 * has marked it (`markIntentSignedIn`).
 */
import { readIntent } from '@/lib/auth/intent'

export * from '@/lib/auth/intent'

/** A path without its query or fragment. */
function pageOf(path: string): string {
  const cut = path.search(/[?#]/)
  return cut === -1 ? path : path.slice(0, cut)
}

/**
 * Whether an intent waits for the page at `at` (any kind), without taking
 * it: the page then opens on that line, not on the reader's place.
 */
export function intentWaitsFor(at: string, now = Date.now()): boolean {
  const intent = readIntent(now)
  return Boolean(intent && pageOf(intent.path) === pageOf(at))
}

/** The article's path, with the line's anchor when it has one. */
export function returnPathFor(articleHref: string, anchor: string | null) {
  return anchor ? `${articleHref}#${anchor}` : articleHref
}
