'use client'

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import {
  announcedKind,
  STATUS_WORDS,
  statusSentence,
  statusWords,
  type DraftStatus,
} from '@/lib/drafts/status'

/** Every short status, once: the bar keeps room for the widest of them. */
const ALL_WORDS = [...new Set(Object.values(STATUS_WORDS))].filter(Boolean)

/**
 * Whether the widest short status fits beside the bar's actions with their
 * names, in the face this device draws: when it does not, the bar shows
 * Read it as its icon (`data-compact`), so a status is never cut. Decided
 * for the widest words, not the current ones, so the bar does not change
 * while the status does. Measured before paint, again when the bar or its
 * actions change size, and when fonts arrive.
 */
function useFitsBesideActions(sizer: RefObject<HTMLSpanElement | null>) {
  useLayoutEffect(() => {
    const words = sizer.current
    const top = words?.closest<HTMLElement>('.qt-write__top')
    const room = words?.closest<HTMLElement>('.qt-write__status')
    if (!words || !top || !room) return
    const actions = top.querySelector<HTMLElement>('.qt-write__actions')
    const fit = () => {
      // The room with the names shown: read with the attribute off, then
      // set again in the same task, so nothing in between is painted.
      top.removeAttribute('data-compact')
      const widest = Math.max(
        ...[...words.children].map((word) => word.getBoundingClientRect().width)
      )
      const compact = widest > room.clientWidth + 0.5
      if (compact) top.setAttribute('data-compact', '')
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(top)
    if (actions) observer.observe(actions)
    let live = true
    void document.fonts?.ready.then(() => {
      if (live) fit()
    })
    return () => {
      live = false
      observer.disconnect()
      top.removeAttribute('data-compact')
    }
  }, [sizer])
}

/**
 * The save status in the top bar, in short words; the full sentence is
 * said under the bar (EditorNotices). A screen reader hears the full
 * sentence when the kind changes (saved, on this device, not saved), never
 * at every save.
 */
export function EditorStatus({
  status,
  signedIn = false,
}: {
  status: DraftStatus
  /** Whether a writer is signed in now (a draft written signed out). */
  signedIn?: boolean
}) {
  const words = statusWords(status)
  const sentence = statusSentence(status, { signedIn }) ?? words
  const kind = announcedKind(status)
  const last = useRef<typeof kind>(null)
  const [spoken, setSpoken] = useState('')
  const sizer = useRef<HTMLSpanElement>(null)
  useFitsBesideActions(sizer)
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
      <span ref={sizer} className="qt-write__status-sizer" aria-hidden="true">
        {ALL_WORDS.map((words) => (
          <span key={words} className="qt-write__status-word">
            {words}
          </span>
        ))}
      </span>
    </>
  )
}
