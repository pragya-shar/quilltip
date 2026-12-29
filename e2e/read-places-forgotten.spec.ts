import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import {
  LEGACY_PROGRESS_KEY,
  READING_PLACE_KEY,
} from '../hooks/read/readingPlace'
import { VISITS_KEY } from '../hooks/read/visit'
import { ARTICLE_PATH, TITLE } from './fixtures/read/article'

// A place that was removed, cleared or signed out does not come back by the
// scroll the browser restores. It does that at the page's `load`, so the
// load comes late here, as on a slow phone.
const KEYS = [
  READING_PLACE_KEY,
  LEGACY_PROGRESS_KEY,
  'quilltip:reading-reset:v1',
  VISITS_KEY,
]

let run = ''
test.beforeEach(({}, info) => {
  run = `${info.project.name}-${info.testId}-${Date.now()}`
})

async function open(page: Page, query = '') {
  await page.route(/^https:\/\/www\.youtube-nocookie\.com\//, (route) =>
    route.abort()
  )
  await page.goto(`${ARTICLE_PATH}?run=${run}${query}`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.waitForTimeout(700)
}

/** A scroll key is a reader's move in every project. */
async function readOn(page: Page) {
  await page.keyboard.press('PageDown', { delay: 100 })
  await page.waitForTimeout(500)
}

/** How many articles have a place here, in either store. */
const remembered = (page: Page) =>
  page.evaluate(([newer, older]) => {
    const rows = (key: string) => JSON.parse(localStorage.getItem(key) ?? '[]')
    return new Set([
      ...rows(newer!).map((row: { articleId: string }) => row.articleId),
      ...rows(older!).map((row: { id: string }) => row.id),
    ]).size
  }, KEYS)

const opened = async (page: Page) =>
  (await page.context().cookies()).some((cookie) => cookie.name === 'qt_opened')
const forget = (page: Page, how: string) =>
  page.evaluate(
    ([how, newer, older, reset, visits]) => {
      if (how === 'removed') {
        localStorage.setItem(newer!, '[]')
        localStorage.setItem(older!, '[]')
        return
      }
      document.cookie = 'qt_opened=; Path=/; Max-Age=0'
      document.cookie = 'qt_finished=; Path=/; Max-Age=0'
      const count = Number(localStorage.getItem(reset!) ?? 0)
      localStorage.setItem(reset!, String(count + 1))
      localStorage.removeItem(newer!)
      localStorage.removeItem(older!)
      sessionStorage.removeItem(visits!)
    },
    [how, ...KEYS]
  )

/** Does it from another tab of this browser. */
async function elsewhere(
  context: BrowserContext,
  act: (other: Page) => Promise<void>
) {
  const other = await context.newPage()
  await other.route('**/other', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<p>Other</p>' })
  )
  await other.goto('/other')
  await act(other)
  await other.close()
}

for (const [how, where, query = ''] of [
  ['removed', 'another tab'],
  ['cleared', 'another tab'],
  ['cleared', 'this tab'],
  ['cleared', 'another tab', '&shared=line'],
])
  test(`a place ${how} in ${where}${query && ", on a shared line's page,"} stays gone after two reloads, until the reader reads on`, async ({
    page,
    context,
  }) => {
    await open(page, query)
    await readOn(page)
    await readOn(page)
    expect(await remembered(page)).toBe(1)
    expect(await opened(page)).toBe(true)
    if (where === 'this tab') await forget(page, how!)
    else {
      await elsewhere(context, (other) => forget(other, how!))
      await page.bringToFront()
    }

    let held = 0
    await page.route(/late-picture/, async (route) => {
      held++
      await new Promise((resolve) => setTimeout(resolve, 1200))
      await route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      })
    })
    await page.addInitScript(() =>
      document.addEventListener('DOMContentLoaded', () => {
        const picture = new Image()
        picture.src = '/late-picture.svg'
        picture.style.display = 'none'
        document.body.append(picture)
      })
    )
    for (const times of [1, 2]) {
      await page.reload()
      await page.waitForTimeout(900)
      expect(held).toBe(times)
      expect(await remembered(page)).toBe(0)
      // An automatic reload after a sign-out in another tab must not
      // recreate a cleared cookie. A removal alone leaves it intact.
      expect(await opened(page)).toBe(how === 'removed')
      expect(
        (await context.cookies()).some(
          (cookie) => cookie.name === 'qt_finished'
        )
      ).toBe(false)
    }
    await readOn(page)
    expect(await remembered(page)).toBe(1)
    expect(await opened(page)).toBe(true)
  })

test('a place removed in another tab moves the page no more, with no scroll of the browser either', async ({
  page,
  context,
}) => {
  // The browser's own memory of the tab is off, so any scroll is the page's.
  await page.addInitScript(() => {
    history.scrollRestoration = 'manual'
  })
  await open(page)
  await readOn(page)
  await readOn(page)
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(400)
  await elsewhere(context, (other) => forget(other, 'removed'))
  await page.reload()
  await page.waitForTimeout(1200)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  expect(await remembered(page)).toBe(0)
})

for (const [on, query] of [
  ['an article', ''],
  ["a shared line's page", '&shared=line'],
])
  test(`a new visit to ${on}, moved with no wheel, touch or key, is saved`, async ({
    page,
  }) => {
    await open(page, query)
    await page.evaluate(() =>
      window.scrollTo({ top: 1500, behavior: 'instant' })
    )
    await expect.poll(() => remembered(page)).toBe(1)
  })
