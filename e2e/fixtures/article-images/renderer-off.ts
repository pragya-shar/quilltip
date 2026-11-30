// Fixture only (#615): the reader's own checks switched off, so the page
// policy can be shown to block an outside image on its own. `?renderer=off`
// serves the reading page HTML, Read it and the profile photos built with
// this in place of lib/tiptap/renderReadingHtml.ts and
// lib/profile/shownAvatar.ts. (Write's editor checks a picture in its own
// node, which this cannot switch off.)
import { generateHTML } from '@tiptap/html'
import type { JSONContent } from '@tiptap/core'
import { getReadingExtensions } from '../../../lib/tiptap/readingExtensions'

/** The reading renderer with no sanitiser in front: every src as stored. */
export function renderReadingHtml(content: JSONContent | null | undefined) {
  return {
    html: generateHTML(content ?? { type: 'doc' }, getReadingExtensions()),
    headings: [],
  }
}

export function shownAvatar(src: string | null | undefined) {
  return src?.trim() || undefined
}
