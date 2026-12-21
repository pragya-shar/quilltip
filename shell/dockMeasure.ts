import { firstTipUnderWay, firstTipState } from './firstTipState'
import { lineMovesStarted, onLineMoveStart } from './pageMove'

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
 * bar is capped (`CAPPED_ROOM_SHARE`) or sits open in the page's flow, as
 * any dock does past `IN_FLOW_ABOVE`. */
export const IN_FLOW_ABOVE_ASKED = 2 / 3
/** Between the two shares a dock that rests stays pinned only while this
 * much of the small viewport is left above it when open, in rem (the
 * text's rows grow with it): the header's room and two rows of the
 * article. A shorter view puts it in the flow, as at `IN_FLOW_ABOVE`. */
export const ROOM_ABOVE_ASKED_REM = 8
/** A dock that rests and is too tall open for either share (large text,
 * page zoom on a phone upright) stays pinned all the same while its first
 * rows fit under a cap: who wrote the line with Keep and Share, and the tip
 * button. The cap leaves `ROOM_ABOVE_ASKED_REM` of the small viewport above
 * the open bar, and never less than this share of it, for the article. The
 * rest of the bar scrolls inside it (`data-capped`, `--qt-dock-cap`,
 * read.css). Rows that do not fit under the cap put the bar in the flow, as
 * before. */
export const CAPPED_ROOM_SHARE = 0.5
/** The cap for a dock that rests, in CSS px, from the small viewport and
 * the root's font size. */
export const restingCap = (small: number, rem: number) =>
  Math.floor(
    small - Math.max(ROOM_ABOVE_ASKED_REM * rem, small * CAPPED_ROOM_SHARE)
  )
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
/** How many frames after a focus in a capped dock its page hold waits for
 * the browser's move for it: WebKit makes it in a task after the focus,
 * by the next frame, or a frame or two later on a busy page. */
const FOCUS_MOVE_FRAMES = 3
/** An end that stands in the bar, as the bar as drawn sees it (`keepDrawn`):
 * as ENDED, but a wallet tip's control only with its reason shown. Its
 * control has no phase of its own, so ENDED takes it for an end even idle,
 * and a bar with it would never be checked as drawn. */
const STANDS =
  '.qt-tip:not(.qt-read__wallet-tip):not([data-phase="idle"]):not([data-phase="unavailable"]), .qt-read__wallet-tip[data-phase], .qt-read__wallet-tip .qt-tip__note, .qt-read__dock-retry, [data-wraps]'
/** A field that brings a keyboard up: not a checkbox, a radio, a slider
 * or a button input, nor an element made not editable. */
const FIELDS =
  'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="reset"], [type="image"], [type="file"], [type="color"], [type="hidden"])'
/** The row that ends a dock's first rows: the tip button's (TipBar). A
 * capped dock keeps everything down to it in view when it opens. Only a
 * bar in rows, its button's row under its first (who wrote the line, with
 * Keep and Share), is capped: where the two sit side by side (a short,
 * wide view) the bar is already as low as it goes, and a view too short
 * for it keeps it in the flow. */
const HEAD_START = ':scope > .qt-read__top'
const HEAD_END = ':scope > .qt-read__dock-row'
/** What the bar says of a press or its end: a press under way, the
 * control past idle, a first tip's end note, the first row's words for a
 * press (a wait, or a passkey closed: `data-said`), a reason over the bar,
 * a wallet tip under way or its choices after it ended. In a capped dock a
 * new one is scrolled into the dock's view, never the page's. */
