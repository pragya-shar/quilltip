import { expect, test } from '@playwright/test'
import { FIXTURE_ARTICLE_PATH } from '../scripts/perf/convex-fixture'

// From Today's Read more to the article, on a production build with the
// fixture backend: the article lands where the visible opening ends,
// stays there, and the
// header and the reading place behave as on any open.

test.skip(
  !process.env.NO_SCRIPT_CHECK,
  'Needs a production build (bun scripts/app-checks/run.ts)'
)

test("a tap on Today's Read more lands on the continuation, with no jump", async ({
  page,
}) => {
  await page.goto('/')
  const readMore = page
    .getByRole('article')
    .getByRole('link', { name: /^Read more: / })
  // This fixture has two full opening paragraphs. A short screen can hide
  // a paragraph or its last words before first paint, depending on font metrics.
  const paragraphs = page.locator('.qt-today__prose > p')
  await expect(paragraphs).toHaveCount(2)
  const nextParagraph = await paragraphs.evaluateAll((blocks) => {
    const firstCut = blocks.findIndex((block) =>
      [block, ...block.querySelectorAll('[data-l]')].some(
        (part) => getComputedStyle(part).display === 'none'
      )
    )
    return firstCut < 0 ? blocks.length : firstCut
  })
  const continuesAt = `s-${nextParagraph}-0`
  await expect(readMore).toHaveAttribute(
    'href',
    `${FIXTURE_ARTICLE_PATH}#${continuesAt}`
  )
  const box = (await readMore.boundingBox())!
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page).toHaveURL((url) => url.hash === `#${continuesAt}`)
  const header = page.locator('.qt-pushed__header')
  await expect(header).toHaveAttribute('data-watching', '')
  await expect(header).not.toHaveAttribute('data-scrolling', '')

  // The continuation's paragraph at the anchor's offset: its scroll margin
  // plus the page's scroll padding, as the header leaves it.
  const landed = () =>
    page.evaluate((id) => {
      const block = document.getElementById(id)!
      const expected =
        parseFloat(getComputedStyle(block).scrollMarginTop) +
        parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)
      return {
        off: Math.abs(block.getBoundingClientRect().top - expected),
        top: block.getBoundingClientRect().top,
        y: window.scrollY,
      }
    }, continuesAt)
  await expect.poll(async () => (await landed()).off).toBeLessThanOrEqual(4)
  const first = await landed()
  expect(first.top).toBeGreaterThan(0)
  expect(first.top).toBeLessThan(page.viewportSize()!.height / 2)
  // No jump afterwards: fonts, the header and the reading place leave it.
  await page.waitForTimeout(1500)
  expect(Math.abs((await landed()).y - first.y)).toBeLessThanOrEqual(1)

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
