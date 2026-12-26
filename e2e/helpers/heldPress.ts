import { expect, test, type Locator, type Page } from '@playwright/test'

/**
 * A real press aimed at `out`, on its way as `change` puts `arrived` in its
 * place by itself. The page's clock stands still for the press, so how fast
 * the machine is decides nothing, and then runs on. The page's clock must be
 * installed.
 */
export async function pressAsItChanges(
  page: Page,
  out: Locator,
  change: () => Promise<unknown>,
  arrived: Locator
) {
  await out.scrollIntoViewIfNeeded()
  const box = (await out.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500)
  await change()
  // In small steps, so the press comes just after it arrived.
  const end = Date.now() + 15_000
  while (!(await arrived.count()) && Date.now() < end)
    await page.clock.runFor(10)
  await expect(arrived).toBeAttached()
  if (test.info().project.use.hasTouch) await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)
  // Long enough for whatever the press began to show.
  await page.clock.runFor(1_000)
  await page.clock.resume()
}