const SAYS = `${IN_FLIGHT}, ${ENDED}, [data-said], .qt-read__off, .qt-tip__note, [data-wallet-tip-action]:not([data-wallet-tip-action="idle"], [data-quiet])`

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
 * `ROOM_ABOVE_ASKED_REM` stays above it; taller, it stays pinned with its
 * height capped while its first rows fit under the cap (`restingCap`), and
 * the rest of it scrolls inside. A sticky box keeps its place in the flow,
 * so the switch moves no text and keeps the reading place.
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
  // What the last decision was made from, and the inputs whose cap the bar
  // as drawn did not hold (`keepDrawn`).
  let inputs = ''
  let refused = ''
  // A focus's page hold, waiting for the next frame.
  let still = 0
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
  // From a tap to its result, and while a field has the keyboard up, the
  // dock holds still.
  const stillHeld = () =>
    !!document.activeElement?.matches(FIELDS) ||
    firstTipUnderWay() ||
    !!node.querySelector(IN_FLIGHT)
  const place = () => {
    if (!sticky) return
    if (
      !small ||
      stillHeld() ||
      (decided && !newView && node.querySelector(ENDED))
    ) {
      owed = true
      return
    }
    owed = false
    decided = true
    newView = false
    const { open, head, rests } = pinnedHeight()
    const share = open / small
    const rem = rootFontSize()
    const tooTall = rests
      ? share > IN_FLOW_ABOVE_ASKED ||
        (share > IN_FLOW_ABOVE && small - open < ROOM_ABOVE_ASKED_REM * rem)
      : share > IN_FLOW_ABOVE
    // Too tall open, but its first rows fit under the cap: pinned, capped,
    // unless the bar as drawn did not hold that cap for these same inputs.
    inputs = [wide, small, rem, open, head].join(' ')
    const cap = rests && tooTall ? restingCap(small, rem) : 0
    const fits = cap > 0 && head <= cap && refused !== inputs
    capped(fits ? cap : 0)
    inFlow(tooTall && !fits)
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
  // Read uncapped too, so a cap never feeds back into its own decision;
  // the place the reader scrolled the capped bar to is kept. `head`: the
  // height down to the end of the first rows (the whole bar where it has
  // no such row in view, or its parts sit side by side).
  const pinnedHeight = () => {
    const flow = node.hasAttribute('data-in-flow')
    const rests = node.hasAttribute('data-rests')
    const cap = node.getAttribute('data-capped')
    const scrolled = node.scrollTop
    if (flow) inFlow(false)
    if (cap !== null) node.removeAttribute('data-capped')
    if (rests) node.setAttribute('data-measure', '')
    const open = node.offsetHeight
    const head = firstRows() ?? open
    if (rests) node.removeAttribute('data-measure')
    if (cap !== null) node.setAttribute('data-capped', cap)
    if (flow) inFlow(true)
    if (scrolled) node.scrollTop = scrolled
    return { open, head, rests }
  }
  // The height down to the end of the first rows, in the layout as it is
  // now, or none where there are no such rows in view or they sit side by
  // side.
  const firstRows = () => {
    const start = node.querySelector<HTMLElement>(HEAD_START)
    const end = node.querySelector<HTMLElement>(HEAD_END)
    const inRows =
      !start ||
      start.offsetParent !== node ||
      (!!end && end.offsetTop >= start.offsetTop + start.offsetHeight)
    return end && end.offsetParent === node && inRows
      ? end.offsetTop + end.offsetHeight
      : null
  }
  // The capped bar as it is drawn: there a press's words take the bar's
  // width (read.css), and a classic scrollbar some of it, so first rows that
  // fit measured whole may not fit drawn. Then the bar sits in the flow, and
  // is capped again only once an input of the decision changes: one way, so
  // it never flickers. Not while the dock holds still, nor while an end
  // stands in it (it is read there, the bar as it is). A bar the reader saw
  // capped (`seen`) stays in view with what it just said: the page moves
  // under it to its place in the flow, its top where it was, or higher so
  // that its first rows end in the view.
  const keepDrawn = (seen: boolean) => {
    const cap = Number(node.getAttribute('data-capped'))
    if (!cap || stillHeld()) return
    if (decided && !newView && node.querySelector(STANDS)) return
    if ((firstRows() ?? 0) <= cap) return
    refused = inputs
    const was = node.getBoundingClientRect().top
    capped(0)
    inFlow(true)
    // Not capped now: a focus's page hold no longer applies.
    cancelAnimationFrame(still)
    still = 0
    if (!seen) return
    const pad = parseFloat(getComputedStyle(node).paddingBottom) || 0
    const rows = Math.min(
      node.offsetHeight,
      (firstRows() ?? node.offsetHeight) + pad
    )
    const to = Math.max(0, Math.min(was, window.innerHeight - rows))
    const now = node.getBoundingClientRect().top
    if (now !== to) window.scrollBy({ top: now - to, behavior: 'instant' })
  }
  // The cap, as `--qt-dock-cap` for read.css and `data-capped` (its value
  // in px, for tests), or none.
  const capped = (cap: number) => {
    if (cap > 0) {
      node.setAttribute('data-capped', String(cap))
      node.style.setProperty('--qt-dock-cap', `${cap}px`)
    } else {
      node.removeAttribute('data-capped')
      node.style.removeProperty('--qt-dock-cap')
    }
  }
  // Focus in a capped dock scrolls the dock, not the page. WebKit also
  // moves the page for a control in the dock's lower part (its box, less
  // the pinned dock's negative scroll margin, shell/shell.css, has no
  // height left), before the focus event or in a task after it: the page
  // is put back in the next frame, before it is drawn. Left alone: a page
  // that is moving (a fling, a line on its way: a scroll event in the
  // frames before), and the chosen line brought into view
  // (shell/pageMove.ts), until the page is still.
  let pageAt = { x: window.scrollX, y: window.scrollY }
  // The page moves until two frames pass with no scroll event. The hold's
  // own moves (the focus's, while it waits, and its putting back) are not
  // counted. `lineStill`: the line moves started when the page was last
  // still.
  let moving = false
  let calm = 0
  let ticking = 0
  let lineStill = lineMovesStarted()
  let putBack: number | null = null
  const tick = () => {
    calm++
    if (calm < 2) {
      ticking = requestAnimationFrame(tick)
      return
    }
    ticking = 0
    moving = false
    lineStill = lineMovesStarted()
  }
  const pageMoved = () => {
    if (window.scrollX === pageAt.x && window.scrollY === pageAt.y) return
    pageAt = { x: window.scrollX, y: window.scrollY }
    if (putBack === window.scrollY) {
      putBack = null
      return
    }
    if (still) return
    moving = true
    calm = 0
    if (!ticking) ticking = requestAnimationFrame(tick)
  }
  // A line move counts from its start, scroll event or not: one that does
  // not move the page (at its place already, or less than a pixel off) is
  // taken up by the same two calm frames.
  const lineMoved = () => {
    calm = 0
    if (!ticking) ticking = requestAnimationFrame(tick)
  }
  const lineOnItsWay = () => lineMovesStarted() !== lineStill
  const focusIn = (event: FocusEvent) => {
    if (!node.hasAttribute('data-capped')) return
    if (!(event.target instanceof Node) || !node.contains(event.target)) return
    if (moving || lineOnItsWay()) return
    const { x, y } = pageAt
    const before = window.scrollX !== x || window.scrollY !== y
    const hold = (frames: number) => {
      still = requestAnimationFrame(() => {
        still = 0
        if (lineOnItsWay()) return
        // This frame's scroll events came first: a move the focus made
        // after its event is in `pageAt` now.
        if (before || pageAt.x !== x || pageAt.y !== y) {
          putBack = y
          window.scrollTo({ left: x, top: y, behavior: 'instant' })
        } else if (frames > 1) hold(frames - 1)
      })
    }
    cancelAnimationFrame(still)
    hold(FOCUS_MOVE_FRAMES)
  }
  // A capped dock that opens shows its first rows; a new word from the bar
  // (a press under way, its end, a wallet tip's state) is scrolled into the
  // dock's view by the dock's own scroll, so the page never moves for it.
  let said = new Set<Element>()
  const reveal = (opened: boolean) => {
    const now = new Set(node.querySelectorAll(SAYS))
    const fresh = [...now].find(
      (part) => !said.has(part) && part.getClientRects().length > 0
    )
    said = now
    if (!node.hasAttribute('data-capped')) return
    // The receipt stands over the whole capped bar, from its top.
    if (opened || node.querySelector(':scope > .qt-receipt')) {
      node.scrollTop = 0
      return
    }
    if (!fresh) return
    const box = node.getBoundingClientRect()
    const part = fresh.getBoundingClientRect()
    const top = box.top + (parseFloat(getComputedStyle(node).paddingTop) || 0)
    if (part.top < top) node.scrollTop -= top - part.top
    else if (part.bottom > box.bottom)
      node.scrollTop += Math.min(part.bottom - box.bottom, part.top - top)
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
    else keepDrawn(true)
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
    const seen = node.hasAttribute('data-capped')
    place()
    keepDrawn(seen)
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
        // A capped bar scrolls inside itself: what it holds above its top is
        // scrolled out of view, not drawn, so its own top is the edge.
        if (!node.hasAttribute('data-capped'))
          for (const child of node.children)
            top = Math.min(top, child.getBoundingClientRect().top)
        const lift = Math.max(0, Math.min(bottom, bottom - top))
        root.style.setProperty('--qt-dock-h', `${Math.round(lift)}px`)
      })
    })
  }
  view()
  resized()
  said = new Set(node.querySelectorAll(SAYS))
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
    reveal(
      records.some(
        (record) =>
          record.target === node &&
          record.attributeName === 'data-open' &&
          node.hasAttribute('data-open')
      )
    )
    report()
  })
  node.addEventListener('animationend', report)
  marks.observe(node, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      'data-taken',
      'data-phase',
      'class',
      'data-rests',
      'data-open',
      'data-wallet-tip-action',
      'data-said',
    ],
  })
  const unsubscribe = firstTipState.subscribe(holdEnded)
  const lineMoveStops = onLineMoveStart(lineMoved)
  document.addEventListener('focusout', focusLeft)
  node.addEventListener('focusin', focusIn)
  // The visible area moves the lift only, never the placement.
  const visible = window.visualViewport
  window.addEventListener('scroll', report, { passive: true })
  window.addEventListener('scroll', pageMoved, { passive: true })
  window.addEventListener('resize', report)
  visible?.addEventListener('resize', report)
  visible?.addEventListener('scroll', report)
  return () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('scroll', report)
    window.removeEventListener('scroll', pageMoved)
    window.removeEventListener('resize', report)
    visible?.removeEventListener('resize', report)
    visible?.removeEventListener('scroll', report)
    observer.disconnect()
    ruler.remove()
    marks.disconnect()
    node.removeEventListener('animationend', report)
    unsubscribe()
    lineMoveStops()
    document.removeEventListener('focusout', focusLeft)
    node.removeEventListener('focusin', focusIn)
    cancelAnimationFrame(still)
    cancelAnimationFrame(ticking)
    clearTimeout(left)
    clearTimeout(quiet)
    if (sticky) inFlow(false)
    capped(0)
    root.removeAttribute('data-docked')
    root.style.removeProperty('--qt-dock-h')
  }
}
