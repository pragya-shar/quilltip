import { useEffect, useState, type RefObject } from 'react'

/**
 * Whether `end`, the last pixel of what a sheet scrolls, is still below the
 * part that shows. An observer, not a scroll-driven animation: those need
 * Safari 26, and the app supports 16.4.
 */
export function useMoreBelow(end: RefObject<HTMLElement | null>): boolean {
  const [below, setBelow] = useState(false)
  useEffect(() => {
    const mark = end.current
    if (!mark) return
    const observer = new IntersectionObserver(
      (entries) => setBelow(!entries.at(-1)!.isIntersecting),
      // The sheet itself, so its slide up from the screen's edge counts for
      // nothing.
      { root: mark.closest('.qt-modal__panel') }
    )
    observer.observe(mark)
    return () => observer.disconnect()
  }, [end])
  return below
}
