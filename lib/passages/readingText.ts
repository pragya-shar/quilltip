import type { JSONContent } from '@tiptap/core'
import {
  sanitizeReadingDoc,
  type ReadingSources,
} from '../tiptap/sanitizeReadingDoc'
import { canonicalText, type CanonicalText } from './sentences'

/**
 * The canonical text of a stored document as a reader sees it: counted on
 * its reading form (`sanitizeReadingDoc`), the same document the page
 * renders and cuts lines from. Every count that names a reader's line (a
 * tip's passage, a share, a line's count, an anchor) uses this, so a line
 * chosen on the page is the same sentence on the server
 * (`scripts/read/page-server-lines.test.ts`). The sanitiser is stable on
 * its own output, so a document stored in its reading form counts the same.
 * Throws `DocumentTooLarge` past the reading limits, as the sanitiser does.
 */
export function readingCanonicalText(
  stored: unknown,
  sources: ReadingSources
): CanonicalText {
  return canonicalText(sanitizeReadingDoc(stored as JSONContent, sources))
}
