import type { Page } from '@playwright/test'

/**
 * A visual viewport the test can shrink, as the on-screen keyboard does in
 * iOS Safari: the layout stays, the visible area gets shorter. While the
 * keyboard is up, iOS moves the visible area down the page to show the
 * field and leaves the layout viewport where it was: `scrollY` and
 * `pageTop` follow the visible area, client rectangles count from its top,
 * and `offsetTop` is how far it is below the layout viewport (measured in
 * Safari 27.2 on its side: `offsetTop` 174 after a 174 px move). Here a
 * scroll while the keyboard is up is that move. When the keyboard closes
 * the layout viewport catches up and `offsetTop` is 0 again. Call before
 * the page loads; returns the way to set the keyboard's height.
 */
export async function fakeKeyboard(page: Page) {
  await page.addInitScript(() => {
    const viewport = new EventTarget()
    let covered = 0
    let layoutTop: number | null = null
    Object.defineProperties(viewport, {
      height: { get: () => window.innerHeight - covered },
      width: { get: () => window.innerWidth },
      offsetTop: {
        get: () =>
          layoutTop === null ? 0 : Math.max(0, window.scrollY - layoutTop),
      },
      offsetLeft: { get: () => 0 },
      pageTop: { get: () => window.scrollY },
      scale: { get: () => 1 },
    })
    Object.defineProperty(window, 'visualViewport', {
      value: viewport,
      configurable: true,
    })
    ;(window as unknown as { __keyboard: (h: number) => void }).__keyboard = (
      h
    ) => {
      if (h && layoutTop === null) layoutTop = window.scrollY
      if (!h) layoutTop = null
      covered = h
      viewport.dispatchEvent(new Event('resize'))
    }
  })
  return (h: number) =>
    page.evaluate((px) => {
      ;(window as unknown as { __keyboard: (h: number) => void }).__keyboard(px)
    }, h)
}
