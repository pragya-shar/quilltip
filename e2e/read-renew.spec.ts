import { expect, test, type Locator, type Page } from '@playwright/test'
import { ARTICLE_PATH, TITLE } from './fixtures/read/article'

// The article's own tip bar, built with the first-tip path on
// (e2e/fixtures/read, READ_FIXTURE_FIRST_TIP=1), for a signed-in passkey
// reader whose phone holds no live key for their practice money. A press
// the practice money covers asks for this phone's key with no sheet, then
// sends that one tip (e2e/fixtures/read/practiceKey.ts answers the key
// request; the fixture server accepts the tip). Every other account keeps
// its own press. Real taps only, on what is visible.

let run = ''
test.beforeEach(({}, info) => {
  run = `${info.project.name}-${info.testId}-${Date.now()}`
})

/** A passkey reader with $5 of practice money; this phone's key ended. */
const RENEWING =
  '&pay=device&key=expired&holds=practice&practiceKey=none&acct=passkey'

async function open(page: Page, query: string) {
  await page.goto(`${ARTICLE_PATH}?run=${run}${query}`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

/** The middle of `target`, once it is visible and laid out (the dock may
 * draw its button again as the money layer answers). */
async function middle(target: Locator) {
  let box: Awaited<ReturnType<Locator['boundingBox']>> = null
  await expect
    .poll(async () => {
      box = (await target.isVisible()) ? await target.boundingBox() : null
      return box !== null
    })
    .toBe(true)
  const { x, y, width, height } = box!
  return { x: x + width / 2, y: y + height / 2 }
}

async function tap(page: Page, target: Locator) {
  const { x, y } = await middle(target)
  await page.touchscreen.tap(x, y)
}

const dock = (page: Page) => page.locator('.qt-read__dock')
/** The dock's visible button with exactly these words. */
const dockButton = (page: Page, name: string) =>
  dock(page).getByRole('button', { name, exact: true }).filter({
    visible: true,
  })
const keyAsks = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __keyAsks?: number }).__keyAsks ?? 0
  )
async function accepted(page: Page) {
  const response = await page.request.get(`/api/tips?run=${run}`)
  return ((await response.json()) as { accepted: unknown[] }).accepted.length
}

test('an ended key: the tip words, no sheet, one key request, then that one tip', async ({
  page,
}) => {
  await open(page, `${RENEWING}&renew=ok`)
  await tap(page, dockButton(page, 'Tip Tomás $1'))
  await expect(dock(page)).toContainText('Sending')
  await expect(dock(page)).toContainText('Sent', { timeout: 10_000 })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect({ asks: await keyAsks(page), tips: await accepted(page) }).toEqual({
    asks: 1,
    tips: 1,
  })
})

test('a new phone (no key here at all): the same one press and one tip', async ({
  page,
}) => {
  await open(page, `${RENEWING.replace('key=expired', 'key=none')}&renew=ok`)
  await tap(page, dockButton(page, 'Tip Tomás $1'))
  await expect(dock(page)).toContainText('Sent', { timeout: 10_000 })
  expect({ asks: await keyAsks(page), tips: await accepted(page) }).toEqual({
    asks: 1,
    tips: 1,
  })
})

test('a double tap: one key request and one tip, and no word that it was not sent', async ({
  page,
}) => {
  await open(page, `${RENEWING}&renew=ok&keyMs=1500`)
  const { x, y } = await middle(dockButton(page, 'Tip Tomás $1'))
  await page.touchscreen.tap(x, y)
  await page.touchscreen.tap(x, y)
  await expect(dock(page)).toContainText('Sent', { timeout: 10_000 })
  await expect(page.getByText('Your tip was not sent.')).toHaveCount(0)
  expect({ asks: await keyAsks(page), tips: await accepted(page) }).toEqual({
    asks: 1,
    tips: 1,
  })
})

test('two tabs press at once: one asks for the key; the other asks nothing, sends nothing, and says so', async ({
  context,
  page,
}) => {
  const other = await context.newPage()
  await open(page, `${RENEWING}&renew=ok&keyMs=4000`)
  await open(other, `${RENEWING}&renew=ok&keyMs=4000`)
  await tap(page, dockButton(page, 'Tip Tomás $1'))
  await expect(dock(page)).toContainText('Sending')
  await tap(other, dockButton(other, 'Tip Tomás $1'))
  await expect(
    other.getByText('Your tip was not sent.').filter({ visible: true })
  ).toBeVisible()
  await expect(other.getByRole('dialog')).toHaveCount(0)
  await expect(dockButton(other, 'Tip Tomás $1')).toBeVisible()
  await expect(dock(page)).toContainText('Sent', { timeout: 10_000 })
  expect({
    asks: await keyAsks(page),
    otherAsks: await keyAsks(other),
    tips: await accepted(page),
  }).toEqual({ asks: 1, otherAsks: 0, tips: 1 })
})

