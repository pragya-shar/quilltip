import { firstTipUnderWay, firstTipState } from './firstTipState'

/** Reading comes first: a sticky dock taller than this share of the
 * visible height sits in the page's flow instead (`data-in-flow`, and
 * `position: static` set here, so the page's first load carries no rule
 * for it). */
export const IN_FLOW_ABOVE = 0.5
/** Pinned again only below this share: a small change in the dock's own
 * height outside a press never moves it back and forth. (The visible
 * height's own changes never reach the share: it is taken against the
 * largest one at this width.) */
export const PINNED_BELOW = 0.45

/** A press under way in the tip bar: one taken (`data-taken`, TipBar),
 * or the control past idle (`data-phase`, TipControl). */
const PRESSED =
  '[data-taken], .qt-tip:not([data-phase="idle"]):not([data-phase="unavailable"])'
/** A press's end line still standing: the bar's retry lines (TipBar) and
 * a first tip's end note (FirstTipView), which wrap and change the dock's
 * height. */
const ENDED = `${PRESSED}, .qt-read__dock-retry, [data-wraps]`
const FIELDS = 'input, textarea, [contenteditable]'

/**
 * The dock's lift (shell/Dock.tsx): how far the docked bar's top edge is
 * above the bottom of the visible area, as `--qt-dock-h` and `data-docked`
 * on <html>, so toasts sit above the bar. Kept out of the page's first
 * load: the Dock loads it after mount. Returns the way to stop.
 *
 * Also where a sticky dock sits. Measured, never guessed from the text
 * size: when the dock's own height is more than `IN_FLOW_ABOVE` of the
 * visible height (large text on a phone on its side), it is not pinned and
 * sits where it is in the page (after the article, after the writer's
 * list), so nothing covers the text. A sticky box keeps its place in the
 * flow, so the switch moves no text and keeps the reading place. Decided
 * when it loads and on a resize (of the dock or the visible area), never on
 * a scroll, and not while a field has the keyboard up.
 *
 * The visible height is the largest seen at this width (or the large
 * viewport, `100lvh`, if more): a browser bar that shows and hides, or a
 * keyboard on its way down, takes height only for a while, and never
 * decides. A new width (a rotation, a resized browser) starts again.
 *
 * And the dock holds still from a tap to its result: while a press is
 * under way, or a first tip, and until its end line has gone or been
 * answered, nothing is decided; the decision held is made when that ends.
 */
export function measureDock(
  node: HTMLElement,
  originMark: () => HTMLElement | null
): () => void {
  const root = document.documentElement
  let frame = 0
  // Read once, before any decision: only a sticky dock is ever unpinned.
  // (Both docks keep one position in every layout today; a layout that
  // made this one not sticky would need this read again.)
  const sticky = getComputedStyle(node).position === 'sticky'
  let wide = -1
  let tallest = 0
  // A decision held (a press, a field with the keyboard up), made when the
  // hold ends; and whether the first one is made (before it, an end line
  // standing at load is not a press's).
  let owed = false
  let decided = false
  const place = () => {
    if (!sticky) return
    const visible = window.visualViewport
    // The visible height at the page's own scale: a pinch zoom does not
    // count.
    const height = visible ? visible.height * visible.scale : innerHeight
    if (innerWidth !== wide) {
      wide = innerWidth
      tallest = largeViewport()
    }
    tallest = Math.max(tallest, height)
    if (
      !tallest ||
      document.activeElement?.matches(FIELDS) ||
      firstTipUnderWay() ||
      node.querySelector(decided ? ENDED : PRESSED)
    ) {
      owed = true
      return
    }
    owed = false
    decided = true
    const share = node.offsetHeight / tallest
    if (share > IN_FLOW_ABOVE) inFlow(true)
    else if (share < PINNED_BELOW) inFlow(false)
  }
  // The large viewport's height (`100lvh`: the browser's bars put away),
  // 0 where it is not known.
  const largeViewport = () => {
    const ruler = document.createElement('div')
    ruler.style.cssText =
      'position:fixed;inset-block-start:0;block-size:100lvh;visibility:hidden;pointer-events:none'
    document.body.append(ruler)
    const height = ruler.getBoundingClientRect().height
    ruler.remove()
    return height
  }
  // A hold that ends: the decision it held.
  const holdEnded = () => {
    if (owed) resized()
  }
  // Focus leaves a field before it lands elsewhere: decide after.
  let left = 0
  const focusLeft = () => {
    clearTimeout(left)
    left = window.setTimeout(holdEnded)
  }
  const inFlow = (on: boolean) => {
    node.toggleAttribute('data-in-flow', on)
    node.style.position = on ? 'static' : ''
  }
  const resized = () => {
    place()
    report()
  }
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
        const origin = originMark()?.getBoundingClientRect().top ?? 0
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
  resized()
  root.setAttribute('data-docked', '')
  const observer = new ResizeObserver(resized)
  observer.observe(node)
  // The bar's marks come and go with no resize: a press ends, a line goes.
  const marks = new MutationObserver(holdEnded)
  marks.observe(node, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['data-taken', 'data-phase', 'class'],
  })
  const unsubscribe = firstTipState.subscribe(holdEnded)
  document.addEventListener('focusout', focusLeft)
  const visible = window.visualViewport
  window.addEventListener('scroll', report, { passive: true })
  window.addEventListener('resize', resized)
  visible?.addEventListener('resize', resized)
  visible?.addEventListener('scroll', report)
  return () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('scroll', report)
    window.removeEventListener('resize', resized)
    visible?.removeEventListener('resize', resized)
    visible?.removeEventListener('scroll', report)
    observer.disconnect()
    marks.disconnect()
    unsubscribe()
    document.removeEventListener('focusout', focusLeft)
    clearTimeout(left)
    if (sticky) inFlow(false)
    root.removeAttribute('data-docked')
    root.style.removeProperty('--qt-dock-h')
  }
}
