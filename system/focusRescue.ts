/**
 * Focus never falls to the page body. When a control that holds focus goes
 * away by itself (a toast that leaves, a control an action replaces, a link
 * a state change hides), focus moves first: to the control that caused it
 * when it is still there and shown, else to the page content (`#content`,
 * or `main`). A keyboard or screen-reader user keeps their place.
 */

/** Whether `el` can take focus now: in the page, shown, not inert. */
export function canTakeFocus(
  el: Element | null | undefined
): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    el.isConnected &&
    !el.closest('[inert]') &&
    el.getClientRects().length > 0
  )
}

/** The page content as a focus target: `#content`, or `main`. */
export function pageContent(): HTMLElement | null {
  const target =
    document.getElementById('content') ?? document.querySelector('main')
  if (target && !target.hasAttribute('tabindex')) target.tabIndex = -1
  return target
}

/**
 * If focus is inside `leaving`, moves it to `to` (when it can take focus
 * and is not inside `leaving`), else to the page content. Call it before
 * `leaving` goes: a layout-effect cleanup, or before the state change.
 */
export function rescueFocus(
  leaving: Element | null | undefined,
  to?: Element | null
): void {
  if (typeof document === 'undefined' || !leaving) return
  const active = document.activeElement
  if (!active || !leaving.contains(active)) return
  const target = canTakeFocus(to) && !leaving.contains(to) ? to : pageContent()
  target?.focus({ preventScroll: true })
}

/**
 * After an in-app navigation: where a full load would start a screen
 * reader (the top of the new page), focus goes to the page content, with
 * no scroll, so the landing on an anchor stays. Only when focus is
 * nowhere on the new page (on `body`, or on an element the old page took
 * with it); focus the new page took itself (a field, a dialog) stays.
 */
export function focusArrival(): void {
  if (typeof document === 'undefined') return
  const active = document.activeElement
  const content = pageContent()
  if (!content) return
  const nowhere = !active || active === document.body || !active.isConnected
  if (!nowhere) return
  content.focus({ preventScroll: true })
}
