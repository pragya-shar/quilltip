/**
 * Where the toasts show. Their place is at the foot of the screen
 * (overlay.css); when that place is not in the visible area or covers the
 * field being typed in, they show at the top of the visible area instead;
 * when neither fits while the reader types on an on-screen keyboard (a
 * phone on its side with the keyboard up has a visible strip shorter than
 * one toast), they wait, unseen, until one does, and their time starts
 * again when they show (Toast.tsx). Whether that keyboard is up is read
 * from the screen's height (system/screenKeyboard.ts). After a turn, until
 * the screen has been seen without the keyboard at its new width, that
 * reading cannot say the keyboard is down; then the toasts read the gap
 * between the foot of the layout and the foot of the visible area, and a
 * gap of more than a keyboard (KEYBOARD_DROP) counts as a keyboard up
 * (`footCovered`). Each resize of the visible area places them again, so
 * they show when it closes. When the keyboard is not up, or cannot be read
 * (its watch has not started, its code failed to load, the browser has no
 * visual viewport, the pointer is not coarse), no room will come by
 * waiting, so the toasts keep their place at the foot, as with a hardware
 * keyboard, even where it is out of view or covers the field.
 *
 * While any toast is up, the toast region carries `data-place="top"` or
 * `data-waiting` (overlay.css; waiting toasts stay in their live regions,
 * so they are still announced), and `toastRoom` tells each toast to stop
 * its time while they wait.
 */

import { KEYBOARD_DROP, keyboardUp, whenWatching } from './screenKeyboard'

type Span = { top: number; bottom: number }

/**
 * Whether the page is pinch-zoomed: the visible area is narrower than the
 * layout. The visible area is then the reader's to move, so the toasts keep
 * their usual place. Safari's Page Zoom also reports a scale above 1 (2 at
 * 200%), but there the visible area is as wide as the layout, and the
 * toasts are placed as usual. Pure.
 */
export function pinchZoomed(visibleWidth: number, layoutWidth: number) {
  return visibleWidth < layoutWidth - 1
}

/**
 * Whether the visible area ends more than a keyboard (in points) above the
 * foot of the layout, which an on-screen keyboard does. Not when the two
 * are not as wide: a pinch zoom moves the visible area, and its readings
 * mix frames (system/screenKeyboard.ts). Pure.
 */
export function footCovered(
  layout: { width: number; height: number },
  visible: { width: number; height: number; offsetTop: number; scale: number }
) {
  return (
    Math.abs(visible.width - layout.width) <= 1 &&
    (layout.height - visible.offsetTop - visible.height) * visible.scale >
      KEYBOARD_DROP
  )
}

export type ToastPlace = 'foot' | 'top' | 'wait'

/**
 * Where toasts `height` px tall show, given the top edge of each place,
 * the visible area and the field being typed in, all in the same
 * coordinates, and whether an on-screen keyboard is up
 * (system/screenKeyboard.ts). Pure.
 */
export function toastPlace(
  height: number,
  foot: number,
  top: number,
  visible: Span,
  focus: Span | null,
  keyboard: boolean
): ToastPlace {
  const fits = (edge: number) =>
    edge >= visible.top - 1 &&
    edge + height <= visible.bottom + 1 &&
    !(focus && focus.top < edge + height && focus.bottom > edge)
  if (fits(foot)) return 'foot'
  if (fits(top)) return 'top'
  // Waiting is for the on-screen keyboard: it closes, and then there is
  // room. With nothing typed, or with no on-screen keyboard (a hardware
  // keyboard, a desktop), no room will come (a toast taller than the
  // screen, at 200% zoom), so the toasts keep their place at the foot.
  return focus && keyboard ? 'wait' : 'foot'
}

const TEXT_INPUTS = new Set([
  'text',
  'search',
  'email',
  'url',
  'tel',
  'password',
  'number',
])

/** Where the reader is typing, as a client rectangle: the caret in an
 * editable area, else a text field; null when focus is not on one. */
