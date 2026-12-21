'use client'

import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { cx } from '@/system/cx'
import { useOnlyOne } from '@/system/onlyOne'

/**
 * A bar docked at the foot of a pushed screen (the tip bar). While it is on
 * screen it reports to the shell how far its top edge is above the bottom
 * of the visible area (`--qt-dock-h` and `data-docked` on <html>; 0 while
 * the keyboard covers it), updated on resize and scroll, so toasts sit
 * above it and never cover a control the reader needs next. One per page:
 * a second clears the lift when either goes, so it is an error in
 * development.
 */
export function Dock({
  children,
  className,
  ...data
}: {
  children: ReactNode
  className?: string
  /** For the bar's own styles (the tip bar: a newcomer's layout). */
  'data-cold'?: string
  /** The bar rests as one row until the reader reaches for it (a
   * newcomer's tip bar): shell/dockMeasure.ts places it by its open
   * height. */
  'data-rests'?: string
  /** A bar that rests is open (a line is chosen, or the reader asked). */
  'data-open'?: string
}) {
  useOnlyOne('Dock')
  const ref = useRef<HTMLDivElement>(null)
  const mark = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    // The measure (shell/dockMeasure.ts) is not in the page's first load:
    // only toasts read the lift, and a toast raised before it lands moves
    // up when it does.
    let stop: (() => void) | undefined
    let gone = false
    void import('./dockMeasure').then(({ measureDock }) => {
      if (!gone) stop = measureDock(node, () => mark.current)
    })
    return () => {
      gone = true
      stop?.()
    }
  }, [])
  return (
    <>
      <div ref={ref} className={cx('qt-dock', className)} {...data}>
        {children}
      </div>
      <span ref={mark} className="qt-dock__origin" aria-hidden="true" />
    </>
  )
}
