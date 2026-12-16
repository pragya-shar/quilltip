'use client'

import { useEffect, useState } from 'react'
import type { JSONContent } from '@tiptap/core'
import type { DraftSession } from '@/lib/drafts/session'

/** How long typing pauses before what is counted from the words updates. */
export const SETTLE_DOC_MS = 300

/**
 * The draft's words a moment after typing pauses: for what is counted
 * over the whole document (words, minutes, limits), which need not change
 * at every keystroke. Saving never waits for it.
 */
export function useSettledDoc(
  session: DraftSession | null,
  ms = SETTLE_DOC_MS
): JSONContent | null {
  const [doc, setDoc] = useState<JSONContent | null>(
    () => session?.editorDoc ?? null
  )
  useEffect(() => {
    if (!session) return
    setDoc(session.editorDoc)
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = session.subscribe(() => {
      clearTimeout(timer)
      timer = setTimeout(() => setDoc(session.editorDoc), ms)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [session, ms])
  return doc
}
