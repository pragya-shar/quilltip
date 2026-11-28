'use client'

import { useEffect, useRef, useState } from 'react'
import {
  announcedKind,
  statusWords,
  type DraftStatus,
} from '@/lib/drafts/session'

/**
 * The save status in the top bar. A screen reader hears it when its kind
 * changes (saved, on this device, not saved), never at every save.
 */
export function EditorStatus({ status }: { status: DraftStatus }) {
  const words = statusWords(status)
  const kind = announcedKind(status)
  const last = useRef<typeof kind>(null)
  const [spoken, setSpoken] = useState('')
  useEffect(() => {
    if (!kind || kind === last.current) return
    // The first state is not news.
    if (last.current !== null) setSpoken(words)
    last.current = kind
  }, [kind, words])
  return (
    <>
      <span
        className="qt-write__status-text"
        data-kind={status.kind}
        title={words}
      >
        {words}
      </span>
      <span className="qt-visually-hidden" aria-live="polite">
        {spoken}
      </span>
    </>
  )
}
