import { expect, test, type Page } from '@playwright/test'

// The write desk's first paint, on a production build
// (scripts/app-checks/write.ts), signed out. A browser that keeps nothing
// gets the invitation and its link with the page itself; one that keeps a
// draft never sees an empty desk before its draft.

const newArticle = (page: Page) =>
  page.locator('.qt-write-desk__empty').getByRole('link', {
    name: 'New article',
  })
const skeleton = (page: Page) => page.getByLabel('Loading your drafts')
const draft = (page: Page, name: string) => page.getByRole('article', { name })

/** The page's code does not come: what is seen is what the server sent and
 * the scripts inside it. */
const holdCode = (page: Page) =>
  page.route(/\/_next\/.*\.js/, () => new Promise(() => {}))
const letCode = (page: Page) => page.unrouteAll({ behavior: 'ignoreErrors' })

/** The page's typefaces are in use. Not \`document.fonts.ready\`: WebKit
 * settles it only once the whole page has loaded, its code too. */
const typeSet = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(() => {
        const faces = [...document.fonts].map((face) => face.status)
        return faces.includes('loaded') && !faces.includes('loading')
      })
    )
    .toBe(true)

/** Notes at each frame, on this page from now on and on each page after it
 * from its start, whether the empty desk is drawn. */
async function watchEmpty(page: Page) {
  const watch = () => {
    const seen = { empty: false }
    Object.assign(window, { deskSeen: seen })
    const look = () => {
      const desk = document.querySelector('.qt-write-desk__empty')
      if (desk?.checkVisibility()) seen.empty = true
      requestAnimationFrame(look)
    }
    look()
  }
  await page.evaluate(watch)
  await page.addInitScript(watch)
}
const emptySeen = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { deskSeen: { empty: boolean } }).deskSeen.empty
  )

/** Writes a draft, signed out, and waits until this device has it. */
async function write(page: Page, name: string) {
  await expect(page).toHaveURL(/\/write\/l-[0-9a-f-]{36}$/)
  const title = page.getByLabel('Title')
  await title.click()
  await title.fill(name)
  await page.getByRole('textbox', { name: 'Article' }).click()
  await page.keyboard.type('The kettle knows before I do.')
  await expect(page.locator('.qt-write__status-text')).toHaveText(
    /Saved|on this device/i
  )
}

test('a first visitor gets the invitation and its link before any of the page’s code', async ({
  page,
}) => {
  await holdCode(page)
  await page.goto('/write', { waitUntil: 'commit' })
  await expect(newArticle(page)).toBeVisible()
  await expect(newArticle(page)).toHaveAttribute('href', '/write/new')
  await expect(page.locator('.qt-write-desk__empty-body')).toContainText(
    'Readers tip the exact line that got them.'
  )
  await expect(skeleton(page)).toBeHidden()
  // One way to a new article, not two.
  await expect(
    page
      .locator('.qt-write-desk')
      .getByRole('link', { name: 'New article' })
      .filter({ visible: true })
  ).toHaveCount(1)
})

test('the invitation stays as it was drawn once the desk has read this browser', async ({
  page,
}) => {
  await holdCode(page)
  await page.goto('/write', { waitUntil: 'commit' })
  await expect(newArticle(page)).toBeVisible()
  await typeSet(page)
  const before = await newArticle(page).boundingBox()
  await letCode(page)
  await page.goto('/write')
  const root = page.locator('html')
  await expect(skeleton(page)).toHaveCount(0)
  await expect(root).not.toHaveAttribute('data-desk-empty')
  await expect(newArticle(page)).toBeVisible()
  await typeSet(page)
  expect(await newArticle(page).boundingBox()).toEqual(before)
})

test('a browser that keeps a draft says it is loading, then shows the draft, and never an empty desk', async ({
  page,
}) => {
  await page.goto('/write')
  await newArticle(page).click()
  await write(page, 'Before the kettle')
  // The first paint after the editor, with a page load: the space for the
  // draft. Only the editor has said yet that a draft is here.
  await holdCode(page)
  await page.goto('/write', { waitUntil: 'commit' })
  await expect(skeleton(page)).toBeVisible()
  await expect(newArticle(page)).toBeHidden()
  await letCode(page)
  // Then the draft, and no empty desk in any frame before it.
  await watchEmpty(page)
  await page.goto('/write')
  await expect(draft(page, 'Before the kettle')).toBeVisible()
  expect(await emptySeen(page)).toBe(false)
  // The same from the editor without a page load.
  await page
    .locator('.qt-write-desk__head')
    .getByRole('link', { name: 'New article' })
    .click()
  await expect(page).toHaveURL(/\/write\/l-[0-9a-f-]{36}$/)
  await page.getByRole('link', { name: 'Close the editor' }).click()
  await expect(page).toHaveURL(/\/write$/)
  await expect(draft(page, 'Before the kettle')).toBeVisible()
  expect(await emptySeen(page)).toBe(false)
})

test('a first visitor who taps before the page’s code, writes, and goes back finds the draft, and no empty desk before it', async ({
  page,
}) => {
  await holdCode(page)
  await page.goto('/write', { waitUntil: 'commit' })
  await expect(newArticle(page)).toBeVisible()
  await letCode(page)
  await newArticle(page).click()
  await write(page, 'Written at once')
  await watchEmpty(page)
  await page.goBack()
  await expect(page).toHaveURL(/\/write$/)
  await expect(draft(page, 'Written at once')).toBeVisible()
  expect(await emptySeen(page)).toBe(false)
})

test('the last draft deleted: the desk is empty from the first paint again', async ({
  page,
}) => {
  await page.goto('/write/new')
  await write(page, 'A small thing')
  await page.goto('/write')
  const card = draft(page, 'A small thing')
  await card.getByRole('button', { name: 'More for A small thing' }).click()
  await page.getByRole('menuitem', { name: 'Delete draft' }).click()
  await expect(newArticle(page)).toBeVisible({ timeout: 10_000 })
  // The desk reads this browser once more, and says so for the next visit.
  await page.goto('/write')
  await expect(skeleton(page)).toHaveCount(0)
  await expect(newArticle(page)).toBeVisible()
  await holdCode(page)
  await page.goto('/write', { waitUntil: 'commit' })
  await expect(newArticle(page)).toBeVisible()
  await expect(skeleton(page)).toBeHidden()
})
