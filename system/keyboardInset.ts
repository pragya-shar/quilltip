/**
 * How much of the foot of the screen the on-screen keyboard covers, with
 * the bars the browser floats above it (iOS Safari's address pill and
 * input accessory bar).
 *
 * iOS Safari keeps the layout as it is when the keyboard opens: a fixed
 * element with `bottom: 0` stays at the foot of the layout viewport, under
 * the keyboard. The visual viewport says what is still visible, in the
 * same coordinates as a fixed element's `top`. So the room a fixed element
 * at the foot must rise by is the layout viewport's height
 * (`documentElement.clientHeight`) less the visible bottom
 * (`offsetTop + height`). `window.innerHeight` is not that height on iOS
 * once the page has scrolled under the keyboard.
 *
 * While anything watches, `--qt-keyboard-h` on <html> holds that room in
 * pixels and `data-keyboard` is set while there is any. Browsers that
 * resize the page for the keyboard report 0.
 *
 * A pinch-zoomed page also has a visible area shorter than the layout, so
 * while the page is zoomed in (scale above 1.01) nothing is lifted: the
 * zoom is not read as a keyboard. The toasts and the sheets
 * (components/modalViewport.ts) read the room the same way, from
 * keyboardRoom.
 */

/** Below this the visible area has not really moved (rounding, a bar's
 * last pixel), so nothing is lifted. */
export const UP_FROM_PX = 40

/** Above this scale the page is pinch-zoomed. */
const ZOOMED_ABOVE = 1.01

/** The room, in whole pixels: 0 when it is less than UP_FROM_PX. Pure. */
export function keyboardInset(
  layoutHeight: number,
  visibleTop: number,
  visibleHeight: number
): number {
  const room = Math.round(layoutHeight - (visibleTop + visibleHeight))
  return room >= UP_FROM_PX ? room : 0
}

/** Whether the page is pinch-zoomed at `scale`. Pure. */
export function zoomedIn(scale: number): boolean {
  return scale > ZOOMED_ABOVE
}

/** The keyboard's room for the visual viewport at `scale`: none while the
 * page is pinch-zoomed, else keyboardInset. Pure. */
export function keyboardRoom(
  scale: number,
  layoutHeight: number,
  visibleTop: number,
  visibleHeight: number
): number {
  return zoomedIn(scale)
    ? 0
    : keyboardInset(layoutHeight, visibleTop, visibleHeight)
}

let watchers = 0
let stop: (() => void) | null = null

function start(): () => void {
  const viewport = window.visualViewport
  if (!viewport) return () => {}
  const root = document.documentElement
  let written = -1
  const update = () => {
    const room = keyboardRoom(
      viewport.scale,
      root.clientHeight,
      viewport.offsetTop,
      viewport.height
    )
    if (room === written) return
    written = room
    if (room) {
      root.style.setProperty('--qt-keyboard-h', `${room}px`)
      root.setAttribute('data-keyboard', '')
    } else {
      root.style.removeProperty('--qt-keyboard-h')
      root.removeAttribute('data-keyboard')
    }
  }
  update()
  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)
  return () => {
    viewport.removeEventListener('resize', update)
    viewport.removeEventListener('scroll', update)
    root.style.removeProperty('--qt-keyboard-h')
    root.removeAttribute('data-keyboard')
  }
}

/** Keeps `--qt-keyboard-h` and `data-keyboard` current until the returned
 * stop runs; watchers share one listener. */
export function watchKeyboard(): () => void {
  if (typeof window === 'undefined') return () => {}
  watchers += 1
  if (watchers === 1) stop = start()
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
