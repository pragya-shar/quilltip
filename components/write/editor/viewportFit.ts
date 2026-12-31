/**
 * Where the editor's two bars go while the on-screen keyboard is up, and
 * the band between them the caret must stay in.
 *
 * Where the browser does not resize the page for the keyboard (iOS Safari),
 * the page keeps its layout viewport and the visible part, the visual
 * viewport, shrinks above the keyboard and may move down the page. A bar
 * fixed to the layout viewport's foot is then behind the keyboard, and the
 * top bar is above the screen. Each is moved by what is measured, never by
 * an assumed keyboard height:
 *
 * - The layout viewport's top is read from a fixed box at `top: 0`, in the
 *   same coordinates as every other box. Browsers differ: client
 *   coordinates follow the layout viewport in some (the box reads 0) and
 *   the visual viewport in others (iOS Safari: the box reads minus the
 *   visual viewport's offset). Measured this way, both give the same
 *   result.
 * - The top bar moves down by as much as its top is above the visible
 *   part; the toolbar moves up by as much as its foot is below it.
 * - Without a keyboard the top bar, stuck at the layout viewport's top,
 *   moves down by as much as the visible part starts below that (Safari
 *   on a phone on its side): it is pinned inside the visible part, never
 *   under the browser's own bars. The toolbar stays at the foot.
 * - A zoomed page (pinch) is left as the browser lays it out.
 */

/** A vertical band in client coordinates. */
export type Band = { top: number; bottom: number }

export type ViewportReading = {
  /** Client y of a fixed box at the layout viewport's top. */
  layoutTop: number
  /** `visualViewport.offsetTop`: the visible part's top below the layout
   * viewport's top. */
  offsetTop: number
  /** `visualViewport.height`. */
  height: number
  /** `visualViewport.scale`. */
  scale: number
}

/** The visible part of the page, in client coordinates. */
export function visibleBand(reading: ViewportReading): Band {
  const top = reading.layoutTop + reading.offsetTop
  return { top, bottom: top + reading.height }
}

/** A visible part narrower or wider than the layout viewport by more than
 * this, in CSS px, is a pinch. The browser's page zoom changes both
 * widths together: it reports a scale above 1 (2 at 200 percent) with the
 * two widths equal, and it is not a pinch. */
const SAME_WIDTH_PX = 1

export type PinchReading = {
  /** `visualViewport.width`. */
  width: number
  /** The layout viewport's width without scrollbars
   * (`document.documentElement.clientWidth`), as `visualViewport.width`
   * is measured. */
  layoutWidth: number
}

/**
 * Whether the writer has pinched the page: a visible part of another width
 * than the layout viewport. Not the scale: page zoom scales the page too,
 * and its widths stay equal. The editor then changes neither its bars nor
 * the page's scroll.
 */
export function pinched(reading: PinchReading): boolean {
  return Math.abs(reading.width - reading.layoutWidth) > SAME_WIDTH_PX
}
/** The visible part shorter than the layout viewport by less than this,
 * in screen points (CSS px times the scale), is not a keyboard (rounding,
 * the browser's own bars). In points, so a keyboard about 336 points tall
 * still counts at 300 percent page zoom, where it covers only 112 CSS px. */
export const KEYBOARD_MIN_PX = 120

export type BarsFit = {
  /** How far the top bar moves down, in pixels (0 where it is not
   * pinned). */
  shift: number
  /** How far the toolbar moves up, in pixels. */
  lift: number
  /** Whether an on-screen keyboard covers the foot of the page. */
  keyboard: boolean
}

export type BarsPlace = {
  /** The top bar's top, without any shift applied. */
  barTop: number
  /** The toolbar's foot, without any lift applied. */
  toolbarBottom: number
  /** The layout viewport's foot: a fixed box's at `bottom: 0`. */
  layoutBottom: number
}

/**
 * The fit for the bars, all places in client coordinates. A keyboard is
 * up where the visible part is much shorter than the layout viewport; the
 * browser may then show the layout viewport's foot or any part above it,
 * so both bars are measured against the visible part. Without one, only
 * the stuck top bar is, against the visible part's top; a bar above the
 * layout viewport is not stuck (the page scrolled it away) and stays.
 */
export function fitBars(
  reading: ViewportReading & PinchReading,
  place: BarsPlace
): BarsFit {
  if (pinched(reading)) return { shift: 0, lift: 0, keyboard: false }
  const band = visibleBand(reading)
  // Every length here is in CSS px, page zoom or not; only the keyboard
  // test compares a device's size, in points.
  const keyboard =
    (place.layoutBottom - reading.layoutTop - reading.height) * reading.scale >=
    KEYBOARD_MIN_PX
  if (!keyboard)
    return {
      shift: Math.max(
        0,
        Math.round(band.top - Math.max(place.barTop, reading.layoutTop))
      ),
      lift: 0,
      keyboard,
    }
  return {
    shift: Math.max(0, Math.round(band.top - place.barTop)),
    lift: Math.max(0, Math.round(place.toolbarBottom - band.bottom)),
    keyboard,
  }
}

/** Room kept between the caret and a bar. */
export const CARET_GAP_PX = 8

/** Lines of the text the writer sees while typing, at the least. */
export const LINES_IN_VIEW = 2

/** The heights the clear band is made of, in pixels. */
export type BandRoom = {
  /** The top bar, as drawn. */
  bar: number
  /** The toolbar. */
  toolbar: number
  /** One line of the text. */
  line: number
}

/**
 * Whether the toolbar is drawn with the keyboard up: only where the visible
 * part (`height`) holds the top bar, the toolbar and LINES_IN_VIEW lines of
 * the text with their gaps. A phone on its side has room for the top bar
 * and a line or two: the toolbar would cover the bar or the caret, so it
 * goes until the keyboard does or the room comes back. The top bar stays:
 * it holds the way out and Publish.
 */
