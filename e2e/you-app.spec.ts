import { expect, test } from '@playwright/test'

// /you on a production build with JavaScript off: the server's own response
// says the account needs JavaScript and offers the way to Today, with no
// waiting placeholder left on screen; the older settings pages redirect
// here with no query.

test.skip(
  !process.env.NO_SCRIPT_CHECK,
  'Needs a production build (bun scripts/app-checks/run.ts)'
)

test('with no script, /you says it needs JavaScript', async ({ page }) => {
  await page.goto('/you')
  // Playwright's text engine skips <noscript>; read it by CSS.
  const note = page.locator('.qt-you__noscript')
  await expect(note).toContainText(
    'Your profile and account settings need JavaScript.'
  )
  await expect(note.locator('a[href="/"]')).toBeVisible()
  await expect(page.locator('.qt-you')).toBeHidden()
  await expect(page.locator('[aria-busy="true"]:visible')).toHaveCount(0)
})

test('the older settings pages redirect to /you with no query', async ({
  request,
}) => {
  for (const path of [
    '/settings?tab=x',
    '/settings/profile',
    '/profile',
    '/welcome?next=%2Fwrite',
  ]) {
    const response = await request.get(path, { maxRedirects: 0 })
    expect(response.status(), path).toBeGreaterThanOrEqual(300)
    expect(response.headers().location, path).toBe('/you')
  }
})
