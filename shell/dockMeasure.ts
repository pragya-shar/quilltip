/** Reading comes first: a sticky dock taller than this share of the
 * visible height sits in the page's flow instead (`data-in-flow`, and
 * `position: static` set here, so the page's first load carries no rule
 * for it). */
export const IN_FLOW_ABOVE = 0.5
/** Pinned again only below this share, so a small change in the visible
 * height (a browser bar that hides) never moves it back and forth. */
export const PINNED_BELOW = 0.45

/**
 * The dock's lift (shell/Dock.tsx): how far the docked bar's top edge is
 * above the bottom of the visible area, as `--qt-dock-h` and `data-docked`
 * on <html>, so toasts sit above the bar. Kept out of the page's first
 * load: the Dock loads it after mount. Returns the way to stop.
 *
 * Also where a sticky dock sits. Measured, never guessed from the text
 * size: when the dock's own height is more than `IN_FLOW_ABOVE` of the
 * visible height (large text on a phone on its side), it is not pinned and
 * sits where it is in the page (after the article, after the writer's
 * list), so nothing covers the text. A sticky box keeps its place in the
 * flow, so the switch moves no text and keeps the reading place. Decided
 * when it loads and on a resize (of the dock or the visible area), never on
 * a scroll, and not while a field has the keyboard up.
 */
export function measureDock(
  node: HTMLElement,
  originMark: () => HTMLElement | null
): () => void {
  const root = document.documentElement
  let frame = 0
  // Read once, before any decision: only a sticky dock is ever unpinned.
  const sticky = getComputedStyle(node).position === 'sticky'
  const place = () => {
    const visible = window.visualViewport
    // The visible height at the page's own scale: a pinch zoom does not
    // count, and neither does the keyboard (a field has focus).
    const height = visible ? visible.height * visible.scale : innerHeight
    if (
      !sticky ||
      !height ||
      document.activeElement?.matches('input, textarea, [contenteditable]')
    )
      return
    const share = node.offsetHeight / height
    if (share > IN_FLOW_ABOVE) inFlow(true)
    else if (share < PINNED_BELOW) inFlow(false)
  }
  const inFlow = (on: boolean) => {
    node.toggleAttribute('data-in-flow', on)
    node.style.position = on ? 'static' : ''
  }
  const resized = () => {
    place()
    report()
  }
  const report = () => {
    cancelAnimationFrame(frame)
    // Two frames: a bar that rises with the keyboard moves in the frame
    // after the visible area changes.
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const visible = window.visualViewport
        // The foot of the visible area, in the coordinates of a rect.
        // Rects count from the layout viewport in most browsers and from
        // the visible area in iOS Safari; the origin mark, fixed at the
        // layout viewport's top, says which.
        const origin = originMark()?.getBoundingClientRect().top ?? 0
        const bottom = visible
          ? origin + visible.offsetTop + visible.height
          : window.innerHeight
        // The bar's content may be lifted inside it (the editor's toolbar
        // rises above the keyboard by a transform): its highest edge.
        let top = node.getBoundingClientRect().top
        for (const child of node.children)
          top = Math.min(top, child.getBoundingClientRect().top)
        const lift = Math.max(0, Math.min(bottom, bottom - top))
        root.style.setProperty('--qt-dock-h', `${Math.round(lift)}px`)
      })
    })
  }
  resized()
  root.setAttribute('data-docked', '')
  const observer = new ResizeObserver(resized)
  observer.observe(node)
  const visible = window.visualViewport
  window.addEventListener('scroll', report, { passive: true })
  window.addEventListener('resize', resized)
  visible?.addEventListener('resize', resized)
  visible?.addEventListener('scroll', report)
  return () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('scroll', report)
    window.removeEventListener('resize', resized)
    visible?.removeEventListener('resize', resized)
    visible?.removeEventListener('scroll', report)
    observer.disconnect()
    if (sticky) inFlow(false)
    root.removeAttribute('data-docked')
    root.style.removeProperty('--qt-dock-h')
  }
}
