'use client'

import { cleanTitle } from '@/lib/drafts/titleText'
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react'

/** The account's limit on a title. */
export const TITLE_MAX = 200

/** As tall as its lines. `field-sizing: content` alone cut 2 px off a
 * right-to-left title in Chromium: the height is set here in every engine. */
function fit(el: HTMLTextAreaElement) {
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

/**
 * The title, in the reading face at display size. It grows with its text;
 * Enter moves to the body instead of adding a line. On a new draft it takes
 * focus once, when it first shows (a phone opens its keyboard only where
 * the tap that made the draft still counts).
 */
export function TitleField({
  value,
  editable,
  onChange,
  onEnter,
  focusOnOpen = false,
}: {
  value: string
  editable: boolean
  onChange: (title: string) => void
  onEnter: () => void
  focusOnOpen?: boolean
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const focused = useRef(false)
  useEffect(() => {
    if (!focusOnOpen || focused.current) return
    focused.current = true
    // Not over a choice the writer already made elsewhere on the page.
    const active = document.activeElement
    if (active && active !== document.body && !active.matches('main, #content'))
      return
    ref.current?.focus({ preventScroll: true })
  }, [focusOnOpen])
  useLayoutEffect(() => {
    const el = ref.current
    if (el) fit(el)
  }, [value])
  // A web font arriving or a new width rewraps the title: fit it again.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let width = el.clientWidth
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      fit(el)
    })
    observer.observe(el)
    const onFonts = () => fit(el)
    document.fonts.addEventListener('loadingdone', onFonts)
    void document.fonts.ready.then(onFonts)
    return () => {
      observer.disconnect()
      document.fonts.removeEventListener('loadingdone', onFonts)
    }
  }, [])
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      onEnter()
    }
  }
  return (
    <textarea
      ref={ref}
      className="qt-write__title"
      value={value}
      rows={1}
      maxLength={TITLE_MAX}
      placeholder="Title"
      aria-label="Title"
      spellCheck
      readOnly={!editable}
      onChange={(event) =>
        onChange(cleanTitle(event.target.value.replace(/\n/g, ' ')))
      }
      onKeyDown={onKeyDown}
    />
  )
}
