/**
 * A focus slot: a place in the page whose control a state change replaces
 * (the tip bar's one button: "Add money to tip $1" becomes "Tip this line
 * $1"). Mark its container `data-focus-slot`, and its main control, when it
 * has several, `data-focus-main`. Focus that was on the old control goes to
 * the control now in its place, never to the page content:
 *
 * - a modal opened from a control in a slot returns focus there when its
 *   opener is gone (`useModal`);
 * - `watchFocusSlot` moves focus to the new control when the focused one
 *   is replaced while it has focus.
 */
import { canTakeFocus } from './focusRescue'

const CONTROLS =
  'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

/** The slot `el` sits in, if any. */
export function focusSlotOf(el: Element | null | undefined): Element | null {
  return el?.closest('[data-focus-slot]') ?? null
}

/** The control in `slot` that takes focus now: its main control when that
 * is shown, else its first shown control that can take focus. */
export function slotControl(
  slot: Element | null | undefined
): HTMLElement | null {
  if (!slot?.isConnected) return null
  const main = slot.querySelector('[data-focus-main]')
  if (canTakeFocus(main) && !main.matches(':disabled')) return main
  for (const el of slot.querySelectorAll(CONTROLS)) {
    if (canTakeFocus(el) && !el.matches(':disabled')) return el
  }
  return null
}

/**
 * While it runs: when the control that has focus inside `slot` is replaced
 * (removed from the page with focus left nowhere), focus goes to the
 * control now in the slot. Focus the reader moved elsewhere, by a key or a
 * press outside the slot, is never taken back. Returns the stop.
 */
export function watchFocusSlot(slot: Element): () => void {
  let last: HTMLElement | null = null
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target
    last =
      target instanceof HTMLElement && slot.contains(target) ? target : null
  }
  const onPointerDown = (event: PointerEvent) => {
    if (!(event.target instanceof Node) || !slot.contains(event.target))
      last = null
  }
  const observer = new MutationObserver(() => {
    if (!last || last.isConnected) return
    const active = document.activeElement
    last = null
    if (active && active !== document.body) return
    const next = slotControl(slot)
    if (next) {
      next.focus({ preventScroll: true })
      last = next
    }
  })
  observer.observe(slot, { childList: true, subtree: true })
  document.addEventListener('focusin', onFocusIn)
  document.addEventListener('pointerdown', onPointerDown, true)
  // Focus already in the slot when it starts.
  const active = document.activeElement
  if (active instanceof HTMLElement && slot.contains(active)) last = active
  return () => {
    observer.disconnect()
    document.removeEventListener('focusin', onFocusIn)
    document.removeEventListener('pointerdown', onPointerDown, true)
  }
}
