import { useLayoutEffect, useState, type RefObject } from 'react'

/** What a pinned foot leaves of the receipt above it, in rem, so the room
 * grows with the text. */
export const ROOM_ABOVE_REM = 6

/**
 * Whether the receipt's foot may stay pinned at the bottom of what the sheet
 * scrolls: only where the receipt keeps `ROOM_ABOVE_REM` in view above it.
 * The foot is as tall pinned as not, so the answer never changes itself.
 * `--qt-receipt-foot` on the receipt is what a pinned foot covers, so what
 * is scrolled to comes to rest above it (receipt.css). `--qt-receipt-lift` on
 * the sheet is how far a pinned foot's top is above the sheet's bottom edge,
 * so a toast comes to rest above it too.
 */
export function useFootPins(foot: RefObject<HTMLElement | null>): boolean {
  const [pins, setPins] = useState(false)
  useLayoutEffect(() => {
    const own = foot.current
    const panel = own?.closest<HTMLElement>('.qt-modal__panel')
    const body = own?.closest('.qt-modal__body')
    const sheet = own?.closest<HTMLElement>('.qt-modal')
    if (!own || !panel || !body || !sheet) return
    const fit = () => {
      // A crowded sheet scrolls as one, its head too (modalViewport.ts).
      const whole = sheet.hasAttribute('data-whole')
      const rem = parseFloat(
        getComputedStyle(document.documentElement).fontSize
      )
      const pinned =
        (whole ? panel : body).clientHeight - own.offsetHeight >=
        ROOM_ABOVE_REM * rem
      own.parentElement?.style.setProperty(
        '--qt-receipt-foot',
        pinned ? `${own.offsetHeight}px` : '0px'
      )
      // Layout, not what shows: the sheet may still be moving in.
      const under = [body, panel].map((box) =>
        parseFloat(getComputedStyle(box).paddingBottom)
      )
      const below = sheet.clientHeight - panel.offsetTop - panel.offsetHeight
      sheet.style.setProperty(
        '--qt-receipt-lift',
        `${below + under[0]! + under[1]! + own.offsetHeight}px`
      )
      setPins(pinned)
    }
    fit()
    const observer = new ResizeObserver(fit)
    for (const part of [own, body, panel, sheet]) observer.observe(part)
    return () => {
      observer.disconnect()
      sheet.style.removeProperty('--qt-receipt-lift')
    }
  }, [foot])
  return pins
}
