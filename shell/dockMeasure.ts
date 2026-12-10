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

/** A press in flight in the tip bar, from the tap to its result: one
 * taken (`data-taken`, TipBar), or the control holding, sending, checking
 * or just sent (`data-phase`, TipControl; Sent gives way by itself). */
const IN_FLIGHT = ['holding', 'sending', 'checking', 'sent'].reduce(
  (list, phase) => `${list}, .qt-tip[data-phase="${phase}"]`,
  '[data-taken]'
)
/** An end standing in the bar, which may stay as long as the page is open:
 * the control past idle (add money, offline, not sent, …), the bar's retry
 * lines (TipBar) and a first tip's end note (FirstTipView). They wrap and
 * change the dock's height. */
const ENDED =
  '.qt-tip:not([data-phase="idle"]):not([data-phase="unavailable"]), .qt-read__dock-retry, [data-wraps]'
/** A field that brings a keyboard up: not a checkbox, a radio, a slider
 * or a button input, nor an element made not editable. */
const FIELDS =
  'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="reset"], [type="image"], [type="file"], [type="color"], [type="hidden"])'
/** Quiet after the last resize, no field focused, before the largest height
 * is taken again: a browser made shorter for good (split screen, a shorter
 * desktop browser) counts then; a browser bar or a keyboard on its way
 * down does not last that long. */
export const SETTLED_AFTER_MS = 1000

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
 * decides. A new width (a rotation, a resized browser) starts again, and so
 * does a height that has stayed for `SETTLED_AFTER_MS` with no field
 * focused (the larger of it and `100lvh`): a browser made shorter for good.
 *
 * And the dock holds still from a tap to its result: while a press is in
 * flight, or a first tip, nothing is decided; the decision held is made
 * when that ends. An end that stands (a line that wraps, add money,
 * offline) holds only the dock's own changes at this width: a new width,
 * or a largest height lowered, decides through it.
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
  // hold ends; whether the first one is made (before it, an end standing at
  // load is not a press's); and a new view not decided yet (a new width, or
  // a largest height lowered), which an end standing does not hold.
  let owed = false
  let decided = false
  let newView = false
  // The visible height at the page's own scale: a pinch zoom does not count.
  const seen = () => {
    const visible = window.visualViewport
    return visible ? visible.height * visible.scale : innerHeight
  }
  const place = () => {
    if (!sticky) return
    if (innerWidth !== wide) {
      wide = innerWidth
      tallest = largeViewport()
      newView = true
    }
    tallest = Math.max(tallest, seen())
    if (
      !tallest ||
      document.activeElement?.matches(FIELDS) ||
      firstTipUnderWay() ||
      node.querySelector(IN_FLIGHT) ||
      (decided && !newView && node.querySelector(ENDED))
    ) {
      owed = true
      return
    }
    owed = false
    decided = true
    newView = false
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
  // Quiet for a while, no field focused: the height now (or `100lvh`, if
  // more and known) is the largest. Where `100lvh` is not known, the
  // largest stays: a browser bar shown for a while never lowers it.
  let quiet = 0
  const settled = () => {
    if (document.activeElement?.matches(FIELDS)) return
    const large = largeViewport()
    if (!large || wide !== innerWidth) return
    const height = Math.max(large, seen())
    if (height >= tallest) return
    tallest = height
    newView = true
    resized()
  }
  const settleLater = () => {
    clearTimeout(quiet)
    quiet = window.setTimeout(settled, SETTLED_AFTER_MS)
  }
  const viewResized = () => {
    resized()
    settleLater()
  }
  // Focus leaves a field before it lands elsewhere: decide after.
  let left = 0
  const focusLeft = () => {
    clearTimeout(left)
    left = window.setTimeout(holdEnded)
    settleLater()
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
  window.addEventListener('resize', viewResized)
  visible?.addEventListener('resize', viewResized)
  visible?.addEventListener('scroll', report)
  return () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('scroll', report)
    window.removeEventListener('resize', viewResized)
    visible?.removeEventListener('resize', viewResized)
    visible?.removeEventListener('scroll', report)
    observer.disconnect()
    marks.disconnect()
    unsubscribe()
    document.removeEventListener('focusout', focusLeft)
    clearTimeout(left)
    clearTimeout(quiet)
    if (sticky) inFlow(false)
    root.removeAttribute('data-docked')
    root.style.removeProperty('--qt-dock-h')
  }
}
