'use client'

import { useEffect, useRef, useState } from 'react'
import {
  announcedKind,
  statusSentence,
  statusWords,
  type DraftStatus,
} from '@/lib/drafts/status'

/**
 * The save status in the top bar, in short words; the full sentence is
 * said under the bar (EditorNotices). A screen reader hears the full
 * sentence when the kind changes (saved, on this device, not saved), never
 * at every save.
 */
export function EditorStatus({ status }: { status: DraftStatus }) {
  const words = statusWords(status)
  const sentence = statusSentence(status) ?? words
  const kind = announcedKind(status)
  const last = useRef<typeof kind>(null)
  const [spoken, setSpoken] = useState('')
  useEffect(() => {
    if (!kind || kind === last.current) return
    // The first state is not news.
    if (last.current !== null) setSpoken(sentence)
    last.current = kind
  }, [kind, sentence])
  return (
    <>
      <span
        className="qt-write__status-text"
        data-kind={status.kind}
        title={sentence}
      >
        {words}
      </span>
      <span className="qt-visually-hidden" aria-live="polite">
        {spoken}
      </span>
    </>
  )
}
