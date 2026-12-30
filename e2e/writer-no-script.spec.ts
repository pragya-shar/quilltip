import { expect, test } from '@playwright/test'
import {
  FIXTURE_ARTICLE_PATH,
  FIXTURE_LINKS,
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

test('the writer’s own links are whole addresses, and the page opens none of them', async ({
  page,
}) => {
  const asked = new Set<string>()
  page.on('request', (request) => asked.add(new URL(request.url()).hostname))
  await page.goto('/fixture-writer-links')
  const list = page.getByRole('list', { name: 'Links Nora added' })
  const links = list.getByRole('link')
  await expect(links).toHaveCount(3)
  for (const [at, shown] of [
    'nora.example',
    'social.example/@noravale',
    'a-long-name-for-a-small-magazine-of-short-stories.example/writers/nora-vale?from=quilltip&page=all#about',
  ].entries()) {
    const link = links.nth(at)
    await expect(link).toHaveText(shown)
    await expect(link).toHaveAttribute('href', FIXTURE_LINKS[at]!)
    await expect(link).toHaveAttribute(
      'rel',
      'noopener noreferrer nofollow ugc'
    )
  }
  await expect(page.locator('a[href^="javascript"]')).toHaveCount(0)
  await expect(page.getByText(/verified/i)).toHaveCount(0)

  // Whole, inside the page and large enough to touch, also in large text.
  for (const [width, text] of [
    [390, 100],
    [320, 100],
    [320, 200],
  ]) {
    await page.setViewportSize({ width: width!, height: 568 })
    await page.evaluate((text) => {
      document.documentElement.style.fontSize = `${text}%`
    }, text)
    const at = `${width} at ${text}%`
    const boxes = await links.evaluateAll((all) =>
      all.map((link) => {
        const { left, right, height } = link.getBoundingClientRect()
        return { left, right, height, cut: link.scrollWidth > link.clientWidth }
      })
    )
    for (const box of boxes) {
      expect(box.left, at).toBeGreaterThanOrEqual(0)
      expect(box.right, at).toBeLessThanOrEqual(width!)
      expect(box.height, at).toBeGreaterThanOrEqual(44)
      expect(box.cut, at).toBe(false)
    }
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth
      ),
      at
    ).toBeLessThanOrEqual(0)
  }
  expect([...asked].filter((host) => host.endsWith('.example'))).toEqual([])

  // A writer without links has no empty list.
  await page.goto(PATH)
  await expect(page.getByRole('list', { name: /^Links / })).toHaveCount(0)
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
