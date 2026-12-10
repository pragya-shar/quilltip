/**
 * Whether an on-screen keyboard opened while the search field had focus,
 * read from the visual viewport's height.
 *
 * Heights are screen heights: the visual viewport's height in CSS pixels
 * times its scale. Page Zoom and pinch zoom change the CSS height and the
 * scale together and leave the screen height as it was, so a fixed share
 * works at any zoom: on a phone on its side at 300 percent the whole view
 * is under 100 CSS pixels, but still about 290 screen pixels.
 *
 * The keyboard opened when the screen height fell below KEYBOARD_SHARE of
 * the tallest screen height since the field took focus. Measured in Safari
 * 27.2 on an iPhone 18 Pro simulator: with the keyboard up, at most 0.70 of
 * the height is left (upright 384 or 484 of 714; on its side 110 or 4 of
 * 402); Safari's bars alone move it by under 6 percent (714 and 754
 * upright, at 200 percent). An iPad hardware keyboard's shortcut bar takes
 * about 55 of 1,000 or more (not measured). A desktop browser does not
 * change the height for focus.
 */
export const KEYBOARD_SHARE = 0.8

export function screenHeight(viewport: { height: number; scale: number }) {
  return viewport.height * viewport.scale
}

/** `tallest` and `now` are screen heights. */
export function keyboardOpened(tallest: number, now: number) {
  return tallest > 0 && now < tallest * KEYBOARD_SHARE
}
