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

/**
 * Every robots tag says noindex, and none says index: a second tag that
 * allows indexing must not sit beside the not-found page's own (#793).
 */
function expectNoindexOnly(contents: (string | null)[]) {
  expect(contents.length).toBeGreaterThan(0)
  for (const content of contents) {
    expect(content).toMatch(/(^|,\s*)noindex(,|$)/)
    expect(content).not.toMatch(/(^|,\s*)index(,|$)/)
  }
}

test('without JavaScript, an unknown writer gets 404, a not-found title (not the site default) and noindex', async ({
  request,
}) => {
  // Which not-found title the server HTML has depends on who answers: the
  // app's server renders the writer segment's not-found ("Writer not found"),
  // while a host that serves the prerendered site 404 for every missing URL
  // gives the general one. Never the site default.
  const response = await request.get('/qzz-not-a-writer-0000')
  expect(response.status()).toBe(404)
  const html = await response.text()
  const titles = [...html.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1])
  console.log(`unknown writer, server HTML titles: ${JSON.stringify(titles)}`)
  expect(titles).toHaveLength(1)
  expect([
    'Writer not found · Quilltip',
    'Page not found · Quilltip',
  ]).toContain(titles[0])
  // At least one: ours. A server that adds its own to every 404 (next start)
  // gives a second, identical tag; the deployed host adds none.
  const robots = html.match(/<meta name="robots" content="[^"]*noindex[^"]*"/g)
  console.log(
    `unknown writer, server HTML noindex tags: ${robots?.length ?? 0}`
  )
  expect(robots?.length ?? 0).toBeGreaterThanOrEqual(1)
  // No tag that allows indexing beside it (#793).
  expect(html).not.toMatch(
    /<meta name="robots" content="(index|[^"]*,\s*index)(,|")/
  )
})

test('an unknown writer: 404, "Writer not found · Quilltip", one h1, and a link to the article search', async ({
  page,
}) => {
  const response = await page.goto('/qzz-not-a-writer-0000')
  expect(response?.status()).toBe(404)
  const main = page.getByRole('main')
  await expect(
    main.getByRole('heading', { level: 1, name: 'No writer by that name.' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Writer not found · Quilltip')
  expect(await headings(page)).toEqual(['No writer by that name.'])
  expectNoindexOnly(await noindex(page))
  const links = main.getByRole('link')
  await expect(links).toHaveText([
    'Search for articles',
    'Browse articles',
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

for (const width of [375, 768, 1440])
  test(`the writer page's links read and tab in one order at ${width}px: Search for articles first`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/qzz-not-a-writer-0000')
    const main = page.getByRole('main')
    await expect(
      main.getByRole('heading', { level: 1, name: 'No writer by that name.' })
    ).toBeVisible()
    // The label above the heading names the state in the title's words.
    await expect(
      main.getByText('Writer not found', { exact: true })
    ).toBeVisible()
    const order = await main.getByRole('link').evaluateAll((links) =>
      links.map((link) => {
        const box = link.getBoundingClientRect()
        return {
          name: (link.textContent ?? '').trim(),
          top: Math.round(box.top),
          left: Math.round(box.left),
          tabIndex: (link as HTMLElement).tabIndex,
        }
      })
    )
    // Focus follows the document order (no positive tabindex), and the links
    // appear in that order on screen: top to bottom, or left to right.
    expect(order.map((link) => link.name)).toEqual([
      'Search for articles',
      'Browse articles',
      'Go home',
    ])
    for (const link of order) expect(link.tabIndex).toBe(0)
    for (let i = 1; i < order.length; i += 1) {
      const [a, b] = [order[i - 1]!, order[i]!]
      expect(
        b.top > a.top || (b.top === a.top && b.left > a.left),
        `${a.name} before ${b.name}`
      ).toBe(true)
    }
    console.log(`writer page links at ${width}px: ${JSON.stringify(order)}`)
  })

test('an unknown one-segment address with a dot ends on "Writer not found · Quilltip" (#793)', async ({
  page,
}) => {
  // A dot keeps the proxy from checking the address (it reads as a file), so
  // the writer page asks the backend itself and answers "missing". The tab
  // title fell back to the site default after load.
  const response = await page.goto('/unknown-page.html')
  expect(response?.status()).toBe(404)
  const main = page.getByRole('main')
  await expect(
    main.getByRole('heading', { level: 1, name: 'No writer by that name.' })
  ).toBeVisible()
  await page.waitForLoadState('networkidle')
  // Still the writer's once hydration and late metadata settle.
  await page.waitForTimeout(2_000)
  await expect(page).toHaveTitle('Writer not found · Quilltip')
  expect(await titleElements(page)).toEqual(['Writer not found · Quilltip'])
  expectNoindexOnly(await noindex(page))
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
  expectNoindexOnly(await noindex(page))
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

/** Every <title> in the document, in order: the page must have one. */
async function titleElements(page: Page) {
  return page
    .locator('title')
    .evaluateAll((tags) => tags.map((tag) => tag.textContent))
}

test('an unknown writer served the prerendered site 404, as the host serves it: one title, kept after hydration, and the next page owns its title', async ({
  page,
}) => {
  // The deployed host answers every missing URL with the prerendered site
  // 404, and the writer screen is chosen in the browser from the address.
  // On the live site the tab went back to "Page not found" after hydration:
  // React rewrote the site's title after the screen had set its own. Serve
  // that page at a writer address.
  await page.route('**/qzz-not-a-writer-0000', async (route) => {
    const siteNotFound = await route.fetch({
      url: new URL('/qa-missing-route/deep/path', route.request().url()).href,
    })
    await route.fulfill({ response: siteNotFound })
  })
  const response = await page.goto('/qzz-not-a-writer-0000')
  expect(response?.status()).toBe(404)
  const main = page.getByRole('main')
  await expect(
    main.getByRole('heading', { level: 1, name: 'No writer by that name.' })
  ).toBeVisible()
  await page.waitForLoadState('networkidle')
  await expect(page).toHaveTitle('Writer not found · Quilltip')
  // One title, still the writer's once hydration and late updates settle.
  await page.waitForTimeout(2_000)
  expect(await titleElements(page)).toEqual(['Writer not found · Quilltip'])
  expect(await headings(page)).toEqual(['No writer by that name.'])

  // Away from the 404 in the app: the destination's title is the only one.
  await main.getByRole('link', { name: 'Browse articles', exact: true }).click()
  await expect(page).toHaveURL(/\/articles$/)
  await expect(page).not.toHaveTitle(/not found/i)
  const destination = await titleElements(page)
  console.log(`after leaving the writer 404: ${JSON.stringify(destination)}`)
  expect(destination).toHaveLength(1)
  expect(destination[0]).toBe(await page.title())
})
