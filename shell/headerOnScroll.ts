/**
 * When the pushed header shows, from the scroll and the reader's own input:
 * a pure model (`createHeaderOnScroll`) and the page watch that feeds it
 * (`watchHeader`). PushedHeader loads this module after the page's first
 * load; until then the header shows.
 *
 * - A scroll down of more than DOWN_PX hides it (past its own height). The
 *   page's own scroll before any input of the reader's (it opens at a shared
 *   line, or at their place) does not: over a page that opened down in the
 *   text, the header is what says whose it is. It leaves all the same when
 *   a chosen line needs its room (`takeHeaderRoom`): the line goes first.
 * - A scroll up shows it during a gesture of the reader's: from their own
 *   input (a wheel, a touch move, a scrolling key) until that scroll ends,
 *   however late the scroll events arrive on a busy page. A gesture ends
 *   only once the scroll its latest input asked for has come: the end of an
 *   earlier scroll (a late `scrollend`) does not end it. A press or a key
 *   that does not scroll ends it at once. A key the focused control uses
 *   itself (typing in a field, arrows in a list or a slider, Space on a
 *   button) does not scroll; a press on the page's own scrollbar does. A place restore, an anchor
 *   landing or a `scrollTo` has no such input, and never uncovers it over
 *   the line it just placed.
 * - At the top and at the end of the page it shows.
 * - While a pointer is down with text selected (a selection being dragged),
 *   it does not show: it would cover the handles.
 * - Focus inside it shows it, whatever the scroll, at once and with
 *   nothing to scroll into view: the page stays where it was.
 * - A press that begins on it holds it until that press ends, and it stays
 *   until the next scroll, so the press reaches its control. Focus may
 *   leave as the finger lands (Safari gives a pressed link or button no
 *   focus): the header's own, or the text's that alone kept it drawn (the
 *   editor's bar, components/write/write.css).
 * - As the on-screen keyboard goes it shows (`keepHeader`), and stays
 *   through the page's own scrolls until the reader's next scroll. A scroll
 *   of theirs that is under way goes on, and hides it.
 */

import { HEADER_ROOM_NEEDED, writeHeaderRoom } from './headerRoom'
import { HEADER_STAYS } from './headerStays'
export const DOWN_PX = 8
/** With no `scrollend` event: how long the page must stay still after a
 * scroll event for the reader's gesture to end. */
export const QUIET_MS = 200

/** Which way an input scrolls: up (-1), down (1), or either (0, a touch). */
export type Way = -1 | 0 | 1

export type HeaderScroll = {
  y: number
  /** The page's scrollable height minus the viewport's. */
  max: number
  /** The header's own height. */
  height: number
}

/** `y`: where the page is when the watch starts. */
export function createHeaderOnScroll(y = 0) {
  let shown = true
  let lastY = y
  let seenY = y
  let gesture = false
  // The way of the reader's latest input, until a scroll that way comes.
  let awaiting: Way | null = null
  let selecting = false
  let focused = false
  let held = false
  // Shown until the reader's next scroll, whatever the page scrolls itself.
  let stays = false
  // Whether the reader has touched the page: a scroll before that is the
  // page's own, opening where it opens.
  let begun = false
  return {
    shown: () => shown || focused || held,
    /** Whether a gesture of the reader's lasts. */
    gesturing: () => gesture,
    /** The reader's own input that scrolls the page, and its way. */
    input(way: Way) {
      begun = true
      held = false
      stays = false
      gesture = true
      awaiting = way
    },
    /** The page's scroll has ended (`scrollend`, or a quiet time). The
     * gesture ends, unless its latest input's scroll has not come yet.
     * Returns whether it ended. */
    settled(): boolean {
      if (awaiting !== null) return false
      gesture = false
      return true
    },
    /** A press, or a key that does not scroll: the gesture ends now. */
    interrupt() {
      begun = true
      gesture = false
      awaiting = null
    },
    /** A pointer is down with text selected, or no longer. */
    selecting(on: boolean) {
      selecting = on
    },
    focus(on: boolean) {
      focused = on
    },
    /** A press on the header has begun, or has ended. A header that only
     * the page's styles kept drawn is shown from here on. */
    hold(on: boolean) {
      held = on
      if (on && !focused) shown = true
    },
    /** What kept it drawn is over: it shows until the reader scrolls. A
     * scroll of theirs that has come and goes on (a flick's glide) decides
     * as before. */
    stay() {
      shown = true
      stays = !(gesture && awaiting === null)
    },
    /** A line of the page needs the header's room. Returns whether it has
     * it now. */
    giveRoom({ y, height }: Pick<HeaderScroll, 'y' | 'height'>): boolean {
      if (focused || held) return false
      if (y > height) shown = false
      return !shown
    },
    scroll({ y, max, height }: HeaderScroll): boolean {
      const step = Math.sign(y - seenY)
      if (
        awaiting !== null &&
        step !== 0 &&
        (awaiting === 0 || step === awaiting)
      )
        awaiting = null
      seenY = y
      const dy = y - lastY
      if (y <= 0 || y >= max - 1) shown = true
      else if (begun && !held && !stays && dy > DOWN_PX && y > height)
        shown = false
      // Up, from the last scroll event: the same step that ends the wait
      // for the gesture's own scroll, so a gesture can never end (a scroll
      // end in the same frame) before its first step up has been judged.
      // The place counted for hiding may lag a scroll down that eased out
      // in small steps.
      else if (step < 0 && gesture && !selecting) shown = true
      if (Math.abs(dy) > DOWN_PX || dy < 0 || y <= 0) lastY = y
      return shown || focused || held
    },
  }
}

