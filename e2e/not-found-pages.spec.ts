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
})

test('an unknown writer: 404, "Writer not found · Quilltip", the shell 404 with one h1, and one way back to reading', async ({
  page,
}) => {
  const response = await page.goto('/qzz-not-a-writer-0000')
  expect(response?.status()).toBe(404)
  const main = page.getByRole('main')
  await expect(
    main.getByRole('heading', { level: 1, name: 'This page is not here' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Writer not found · Quilltip')
  expect(await headings(page)).toEqual(['This page is not here'])
  expect(await noindex(page)).toContain('noindex')
  const links = main.getByRole('link')
  await expect(links).toHaveText(['Go to reading'])
  await expect(links).toHaveAttribute('href', '/')
  await expect(main.getByRole('searchbox')).toHaveCount(0)
  console.log(`writer 404 tree: ${JSON.stringify(await main.ariaSnapshot())}`)

  await links.click()
  await expect(page).toHaveURL((url) => url.pathname === '/')
  await expect(page).not.toHaveTitle(/not found/i)
})

for (const width of [375, 768, 1440])
  test(`the unknown writer's one way back is visible and reached by Tab at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/qzz-not-a-writer-0000')
    const main = page.getByRole('main')
    await expect(
      main.getByRole('heading', { level: 1, name: 'This page is not here' })
    ).toBeVisible()
    const links = await main.getByRole('link').evaluateAll((all) =>
      all.map((link) => ({
        name: (link.textContent ?? '').trim(),
        tabIndex: (link as HTMLElement).tabIndex,
      }))
    )
    expect(links).toEqual([{ name: 'Go to reading', tabIndex: 0 }])
    await expect(
      main.getByRole('link', { name: 'Go to reading' })
    ).toBeInViewport()
    console.log(`unknown writer links at ${width}px: ${JSON.stringify(links)}`)
  })

test('an unknown article under a real writer: the shell 404, "Page not found · Quilltip", one h1, noindex', async ({
  page,
}) => {
  const response = await page.goto(`/${FIXTURE_WRITER}/no-such-article-0000`)
  expect(response?.status()).toBe(404)
  await expect(
    page.getByRole('heading', { level: 1, name: 'This page is not here' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Page not found · Quilltip')
  expect(await headings(page)).toEqual(['This page is not here'])
  expect(await noindex(page)).toContain('noindex')
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Go to reading' })
  ).toHaveAttribute('href', '/')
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

test('an unknown writer served the prerendered site 404, as the host serves it: one title, kept after load, and the next page owns its title', async ({
  page,
}) => {
  // A host that answers a missing URL with the prerendered site 404. That
  // page is server HTML with no client code: at a writer address it keeps
  // its own words and its one title.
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
    main.getByRole('heading', { level: 1, name: 'This page is missing.' })
  ).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(2_000)
  expect(await titleElements(page)).toEqual(['Page not found · Quilltip'])
  expect(await headings(page)).toEqual(['This page is missing.'])

  // Away from the 404: the destination's title is the only one.
  await main.getByRole('link', { name: 'Go home', exact: true }).click()
  await expect(page).toHaveURL((url) => url.pathname === '/')
  await expect(page).not.toHaveTitle(/not found/i)
  const destination = await titleElements(page)
  console.log(`after leaving the site 404: ${JSON.stringify(destination)}`)
  expect(destination).toHaveLength(1)
  expect(destination[0]).toBe(await page.title())
})

/**
 * The other paths to a missing writer (#685), on the app's own server: an
 * in-app navigation, a request the route check could not verify, and a
 * writer gone inside the route check's 60 s "found" window. The last two
 * set the fixture backend's route answer for one handle only
 * (`POST /__route`, scripts/perf/fixture-backend.ts), so tests that run at
 * the same time are not affected.
 */
async function routeAnswer(username: string, answer: 'found' | 'fail' | 'off') {
  const backend = process.env.NEXT_PUBLIC_CONVEX_URL
  if (!backend) throw new Error('NEXT_PUBLIC_CONVEX_URL names no backend.')
  const query = new URLSearchParams({ username, answer })
  const response = await fetch(`${backend}/__route?${query}`, {
    method: 'POST',
  })
  expect(response.status).toBe(204)
}

/** The route checks asked for one handle so far (the proxy's and the page's). */
async function routeReads(username: string): Promise<number> {
  const backend = process.env.NEXT_PUBLIC_CONVEX_URL
  const query = new URLSearchParams({ username })
  const response = await fetch(`${backend}/__route?${query}`)
  return ((await response.json()) as { reads: number }).reads
}

test('an in-app navigation to an unknown writer ends on the writer not-found screen and title', async ({
  page,
}) => {
  await page.goto('/')
  await page.waitForFunction(() =>
    Boolean((window as { next?: { router?: unknown } }).next?.router)
  )
  // Whether the app answers in place or with a full document load, the
  // reader ends on the same screen.
  const documents: string[] = []
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      documents.push(new URL(request.url()).pathname)
  })
  await page.evaluate(
    (path) =>
      (
        window as unknown as { next: { router: { push(p: string): void } } }
      ).next.router.push(path),
    '/qzz-not-a-writer-0000'
  )
  await expect(page).toHaveURL(
    (url) => url.pathname === '/qzz-not-a-writer-0000'
  )
  const main = page.getByRole('main')
  await expect(
    main.getByRole('heading', { level: 1, name: 'This page is not here' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Writer not found · Quilltip')
  expect(await headings(page)).toEqual(['This page is not here'])
  await expect(main.getByRole('link')).toHaveText(['Go to reading'])
  console.log(
    `in-app navigation to an unknown writer, document loads: ${JSON.stringify(documents)}`
  )
})

test('a writer address the route check could not verify: 200 with the readable fallback, never a 404', async ({
  page,
  browserName,
}) => {
  const handle = `qzz-unverified-writer-${browserName}`
  await routeAnswer(handle, 'fail')
  try {
    const response = await page.goto(`/${handle}`)
    expect(response?.status()).toBe(200)
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: /could not be loaded right now/,
      })
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'This page is not here' })
    ).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Try again' })).toBeVisible()
    // Titled for what happened, and kept out of search: not a writer who
    // does not exist.
    await expect(page).toHaveTitle('Writer unavailable · Quilltip')
    const robots = page.locator('meta[name="robots"]')
    await expect(robots.first()).toHaveAttribute('content', /noindex/)
    expect(
      await robots.evaluateAll((tags) =>
        tags.every((tag) => /noindex/.test(tag.getAttribute('content') ?? ''))
      )
    ).toBe(true)
  } finally {
    await routeAnswer(handle, 'off')
  }
})

test('a writer gone inside the route check’s found window: 404, the writer not-found screen and title', async ({
  page,
  browserName,
}) => {
  const handle = `qzz-gone-writer-${browserName}`
  // The route check finds the writer, so the proxy keeps "found" for 60 s.
  // The page's own read finds no writer: 404.
  await routeAnswer(handle, 'found')
  try {
    const first = await page.goto(`/${handle}`)
    expect(first?.status()).toBe(404)
    // Inside the window the proxy does not ask again: the only route check
    // of the second load is the page's own moved-handle lookup, after its
    // read found no writer. A proxy that asked again would add its own.
    const before = await routeReads(handle)
    const response = await page.goto(`/${handle}`)
    expect(response?.status()).toBe(404)
    expect(await routeReads(handle)).toBe(before + 1)
  } finally {
    await routeAnswer(handle, 'off')
  }
  const main = page.getByRole('main')
  await expect(
    main.getByRole('heading', { level: 1, name: 'This page is not here' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Writer not found · Quilltip')
  expect(await headings(page)).toEqual(['This page is not here'])
  expect(await noindex(page)).toContain('noindex')
})
