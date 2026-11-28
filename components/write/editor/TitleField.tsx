'use client'

import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react'

/** The account's limit on a title. */
export const TITLE_MAX = 200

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
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [value])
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
      onChange={(event) => onChange(event.target.value.replace(/\n/g, ' '))}
      onKeyDown={onKeyDown}
    />
  )
}
