import { expect, test } from '@playwright/test'

// With the real Next.js router (a production build, scripts/app-checks):
// an open sheet is one history entry, so Back closes it and leaves the page
// and its scroll position as they were; a sheet closed by its own control
// leaves no entry, so Back leaves the page.

test.skip(
  !process.env.NO_SCRIPT_CHECK,
  'Needs a production build (bun scripts/app-checks/run.ts)'
)

const at = (page: import('@playwright/test').Page) =>
  page.evaluate(() => Math.round(window.scrollY))

/** Waits until the opener has stayed in one place for STILL_MS. A part
 * drawn late moves everything under it: on /system the Holding tip control
 * above the opener grows by 6 px when its projection loads, which is asked
 * for once the page is idle after load (system/components/TipControl.tsx,
 * lib/scheduling/afterLoadWhenIdle.ts). On a slow runner that lands after
 * the opener was scrolled into view, and a position read before it is not
 * the one Back must keep. So: the network quiet after load, then an idle
 * callback asked for after the page's own (with the same 1.5 s timeout), so
 * that the projection has been asked for; then the opener's place (the
 * page's scroll and the opener's top), read every frame, unchanged for
 * STILL_MS. Fails with the last readings if it still moves after
 * SETTLE_LIMIT_MS. */
const STILL_MS = 500
const SETTLE_LIMIT_MS = 10_000
async function settled(
  page: import('@playwright/test').Page,
  opener: import('@playwright/test').Locator
) {
  await page.waitForLoadState('networkidle')
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        'requestIdleCallback' in window
          ? window.requestIdleCallback(() => resolve(), { timeout: 1500 })
          : setTimeout(resolve, 200)
      )
  )
  const moved = await opener.evaluate(
    (node, { still, limit }) =>
      new Promise<string | null>((resolve) => {
        const place = () =>
          `${Math.round(window.scrollY)}/${Math.round(node.getBoundingClientRect().top)}`
        const began = performance.now()
        let last = place()
        let since = began
        const frame = (now: number) => {
          const here = place()
          if (here !== last) {
            last = here
            since = now
          }
          if (now - since >= still) resolve(null)
          else if (now - began >= limit)
            resolve(`still moving after ${limit} ms (scroll/top ${here})`)
          else requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      }),
    { still: STILL_MS, limit: SETTLE_LIMIT_MS }
  )
  expect(moved, 'the page above the opener did not settle').toBeNull()
}

test('Back closes an open sheet and the page stays where it was', async ({
  page,
}) => {
  await page.goto('/system')
  const opener = page.getByRole('button', { name: 'Open the sheet' })
  await opener.scrollIntoViewIfNeeded()
  // Read where the page is only once nothing above the opener still grows.
  await settled(page, opener)
  const start = await at(page)
  expect(start).toBeGreaterThan(0)
  await opener.click()
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet).toBeVisible()
  await page.goBack()
  await expect(sheet).toBeHidden()
  await expect(page).toHaveURL(/\/system$/)
  expect(await at(page)).toBe(start)
  // No reload: the page kept its state (the opener has focus again).
  await expect(opener).toBeFocused()
})

test('a sheet closed by its own control leaves no entry for Back', async ({
  page,
}) => {
  await page.goto('/shelf')
  await page.goto('/system')
  await page.getByRole('button', { name: 'Open the sheet' }).click()
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await page.goBack()
  await expect(page).toHaveURL(/\/shelf$/)
})

test('a sheet closed by Back, then a link: that page’s back comes back here', async ({
  page,
}) => {
  await page.goto('/system')
  await page.getByRole('button', { name: 'Open the sheet' }).click()
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet).toBeVisible()
  // Back closes the sheet: the same page, one entry back.
  await page.goBack()
  await expect(sheet).toBeHidden()
  await expect(page).toHaveURL(/\/system$/)
  // A link drops the sheet's forward entry and adds the next page, so the
  // history has the same length as with the sheet open.
  // By the keyboard: a sheet's close holds pointer presses for a moment
  // (system/pressGuard.ts), and a key press always goes through.
  const link = page.getByRole('link', { name: 'the sample reading page' })
  await link.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/system\/reading$/)
  // Its back goes back through history, to this page, not to its fallback.
  await page.getByRole('link', { name: 'Back to reading' }).click()
  await expect(page).toHaveURL(/\/system$/)
})
