import { expect, test } from '@playwright/test'

// Search (`/search`) on a production build with the fixture backend, with
// JavaScript off. Run by scripts/app-checks/run.ts (APP_BASE_URL is set).

test.skip(
  !process.env.APP_BASE_URL,
  'Needs a production build (bun scripts/app-checks/run.ts --only search)'
)

test('the first response holds the results; the page is not indexed', async ({
  request,
}) => {
  const response = await request.get('/search?q=lamp')
  expect(response.status()).toBe(200)
  const html = await response.text()
  const body = html.slice(html.indexOf('<body'))
  expect(body).toContain('The Lamp on Orchard Street')
  expect(body).not.toContain('<template id="B:')
  expect(html).toMatch(/<meta name="robots" content="noindex/)
})

test('with no script the form is a plain GET to the results', async ({
  page,
}) => {
  await page.goto('/search')
  const field = page.getByRole('searchbox', {
    name: 'Search writers and articles',
  })
  await field.fill('lamp')
  await field.press('Enter')
  await expect(page).toHaveURL(/\/search\?q=lamp$/)
  await expect(
    page.getByRole('link', { name: 'Read more: The Lamp on Orchard Street' })
  ).toHaveAttribute('href', '/fixture-writer/the-lamp-on-orchard-street')
})

test('a query that matches nothing says so, and the query stays text', async ({
  page,
}) => {
  const hostile = '"><img src=x>zebra'
  await page.goto(`/search?q=${encodeURIComponent(hostile)}`)
  await expect(
    page.getByRole('heading', { name: `Nothing for “${hostile}”.` })
  ).toBeVisible()
  expect(await page.locator('main img').count()).toBe(0)
})
