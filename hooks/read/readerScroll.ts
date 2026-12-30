/** Keys that scroll the page: the reader taking the page over. */
export const SCROLL_KEYS: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
])

/**
 * Tells of a page that the reader has scrolled by hand (a wheel, a finger,
 * the scroll bar, a key that scrolls): once, as their next key goes down and
 * before it does anything. A move by Tab, which brings what has the focus
 * into view, or by the page's own code is not theirs. (A browser that sends
 * no press for its scroll bar gives no sign of that one.)
 */
export function onReaderScrolled(tell: () => void): () => void {
  const off = new AbortController()
  const passive = { passive: true, signal: off.signal }
  let byHand = false
  let scrolled = false
  const listen = <K extends keyof WindowEventMap>(
    types: readonly K[],
    is: (event: WindowEventMap[K]) => boolean
  ) => {
    for (const type of types)
      window.addEventListener(
        type,
        (event) => void (byHand = is(event)),
        passive
      )
  }
  listen(['wheel', 'touchmove'], () => true)
  // A mouse that is held down: on the scroll bar, or as it selects.
  listen(['pointerdown'], (event) => event.pointerType === 'mouse')
  window.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerType === 'mouse') byHand = false
    },
    passive
  )
  // A key the page took for itself scrolls nothing by itself.
  listen(
    ['keydown'],
    (event) => SCROLL_KEYS.has(event.key) && !event.defaultPrevented
  )
  window.addEventListener('scroll', () => void (scrolled ||= byHand), passive)
  window.addEventListener(
    'keydown',
    () => {
      if (!scrolled) return
      scrolled = false
      tell()
    },
    { ...passive, capture: true }
  )
  return () => off.abort()
}
