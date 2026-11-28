'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { LineBand } from '../lineMotion'

type LineMotion = typeof import('../lineMotion')
let motionModule: LineMotion | null = null
let motionLoading: Promise<LineMotion> | null = null

/**
 * The band and the flood load on first use, not with every reading page:
 * from the moment a line is chosen (a tip may follow), so they are there
 * by the time a line holds. Until they arrive a line holds with a static
 * band, and the hold's rules never wait on them.
 */
export function loadLineMotion(): Promise<LineMotion> {
  motionLoading ??= import('../lineMotion').then((module) => {
    motionModule = module
    return module
  })
  return motionLoading
}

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
  /** The motion has not arrived yet: a static band holds its place. */
  const [waiting, setWaiting] = useState(false)
  const motion = kind === 'holding' || kind === 'flood'

  // A chosen line may be tipped next: the motion starts loading now.
  useEffect(() => {
    if (kind === 'chosen') void loadLineMotion().catch(() => {})
  }, [kind])

  // The band and the flood: drawn by lineMotion, behind the text.
  useLayoutEffect(() => {
    if (!motion) return
    const marker = anchor.current
    const mark = markOf(marker)
    const column = marker?.closest('.qt-prose') as HTMLElement | null
    if (!marker || !mark || !column) return
    const startedAt = performance.now()
    let band: LineBand | null = null
    let alive = true
    const draw = (module: LineMotion) => {
      if (!alive) return
      const holdMs =
        parseFloat(
          getComputedStyle(column).getPropertyValue('--qt-dur-hold')
        ) || 3000
      // The fill's bleed, as the mark draws it (`--qt-mark-bleed`, in em).
      const style = getComputedStyle(mark)
      const bleedEm = parseFloat(style.getPropertyValue('--qt-mark-bleed'))
      band = module.lineBand([mark], column, {
        ms: kind === 'flood' ? 0 : (bandMs ?? holdMs),
        bleed: Number.isFinite(bleedEm)
          ? bleedEm * parseFloat(style.fontSize)
          : 0,
        startedAt,
      })
      // The mark's fill and its check wait for the flood (data-fresh).
      const lines = String(band.bars.length)
      mark.style.setProperty('--qt-flood-lines', lines)
      const check = mark.nextElementSibling as HTMLElement | null
      if (check?.classList.contains('qt-mark__check'))
        check.style.setProperty('--qt-flood-lines', lines)
      marker.setAttribute('data-motion-ready', '')
      setWaiting(false)
      if (kind === 'flood') void band.flood()
    }
    if (motionModule) draw(motionModule)
    else {
      setWaiting(true)
      loadLineMotion().then(draw, () => {})
    }
    return () => {
      alive = false
      band?.remove()
      marker.removeAttribute('data-motion-ready')
    }
  }, [kind, motion, restartKey, bandMs])

  // The margin ticks, and the static band while the motion loads.
  const measured = !motion || (waiting && kind === 'holding')
  useLayoutEffect(() => {
    if (!measured) return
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
  }, [kind, measured])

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
      {kind === 'holding' && waiting
        ? rects.map((r, index) => (
            <span
              key={index}
              className="qt-line-overlay__static-band"
              style={{
                top: r.top,
                left: r.left,
                width: r.width,
                height: r.height,
              }}
            />
          ))
        : null}
    </span>
  )
}
