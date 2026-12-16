import { expect, test } from '@playwright/test'
import {
  FIXTURE_ARTICLE_PATH,
  FIXTURE_WRITER,
} from '../scripts/perf/convex-fixture'

// The article view on a production build with JavaScript off (public pages must read without scripts), in
// Chromium and WebKit: the title, the byline and the full text are in the
// first response and readable; an unknown article is a real 404; the
// route's content security policy holds. Run by
// scripts/system/no-script-check.ts against the fixture backend.

test.skip(
  !process.env.NO_SCRIPT_CHECK,
  'Needs a production build (bun scripts/system/no-script-check.ts)'
)

const TITLE = 'The Lamp on Orchard Street'
const OPENING =
  'The lamp on Orchard Street came on every evening at a quarter past six'
const LAST =
  'Sometimes she thinks about writing to Ade again, just to say thank you properly'

test('the first response holds the title, the byline and the full text', async ({
  request,
}) => {
  const response = await request.get(FIXTURE_ARTICLE_PATH)
  expect(response.status()).toBe(200)
  const html = await response.text()
  const body = html.slice(html.indexOf('<body'))
  for (const text of [TITLE, 'Fixture Writer', OPENING, LAST])
    expect(body, text).toContain(text)
  // No streamed boundary that only a script reveals.
  expect(body).not.toContain('<template id="B:')
  expect(body).not.toContain('<div hidden id="S:')
  expect(html).toContain(`<link rel="canonical" href="https://`)
})

test('the article reads with no script, with plain links', async ({ page }) => {
  await page.goto(FIXTURE_ARTICLE_PATH)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Fixture Writer' })
  ).toHaveAttribute('href', `/${FIXTURE_WRITER}`)
  // The article's first paragraph, by its anchor: Read next quotes the
  // other fixture articles' openings, which share this sentence.
  await expect(page.locator('#read-body #s-0-0')).toContainText(OPENING)
  await page.getByText(LAST).scrollIntoViewIfNeeded()
  await expect(page.getByText(LAST)).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Back to Today' })
  ).toHaveAttribute('href', '/')
  // No horizontal page scroll on a phone.
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(0)
})

// The fixture article's id is not a document id, so the page has no tip
// control and no amount: then no testnet line either. The line for an
// article that takes tips is in the bar's server HTML for every reader
// (scripts/read/dock-testnet-line.test.ts).
test('with no tip control there is no testnet line', async ({ page }) => {
  await page.goto(FIXTURE_ARTICLE_PATH)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await expect(page.locator('.qt-read__dock')).toHaveCount(0)
  await expect(
    page.getByText(/Stellar testnet/).filter({ visible: true })
  ).toHaveCount(0)
})

for (const path of [
  `/${FIXTURE_WRITER}/no-such-article`,
  '/nobody-writes-here/an-article',
]) {
  test(`${path} is a real 404`, async ({ request }) => {
    const response = await request.get(path)
    expect(response.status()).toBe(404)
    expect(await response.text()).not.toContain(OPENING)
  })
}

test('the route sends a nonce policy and every script carries the nonce', async ({
  request,
}) => {
  const response = await request.get(FIXTURE_ARTICLE_PATH)
  const policy = response.headers()['content-security-policy'] ?? ''
  const scriptSrc = /script-src ([^;]+)/.exec(policy)?.[1] ?? ''
  const nonce = /'nonce-([^']+)'/.exec(scriptSrc)?.[1]
  expect(nonce, policy).toBeTruthy()
  expect(scriptSrc).not.toContain("'unsafe-inline'")
  const html = await response.text()
  const scripts = html.match(/<script\b[^>]*>/g) ?? []
  expect(scripts.length).toBeGreaterThan(0)
  for (const tag of scripts) expect(tag, tag).toContain(`nonce="${nonce}"`)
  // A second response gets a fresh nonce.
  const again = (await request.get(FIXTURE_ARTICLE_PATH)).headers()[
    'content-security-policy'
  ]
  expect(again).not.toContain(nonce!)
})

test('a paragraph anchor is in the HTML and lands with no script', async ({
  page,
  request,
}) => {
  const html = await (await request.get(FIXTURE_ARTICLE_PATH)).text()
  // The lead-in paragraph takes its direction from its own text.
  expect(html).toContain('<p id="s-0-0" dir="auto">')
  // With no script the keys do nothing: their words are hidden and the
  // body does not name them.
  expect(html).toMatch(/<p id="read-keys"[^>]*hidden/)
  expect(html).not.toContain('aria-describedby="read-keys"')
  expect(html).toContain('<p id="s-12-0">')
  await page.goto(`${FIXTURE_ARTICLE_PATH}#s-12-0`)
  const top = await page.evaluate(
    () => document.getElementById('s-12-0')!.getBoundingClientRect().top
  )
  expect(top).toBeGreaterThanOrEqual(0)
  expect(top).toBeLessThan(120)
})

// Read next comes from `articles.getReadNextArticles` on the server.
test('Read next is in the first response, with plain links', async ({
  request,
}) => {
  const html = await (await request.get(FIXTURE_ARTICLE_PATH)).text()
  const body = html.slice(html.indexOf('<body'))
  expect(body).toContain('Read next')
  expect(body).toMatch(/<a[^>]+href="\/fixture-writer\/[^"]+"[^>]*>Read more</)
})
