import { firstTipUnderWay, firstTipState } from './firstTipState'

/** Reading comes first: a sticky dock taller than this share of the
 * small viewport sits in the page's flow instead (`data-in-flow`, and
 * `position: static` set here, so the page's first load carries no rule
 * for it). One line, no band. A fresh load, a rotation and a zoom step
 * place the same page in the same view the same way. Three paths differ
 * from a fresh load, by design: an end that stands keeps pinned a dock
 * that grew past half (to 0.65, say), where a fresh load puts it in the
 * flow; a smaller small viewport at the same width (a Safari banner)
 * counts after `SETTLED_AFTER_MS`; and a rotation with a keyboard up that
 * resizes the content (Android) puts the dock in the flow at the blur,
 * until the keyboard is down. */
export const IN_FLOW_ABOVE = 0.5
/** The share for a dock that rests as one row until the reader reaches
 * for it (`data-rests`, shell/Dock.tsx; the tip bar for a newcomer): at
 * rest it takes one row, so open it may take more of the view before it
 * leaves it. A phone on its side keeps the open bar under the chosen
 * line. Every such dock gets this share, however it came to be open (a
 * chosen line, its own button, a page that opened on a line). Past it the
 * bar sits open in the page's flow, as any dock does past
 * `IN_FLOW_ABOVE`. */
export const IN_FLOW_ABOVE_ASKED = 2 / 3
/** Between the two shares a dock that rests stays pinned only while this
 * much of the small viewport is left above it when open, in rem (the
 * text's rows grow with it): the header's room and two rows of the
 * article. A shorter view puts it in the flow, as at `IN_FLOW_ABOVE`. */
export const ROOM_ABOVE_ASKED_REM = 8
/** Quiet, no field focused, before a smaller small viewport at the same
 * width counts: a browser made shorter for good (split screen) counts
 * then; a keyboard that resizes the content, on its way down after its
 * field lets go, does not last that long. */
export const SETTLED_AFTER_MS = 1000

/** A press in flight in the tip bar, from the tap to its result: one
 * taken (`data-taken`, TipBar), or the control sending, checking or just
 * sent (`data-phase`, TipControl; Sent gives way to the receipt, which
 * stands over the bar and leaves its height alone). */
