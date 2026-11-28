import { expect, test, type Page } from '@playwright/test'
import { FIXTURE_WRITER } from '../scripts/perf/convex-fixture'

/**
 * The not-found pages (#731): a 404 status, a page title of their own (not
 * the site default), one h1, and the recovery links. Runs in the Early Taps
 * suite against a production build with the fixture backend.
 */

test.use({ reducedMotion: 'reduce' })

async function headings(page: Page) {
  return page.locator('h1').allInnerTexts()
}

async function noindex(page: Page) {
  return page
    .locator('meta[name="robots"]')
    .evaluateAll((tags) => tags.map((tag) => tag.getAttribute('content')))
}

test('an unknown writer: 404, "Writer not found · Quilltip", one h1, and a link to the article search', async ({
  page,
}) => {
  const response = await page.goto('/qzz-not-a-writer-0000')
  expect(response?.status()).toBe(404)
  const main = page.getByRole('main')
  await expect(
    main.getByRole('heading', { level: 1, name: 'Profile unavailable' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Writer not found · Quilltip')
  expect(await headings(page)).toEqual(['Profile unavailable'])
  expect((await noindex(page)).join(' ')).toContain('noindex')
  const links = main.getByRole('link')
  await expect(links).toHaveText([
    'Browse articles',
    'Search for articles',
    'Go home',
  ])
  await expect(
    main.getByRole('link', { name: 'Search for articles', exact: true })
  ).toHaveAttribute('href', '/articles#reading-room-search')
  // No search field of its own any more: the link goes to the article search.
  await expect(main.getByRole('searchbox')).toHaveCount(0)
  console.log(`writer 404 tree: ${JSON.stringify(await main.ariaSnapshot())}`)

  await main
    .getByRole('link', { name: 'Search for articles', exact: true })
    .click()
  await expect(page).toHaveURL(/\/articles#reading-room-search$/)
  const search = page.getByRole('searchbox', {
    name: 'Search articles',
    exact: true,
  })
  await expect(search).toBeVisible()
  await expect(search).toBeInViewport()
  console.log(
    `after the search link: title ${JSON.stringify(await page.title())}, focus ${await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName)}`
  )
})

test('an unknown article under a real writer: 404, "Page not found · Quilltip", one h1', async ({
  page,
}) => {
  const response = await page.goto(`/${FIXTURE_WRITER}/no-such-article-0000`)
  expect(response?.status()).toBe(404)
  await expect(
    page.getByRole('heading', { level: 1, name: 'This page is missing.' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Page not found · Quilltip')
  expect(await headings(page)).toEqual(['This page is missing.'])
  expect((await noindex(page)).join(' ')).toContain('noindex')
  const main = page.getByRole('main')
  await expect(main.getByRole('link')).toHaveText([
    'Go home',
    'Browse articles',
  ])
  console.log(`article 404 tree: ${JSON.stringify(await main.ariaSnapshot())}`)
})

test('any other unknown address: 404, "Page not found · Quilltip"', async ({
  page,
}) => {
  const response = await page.goto('/qa-missing-route/deep/path')
  expect(response?.status()).toBe(404)
  await expect(
    page.getByRole('heading', { level: 1, name: 'This page is missing.' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Page not found · Quilltip')
})
