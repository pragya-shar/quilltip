import { canTakeFocus } from '@/system/focusRescue'
import { inputModality } from '@/system/inputModality'
import { firstTipUnderWay, firstTipState } from './firstTipState'

/** Reading comes first: a sticky dock taller than this share of the
 * small viewport sits in the page's flow instead (`data-in-flow`, and
 * `position: static` set here, so the page's first load carries no rule
 * for it). One line, no band. A fresh load, a rotation and a zoom step
 * place the same page in the same view the same way. Four paths differ
 * from a fresh load, by design: an end that stands keeps pinned a dock
 * that grew past half (to 0.65, say), where a fresh load puts it in the
 * flow; so does a press in the dock, until the reader reads on
 * (`IN_FLOW_ABOVE_ASKED`); a smaller small viewport at the same width (a
 * Safari banner) counts after `SETTLED_AFTER_MS`; and a rotation with a
 * keyboard up that resizes the content (Android) puts the dock in the flow
 * at the blur, until the keyboard is down. */
export const IN_FLOW_ABOVE = 0.5
/** The share for a dock that rests as one row until the reader reaches
 * for it (`data-rests`, shell/Dock.tsx; the tip bar for a newcomer): at
 * rest it takes one row, so open it may take more of the view before it
 * leaves it. A phone on its side keeps the open bar under the chosen
 * line. Every such dock gets this share, however it came to be open (a
 * chosen line, its own button, a page that opened on a line). Past it the
 * bar is capped (`CAPPED_ROOM_SHARE`) or sits open in the page's flow, as
 * any dock does past `IN_FLOW_ABOVE`.
 * Any other dock gets this share too once the reader pressed something in
 * it while it was pinned: they reached for it, so what the press brings
 * (money that arrives, and the amounts' row with it) does not take it from
 * under them. Until they read on by a screen, or a new view. */
export const IN_FLOW_ABOVE_ASKED = 2 / 3
/** Between the two shares such a dock stays pinned only while this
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
/** An end that stands in the bar, as the bar as drawn sees it (`keepDrawn`):
 * as ENDED, but a wallet tip's control only with its reason shown. Its
 * control has no phase of its own, so ENDED takes it for an end even idle,
 * and a bar with it would never be checked as drawn. */
const STANDS =
  '.qt-tip:not(.qt-read__wallet-tip):not([data-phase="idle"]):not([data-phase="unavailable"]), .qt-read__wallet-tip[data-phase], .qt-read__wallet-tip .qt-tip__note, .qt-read__dock-retry, [data-wraps]'
/** The receipt, risen over the whole bar from the bar it was sent with
 * (DockReceipt). */
const RECEIPT = ':scope > .qt-receipt'
/** What keeps the bar where it is while it stands, against its own
 * changes: an end (a money error, a line that wraps) or the receipt. Only
 * the reader moves it on: closes it, or reads on. A new view still does. */
const HOLDS = `${ENDED}, ${RECEIPT}`
/** What keeps the bar where it is against its new kind (a session found,
 * `data-rests` gone): an end as the bar as drawn sees it (STANDS: a wallet
 * tip's idle control is no end), or the receipt. */
const KIND_HOLDS = `${STANDS}, ${RECEIPT}`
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

/** A note in the bar that can ask for more room than the bar may take: a
 * first tip's end (FirstTipView), why tipping is off or how an earlier tip
 * ended (heldWays), a reason over the button (TipControl). */
