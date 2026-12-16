import { expect, test } from '@playwright/test'
import { FIXTURE_ARTICLE_PATH } from '../scripts/perf/convex-fixture'

// From Today's Read more to the article, on a production build with the
// fixture backend: the article opens at its title, stays there, and the
// header and the reading place behave as on any open.

test.skip(
  !process.env.NO_SCRIPT_CHECK,
  'Needs a production build (bun scripts/app-checks/run.ts)'
)

test("a tap on Today's Read more opens the article at its title, with no jump", async ({
  page,
}) => {
  await page.goto('/')
  const readMore = page
    .getByRole('article')
    .getByRole('link', { name: /^Read more: / })
  await expect(readMore).toHaveAttribute('href', FIXTURE_ARTICLE_PATH)
  const box = (await readMore.boundingBox())!
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page).toHaveURL(
    (url) => url.pathname === FIXTURE_ARTICLE_PATH && url.hash === ''
  )
  const header = page.locator('.qt-pushed__header')
  await expect(header).toHaveAttribute('data-watching', '')
  await expect(header).not.toHaveAttribute('data-scrolling', '')
  await expect(page.getByRole('heading', { level: 1 })).toBeInViewport()
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  // No jump afterwards: fonts, the header and the reading place leave it.
  await page.waitForTimeout(1500)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)

  // The header still leaves on the reader's scroll down and returns on
  // their scroll up; the place is kept as on any open.
  await page.keyboard.press('PageDown')
  await expect(header).toHaveAttribute('data-hidden', '')
  await expect(header).not.toHaveAttribute('data-scrolling', '')
  await page.keyboard.press('PageUp')
  await expect(header).not.toHaveAttribute('data-hidden', '')
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem('quilltip:reading-position:v2') ?? '[]'
          ).length
      )
    )
    .toBeGreaterThan(0)
})
