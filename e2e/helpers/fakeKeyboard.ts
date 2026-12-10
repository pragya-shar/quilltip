import type { Page } from '@playwright/test'

/**
 * How the on-screen keyboard changes the viewports.
 *
 * - `ios`: iOS Safari, measured in Safari 27.2 (iPhone 18 Pro simulator).
 *   The layout viewport keeps its height (`innerHeight` does not change);
 *   the visual viewport gets shorter, by all but 3.5 to 4 px on a phone on
 *   its side. While the keyboard is up, iOS moves the visible area down the
 *   page to show the field and leaves the layout viewport where it was:
 *   `scrollY` and `pageTop` follow the visible area, client rectangles count
 *   from its top, and `offsetTop` is how far it is below the layout
 *   viewport (`offsetTop` 174 after a 174 px move). Here a scroll while the
 *   keyboard is up is that move. When the keyboard closes the layout
 *   viewport catches up and `offsetTop` is 0 again.
 * - `android`: Chrome on Android with `interactive-widget=resizes-content`,
 *   which the app's viewport sets (`app/(app)/layout.tsx`). Chrome then
 *   makes the layout viewport shorter by the keyboard's height, and the
 *   visual viewport with it: `innerHeight` and `visualViewport.height`
 *   both lose the keyboard, `offsetTop` stays 0. Here the page's viewport is
 *   made shorter, so the browser reports it. From the viewport
 *   specification and Chrome's documentation of `interactive-widget`; not
 *   measured on a device.
 */
export type KeyboardModel = 'ios' | 'android'

/**
 * Call before the page loads; returns the way to set the keyboard's height
 * in CSS pixels (0 closes it).
 */
export async function fakeKeyboard(page: Page, model: KeyboardModel = 'ios') {
  if (model === 'android') {
    let full: { width: number; height: number } | null = null
    return async (h: number) => {
      full ??= page.viewportSize()
      if (!full) throw new Error('fakeKeyboard: the page has no viewport size')
      await page.setViewportSize({
        width: full.width,
        height: full.height - h,
      })
    }
  }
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
