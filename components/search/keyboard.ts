/**
 * Whether an on-screen keyboard opened while the search field had focus,
 * read from the visual viewport's height.
 *
 * Heights are screen heights: the visual viewport's height in CSS pixels
 * times its scale, in points. Page Zoom and pinch zoom change the CSS
 * height and the scale together and leave the screen height as it was, and
 * Safari's bars and the keyboard have the same size in points at every
 * zoom.
 *
 * The keyboard opened when the screen height fell more than KEYBOARD_DROP
 * below the tallest since the field took focus. Measured in iOS Safari,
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
 */
export const KEYBOARD_DROP = 160

/** The media query of a device that types on an on-screen keyboard. */
export const ON_SCREEN_KEYBOARD = '(pointer: coarse)'

export function screenHeight(viewport: { height: number; scale: number }) {
  return viewport.height * viewport.scale
}

/** `tallest` and `now` are screen heights. */
export function keyboardOpened(tallest: number, now: number) {
  return tallest - now > KEYBOARD_DROP
}