/** Past this scroll the header carries the screen's title, once the title on
 * the page is off the screen. */
export const TITLE_AFTER_PX = 140

/** The keys that scroll the page, and the way each one goes (-1 up). */
const SCROLL_KEYS = new Map<string, Way>([
  ['ArrowUp', -1],
  ['ArrowDown', 1],
  ['PageUp', -1],
  ['PageDown', 1],
  ['Home', -1],
  ['End', 1],
  [' ', 1],
])

// Controls that use these keys themselves: typing, a list, a slider, a
// group of radios or tabs. Their keys do not scroll the page.
const OWN_KEYS = [
  'input',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
  ...[
    'textbox',
    'searchbox',
    'combobox',
    'slider',
    'spinbutton',
    'listbox',
    'option',
    'menu',
    'menubar',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'radiogroup',
    'radio',
    'tablist',
    'tab',
    'grid',
    'tree',
    'treegrid',
  ].map((role) => `[role="${role}"]`),
].join(', ')
// Controls that Space presses, not scrolls. (Space on a link scrolls.)
const SPACE_PRESSES =
  'button, summary, [role="button"], [role="checkbox"], [role="switch"]'

/**
 * Whether a scrolling key (`SCROLL_KEYS`) scrolls the page: not when a
 * script already handled it, nor when the focused control uses it.
 */
export function keyScrollsPage(
  target: EventTarget | null,
  key: string,
  handled: boolean
): boolean {
  if (handled) return false
  const element = target as Element | null
  if (!element || typeof element.closest !== 'function') return true
  if (element.closest(OWN_KEYS)) return false
  if (key === ' ' && element.closest(SPACE_PRESSES)) return false
  return true
}

/**
 * Whether a press is on the page's own scrollbar (a classic scrollbar that
 * takes room beside the page): the reader's scroll, not a press. Overlay
 * scrollbars take no room and send no press to the page.
 */
export function onPageScrollbar(
  press: { target: unknown; clientX: number; clientY: number },
  root: { clientWidth: number; clientHeight: number }
): boolean {
  return (
    press.target === root &&
    (press.clientX >= root.clientWidth || press.clientY >= root.clientHeight)
  )
}

/**
 * Watches the page for `node`, the pushed header: reports when it shows and
 * when it carries the title, and keeps `--qt-pushed-header-h` on <html> at
 * its visible height (0 while hidden; shell/headerRoom.ts). Marks the header `data-watching`,
 * and `data-scrolling` while a gesture of the reader's lasts. Returns the
 * stop.
 */
