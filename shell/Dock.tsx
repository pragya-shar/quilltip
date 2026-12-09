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
}: {
  children: ReactNode
  className?: string
}) {
  useOnlyOne('Dock')
  const ref = useRef<HTMLDivElement>(null)
  const mark = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const root = document.documentElement
    let frame = 0
    const report = () => {
      cancelAnimationFrame(frame)
      // Two frames: a bar that rises with the keyboard moves in the frame
      // after the visible area changes.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          const visible = window.visualViewport
          // The foot of the visible area, in the coordinates of a rect.
          // Rects count from the layout viewport in most browsers and from
          // the visible area in iOS Safari; the origin mark, fixed at the
          // layout viewport's top, says which.
          const origin = mark.current?.getBoundingClientRect().top ?? 0
          const bottom = visible
            ? origin + visible.offsetTop + visible.height
            : window.innerHeight
          // The bar's content may be lifted inside it (the editor's toolbar
          // rises above the keyboard by a transform): its highest edge.
          let top = node.getBoundingClientRect().top
          for (const child of node.children)
            top = Math.min(top, child.getBoundingClientRect().top)
          const lift = Math.max(0, Math.min(bottom, bottom - top))
          root.style.setProperty('--qt-dock-h', `${Math.round(lift)}px`)
        })
      })
    }
    report()
    root.setAttribute('data-docked', '')
    const observer = new ResizeObserver(report)
    observer.observe(node)
    const visible = window.visualViewport
    window.addEventListener('scroll', report, { passive: true })
    window.addEventListener('resize', report)
    visible?.addEventListener('resize', report)
    visible?.addEventListener('scroll', report)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', report)
      window.removeEventListener('resize', report)
      visible?.removeEventListener('resize', report)
      visible?.removeEventListener('scroll', report)
      observer.disconnect()
      root.removeAttribute('data-docked')
      root.style.removeProperty('--qt-dock-h')
    }
  }, [])
  return (
    <>
      <div ref={ref} className={cx('qt-dock', className)}>
        {children}
      </div>
      <span ref={mark} className="qt-dock__origin" aria-hidden="true" />
    </>
  )
}
