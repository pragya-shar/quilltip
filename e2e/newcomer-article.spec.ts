import { expect, test } from '@playwright/test'
import { ARTICLE_PATH, TITLE } from './fixtures/read/article'

// The article's own tip bar, built with the first-tip path on
// (e2e/fixtures/read, READ_FIXTURE_FIRST_TIP=1). A first tip for another
// article ended unsent while no article bar was shown; this bar says it.

const SENTENCE =
  'Your account is ready. Your first tip of $10.25 to Aleksandra Wiśniewska-Kowalczyk for “Notes from the Northwind harbour” was not sent.'

test('the longest end sentence wraps in the bar: every word shown, nothing cut or pushed off screen', async ({
  page,
}, info) => {
  await page.goto(`${ARTICLE_PATH}?run=${info.testId}&firstTipEnd=elsewhere`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const dock = page.locator('.qt-read__dock')
  const note = dock.locator('.qt-read__peek-words')
  await expect(note).toHaveText(SENTENCE)
  // Said here: the next bar does not say it again.
  await expect(page.locator('html')).not.toHaveAttribute(
    'data-first-tip-end',
    /.*/
  )
  const fit = await note.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const lh = parseFloat(getComputedStyle(el).lineHeight)
    return {
      cut: el.scrollWidth > el.clientWidth + 1,
      rows: Math.round(box.height / lh),
      left: box.left,
      right: box.right,
      page: document.documentElement.scrollWidth,
      width: window.innerWidth,
    }
  })
  expect(fit.cut).toBe(false)
  expect(fit.rows).toBeGreaterThan(1)
  expect(fit.left).toBeGreaterThanOrEqual(0)
  expect(fit.right).toBeLessThanOrEqual(fit.width)
  expect(fit.page).toBeLessThanOrEqual(fit.width)
  // The bar's controls stay whole on screen beside it.
  for (const button of await dock.getByRole('button').all())
    await expect(button).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('end-note.png') })
})
