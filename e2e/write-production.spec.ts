import { expect, test } from '@playwright/test'

// Write on a production build (scripts/app-checks/write.ts). Write is not
// public reading: without scripts it answers a plain page that says it
// needs them, and it is never indexed.

test('the desk without scripts says Write needs JavaScript', async ({
  page,
}) => {
  const response = await page.goto('/write')
  expect(response?.status()).toBe(200)
  const notice = page.locator('noscript p')
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('Write needs JavaScript.')
  await expect(
    page.getByRole('link', { name: 'Read on Quilltip' })
  ).toHaveAttribute('href', '/')
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    'content',
    /noindex/
  )
})

test('the editor without scripts says so too, and is not indexed', async ({
  page,
}) => {
  const response = await page.goto('/write/new')
  expect(response?.status()).toBe(200)
  const notice = page.locator('noscript p')
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('Write needs JavaScript.')
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    'content',
    /noindex/
  )
})

test('a malformed draft address is not found', async ({ request }) => {
  const response = await request.get('/write/not%20a%20draft!', {
    maxRedirects: 0,
  })
  expect(response.status()).toBe(404)
})

test('the earlier editor’s addresses lead to Write', async ({ request }) => {
  const cases: [string, string][] = [
    ['/write?id=k7abc', '/write/k7abc'],
    ['/write?desk=writing', '/write'],
    ['/drafts', '/write'],
  ]
  for (const [from, to] of cases) {
    const response = await request.get(from, { maxRedirects: 0 })
    expect(response.status(), from).toBe(308)
    expect(
      new URL(response.headers().location!, 'http://x').pathname,
      from
    ).toBe(to)
  }
})
