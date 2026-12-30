import {
  expect,
  test,
  type APIResponse,
  type Page,
  type Response,
} from '@playwright/test'
import { FIXTURE_WRITER } from '../scripts/perf/convex-fixture'
import { brokenWords, setTextSize } from './helpers/wholeWords'
import { FONTS, setInAWideFont } from './helpers/wideFont'

/**
 * The not-found pages (#731): a 404 status, a page title of their own (not
 * the site default), one h1, and the recovery links. Runs in the Early Taps
 * suite against a production build with the fixture backend.
 *
 * A missing writer, article or shared line is rendered for its request, in
 * the shell, with the request's nonce: the proxy passes the request on and
 * the page's notFound() sets the 404. The content security policy refuses
 * nothing on these pages.
 */

test.use({ reducedMotion: 'reduce' })

/**
 * An unknown handle of the shape a real one has (HANDLE_PATTERN in
 * lib/profile/handleRules.ts: a letter or digit, then letters, digits and
 * underscores). The other unknown writer addresses here have hyphens.
 */
const HANDLE_SHAPED_UNKNOWN = '/qzz_not_a_writer_0000'

/** A share code in the right form that names no share. */
const UNKNOWN_SHARE_PATH = '/p/zzzz2222'

type Refusal = { directive: string; blocked: string; sample: string }

/**
 * Collects the policy's refusals on the page's documents: the
 * `securitypolicyviolation` events and the console's policy messages. Read
 * the result before the page leaves the document it checks.
 */
async function recordRefusals(page: Page): Promise<() => Promise<string[]>> {
  const messages: string[] = []
  page.on('console', (message) => {
    if (/Content.Security.Policy/i.test(message.text()))
      messages.push(message.text())
  })
  await page.addInitScript(() => {
    const store = window as unknown as { __refusals: Refusal[] }
    store.__refusals = []
    document.addEventListener('securitypolicyviolation', (event) => {
      store.__refusals.push({
        directive: event.effectiveDirective,
        blocked: event.blockedURI,
        sample: event.sample,
      })
    })
  })
  return async () => {
    // Hydration, lazy chunks and live queries run first; a page may keep a
    // request open, so the idle wait is bounded.
    await page
      .waitForLoadState('networkidle', { timeout: 5000 })
      .catch(() => {})
    await page.waitForTimeout(1000)
    const events = await page.evaluate(
      () => (window as unknown as { __refusals: Refusal[] }).__refusals
    )
    return [
      ...events.map(
        (event) =>
          `${event.directive} refused ${event.blocked || 'inline'} ${event.sample}`
      ),
      ...messages,
    ]
  }
}

/**
 * Every script in the server HTML carries the response's nonce, so the
 * policy refuses none of them, with or without JavaScript.
 */
async function expectNoncedScripts(
  response: Response | APIResponse | null,
  what: string
) {
  expect(response, `${what} response`).toBeTruthy()
  const headers = response!.headers()
  const policy = headers['content-security-policy'] ?? ''
  const nonce = policy.match(/(?:^|; )script-src [^;]*'nonce-([^']+)'/)?.[1]
  expect(nonce, `${what} script-src nonce`).toBeTruthy()
  const html = await response!.text()
  const scripts = html.match(/<script\b[^>]*>/g) ?? []
  expect(scripts.length, `${what} renders scripts`).toBeGreaterThan(0)
  const without = scripts.filter((tag) => !tag.includes(`nonce="${nonce}"`))
  expect(without, `${what} scripts without the response nonce`).toEqual([])
  // Not the prerendered site 404, whose words are these.
  expect(html, `${what} is the site 404`).not.toContain('This page is missing.')
}

async function headings(page: Page) {
  return page.locator('h1').allInnerTexts()
}

async function noindex(page: Page) {
  return page
    .locator('meta[name="robots"]')
    .evaluateAll((tags) => tags.map((tag) => tag.getAttribute('content')))
}

