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

/** On the pushed header: a line of the page needs the room it takes. */
export const HEADER_ROOM_NEEDED = 'qt:header-room-needed'

/**
 * Asks the pushed header for its room: a chosen line that has no place
 * between it and the tip bar goes first. Whether the room is the page's now;
 * not while the header does not watch the page yet, holds focus, or stands
 * at the top of the page.
 */
export function takeHeaderRoom(): boolean {
  const header = document.querySelector('.qt-pushed__header')
  const asked = new Event(HEADER_ROOM_NEEDED, { cancelable: true })
  return header ? !header.dispatchEvent(asked) : false
}
