'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { words as copy } from '../words'

/** Rows a long line keeps, however little room the sheet has
 * (newcomer.css, `data-long`). */
const ROWS = 3

/**
 * The words the tip is for, every one of them. A line of more than three rows
 * takes the room the sheet has left; what does not fit there scrolls in its own
 * box, so the writer, the amount and the buttons stay where they are. The box
 * is then a keyboard stop with a name, and its last row fades while more is
 * under it.
 */
export function ChosenLine({ text }: { text: string }) {
  const box = useRef<HTMLParagraphElement>(null)
  const [scrolls, setScrolls] = useState(false)
  const [more, setMore] = useState(false)
  useLayoutEffect(() => {
    const line = box.current
    const words = line?.querySelector('span')
    if (!line || !words) return
    const read = () => {
      const row = parseFloat(getComputedStyle(line).lineHeight)
      // On the element itself: a later render is too late for the sheet's
      // focus (below).
      line.toggleAttribute(
        'data-long',
        words.getBoundingClientRect().height > (ROWS + 0.5) * row
      )
      // By their rows, not by scrollHeight: that also counts letters' boxes
      // taller than a row, and short words would then seem to have more.
      const hidden = words.offsetHeight - line.clientHeight
      setScrolls(hidden > 1)
      setMore(hidden - line.scrollTop > 1)
    }
    read()
    // The words too: a font that arrives late, or larger text, can change
    // their rows and leave the box as it is.
    const sized = new ResizeObserver(read)
    sized.observe(line)
    sized.observe(words)
    line.addEventListener('scroll', read, { passive: true })
    // A closed sheet has no rows to measure. As it opens it gives the focus,
    // then moves it to its title if that button is not on the screen: measured
    // in between, so that long words do not push the button off it.
    const sheet = line.closest('dialog')
    sheet?.addEventListener('focusin', read)
    return () => {
      sized.disconnect()
      sheet?.removeEventListener('focusin', read)
      line.removeEventListener('scroll', read)
    }
  }, [text])
  return (
    <p
      ref={box}
      className="qt-newcomer__line"
      dir="auto"
      data-more={more ? '' : undefined}
      // Words that scroll need a keyboard stop, to be read to their end.
      tabIndex={scrolls ? 0 : undefined}
      role={scrolls ? 'group' : undefined}
      aria-label={scrolls ? copy.chosen : undefined}
    >
      <span>{text}</span>
    </p>
  )
}