test('no answer for the key: no tip, no sheet, the bar says nothing was sent, and the button back for the next press', async ({
  page,
}) => {
  await open(page, `${RENEWING}&renew=network`)
  await tap(page, dockButton(page, 'Tip Tomás $1'))
  await expect(dock(page)).toContainText('Sending')
  await expect(dockButton(page, 'Tip Tomás $1')).toBeVisible({
    timeout: 10_000,
  })
  // Shown above the button, and said once.
  await expect(
    page
      .locator('.qt-read__peek-words')
      .filter({ hasText: 'Nothing was sent. Tap to tip again.' })
  ).toBeVisible()
  await expect(page.locator('.qt-read__said')).toHaveText(
    'Nothing was sent. Tap to tip again.'
  )
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect({ asks: await keyAsks(page), tips: await accepted(page) }).toEqual({
    asks: 1,
    tips: 0,
  })
})

test('past the renewal window: the sheet asks the reader to confirm it is them, and no tip is sent', async ({
  page,
}) => {
  await open(page, `${RENEWING}&renew=sign-in-again`)
  await tap(page, dockButton(page, 'Tip Tomás $1'))
  const sheet = page.getByRole('dialog').filter({ visible: true })
  await expect(sheet).toContainText('Confirm it’s you', { timeout: 10_000 })
  await expect(sheet).not.toContainText('wallet')
  expect(await accepted(page)).toBe(0)
})

test('practice money paused: the sheet says so, and no tip is sent', async ({
  page,
}) => {
  await open(page, `${RENEWING}&renew=paused`)
  await tap(page, dockButton(page, 'Tip Tomás $1'))
  const sheet = page.getByRole('dialog').filter({ visible: true })
  await expect(sheet).toContainText(
    'Practice money is paused right now, so the tip was not sent.',
    { timeout: 10_000 }
  )
  await expect(sheet).not.toContainText('wallet')
  expect({ asks: await keyAsks(page), tips: await accepted(page) }).toEqual({
    asks: 1,
    tips: 0,
  })
})

test('a tab closed while its key step runs leaves no lock: the next tab asks for the key and tips', async ({
  context,
  page,
}) => {
  await open(page, `${RENEWING}&renew=ok&keyMs=60000`)
  await tap(page, dockButton(page, 'Tip Tomás $1'))
  await expect(dock(page)).toContainText('Sending')
  await page.close()
  const other = await context.newPage()
  await open(other, `${RENEWING}&renew=ok`)
  await tap(other, dockButton(other, 'Tip Tomás $1'))
  await expect(dock(other)).toContainText('Sent', { timeout: 10_000 })
  await expect(other.getByText('Your tip was not sent.')).toHaveCount(0)
  expect({ asks: await keyAsks(other), tips: await accepted(other) }).toEqual({
    asks: 1,
    tips: 1,
  })
})

test('a browser without Web Locks: the choices, as before, and no key request', async ({
  page,
}) => {
  await open(
    page,
    `${RENEWING.replace('pay=device', 'pay=no-key')}&cause=no-lock&renew=ok`
  )
  await tap(page, dockButton(page, 'Tip Tomás $1'))
  await expect(
    page.getByRole('dialog', { name: 'Tip Tomás $1' }).filter({ visible: true })
  ).toContainText('This browser cannot tip from your balance.')
  expect({ asks: await keyAsks(page), tips: await accepted(page) }).toEqual({
    asks: 0,
    tips: 0,
  })
})

test('practice money that does not cover the press: its line in the button’s place, no key request, no wallet sheet', async ({
  page,
}) => {
  await open(page, `${RENEWING}&practiceLeft=50&renew=ok`)
  await expect(
    dock(page)
      .getByText('Adding your own money comes later.')
      .filter({ visible: true })
  ).toBeVisible()
  await expect(
    dock(page)
      .getByRole('button', { name: /^(Tip|Renew|Set up)/ })
      .filter({
        visible: true,
      })
  ).toHaveCount(0)
  expect(await keyAsks(page)).toBe(0)
})

test('a wallet account whose approval ended: "Renew to tip", and the quick-tips sheet, as before', async ({
  page,
}) => {
  await open(page, '&pay=device&key=expired&renew=ok')
  await tap(page, dockButton(page, 'Renew to tip $1'))
  await expect(
    page.locator('[data-fixture="quick-tips"]').filter({ visible: true })
  ).toBeVisible()
  expect(await keyAsks(page)).toBe(0)
})

test('signed out: the sign-in link, as before, and no key request', async ({
  page,
}) => {
  await open(page, '&pay=signed-out&renew=ok')
  // A newcomer's bar rests as one row: its own link opens it.
  await tap(page, dock(page).getByRole('link', { name: 'Tip the article' }))
  await expect(
    dock(page).locator('.qt-read__signin').filter({ visible: true })
  ).toBeVisible()
  expect(await keyAsks(page)).toBe(0)
})

test('tipping paused: the pause in the dock, and no key request', async ({
  page,
}) => {
  await open(page, `${RENEWING.replace('pay=device', 'pay=paused')}&renew=ok`)
  await expect(
    dock(page).getByText('Tipping is paused').filter({ visible: true })
  ).toBeVisible()
  await expect(dockButton(page, 'Tip Tomás $1')).toHaveCount(0)
  expect(await keyAsks(page)).toBe(0)
})
