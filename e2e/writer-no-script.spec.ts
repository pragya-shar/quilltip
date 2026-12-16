import { expect, test } from '@playwright/test'
import {
  FIXTURE_ARTICLE_PATH,
  FIXTURE_WRITER,
} from '../scripts/perf/convex-fixture'
import { reservedWordsWithoutPage } from '../scripts/writer/reservedWords'

// The writer page on a production build with JavaScript off (public pages
// must read without scripts), in Chromium and WebKit: the writer and their
// articles are in the first response with plain links; an unknown handle
// is a real 404; none of the legacy page's words or blocks remain. Run by
// scripts/app-checks/run.ts against the fixture backend.

test.skip(
  !process.env.NO_SCRIPT_CHECK,
  'Needs a production build (bun scripts/system/no-script-check.ts)'
)

const PATH = `/${FIXTURE_WRITER}`
const BIO = 'Writes short stories about streets and the people on them.'

test('the first response holds the writer and their articles', async ({
  request,
}) => {
  const response = await request.get(PATH)
  expect(response.status()).toBe(200)
  const html = await response.text()
  const body = html.slice(html.indexOf('<body'))
  for (const text of ['Fixture Writer', BIO, 'Articles', 'Read more'])
    expect(body, text).toContain(text)
  expect(body).toContain(`href="${FIXTURE_ARTICLE_PATH}"`)
  // No streamed boundary that only a script reveals.
  expect(body).not.toContain('<template id="B:')
  expect(body).not.toContain('<div hidden id="S:')
  expect(html).toContain(`<link rel="canonical" href="https://`)
  // The legacy page's words and blocks are gone, and nothing public shows
  // a count, a total, an address or an NFT.
  // Follow comes with script alone, so it is in no markup (the scripts name
  // its component).
  const markup = body.replace(/<script\b[\s\S]*?<\/script>/g, '')
  expect(markup).toContain(BIO)
  expect(markup).not.toContain('Follow')
  for (const gone of [
    'WRITER',
    'NFT',
    'followers',
    'Tip link',
    'Stellar address',
    'No one has tipped',
  ])
    expect(body, gone).not.toContain(gone)
})

test('the page reads with no script, with plain links', async ({ page }) => {
  await page.goto(PATH)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Fixture Writer' })
  ).toBeVisible()
  await expect(page.getByText(BIO)).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Back to Today' })
  ).toHaveAttribute('href', '/')
  const readMore = page.getByRole('link', { name: /^Read more: / }).first()
  await expect(readMore).toHaveAttribute('href', /^\/fixture-writer\//)
  // With no public lines, the section is absent: no heading, no sentence.
  await expect(
    page.getByRole('heading', { name: 'Lines readers tipped' })
  ).toHaveCount(0)
  // No horizontal page scroll on a phone.
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(0)
})

test('an unknown handle is a real 404, titled for a writer, never indexed', async ({
  request,
}) => {
  const response = await request.get('/nobody-writes-here')
  expect(response.status()).toBe(404)
  const html = await response.text()
  expect(html).not.toContain(BIO)
  expect(html).toContain('<title>Writer not found · Quilltip</title>')
  expect(html).toMatch(/<meta name="robots" content="noindex/)
})

// A reserved word with no page of its own is never a writer: it goes home,
// temporarily (some get a page later). The words come from the reserved
// list and the route tree, so one reserved later is checked too.
for (const word of reservedWordsWithoutPage()) {
  test(`/${word}, reserved with no page, goes home for now`, async ({
    request,
  }) => {
    const response = await request.get(`/${word}`, { maxRedirects: 0 })
    expect(response.status()).toBe(307)
    expect(new URL(response.headers().location!, 'http://x').pathname).toBe('/')
    expect(await response.text()).not.toContain('Writer not found')
  })
}

test('an unknown article under a known writer is a 404, never indexed', async ({
  request,
}) => {
  const response = await request.get('/fixture-writer/no-such-article')
  expect(response.status()).toBe(404)
  const html = await response.text()
  const head = html.slice(0, html.indexOf('</head>'))
  expect(head).toMatch(/<meta name="robots" content="noindex/)
  // The writer route's not-found never wraps an article: no writer title.
  expect(html).not.toContain('Writer not found')
})