test('without JavaScript, an unknown writer gets 404, the writer not-found title, noindex, and every script with its nonce', async ({
  request,
}) => {
  // The writer segment's not-found, rendered for this request: never the
  // site default, and never the prerendered site 404.
  const response = await request.get('/qzz-not-a-writer-0000')
  expect(response.status()).toBe(404)
  await expectNoncedScripts(response, 'unknown writer')
  const html = await response.text()
  const titles = [...html.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1])
  console.log(`unknown writer, server HTML titles: ${JSON.stringify(titles)}`)
  expect(titles).toEqual(['Writer not found · Quilltip'])
  // At least one: ours. Next.js adds its own to a 404 it renders, which
  // gives a second, identical tag.
  const robots = html.match(/<meta name="robots" content="[^"]*noindex[^"]*"/g)
  console.log(
    `unknown writer, server HTML noindex tags: ${robots?.length ?? 0}`
  )
  expect(robots?.length ?? 0).toBeGreaterThanOrEqual(1)
})

test('without JavaScript, an unknown handle shaped like a real one gets 404 and every script with its nonce', async ({
  request,
}) => {
  const response = await request.get(HANDLE_SHAPED_UNKNOWN)
  expect(response.status()).toBe(404)
  await expectNoncedScripts(response, 'handle-shaped unknown writer')
})

