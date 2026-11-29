import type { JSONContent } from '@tiptap/core'
import {
  sanitizeReadingDoc,
  type ReadingSources,
} from '../tiptap/sanitizeReadingDoc'
import { canonicalText, type CanonicalText } from './sentences'

/**
 * The canonical text of a stored document as a reader sees it: counted on
 * its reading form (`sanitizeReadingDoc`), the same document the page
 * renders and cuts lines from, for the given storage origin. The server
 * counts a reader's line (a tip's passage, a share, a line's count, an
 * anchor) on `readingForm` in `convex/lib/readingForm.ts`, the same
 * sanitiser with the deployment's own origin; the page test compares the
 * page with that server function (`scripts/read/page-server-lines.test.ts`).
 * The sanitiser is stable on its own output, so a document stored in its
 * reading form counts the same. Throws `DocumentTooLarge` past the reading
 * limits, as the sanitiser does.
 */
export function readingCanonicalText(
  stored: unknown,
  sources: ReadingSources
): CanonicalText {
  return canonicalText(sanitizeReadingDoc(stored as JSONContent, sources))
}
