/**
 * Whether an on-screen keyboard is up, read from the visual viewport's
 * height. Search uses it to bring its field back after the keyboard
 * (components/search/SearchForm.tsx), and the toasts to wait for room only
 * while a keyboard covers the screen (system/toastRoom.ts).
 *
 * Heights are screen heights: the visual viewport's height in CSS pixels
 * times its scale, in points. Page Zoom and pinch zoom change the CSS
 * height and the scale together and leave the screen height as it was, and
 * Safari's bars and the keyboard have the same size in points at every
 * zoom.
 *
 * The keyboard is up when the screen height fell more than KEYBOARD_DROP
 * below the tallest at this screen width. Measured in iOS Safari,
 * production builds:
 * - Safari's bars alone move it by at most 110 pt: on its side 293 and 220
 *   CSS px at 150 percent, 220 and 165 at 200 percent (iPhone 18 Pro Max),
 *   402 and 146 × 2 (iPhone 18 Pro); upright 836 and 796, 754 and 714.
 * - A keyboard takes at least 214 pt: upright 423 to 296.4 at scale 1.689
 *   (214 pt) and 714 to 484 (230 pt), both without the suggestion bar, and
 *   714 to 384; on its side 402 to 110 or 4 (iPhone 18 Pro).
 * - An iPad hardware keyboard's shortcut bar takes about 55 pt (not
 *   measured).
 * 160 pt sits between the two.
 *
 * A desktop window can lose 160 pt with no keyboard (a resize, a docked
 * panel, a zoom shortcut), so only a device whose primary pointer is
 * coarse counts a keyboard: phones and tablets, which type on an on-screen
 * keyboard. A desktop, and an iPad with a trackpad and a hardware keyboard,
 * get no restore; they have no on-screen keyboard to move the page.
 *
 * Turning the phone changes the screen height by more than a keyboard
 * (upright 714, on its side 402), so heights compare only at one screen
 * width (the visual viewport's width times its scale, which zoom leaves as
 * it is, within SAME_WIDTH). A new width starts the watch again, with the
 * keyboard down (`follow`): a keyboard that stays up through a turn counts
 * again once it closes and opens at the new width. Until the screen has
 * been taller by more than a keyboard at the new width, `keyboardUp` cannot
 * tell that the keyboard is down, and says so (null); the toasts then look
 * at the screen's foot instead (system/toastRoom.ts).
 *
 * Measured in the iOS Simulator (iPhone 18 Pro): a turn, with or without
 * the keyboard, and a close followed by a turn each report the new width
 * and height together in one reading, never one without the other.
 *
 * It reads geometry, not the keyboard: a coarse-pointer screen that loses
 * more than KEYBOARD_DROP at one width (a split view) reads as a keyboard.
 */
export const KEYBOARD_DROP = 160

/** Below this, in points, a change of screen width is rounding. */
export const SAME_WIDTH = 2

/** The media query of a device that types on an on-screen keyboard. */
export const ON_SCREEN_KEYBOARD = '(pointer: coarse)'

export function screenHeight(viewport: { height: number; scale: number }) {
  return viewport.height * viewport.scale
}

export type ScreenSize = { width: number; height: number }

/** The visual viewport's size in points. */
export function screenSize(viewport: {
  width: number
  height: number
  scale: number
}): ScreenSize {
  return {
    width: viewport.width * viewport.scale,
    height: screenHeight(viewport),
  }
}

/** `tallest` and `now` are screen heights. */
export function keyboardOpened(tallest: number, now: number) {
  return tallest - now > KEYBOARD_DROP
}

/** The first and the tallest screen height at one screen width, and
 * whether the last reading put a keyboard up. */
export type ScreenWatch = {
  width: number
  first: number
  tallest: number
  up: boolean
}

/**
 * The watch after one more reading. A new width (the phone turned, a
 * window resized) starts it again with the keyboard down, as heights of
 * two widths do not compare. Pure.
 */
export function follow(
  watch: ScreenWatch | null,
  now: ScreenSize
): ScreenWatch {
  if (watch && Math.abs(now.width - watch.width) <= SAME_WIDTH)
    return {
      width: watch.width,
      first: watch.first,
      tallest: Math.max(watch.tallest, now.height),
      up: keyboardOpened(watch.tallest, now.height),
    }
  return { width: now.width, first: now.height, tallest: now.height, up: false }
}

let watch: ScreenWatch | null = null
let started = false
const starts = new Set<() => void>()

/** Calls `listener` when the watch starts: its code may load after a toast
 * took its place (system/toastRoom.ts). Returns the stop. */
export function whenWatching(listener: () => void): () => void {
  starts.add(listener)
  return () => {
    starts.delete(listener)
  }
}

function read(viewport: VisualViewport) {
  // During a pinch zoom, and while the page springs back from one, the
  // visible area is not as wide as the layout, and Safari's readings are
  // off by up to 33 pt in width (a size of one frame with the scale of
  // another), which would start the watch again with the keyboard down. The
  // watch keeps its last reading until the pinch ends.
  if (Math.abs(viewport.width - document.documentElement.clientWidth) > 1)
    return
  watch = follow(watch, screenSize(viewport))
}

/**
 * Follows the screen for the life of the page, from `seed`: the screen's
 * size when focus first came into the page, taken then, as this module may
 * load after the keyboard opened (system/components/ToastRegion.tsx). Once
 * per page.
 */
export function watchScreen(seed: ScreenSize) {
  const viewport = typeof window === 'undefined' ? null : window.visualViewport
  if (started || !viewport) return
  started = true
  watch = follow(null, seed)
  const resized = () => read(viewport)
  resized()
  viewport.addEventListener('resize', resized)
  starts.forEach((listener) => listener())
}

/**
 * Whether an on-screen keyboard is up now, on a device that types on one.
 * Null when it may be: the first reading at this width may have been taken
 * with the keyboard up (a turn with it up), and no reading since was
 * taller by more than a keyboard.
 */
export function keyboardUp(): boolean | null {
  const viewport = typeof window === 'undefined' ? null : window.visualViewport
  if (!watch || !viewport || !window.matchMedia(ON_SCREEN_KEYBOARD).matches)
    return false
  read(viewport)
  return watch.up || (keyboardOpened(watch.tallest, watch.first) ? false : null)
}
