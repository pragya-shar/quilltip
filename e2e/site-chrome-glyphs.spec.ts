import { expect, test, type Page } from '@playwright/test'

/**
 * Arrows that iOS can draw as an emoji tile (Emoji=Yes, text by default),
 * without U+FE0E (text presentation) after them.
 */
const BARE_EMOJI_ARROWS =
  /[\u2194-\u2199\u21A9\u21AA\u2934\u2935\u27A1\u2B05-\u2B07](?!\uFE0E)/

async function visibleText(page: Page) {
  return page.evaluate(() => document.body.innerText)
}

for (const width of [375, 1440]) {
  test(`#666 arrows ask for their text form at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/wallet/practice')
    const switchMode = page.getByRole('button', {
      name: /Explore sample tipping instead|Try a real wallet transfer/,
    })
    await expect(switchMode).toBeVisible()
    await expect(switchMode.locator('span[aria-hidden="true"]')).toHaveText(
      '\u2197\uFE0E'
    )
    expect(await visibleText(page)).not.toMatch(BARE_EMOJI_ARROWS)
  })
}
