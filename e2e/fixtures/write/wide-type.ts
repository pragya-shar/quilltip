import { expect, type Page } from '@playwright/test'

// Some systems draw the interface font much wider than a Mac does. The
// collectible's row is checked in Verdana too (DejaVu Sans where Verdana is
// missing), so that a run here catches what a wider font would break.

const WIDE = "Verdana, 'DejaVu Sans'"

/** Sets the page's interface font to a wide one, and checks that it is. */
export async function useWideType(page: Page) {
  await page.addStyleTag({
    content: `:root { --qt-font-ui: ${WIDE} !important; }`,
  })
  const ratio = await page.evaluate((wide) => {
    const context = document.createElement('canvas').getContext('2d')!
    const width = (font: string) => {
      context.font = `400 100px ${font}`
      return context.measureText('It creates itself when tips reach').width
    }
    return width(wide) / width("Arial, 'Liberation Sans'")
  }, WIDE)
  // DejaVu Sans against Liberation Sans measures about 1.146 in WebKit on Linux.
  expect(
    ratio,
    'No wide font here: install Verdana or DejaVu Sans.'
  ).toBeGreaterThan(1.1)
}
