import { inputModality, recentlyPressed } from '@/system/inputModality'

/** How long a first open waits for the body's code before drawing the
 * sheet with a placeholder. The code usually arrives in a few frames. */
export const FIRST_OPEN_WAIT_MS = 200

/**
 * The control that opened a sheet: the last one pressed by pointer (from
 * the system's own press tracking; WebKit does not focus a pressed
 * button), or the focused one when the last input was the keyboard.
 */
export function sheetOpener(): Element | null {
  return inputModality() === 'pointer'
    ? recentlyPressed()
    : (document.activeElement as Element | null)
}

/** How many holds each opener has: the shell holds it while the sheet
 * layer loads, then the sheet while its body loads. */
const holds = new WeakMap<Element, number>()

/** Marks the control as opening a sheet (drawn as pressed) until the
 * returned function is called. Holds overlap: the mark goes when the last
 * one lets go, so one wait handing over to the next never drops it. */
export function holdPressedLook(element: Element | null): () => void {
  if (!element || element === document.body) return () => {}
  const count = holds.get(element) ?? 0
  holds.set(element, count + 1)
  if (count === 0) element.setAttribute('data-opening', '')
  let released = false
  return () => {
    if (released) return
    released = true
    const left = (holds.get(element) ?? 1) - 1
    if (left > 0) holds.set(element, left)
    else {
      holds.delete(element)
      element.removeAttribute('data-opening')
    }
  }
}