export function toolbarFits(height: number, room: BandRoom): boolean {
  return (
    height >=
    room.bar + room.toolbar + LINES_IN_VIEW * room.line + 2 * CARET_GAP_PX
  )
}

/**
 * Whether the top bar stays pinned: only where the visible part (`height`)
 * holds it, the toolbar when it is drawn (`tools`), and LINES_IN_VIEW
 * lines of the text with their gaps. Under that (a phone on its side with
 * the keyboard up and Safari's bars) the line the writer types comes
 * first: the top bar scrolls with the page, and the caret's line is kept
 * in view.
 */
export function topBarPins(
  height: number,
  room: BandRoom,
  tools: boolean
): boolean {
  return (
    height >=
    room.bar +
      (tools ? room.toolbar : 0) +
      LINES_IN_VIEW * room.line +
      2 * CARET_GAP_PX
  )
}

/**
 * How far to scroll so the caret (`caret`, client coordinates) is inside
 * the clear band: below the top bar and above the toolbar, both as drawn.
 * Positive scrolls the page down. 0 when it is in the band already.
 */
export function caretScroll(
  caret: Band,
  visible: Band,
  barBottom: number | null,
  toolbarTop: number | null
): number {
  const top = Math.max(visible.top, barBottom ?? -Infinity) + CARET_GAP_PX
  const bottom = Math.min(visible.bottom, toolbarTop ?? Infinity) - CARET_GAP_PX
  // A band too small to hold the caret: keep its top in view.
  if (bottom - top < caret.bottom - caret.top)
    return Math.round(caret.top - top)
  if (caret.bottom > bottom) return Math.round(caret.bottom - bottom)
  if (caret.top < top) return Math.round(caret.top - top)
  return 0
}

/**
 * How far to scroll the page so `box` (client coordinates) is in the clear
 * band of the editor `root`: below its top bar while it is pinned, and
 * above its toolbar while it is drawn, inside the visible part. Null where
 * the visible part cannot be read.
 */
export function clearBandScroll(root: Element, box: Band): number | null {
  const reading = readViewport()
  if (!reading) return null
  const bar = root.hasAttribute('data-unpinned')
    ? null
    : root.querySelector('.qt-write__top')?.getBoundingClientRect()
  const toolbar = root.hasAttribute('data-no-tools')
    ? null
    : root.querySelector('.qt-write__toolbar')?.getBoundingClientRect()
  return caretScroll(
    box,
    visibleBand(reading),
    bar && bar.height > 0 ? bar.bottom : null,
    toolbar && toolbar.height > 0 ? toolbar.top : null
  )
}

/** The foot of the line drawn for a caret between blocks. It is drawn as
 * generated content, which has no box to ask for. */
function markFoot(mark: Element): number {
  const { top, borderTopWidth } = getComputedStyle(mark, '::after')
  return (
    mark.getBoundingClientRect().top +
    (parseFloat(top) || 0) +
    (parseFloat(borderTopWidth) || 0)
  )
}

/**
 * Where the writer is typing, in client coordinates: the caret's line in
 * editable text, else the focused field. Null with nothing focused.
 */
export function focusBox(): Band | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || active === document.body) return null
  if (active.isContentEditable) {
    const selection = window.getSelection()
    if (selection && selection.rangeCount > 0) {
      const line = selection.getRangeAt(0).getClientRects()[0]
      if (line && line.height > 0) return { top: line.top, bottom: line.bottom }
      const node = selection.focusNode
      // A caret between blocks, as under a picture, in the text or in a quote:
      // from the foot of the block before it to the mark drawn for it, not the
      // box of all the text or the quote around it.
      const mark =
        node instanceof Element
          ? node.querySelector(':scope > .ProseMirror-gapcursor')
          : null
      if (node instanceof Element && (mark || node === active)) {
        const before = node.childNodes[selection.focusOffset - 1]
        const at =
          before instanceof Element
            ? before.getBoundingClientRect().bottom
            : node.getBoundingClientRect().top
        return { top: at, bottom: Math.max(at, mark ? markFoot(mark) : at) }
      }
      // A caret in an empty line has no box: its block's.
      const block = node instanceof Element ? node : node?.parentElement
      if (block) {
        const { top, bottom } = block.getBoundingClientRect()
        return { top, bottom }
      }
    }
  }
  const { top, bottom } = active.getBoundingClientRect()
  return { top, bottom }
}

const LAYOUT_BOX = 'qt-write-layout-box'

/**
 * A box fixed to the layout viewport, top to foot, made once and kept as a
 * child of <body>. A fixed box inside a screen takes that screen's box
 * while an ancestor has a transform (a screen sliding in); none of this
 * box's ancestors ever has one, so it is the layout viewport in every
 * frame.
 */
export function layoutViewportBox(): Element {
  const found = document.body.querySelector(`:scope > .${LAYOUT_BOX}`)
  if (found) return found
  const box = document.createElement('span')
  box.className = LAYOUT_BOX
  box.setAttribute('aria-hidden', 'true')
  document.body.append(box)
  return box
}

/** The page's reading now, and the layout viewport's foot in client
 * coordinates. Null where the browser has no visual viewport. */
export function readViewport():
  | (ViewportReading & PinchReading & { layoutBottom: number })
  | null {
  const vv = typeof window === 'undefined' ? null : window.visualViewport
  if (!vv) return null
  const layout = layoutViewportBox().getBoundingClientRect()
  return {
    layoutTop: layout.top,
    layoutBottom: layout.bottom,
    width: vv.width,
    layoutWidth: document.documentElement.clientWidth,
    offsetTop: vv.offsetTop,
    height: vv.height,
    scale: vv.scale,
  }
}