test('an unknown handle shaped like a real one: 404, the writer not-found screen and title, no refusals', async ({
  page,
}) => {
  const refusals = await recordRefusals(page)
  const response = await page.goto(HANDLE_SHAPED_UNKNOWN)
  expect(response?.status()).toBe(404)
  await expectNoncedScripts(response, 'handle-shaped unknown writer')
  await expect(
    page
      .getByRole('main')
      .getByRole('heading', { level: 1, name: 'This page is not here' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Writer not found · Quilltip')
  expect(await headings(page)).toEqual(['This page is not here'])
  expect(await refusals(), 'handle-shaped unknown writer refusals').toEqual([])
})

test('a HEAD request for an unknown writer or article gets 404, as GET does', async ({
  request,
}) => {
  for (const path of [
    '/qzz-not-a-writer-0000',
    `/${FIXTURE_WRITER}/no-such-article-0000`,
  ]) {
    const response = await request.head(path)
    expect(response.status(), `HEAD ${path}`).toBe(404)
  }
})

test('without JavaScript, an unknown article and an unknown shared line get 404 and every script with its nonce', async ({
  request,
}) => {
  for (const path of [
    `/${FIXTURE_WRITER}/no-such-article-0000`,
    UNKNOWN_SHARE_PATH,
  ]) {
    const response = await request.get(path)
    expect(response.status(), path).toBe(404)
    await expectNoncedScripts(response, path)
  }
})

test('an unknown writer: 404, "Writer not found · Quilltip", the shell 404 with one h1, one way back to reading, and no refusals', async ({
  page,
}) => {
  const refusals = await recordRefusals(page)
  const response = await page.goto('/qzz-not-a-writer-0000')
  expect(response?.status()).toBe(404)
  await expectNoncedScripts(response, 'unknown writer')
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
  expect(await refusals(), 'unknown writer policy refusals').toEqual([])

  await links.click()
  await expect(page).toHaveURL((url) => url.pathname === '/')
  await expect(page).not.toHaveTitle(/not found/i)
})

for (const width of [375, 768, 1440])
  test(`the unknown writer's one way back is visible and reached by Tab at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const response = await page.goto('/qzz-not-a-writer-0000')
    expect(response?.status()).toBe(404)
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

test('an unknown article under a real writer: the shell 404, "Page not found · Quilltip", one h1, noindex, no refusals', async ({
  page,
}) => {
  const refusals = await recordRefusals(page)
  const response = await page.goto(`/${FIXTURE_WRITER}/no-such-article-0000`)
  expect(response?.status()).toBe(404)
  await expectNoncedScripts(response, 'unknown article')
  await expect(
    page.getByRole('heading', { level: 1, name: 'This page is not here' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Page not found · Quilltip')
  expect(await headings(page)).toEqual(['This page is not here'])
  expect(await noindex(page)).toContain('noindex')
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Go to reading' })
  ).toHaveAttribute('href', '/')
  expect(await refusals(), 'unknown article policy refusals').toEqual([])
})

test('an unknown shared line: 404, the shell 404, "Page not found · Quilltip", noindex, no refusals', async ({
  page,
}) => {
  // The proxy checks no /p/ address: the page's own read answers 404.
  const refusals = await recordRefusals(page)
  const response = await page.goto(UNKNOWN_SHARE_PATH)
  expect(response?.status()).toBe(404)
  await expectNoncedScripts(response, 'unknown shared line')
  await expect(
    page.getByRole('heading', { level: 1, name: 'This page is not here' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Page not found · Quilltip')
  expect(await headings(page)).toEqual(['This page is not here'])
  expect(await noindex(page)).toContain('noindex')
  expect(await refusals(), 'unknown shared line policy refusals').toEqual([])
})

test('any other unknown address: 404, "Page not found · Quilltip"', async ({
  page,
  request,
}) => {
  // An address that matches no route: the prerendered global not-found,
  // outside this change (its scripts carry no nonce).
  expect((await request.get('/qa-missing-route/deep/path')).status()).toBe(404)
  const response = await page.goto('/qa-missing-route/deep/path')
  expect(response?.status()).toBe(404)
  await expect(
    page.getByRole('heading', { level: 1, name: 'This page is missing.' })
  ).toBeVisible()
  await expect(page).toHaveTitle('Page not found · Quilltip')
})

/** The text size of each part of the page for an unknown address, in px. */
const partSizes = (page: Page) =>
  page.locator('main').evaluate((main) => {
    const sizeOf = (selector: string) =>
      parseFloat(getComputedStyle(main.querySelector(selector)!).fontSize)
    return {
      label: sizeOf('.failure-label'),
      heading: sizeOf('h1'),
      description: sizeOf('.failure-description'),
      home: sizeOf('a[href="/"]'),
      articles: sizeOf('a[href="/articles"]'),
    }
  })

for (const width of [320, 390, 1440])
  for (const text of [100, 200])
    test(`an unknown address at ${width}px with ${text}% text: the text has the size the reader set, every word is whole, and both ways on can be pressed`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 640 })
      await page.goto('/qa-missing-route/deep/path')
      const main = page.getByRole('main')
      for (const [font, wide] of FONTS) {
        if (wide) {
          // This page has fonts of its own, so the wide one is set on it.
          await setInAWideFont(page)
          await page.addStyleTag({
            content:
              "main * { font-family: Verdana, 'DejaVu Sans' !important; }",
          })
        }
        await setTextSize(page, 100)
        const usual = await partSizes(page)
        await setTextSize(page, text)
        const sizes = await partSizes(page)
        const share = text / 100
        expect(
          {
            label: sizes.label / usual.label,
            description: sizes.description / usual.description,
            home: sizes.home / usual.home,
            articles: sizes.articles / usual.articles,
          },
          `in ${font}, the size against 100%`
        ).toEqual({
          label: share,
          description: share,
          home: share,
          articles: share,
        })
        // The heading stops growing where its longest word fills the screen.
        expect(sizes.heading, `heading in ${font}`).toBeGreaterThan(
          sizes.description
        )
        expect(await brokenWords(main), `broken in ${font}`).toEqual([])
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth
          ),
          `past the side in ${font}`
        ).toBeLessThanOrEqual(0)
        for (const name of ['Go home', 'Browse articles']) {
          const link = main.getByRole('link', { name, exact: true })
          expect(
            await link.evaluate((element) => {
              element.scrollIntoView({ block: 'center' })
              const box = element.getBoundingClientRect()
              const middle = document.elementFromPoint(
                box.x + box.width / 2,
                box.y + box.height / 2
              )
              return {
                pressed: element.contains(middle),
                height: box.height >= 44,
                inside: box.top >= 0 && box.bottom <= window.innerHeight,
              }
            }),
            `${name} in ${font}`
          ).toEqual({ pressed: true, height: true, inside: true })
        }
      }
    })

test('the look at whole words finds a broken word and a word past the side', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/qa-missing-route/deep/path')
  const main = page.getByRole('main')
  const heading = main.getByRole('heading', { level: 1 })
  expect(await brokenWords(main)).toEqual([])
  // Too large for its longest word, which then breaks between two letters.
  await heading.evaluate((element) => {
    element.style.fontSize = '96px'
  })
  expect(await brokenWords(main)).toContain('missing.')
  await heading.evaluate((element) => {
    element.style.fontSize = ''
    element.style.whiteSpace = 'nowrap'
  })
  expect(await brokenWords(main)).toEqual(['missing.'])
  await heading.evaluate((element) => {
    element.style.whiteSpace = ''
  })
  expect(await brokenWords(main)).toEqual([])
})

test('without JavaScript, a route word in capitals is no writer: /API answers 404 and /Shelf goes home', async ({
  request,
}) => {
  // A route word in another case reaches the writer page, which never calls
  // it a missing writer: a framework or route-handler word is not found,
  // and a reserved word with no page of its own goes home.
  const api = await request.get('/API', { maxRedirects: 0 })
  expect(api.status(), '/API').toBe(404)
  const shelf = await request.get('/Shelf', { maxRedirects: 0 })
  expect(shelf.status(), '/Shelf').toBe(307)
  expect(shelf.headers()['location'], '/Shelf location').toBe('/')
})

test('a framework word in capitals after an underscore (/_NEXT, /_Vercel) answers 404, as before', async ({
  request,
}) => {
  // A "missing" answer keeps the proxy's 404 (no handle starts with "_");
  // without an answer the writer page finds a framework word in any case.
  for (const path of ['/_NEXT', '/_Vercel']) {
    const response = await request.get(path, { maxRedirects: 0 })
    expect(response.status(), path).toBe(404)
  }
})

test('an address whose first segment no handle can have keeps its 404', async ({
  request,
}) => {
  // Handles start with a letter or digit, so this is never a writer or an
  // article; the proxy keeps its 404 for it, as before. The fixed addresses
  // with a page of their own (/_global-error, /404, /500, /index) are held by
  // the unit cases in scripts/perf/proxy-route-header.test.ts. A row here
  // would not prove the rule: this server answers /_global-error with that
  // page's stored 500 whatever the proxy says.
  const response = await request.get('/_qzz-nothing-0000')
  expect(response.status()).toBe(404)
})

/** Every <title> in the document, in order: the page must have one. */
async function titleElements(page: Page) {
  return page
    .locator('title')
    .evaluateAll((tags) => tags.map((tag) => tag.textContent))
}

test("an unknown writer: the page's own 404 in the shell with its nonces, one title kept after hydration, no refusals, and the next page owns its title", async ({
  page,
}) => {
  // The page's own notFound(): the writer not-found in the shell, with this
  // request's nonce on every script. Hydrated, it keeps its words and its
  // one title. This server runs the page whatever status the proxy sets, so
  // the case proves the page's answer, not the proxy's.
  const refusals = await recordRefusals(page)
  const response = await page.goto('/qzz-not-a-writer-0000')
  expect(response?.status()).toBe(404)
  await expectNoncedScripts(response, 'unknown writer')
  const main = page.getByRole('main')
  await expect(
    main.getByRole('heading', { level: 1, name: 'This page is not here' })
  ).toBeVisible()
  await page.waitForFunction(() =>
    Boolean((window as { next?: { router?: unknown } }).next?.router)
  )
  expect(await refusals(), 'unknown writer policy refusals').toEqual([])
  expect(await titleElements(page)).toEqual(['Writer not found · Quilltip'])
  expect(await headings(page)).toEqual(['This page is not here'])

  // Away from the 404: the destination's title is the only one.
  await main.getByRole('link', { name: 'Go to reading', exact: true }).click()
  await expect(page).toHaveURL((url) => url.pathname === '/')
  await expect(page).not.toHaveTitle(/not found/i)
  const destination = await titleElements(page)
  console.log(`after leaving the writer 404: ${JSON.stringify(destination)}`)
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
  const refusals = await recordRefusals(page)
  await routeAnswer(handle, 'found')
  try {
    const first = await page.goto(`/${handle}`)
    expect(first?.status()).toBe(404)
    await expectNoncedScripts(first, 'writer gone, first load')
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
  expect(await refusals(), 'writer gone policy refusals').toEqual([])
})
