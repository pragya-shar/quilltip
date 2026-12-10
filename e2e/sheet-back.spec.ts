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

/** Waits until the page has stopped changing height. A part drawn late
 * moves everything under it: on /system the Holding tip control above the
 * opener grows by 6 px when its projection loads, which starts once the
 * page is idle after load (system/components/TipControl.tsx,
 * lib/scheduling/afterLoadWhenIdle.ts). On a slow runner that is after the
 * opener was scrolled into view, and a position read before it is not the
 * one Back must keep. So: the page's own idle work first (an idle callback
 * asked for after the page's, with the same 1.5 s timeout), then what it
 * fetched, then two frames with no change in height. */
async function settled(page: import('@playwright/test').Page) {
  await page.waitForLoadState('networkidle')
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        'requestIdleCallback' in window
          ? window.requestIdleCallback(() => resolve(), { timeout: 1500 })
          : setTimeout(resolve, 200)
      )
  )
  await page.waitForLoadState('networkidle')
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let height = -1
        let still = 0
        const frame = () => {
          const now = document.documentElement.scrollHeight
          still = now === height ? still + 1 : 0
          height = now
          if (still >= 2) resolve()
          else requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      })
  )
}

test('Back closes an open sheet and the page stays where it was', async ({
  page,
}) => {
  await page.goto('/system')
  const opener = page.getByRole('button', { name: 'Open the sheet' })
  await opener.scrollIntoViewIfNeeded()
  // Read where the page is only once nothing above the opener still grows.
  await settled(page)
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
