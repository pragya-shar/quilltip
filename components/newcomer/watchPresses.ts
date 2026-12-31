import { isPointerClick, pressedAt } from '@/system/pressGuard'
import { pressMoment, type PressMoment } from './pressMoment'

/**
 * Tells `began`, before each click on a button of this page is handled, how
 * its press began: as the finger or the key went down, which can be long
 * before the click. Null for a click with no beginning of its own (a screen
 * reader's). Returns the way to stop.
 */
export function watchPresses(
  began: (from: PressMoment | null) => void
): () => void {
  type Down = { on: Element; from: PressMoment }
  let pointer: Down | null = null
  let key: Down | null = null
  const begins = (event: Event): Down | null => {
    const on = event.target instanceof Element && event.target.closest('button')
    if (!on) return null
    const steady = performance.now()
    const ago = Math.max(0, steady - pressedAt(event))
    return { on, from: pressMoment(Date.now() - ago, steady - ago) }
  }
  const handlers: [string, (event: Event) => void][] = [
    [
      'pointerdown',
      (event) => {
        // A second finger is no beginning of the first one's click.
        if ((event as PointerEvent).isPrimary === false) return
        pointer = begins(event)
      },
    ],
    // A press the browser took back is no beginning of a later click.
    ['pointercancel', () => (pointer = null)],
    // A held Enter repeats, and Space presses when it comes up.
    [
      'keydown',
      (event) => {
        if (!(event as KeyboardEvent).repeat) key = begins(event)
      },
    ],
    // After the click that Space makes as it comes up.
    ['keyup', () => setTimeout(() => (key = null))],
    ['blur', () => (key = null)],
    [
      'click',
      (event) => {
        const click = event as MouseEvent
        const down = isPointerClick(click, performance.now()) ? pointer : key
        const on = click.target instanceof Element ? click.target : null
        began(on && down?.on.contains(on) ? down.from : null)
        // One pointer press is one click.
        pointer = null
      },
    ],
  ]
  for (const [name, run] of handlers) window.addEventListener(name, run, true)
  return () => {
    for (const [name, run] of handlers)
      window.removeEventListener(name, run, true)
  }
}
