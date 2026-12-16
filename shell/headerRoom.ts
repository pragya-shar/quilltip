const ROOM = '--qt-pushed-header-h'

/**
 * Keeps `--qt-pushed-header-h` on <html> at the pushed header's height
 * (0 while hidden), in exact pixels, never rounded. A write that gives the
 * page the room it already has is skipped: the page's scroll padding then
 * never changes, so nothing re-aims a landing. With no inline value the
 * room is the styles' (`var(--qt-hit)`, shell/shell.css), which is also the
 * header's `min-block-size`.
 */
export function writeHeaderRoom(node: HTMLElement, shown: boolean): void {
  const root = document.documentElement
  const want = shown ? node.getBoundingClientRect().height : 0
  const inline = root.style.getPropertyValue(ROOM)
  const have = parseFloat(inline || getComputedStyle(node).minBlockSize)
  if (Math.abs(want - have) < 0.01) return
  root.style.setProperty(ROOM, `${want}px`)
}

/** Gives the room back to the styles. */
export function clearHeaderRoom(): void {
  document.documentElement.style.removeProperty(ROOM)
}
