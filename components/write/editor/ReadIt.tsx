'use client'

import { useMemo } from 'react'
import type { JSONContent } from '@tiptap/core'
import { Notice } from '@/system/components/Notice'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'

/**
 * The draft exactly as a reader gets it: the reader's own sanitiser and
 * renderer, in the reading typography.
 */
export function ReadIt({ title, doc }: { title: string; doc: JSONContent }) {
  const rendered = useMemo(() => renderReadingHtml(doc), [doc])
  return (
    <div className="qt-write__read-it">
      <h1 className="qt-write__read-title">{title.trim() || 'Untitled'}</h1>
      {rendered.html ? (
        // The system's Prose as a plain element: the body is the reading
        // renderer's HTML (sanitised and escaped).
        <div
          className="qt-prose qt-write__read-body"
          data-variant="read"
          data-lead-in=""
          dangerouslySetInnerHTML={{ __html: rendered.html }}
        />
      ) : (
        <Notice tone="info">Nothing to read yet. Write something first.</Notice>
      )}
    </div>
  )
}
