'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { lineBand } from '../lineMotion'

type Rect = { top: number; left: number; width: number; height: number }

/**
 * What a passage mark draws outside its text: the margin tick of
 * a chosen line or of your place, and the hold's band, one bar per wrapped
 * line, filled left to right in turn over the hold. It measures the mark's
 * line boxes against the reading column (`.qt-prose`, positioned) and
 * measures again when fonts arrive and when the column resizes. Drawn
 * behind the text; it never moves the text. Needs a script; the mark's own
 * fill and underline do not.
 */
/** The mark an overlay draws for: the nearest one before it (a check or
 * a count may sit between them). */
function markOf(node: Element | null): HTMLElement | null {
  for (
    let el = node?.previousElementSibling;
    el;
    el = el.previousElementSibling
  )
    if (el.classList.contains('qt-mark')) return el as HTMLElement
  return null
}

export function LineOverlay({
  kind,
  restartKey,
  bandMs,
}: {
  kind: 'chosen' | 'place' | 'holding' | 'flood'
  /** Restarts the band (the hold restarted). */
  restartKey?: number | string
  /** How long the band takes to cross the line: the hold, or a longer
   * expected wait (a newcomer's account opening). */
  bandMs?: number
}) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [rects, setRects] = useState<Rect[]>([])
  const motion = kind === 'holding' || kind === 'flood'

  // The band and the flood: drawn by lineMotion, behind the text.
  useLayoutEffect(() => {
    if (!motion) return
    const marker = anchor.current
    const mark = markOf(marker)
    const column = marker?.closest('.qt-prose') as HTMLElement | null
    if (!marker || !mark || !column) return
    const holdMs =
      parseFloat(getComputedStyle(column).getPropertyValue('--qt-dur-hold')) ||
      3000
    // The fill's bleed, as the mark draws it (`--qt-mark-bleed`, in em).
    const style = getComputedStyle(mark)
    const bleedEm = parseFloat(style.getPropertyValue('--qt-mark-bleed'))
    const band = lineBand([mark], column, {
      ms: kind === 'flood' ? 0 : (bandMs ?? holdMs),
      bleed: Number.isFinite(bleedEm)
        ? bleedEm * parseFloat(style.fontSize)
        : 0,
    })
    // The mark's fill and its check wait for the flood (data-fresh).
    const lines = String(band.bars.length)
    mark.style.setProperty('--qt-flood-lines', lines)
    const check = mark.nextElementSibling as HTMLElement | null
    if (check?.classList.contains('qt-mark__check'))
      check.style.setProperty('--qt-flood-lines', lines)
    if (kind === 'flood') void band.flood()
    return () => band.remove()
  }, [kind, motion, restartKey, bandMs])

  // The margin ticks.
  useLayoutEffect(() => {
    if (motion) return
    const marker = anchor.current
    const mark = markOf(marker)
    const column = marker?.closest('.qt-prose') as HTMLElement | null
    if (!marker || !mark || !column) return
    const measure = () => {
      const base = column.getBoundingClientRect()
      setRects(
        Array.from(mark.getClientRects()).map((r) => ({
          top: r.top - base.top,
          left: r.left - base.left,
          width: r.width,
          height: r.height,
        }))
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(column)
    let alive = true
    void document.fonts?.ready.then(() => {
      if (alive) measure()
    })
    return () => {
      alive = false
      observer.disconnect()
    }
  }, [kind, motion])

  const first = rects[0]
  return (
    <span ref={anchor} className="qt-line-overlay" aria-hidden="true">
      {!motion && first ? (
        <span
          className="qt-line-overlay__tick"
          data-kind={kind}
          style={{
            top: first.top,
            height: rects.at(-1)!.top + rects.at(-1)!.height - first.top,
          }}
        />
      ) : null}
    </span>
  )
}
