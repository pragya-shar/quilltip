'use client'

import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'

/** The account's limit on a title. */
export const TITLE_MAX = 200

/**
 * The title, in the reading face at display size. It grows with its text;
 * Enter moves to the body instead of adding a line.
 */
export function TitleField({
  value,
  editable,
  onChange,
  onEnter,
}: {
  value: string
  editable: boolean
  onChange: (title: string) => void
  onEnter: () => void
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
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