export function watchHeader(
  node: HTMLElement,
  report: { shown: (on: boolean) => void; titled: (on: boolean) => void }
): () => void {
  const model = createHeaderOnScroll(window.scrollY)
  const root = document.documentElement
  const stop = new AbortController()
  const passive = { passive: true, signal: stop.signal }
  const capture = { capture: true, signal: stop.signal }
  let pointerDown = false
  // Whether the latest press began on the header (cleared by a key).
  let pressedHeader = false
  const publish = (on: boolean) => {
    report.shown(on)
    writeHeaderRoom(node, on)
  }
  // The title is said once: not here while the page's own is still in view
  // under the header (a tall window, large text).
  const titleInView = () => {
    const heading = (node.closest('main') ?? document).querySelector('h1')
    return (heading?.getBoundingClientRect().bottom ?? 0) > node.offsetHeight
  }
  const titled = () =>
    report.titled(window.scrollY > TITLE_AFTER_PX && !titleInView())
  // Where the page was at its last scroll event, and where focus coming
  // into the header found it.
  let seenY = window.scrollY
  let pinned: number | null = null
  const onScroll = () => {
    const y = window.scrollY
    // A browser that still scrolled to reveal the focused control (it
    // should find nothing to scroll): put the page back, once. Never
    // during the reader's own gesture.
    if (pinned !== null && !model.gesturing()) {
      const keep = pinned
      pinned = null
      if (Math.round(y) !== Math.round(keep)) {
        window.scrollTo(0, keep)
        return
      }
    }
    seenY = y
    titled()
    publish(
      model.scroll({
        y,
        max: root.scrollHeight - window.innerHeight,
        height: node.offsetHeight,
      })
    )
    // Without `scrollend`, the scroll has ended once the page is still.
    if (model.gesturing() && !hasScrollEnd) {
      clearTimeout(quiet)
      quiet = window.setTimeout(settled, QUIET_MS)
    }
  }
  // The reader's gesture: from their own input until the scroll it asked
  // for has come and ended.
  const hasScrollEnd = 'onscrollend' in window
  let quiet = 0
  const settled = () => {
    if (model.gesturing() && model.settled()) delete node.dataset.scrolling
  }
  const interrupt = () => {
    clearTimeout(quiet)
    pinned = null
    model.interrupt()
    delete node.dataset.scrolling
  }
  const intent = (way: Way) => {
    pinned = null
    clearTimeout(quiet)
    model.input(way)
    node.dataset.scrolling = ''
  }
  const onPointerUp = () => {
    pointerDown = false
    model.selecting(false)
    model.hold(false)
  }
  // Shown in this same step, with no slide: what is drawn is what a press
  // or a focus finds.
  const reveal = () => {
    if (!node.hasAttribute('data-hidden')) return
    node.dataset.revealing = ''
    node.removeAttribute('data-hidden')
    void node.offsetHeight
    requestAnimationFrame(() => delete node.dataset.revealing)
  }
  publish(true)
  // A page that opened down at a shared line carries its title at once,
  // not from the first scroll on.
  titled()
  window.addEventListener('scroll', onScroll, passive)
  if (hasScrollEnd) window.addEventListener('scrollend', settled, passive)
  // An input that cannot scroll the page (up at the top, down at the end,
  // or sideways) is no gesture: it would stay open with no scroll to end it.
  const canScroll = (way: number) =>
    way < 0
      ? window.scrollY > 0
      : way > 0 && window.scrollY < root.scrollHeight - window.innerHeight - 1
  window.addEventListener(
    'wheel',
    (event) => {
      const way = Math.sign(event.deltaY) as Way
      if (canScroll(way)) intent(way)
    },
    passive
  )
  window.addEventListener('touchmove', () => intent(0), passive)
  window.addEventListener(
    'keydown',
    (event) => {
      pressedHeader = false
      model.hold(false)
      const key = SCROLL_KEYS.get(event.key)
      if (
        key === undefined ||
        !keyScrollsPage(event.target, event.key, event.defaultPrevented)
      )
        return interrupt()
      const way = event.key === ' ' && event.shiftKey ? -1 : key
      if (canScroll(way)) intent(way)
    },
    { signal: stop.signal }
  )
  // No reveal while a selection is being dragged: it would cover the
  // handles.
  document.addEventListener(
    'selectionchange',
    () => {
      const selection = document.getSelection()
      model.selecting(
        pointerDown && Boolean(selection && !selection.isCollapsed)
      )
    },
    { signal: stop.signal }
  )
  window.addEventListener(
    'pointerdown',
    (event) => {
      pressedHeader = node.contains(event.target as Node | null)
      // A press on the page's scrollbar is the reader's scroll, either way.
      if (onPageScrollbar(event, root)) return intent(0)
      pointerDown = true
      // A press is not a scroll: a scroll it causes (an anchor) is not
      // the reader's gesture.
      interrupt()
      if (!pressedHeader) return
      model.hold(true)
      reveal()
      publish(true)
    },
    capture
  )
  window.addEventListener('pointerup', onPointerUp, capture)
  window.addEventListener('pointercancel', onPointerUp, capture)
  node.addEventListener(
    'focusin',
    () => {
      // Before the browser looks for the control: its box is where it is
      // drawn, in view, so there is nothing to scroll.
      reveal()
      pinned = seenY
      model.focus(true)
      publish(true)
    },
    { signal: stop.signal }
  )
  node.addEventListener(
    'focusout',
    (event) => {
      if (node.contains(event.relatedTarget as Node | null)) return
      pinned = null
      model.focus(false)
      // Focus leaving for a press on the header itself (a tap on a link,
      // which takes no focus in Safari): the header stays where the press
      // landed, so the press reaches its control. The next scroll decides.
      if (pressedHeader) return
      onScroll()
    },
    { signal: stop.signal }
  )
  node.addEventListener(
    HEADER_ROOM_NEEDED,
    (event) => {
      const at = { y: window.scrollY, height: node.offsetHeight }
      if (!model.giveRoom(at)) return
      publish(false)
      event.preventDefault()
    },
    { signal: stop.signal }
  )
  node.addEventListener(
    HEADER_STAYS,
    () => {
      reveal()
      model.stay()
      publish(true)
    },
    { signal: stop.signal }
  )
  node.dataset.watching = ''
  return () => {
    stop.abort()
    clearTimeout(quiet)
    delete node.dataset.scrolling
    delete node.dataset.watching
  }
}
