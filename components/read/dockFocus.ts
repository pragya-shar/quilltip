/** Whether focus is a tip's to move: on its bar, or nowhere. */
export function focusIsOurs(dock: Element | null | undefined): boolean {
  const active = document.activeElement
  return !active || active === document.body || Boolean(dock?.contains(active))
}
