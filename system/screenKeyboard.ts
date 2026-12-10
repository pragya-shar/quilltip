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
 * it is). A new width starts the tallest again (`follow`).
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

/** The tallest screen height at one screen width, and whether the last
 * reading put a keyboard up. */
export type ScreenWatch = { width: number; tallest: number; up: boolean }

/**
 * The watch after one more reading. A new width (the phone turned, a
 * window resized) starts the tallest again, as heights of two widths do
 * not compare. The keyboard stays as it was across a turn: while it was
 * up, the screen counts as just over KEYBOARD_DROP taller than now, until
 * a reading is taller still (the keyboard closed). Pure.
 */
export function follow(
  watch: ScreenWatch | null,
  now: ScreenSize
): ScreenWatch {
  if (watch && Math.abs(now.width - watch.width) <= SAME_WIDTH)
    return {
      width: watch.width,
      tallest: Math.max(watch.tallest, now.height),
      up: keyboardOpened(watch.tallest, now.height),
    }
  const up = watch?.up ?? false
  return {
    width: now.width,
    tallest: up ? now.height + KEYBOARD_DROP + 1 : now.height,
    up,
  }
}

let watch: ScreenWatch | null = null
let watchers = 0
let stop: (() => void) | null = null

function read(viewport: VisualViewport) {
  watch = follow(watch, screenSize(viewport))
}

/** Follows the screen until the returned stop runs; watchers share one
 * listener. The shell starts it once, before any field takes focus. */
export function watchScreen(): () => void {
  const viewport = typeof window === 'undefined' ? null : window.visualViewport
  if (!viewport) return () => {}
  watchers += 1
  if (watchers === 1) {
    const resized = () => read(viewport)
    resized()
    viewport.addEventListener('resize', resized)
    stop = () => viewport.removeEventListener('resize', resized)
  }
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    watchers -= 1
    if (watchers === 0) {
      stop?.()
      stop = null
      watch = null
    }
  }
}

/** Whether an on-screen keyboard is up now, on a device that types on
 * one. */
export function keyboardUp(): boolean {
  const viewport = typeof window === 'undefined' ? null : window.visualViewport
  if (!viewport || !window.matchMedia(ON_SCREEN_KEYBOARD).matches) return false
  read(viewport)
  return watch!.up
}
