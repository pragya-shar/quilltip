import type { JSONContent } from '@tiptap/core'
import {
  DocumentTooLarge,
  sanitizeReadingDoc,
  type ReadingSources,
} from '../../lib/tiptap/sanitizeReadingDoc'

/**
 * This deployment's file storage, the origin of `ctx.storage.getUrl`
 * addresses (`CONVEX_CLOUD_URL`), read at call time: the origin the reading
 * view draws pictures from. The app reads the same origin from
 * `NEXT_PUBLIC_CONVEX_URL`.
 */
export function serverReadingSources(
  env: Record<string, string | undefined> = process.env
): ReadingSources {
  try {
    const url = new URL(env.CONVEX_CLOUD_URL ?? '')
    return {
      storageOrigin:
        url.protocol === 'https:' || url.protocol === 'http:'
          ? url.origin
          : null,
    }
  } catch {
    return { storageOrigin: null }
  }
}

/**
 * A stored document as the reading view renders it (`sanitizeReadingDoc`):
 * the form the page cuts a reader's lines from, so every server count of a
 * line (a tip's passage, a share, a line's count, Today's anchors) is taken
 * on it. Null when the document is past the reading limits: the page cannot
 * render it either. The sanitiser is stable on its own output, so a document
 * stored in its reading form gives the same result.
 */
export function readingForm(content: unknown): JSONContent | null {
  try {
    return sanitizeReadingDoc(content as JSONContent, serverReadingSources())
  } catch (error) {
    if (error instanceof DocumentTooLarge) return null
    throw error
  }
}
