import { PRESS_HOLD_MS } from './pressGuard'

/**
 * After a pointer press on a menu item, the rest of a doubled press lands
 * where the list was, on whatever lay under it: for a moment, a pointer
 * click inside the list's former area does nothing. Presses elsewhere, in
 * a menu opened since, and keyboard and assistive clicks, pass.
 */
export function holdUnder(list: HTMLElement | null) {
  if (!list) return
  const area = list.getBoundingClientRect()
  const end = performance.now() + PRESS_HOLD_MS
  const swallow = (event: MouseEvent) => {
    if (performance.now() >= end) return stop()
    if (event.detail === 0) return
    // A list open now is a new choice: the old one is gone.
    if (
      event.target instanceof Element &&
      event.target.closest('[role="menu"]')
    )
      return
    const x = event.clientX
    const y = event.clientY
    if (x < area.left || x > area.right || y < area.top || y > area.bottom)
      return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const stop = () => window.removeEventListener('click', swallow, true)
  window.addEventListener('click', swallow, true)
  setTimeout(stop, PRESS_HOLD_MS)
}
