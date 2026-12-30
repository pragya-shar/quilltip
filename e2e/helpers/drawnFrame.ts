import type { Page } from '@playwright/test'

/**
 * Until the page has drawn what it holds now. A button that asks a wallet or
 * sends money takes no press, by a key too, before the frame that draws it,
 * and a pointer's only `SETTLE_MS` after that frame (`useFreshAction`). A
 * slow machine draws it long after the button is in the page, so a time
 * counted from the button is over too early. An observer's first answer comes
 * with a drawn frame, also where a case holds the page's clock.
 */
export const drawnFrame = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        const frame = new IntersectionObserver(() => {
          frame.disconnect()
          done()
        })
        frame.observe(document.documentElement)
      })
  )