const IN_FLIGHT = ['sending', 'checking', 'sent'].reduce(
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

/**
 * The dock's lift (shell/Dock.tsx): how far the docked bar's top edge is
 * above the bottom of the visible area, as `--qt-dock-h` and `data-docked`
 * on <html>, so toasts sit above the bar. Kept out of the page's first
 * load: the Dock loads it after mount. Returns the way to stop.
 *
 * Also where a sticky dock sits. Measured, never guessed from the text
 * size: when the dock's own height is more than `IN_FLOW_ABOVE` of the
 * small viewport (large text on a phone on its side), it is not pinned and
 * sits where it is in the page (after the article, after the writer's
 * list), so nothing covers the text. A dock that rests as one row is
 * measured open and may take `IN_FLOW_ABOVE_ASKED`, while
 * `ROOM_ABOVE_ASKED_REM` stays above it. A sticky box keeps its place in
 * the flow, so the switch moves no text and keeps the reading place.
 *
 * The share is the dock's height as pinned over the small viewport
 * (`100svh`: the height with the browser's bars shown), both in CSS
 * pixels. The height is read with the dock pinned, so where it sits never
 * feeds back into the share. Both are watched as boxes (one
 * ResizeObserver, on a fixed `100svh` ruler and on the dock), not through
 * resize events: a browser bar showing or hiding, a pinch zoom and an iOS
 * keyboard change neither box, so they cannot reach the decision, and a
 * dock too tall with the bars shown stays in the flow when they hide. The
 * ruler changes with the width (a rotation, a resized browser) and with
 * Safari's page zoom, and the dock is placed again then; a smaller one at
 * the same width counts once it has stayed `SETTLED_AFTER_MS` with no
 * field focused (a browser made shorter for good, not a keyboard on its
 * way down). (iOS Safari reports its page zoom as `visualViewport.scale`,
 * with every height already in zoomed CSS pixels: no height here is
 * multiplied by a scale.)
 *
 * Not decided while a field has the keyboard up (a keyboard that resizes
 * the content shrinks the small viewport too). And the dock holds still
 * from a tap to its result: while a press is in flight, or a first tip,
 * nothing is decided; the decision held is made when that ends. An end
 * that stands (a line that wraps, add money, offline) holds only the
 * dock's own changes in this view: a new width or small viewport decides
 * through it.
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
  // The small viewport, as a box: fixed, as wide as the viewport and
  // `100svh` tall, never seen. Its width tells a new view from a shorter
  // one.
  const ruler = document.createElement('div')
  ruler.setAttribute('aria-hidden', 'true')
  ruler.style.cssText =
    'position:fixed;inset-block-start:0;inset-inline:0;block-size:100svh;visibility:hidden;pointer-events:none;contain:strict'
  document.body.append(ruler)
  let wide = -1
  let small = 0
  // A decision held (a press, a field with the keyboard up), made when the
  // hold ends; whether the first one is made (before it, an end standing at
  // load is not a press's); and a new view not decided yet (a new width or
  // small viewport), which an end standing does not hold.
  let owed = false
  let decided = false
  let newView = false
  // The ruler's box: a new width, or a larger small viewport, is a new view
  // at once; a smaller one at the same width waits to be settled. Its
  // height is the root's client height (the same height in iOS Safari)
  // where `svh` is not known.
  const view = () => {
    const box = ruler.getBoundingClientRect()
    const height = box.height || root.clientHeight
    if (box.width !== wide || height > small) {
      wide = box.width
      small = height
      newView = true
    } else if (height < small) settleLater()
  }
  const place = () => {
    if (!sticky) return
    if (
      !small ||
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
    const { open, rests } = pinnedHeight()
    const share = open / small
    inFlow(
      rests
        ? share > IN_FLOW_ABOVE_ASKED ||
            (share > IN_FLOW_ABOVE &&
              small - open < ROOM_ABOVE_ASKED_REM * rootFontSize())
        : share > IN_FLOW_ABOVE
    )
  }
  const rootFontSize = () => parseFloat(getComputedStyle(root).fontSize) || 16
  // The dock's height as pinned. A sticky box is the size of a static one,
  // and no rule keys on the placement; read pinned all the same, so no
  // rule added later can make a placement undo itself.
  // A bar that rests as one row until the reader reaches for it
  // (`data-rests`) is placed by its height when open (`data-measure` shows
  // it open for the read): opening it never moves it out of reach, and a
  // bar too tall to pin when open does not rest (read.css). The same bar
  // gets the same share at rest and open.
  const pinnedHeight = () => {
    const flow = node.hasAttribute('data-in-flow')
    const rests = node.hasAttribute('data-rests')
    if (flow) inFlow(false)
    if (rests) node.setAttribute('data-measure', '')
    const open = node.offsetHeight
    if (rests) node.removeAttribute('data-measure')
    if (flow) inFlow(true)
    return { open, rests }
  }
  // Quiet for a while, no field focused: a smaller small viewport at this
  // width counts.
  let quiet = 0
  const settled = () => {
    if (document.activeElement?.matches(FIELDS)) return
    const box = ruler.getBoundingClientRect()
    const height = box.height || root.clientHeight
    if (box.width !== wide || !height || height >= small) return
    small = height
    newView = true
    resized()
  }
  const settleLater = () => {
    clearTimeout(quiet)
    quiet = window.setTimeout(settled, SETTLED_AFTER_MS)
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
  // A box changed: the ruler (a new view, or a shorter one) or the dock.
  const boxes = () => {
    view()
    resized()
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
  view()
  resized()
  root.setAttribute('data-docked', '')
  const observer = new ResizeObserver(boxes)
  observer.observe(ruler)
  observer.observe(node)
  // The bar's marks come and go with no resize: a press ends, a line goes.
  // So does what stands over the bar (the receipt): toasts sit above it, at
  // the height it has once it has risen.
  const marks = new MutationObserver((records) => {
    // The dock became another kind (a bar that rests, or no longer: a
    // session found). Its share changed, so it is a new view, which an end
    // standing does not hold.
    if (
      records.some(
        (record) =>
          record.target === node && record.attributeName === 'data-rests'
      )
    ) {
      newView = true
      resized()
      return
    }
    holdEnded()
    report()
  })
  node.addEventListener('animationend', report)
  marks.observe(node, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['data-taken', 'data-phase', 'class', 'data-rests'],
  })
  const unsubscribe = firstTipState.subscribe(holdEnded)
  document.addEventListener('focusout', focusLeft)
  // The visible area moves the lift only, never the placement.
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
    ruler.remove()
    marks.disconnect()
    node.removeEventListener('animationend', report)
    unsubscribe()
    document.removeEventListener('focusout', focusLeft)
    clearTimeout(left)
    clearTimeout(quiet)
    if (sticky) inFlow(false)
    root.removeAttribute('data-docked')
    root.style.removeProperty('--qt-dock-h')
  }
}
