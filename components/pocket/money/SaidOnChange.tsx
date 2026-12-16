'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * A live region that says `text` only when it changes after the first
 * render: the first is read with the step, when focus moves to it.
 */
export function SaidOnChange({ text }: { text: string }) {
  const [said, setSaid] = useState('')
  const last = useRef(text)
  useEffect(() => {
    if (text === last.current) return
    last.current = text
    setSaid(text)
  }, [text])
  return (
    <span className="qt-visually-hidden" role="status">
      {said}
    </span>
  )
}
