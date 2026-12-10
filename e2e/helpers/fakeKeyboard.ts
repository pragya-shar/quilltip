import type { Page } from '@playwright/test'

/**
 * A visual viewport the test can shrink, as the on-screen keyboard does in
 * iOS Safari (the layout stays; the visible area gets shorter). Call before
 * the page loads; returns the way to set the keyboard's height.
 */
export async function fakeKeyboard(page: Page) {
  await page.addInitScript(() => {
    const viewport = new EventTarget()
    let covered = 0
    Object.defineProperties(viewport, {
      height: { get: () => window.innerHeight - covered },
      width: { get: () => window.innerWidth },
      offsetTop: { get: () => 0 },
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
      covered = h
      viewport.dispatchEvent(new Event('resize'))
    }
  })
  return (h: number) =>
    page.evaluate((px) => {
      ;(window as unknown as { __keyboard: (h: number) => void }).__keyboard(px)
    }, h)
}