export function typingAt(region: Element | null): Span | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || region?.contains(active)) return null
  if (active.isContentEditable) {
    const selection = window.getSelection()
    if (!selection?.rangeCount) return null
    const range = selection.getRangeAt(0)
    const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
    return rect.height ? rect : null
  }
  const text =
    active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLInputElement && TEXT_INPUTS.has(active.type))
  return text ? active.getBoundingClientRect() : null
}

let waiting = false
const listeners = new Set<() => void>()

export const toastRoom = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  waiting: () => waiting,
}

function setWaiting(next: boolean) {
  if (next === waiting) return
  waiting = next
  listeners.forEach((listener) => listener())
}

/** Places the toasts for the current view; returns whether they wait. */
function place(region: HTMLElement): boolean {
  const viewport = window.visualViewport
  region.removeAttribute('data-place')
  region.removeAttribute('data-waiting')
  const height = region.offsetHeight
  if (
    !viewport ||
    pinchZoomed(viewport.width, document.documentElement.clientWidth) ||
    !height
  )
    return false
  region.style.setProperty('--qt-visible-top', `${viewport.offsetTop}px`)
  // Fixed elements are placed in layout coordinates; client rectangles
  // may count from elsewhere (iOS), so the field's rectangle is moved by
  // the region's own difference.
  const foot =
    document.documentElement.clientHeight -
    (parseFloat(getComputedStyle(region).bottom) || 0) -
    height
  const shift = foot - region.getBoundingClientRect().top
  const typing = typingAt(region)
  const focus = typing
    ? { top: typing.top + shift, bottom: typing.bottom + shift }
    : null
  region.setAttribute('data-place', 'top')
  const top = parseFloat(getComputedStyle(region).top) || 0
  const where = toastPlace(
    height,
    foot,
    top,
    {
      top: viewport.offsetTop,
      bottom: viewport.offsetTop + viewport.height,
    },
    focus,
    focus !== null &&
      (keyboardUp() ??
        footCovered(
          {
            width: document.documentElement.clientWidth,
            height: document.documentElement.clientHeight,
          },
          viewport
        ))
  )
  if (where !== 'top') region.removeAttribute('data-place')
  if (where === 'wait') region.setAttribute('data-waiting', '')
  return where === 'wait'
}

let watchers = 0
let stop: (() => void) | null = null

function start(region: HTMLElement): () => void {
  let frame = 0
  const check = () => {
    frame = 0
    setWaiting(place(region))
  }
  const soon = () => {
    if (!frame) frame = requestAnimationFrame(check)
  }
  check()
  // The keyboard's watch may start after this placement; place again then.
  const unwatch = whenWatching(soon)
  const viewport = window.visualViewport
  const resized = new ResizeObserver(soon)
  resized.observe(region)
  viewport?.addEventListener('resize', soon)
  viewport?.addEventListener('scroll', soon)
  window.addEventListener('resize', soon)
  document.addEventListener('focusin', soon)
  document.addEventListener('focusout', soon)
  document.addEventListener('selectionchange', soon)
  return () => {
    cancelAnimationFrame(frame)
    unwatch()
    resized.disconnect()
    viewport?.removeEventListener('resize', soon)
    viewport?.removeEventListener('scroll', soon)
    window.removeEventListener('resize', soon)
    document.removeEventListener('focusin', soon)
    document.removeEventListener('focusout', soon)
    document.removeEventListener('selectionchange', soon)
    region.removeAttribute('data-waiting')
    region.removeAttribute('data-place')
    region.style.removeProperty('--qt-visible-top')
    setWaiting(false)
  }
}

/** Keeps the toast region's place and `toastRoom` current until
 * the returned stop runs; the toasts that are up share one watch. */
export function watchToastRoom(region: HTMLElement | null): () => void {
  if (!region || typeof window === 'undefined') return () => {}
  watchers += 1
  if (watchers === 1) stop = start(region)
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    watchers -= 1
    if (watchers === 0) {
      stop?.()
      stop = null
    }
  }
}