const NOTES = ':scope > .qt-read__peek, :scope > .qt-read__off, .qt-tip__note'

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
 * that stands (a line that wraps, add money, offline) or the receipt holds
 * the dock's own changes and its new kind (a session found) in this view,
 * until the reader closes it or reads on: a new width or small viewport
 * decides through it, and a bar the receipt stands over capped is capped
 * for the new view. The dock's own changes and its new kind also wait while
 * a keyboard reader's focus is in the bar, until it leaves.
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
  // A decision owed because the dock became another kind: a touch or mouse
  // reader gets the article's room back at once.
  let kindOwed = false
  // Every decision but a new view's waits while a keyboard reader's focus
  // is in the bar: the bar never leaves from under it. It is made when
  // focus leaves the bar.
  const keyHeld = () =>
    inputModality() === 'keyboard' && node.contains(document.activeElement)
  const holds = () =>
    !!node.querySelector(kindOwed ? KIND_HOLDS : HOLDS) || keyHeld()
  // The reader pressed something in the pinned dock: where the page was
  // then (`IN_FLOW_ABOVE_ASKED`). None before a press, in a new view, for a
  // new kind, once the dock is in the flow, and once they have read on.
  let asked: number | null = null
  const pressed = () => {
    if (!node.hasAttribute('data-in-flow')) asked = window.scrollY
  }
  const readOn = () => {
    if (asked !== null && Math.abs(window.scrollY - asked) > small) {
      asked = null
      resized()
    } else report()
  }
  // The receipt stands over a bar that was capped when it came, or since:
  // in a new view the bar is capped as it was, whatever kind it has become.
  // Its first rows are under the receipt, so the receipt's heading is what
  // must fit under the cap (`receiptHead`).
  let overCap = false
  const receiptOverCap = () => {
    if (!node.querySelector(RECEIPT)) overCap = false
    else if (node.hasAttribute('data-capped')) overCap = true
    return overCap
  }
  // What the last decision was made from, and the inputs whose cap the bar
  // as drawn did not hold (`keepDrawn`).
  let inputs = ''
  let refused = ''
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
  // A note never takes the pinned bar over half of the small viewport: past
  // that it has the bar to itself, with its way on (`data-tight`, read.css).
  // Measured in the usual form each time, so the form never feeds back into
  // its own decision. A bar in the page's flow keeps its usual form there.
  // Should a note be taller than that by itself, the bar is capped and
  // scrolls inside: it stays where the reader is with it.
  let noteCap = false
  const fit = () => {
    if (!sticky || !small) return
    const note = [...node.querySelectorAll<HTMLElement>(NOTES)].find(
      (part) => part.getClientRects().length > 0
    )
    // The bar holds still from a tap to its result.
    if (note && node.querySelector(IN_FLIGHT)) return
    const cap = node.getAttribute('data-capped')
    const scrolled = node.scrollTop
    const active = document.activeElement
    node.removeAttribute('data-tight')
    if (cap !== null) node.removeAttribute('data-capped')
    const half = small * IN_FLOW_ABOVE
    const usual = note ? node.offsetHeight : 0
    // Is the bar pinned without the note?
    const pinned =
      decided && !newView
        ? !node.hasAttribute('data-in-flow')
        : !!note && usual - note.offsetHeight <= half
    const tight = usual > half && pinned
    node.toggleAttribute('data-tight', tight)
    const over = tight && node.offsetHeight > half
    if (cap !== null) node.setAttribute('data-capped', cap)
    if (over || noteCap) capped(over ? Math.floor(half) : 0)
    noteCap = over
    // The place the reader scrolled a capped bar to is kept.
    if (scrolled) node.scrollTop = scrolled
    // Focus that was on a row the note took, or on a way on that leaves when
    // the usual rows are back, goes to the note, to be read. The next
    // control is the next stop. Focus anywhere else stays. (A control that
    // was away only while the bar was measured kept its focus: an engine
    // takes focus from a hidden control at the next frame, not before.)
    if (!note || !node.contains(active) || canTakeFocus(active)) return
    const sentence = note.querySelector('p') ?? note
    sentence.tabIndex = -1
    sentence.focus({ preventScroll: true })
  }
  const place = () => {
    if (!sticky) return
    if (!small || stillHeld() || (decided && !newView && holds())) {
      owed = true
      return
    }
    if (newView || kindOwed) asked = null
    owed = false
    kindOwed = false
    decided = true
    newView = false
    if (node.hasAttribute('data-tight')) return inFlow(false)
    const over = receiptOverCap()
    const { open, head, rests: measuredRests } = pinnedHeight()
    const rests = measuredRests || over
    const share = open / small
    const rem = rootFontSize()
    const tooTall =
      rests || asked !== null
        ? share > IN_FLOW_ABOVE_ASKED ||
          (share > IN_FLOW_ABOVE && small - open < ROOM_ABOVE_ASKED_REM * rem)
        : share > IN_FLOW_ABOVE
    // Too tall open, but its first rows fit under the cap: pinned, capped,
    // unless the bar as drawn did not hold that cap for these same inputs.
    inputs = [wide, small, rem, open, head].join(' ')
    const cap = rests && tooTall ? restingCap(small, rem) : 0
    const fits =
      cap > 0 &&
      (over ? receiptHead() <= cap : head <= cap && refused !== inputs)
    capped(fits ? cap : 0)
    inFlow(tooTall && !fits)
    if (tooTall && !fits) asked = null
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
  // The receipt's height down to the end of its heading.
  const receiptHead = () => {
    const heading = node.querySelector<HTMLElement>(`${RECEIPT} h2`)
    return heading ? heading.offsetTop + heading.offsetHeight : 0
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
  // that its first rows end in the view. Never while the receipt stands:
  // the first rows are under it.
  const keepDrawn = (seen: boolean) => {
    const cap = Number(node.getAttribute('data-capped'))
    if (!cap || stillHeld() || node.querySelector(RECEIPT)) return
    if (kindOwed && keyHeld()) return
    if (decided && !newView && node.querySelector(STANDS)) return
    if ((firstRows() ?? 0) <= cap) return
    refused = inputs
    const was = node.getBoundingClientRect().top
    capped(0)
    inFlow(true)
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
    // The receipt stands over the whole capped bar, from its top. During a
    // first tip the bar keeps its height (its parts are only unseen), so
    // the reader may have scrolled it; the receipt would then be drawn that
    // far up, its heading cut off, in a bar that no longer scrolls.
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
    fit()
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
    fit()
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
    receiptOverCap()
    // The dock became another kind (a bar that rests, or no longer: a
    // session found). Its share changed: placed again now, or once what
    // stands in it (`KIND_HOLDS`) has gone and a keyboard reader's focus
    // has left it.
    if (
      records.some(
        (record) =>
          record.target === node && record.attributeName === 'data-rests'
      )
    ) {
      kindOwed = true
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
  node.addEventListener('click', pressed, true)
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
    ],
  })
  const unsubscribe = firstTipState.subscribe(holdEnded)
  document.addEventListener('focusout', focusLeft)
  // The visible area moves the lift only, never the placement; a scroll
  // only ends what a press asked for.
  const visible = window.visualViewport
  window.addEventListener('scroll', readOn, { passive: true })
  window.addEventListener('resize', report)
  visible?.addEventListener('resize', report)
  visible?.addEventListener('scroll', report)
  return () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('scroll', readOn)
    window.removeEventListener('resize', report)
    visible?.removeEventListener('resize', report)
    visible?.removeEventListener('scroll', report)
    observer.disconnect()
    ruler.remove()
    marks.disconnect()
    node.removeEventListener('animationend', report)
    node.removeEventListener('click', pressed, true)
    unsubscribe()
    document.removeEventListener('focusout', focusLeft)
    clearTimeout(left)
    clearTimeout(quiet)
    if (sticky) inFlow(false)
    node.removeAttribute('data-tight')
    capped(0)
    root.removeAttribute('data-docked')
    root.style.removeProperty('--qt-dock-h')
  }
}
