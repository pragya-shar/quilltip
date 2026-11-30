import { expect, test, type Page } from '@playwright/test'

// On a production build with the real route tree and router
// (scripts/app-checks/run.ts), signed out: moving between pages of the new
// app never loads a new document. A marker set on `window` on the first
// page must still be there on each page after it, and the browser asks for
// no document after the first. An article reached this way is the same
// page a full load gives: its tip bar, the header's room, its place on the
// line its address names, its title, and focus on its content. The
// writer's page is in the new app too: its link keeps the marker.

test.skip(
  !process.env.NO_SCRIPT_CHECK,
  'Needs a production build (bun scripts/app-checks/run.ts)'
)

const MARK = '__journeyMark'

async function start(page: Page, path: string) {
  const documents: string[] = []
  const dialogs: string[] = []
  page.on('request', (request) => {
    if (request.resourceType() === 'document') documents.push(request.url())
  })
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type())
    void dialog.dismiss()
  })
  await page.goto(path, { waitUntil: 'load' })
  await page.evaluate((mark) => {
    ;(window as unknown as Record<string, string>)[mark] = 'kept'
  }, MARK)
  documents.length = 0
  return { documents, dialogs }
}

const marked = (page: Page) =>
  page.evaluate(
    (mark) => (window as unknown as Record<string, string>)[mark] ?? null,
    MARK
  )

async function sameDocument(page: Page, where: string) {
  expect(await marked(page), `the page reloaded on the way to ${where}`).toBe(
    'kept'
  )
}

const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done))
      )
  )

/** What a reader gets from an article page, read once it has settled. */
async function articleFacts(page: Page) {
  const title = page.getByRole('heading', { level: 1 })
  await expect(title).toBeVisible()
  await page.waitForLoadState('networkidle')
  await frames(page)
  return page.evaluate(() => ({
    heading: document.querySelector('h1')?.textContent?.trim() ?? null,
    title: document.title,
    tipBar: Boolean(
      document.querySelector('.qt-read__dock')?.getClientRects().length
    ),
    headerRoom:
      parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(
          '--qt-pushed-header-h'
        )
      ) > 0,
  }))
}

/**
 * An article reached in the app is the page a full load of its address
 * gives (its title, the tip bar or its absence, the header's room), with
 * focus on its content, and it stays where it landed.
 */
async function arrivedWhole(page: Page, href: string) {
  const hash = href.split('#')[1] ?? ''
  const inApp = await articleFacts(page)
  const fresh = await page.context().newPage()
  await fresh.goto(href, { waitUntil: 'load' })
  const fullLoad = await articleFacts(fresh)
  await fresh.close()
  expect(inApp, 'an in-app arrival differs from a full load').toEqual(fullLoad)
  expect(inApp.title).toContain(inApp.heading!)
  // Focus on the page content, not left on the link of the page before.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const at = document.activeElement
        return Boolean(
          at && at !== document.body && at.closest('main, #content')
        )
      })
    )
    .toBe(true)
  if (hash) {
    // On the line the address names, below the header, and still there
    // after the first frames (nothing re-aims it).
    const place = () =>
      page.evaluate((id) => {
        const target = document.getElementById(id)
        return target ? Math.round(target.getBoundingClientRect().top) : null
      }, hash)
    await frames(page)
    const first = await place()
    expect(first).not.toBeNull()
    const padding = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)
    )
    expect(first!).toBeGreaterThanOrEqual(Math.floor(padding) - 2)
    expect(first!).toBeLessThan(page.viewportSize()!.height / 2)
    await page.waitForTimeout(500)
    expect(await place(), 'the landing moved after the first frames').toBe(
      first
    )
  }
}

test('Today, an article, back to Today, the Shelf and Today: one document all the way', async ({
  page,
}) => {
  const { documents, dialogs } = await start(page, '/')
  const article = page.getByRole('link', { name: /^Read more/ }).first()
  await expect(article).toBeVisible()
  const href = (await article.getAttribute('href'))!
  expect(href).toMatch(/^\/[^/]+\/[^/#?]+/)
  const [path] = href.split('#')
  await article.click()
  await expect(page).toHaveURL(new RegExp(`${path}(#|$)`))
  await sameDocument(page, 'the article')
  await arrivedWhole(page, href)

  await page.getByRole('link', { name: 'Back to Today' }).click()
  await expect(page).toHaveURL(/\/$/)
  await sameDocument(page, 'Today, by the header')

  await page.getByRole('link', { name: 'Shelf', exact: true }).first().click()
  await expect(page).toHaveURL(/\/shelf$/)
  await sameDocument(page, 'the Shelf')

  await page.goBack()
  await expect(page).toHaveURL(/\/$/)
  await sameDocument(page, 'Today, by Back')

  // More to read: another article, from the list.
  const more = page.locator('.qt-today__item-link').first()
  if ((await more.count()) > 0) {
    const next = (await more.getAttribute('href'))!
    await more.click()
    await expect(page).toHaveURL(new RegExp(next.split('#')[0]!))
    await sameDocument(page, 'an article from More to read')
    await arrivedWhole(page, next)
  }

  expect(documents, 'documents loaded after the first').toEqual([])
  expect(dialogs, 'a "Leave page?" or other dialog').toEqual([])
})

test("the writer's page is in the new app: reached from Today in the same document", async ({
  page,
}) => {
  const { documents } = await start(page, '/')
  const writer = page.locator('a.qt-today__writer').first()
  await expect(writer).toBeVisible()
  const href = (await writer.getAttribute('href'))!
  expect(href).toMatch(/^\/[^/]+$/)
  await writer.click()
  await expect(page).toHaveURL(new RegExp(`${href}$`))
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await sameDocument(page, "the writer's page")
  expect(documents, 'documents loaded after the first').toEqual([])
})
