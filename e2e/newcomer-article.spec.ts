import { expect, test, type Page } from '@playwright/test'
import { ARTICLE_PATH, TITLE } from './fixtures/read/article'

// The article's own tip bar, built with the first-tip path on
// (e2e/fixtures/read, READ_FIXTURE_FIRST_TIP=1). A first tip for another
// article ended unsent while no article bar was shown; this bar says it.

const SENTENCE =
  'Your account is ready. Your first tip of $10.25 to Aleksandra Wiśniewska-Kowalczyk for “Notes from the Northwind harbour” was not sent.'

test('the longest end sentence wraps in the bar: every word shown, nothing cut or pushed off screen', async ({
  page,
}, info) => {
  await page.goto(`${ARTICLE_PATH}?run=${info.testId}&firstTipEnd=elsewhere`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const dock = page.locator('.qt-read__dock')
  const note = dock.locator('.qt-read__peek-words')
  await expect(note).toHaveText(SENTENCE)
  // Said here: the next bar does not say it again.
  await expect(page.locator('html')).not.toHaveAttribute(
    'data-first-tip-end',
    /.*/
  )
  const fit = await note.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const lh = parseFloat(getComputedStyle(el).lineHeight)
    return {
      cut: el.scrollWidth > el.clientWidth + 1,
      rows: Math.round(box.height / lh),
      left: box.left,
      right: box.right,
      page: document.documentElement.scrollWidth,
      width: window.innerWidth,
    }
  })
  expect(fit.cut).toBe(false)
  expect(fit.rows).toBeGreaterThan(1)
  expect(fit.left).toBeGreaterThanOrEqual(0)
  expect(fit.right).toBeLessThanOrEqual(fit.width)
  expect(fit.page).toBeLessThanOrEqual(fit.width)
  // The bar's controls stay whole on screen beside it.
  for (const button of await dock.getByRole('button').all())
    await expect(button).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('end-note.png') })
})

// A signed-out reader's first tip from the bar (e2e/fixtures/read/cold.ts):
// a line, a press, the system's own passkey sheet, and the receipt.

type Passkey = {
  asked: number
  inTap: boolean[]
  make: () => void
  stop: (reason: string) => void
}
const passkey = (page: Page) =>
  page.evaluate(() => {
    const { asked, inTap } = (window as unknown as { passkey: Passkey }).passkey
    return { asked, inTap }
  })
const bar = (page: Page) => page.locator('.qt-read__dock')
const tip = (page: Page) =>
  bar(page).locator('[data-when="signed-out"] .qt-read__signin')
const receipt = (page: Page) => bar(page).locator('.qt-receipt')

/** The article signed out, with a line chosen and its press made ready. */
async function cold(page: Page, run: string, query = '') {
  await page.route(/^https:\/\/www\.youtube-nocookie\.com\//, (route) =>
    route.abort()
  )
  await page.goto(
    `${ARTICLE_PATH}?run=${run}&pay=signed-out&offer=high&cold=1${query}`
  )
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.waitForLoadState('networkidle')
  const at = await page.evaluate(() => {
    const text = document.createRange()
    text.selectNodeContents(document.querySelectorAll('#read-body p')[1]!)
    const { top } = text.getClientRects()[0]!
    scrollBy({ top: top - 120, behavior: 'instant' })
    const line = text.getClientRects()[0]!
    return { x: line.left + 60, y: line.top + line.height / 2 }
  })
  await page.touchscreen.tap(at.x, at.y)
  await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { passkey: { prepared: number } }).passkey
            .prepared
      )
    )
    .toBeGreaterThan(0)
  // The challenge is here a moment after it was asked for.
  await page.waitForTimeout(400)
}

test('a signed-out press on a line asks for the passkey inside the tap, and ends in its receipt', async ({
  page,
}, info) => {
  await cold(page, info.testId)
  // What the press agrees to is read before it.
  await expect(tip(page)).toHaveAccessibleDescription(
    /^A passkey makes your account and pays this tip in practice money/
  )
  const height = (await bar(page).boundingBox())!.height
  await tip(page).tap()
  // The system's sheet, with none of ours over the text.
  await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('mark.qt-mark[data-state~="chosen"]')).toHaveCount(
    1
  )
  expect((await bar(page).boundingBox())!.height).toBe(height)

  await page.evaluate(() =>
    (window as unknown as { passkey: Passkey }).passkey.make()
  )
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  await expect(receipt(page)).toContainText('Tomás gets $0.975 (97.5%)')
  await expect(receipt(page)).toContainText('Stellar testnet. No cash value.')
  await expect(
    receipt(page).getByRole('button', { name: 'Share this line' })
  ).toBeVisible()
  expect((await passkey(page)).asked).toBe(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a signed-out reader chooses the amount in the bar, and that amount is sent', async ({
  page,
}, info) => {
  await cold(page, info.testId)
  await bar(page)
    .locator('[data-when="signed-out"] label')
    .filter({ hasText: '$2' })
    .tap()
  await expect(tip(page)).toHaveAccessibleName('Tip this line $2')
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await page.evaluate(() =>
    (window as unknown as { passkey: Passkey }).passkey.make()
  )
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $2 to Tomás Reyes',
    { timeout: 15_000 }
  )
})

test('a passkey the reader closes sends nothing, says so, and offers one way on', async ({
  page,
}, info) => {
  await cold(page, info.testId)
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await page.evaluate(() =>
    (window as unknown as { passkey: Passkey }).passkey.stop('cancelled')
  )
  const sheet = page.getByRole('dialog')
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText(
    /nothing was (sent|charged)|not (sent|charged)/i
  )
  await expect(receipt(page)).toHaveCount(0)
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
})

/** An amount of the bar, tapped. */
const choose = (page: Page, amount: string) =>
  bar(page)
    .locator('[data-when="signed-out"] label')
    .filter({ hasText: amount })
    .tap()
const tapTwice = async (page: Page) => {
  const box = (await tip(page).boundingBox())!
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const
  await page.touchscreen.tap(...at)
  await page.touchscreen.tap(...at)
}

test('a double tap is one press: no sheet comes over the passkey', async ({
  page,
}, info) => {
  await cold(page, info.testId)
  await tapTwice(page)
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  // Long enough for a sheet to open, if the second tap had asked for one.
  await page.waitForTimeout(800)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  expect((await passkey(page)).asked).toBe(1)
})

test('a passkey nobody answers: the sheet comes with where to look and a way out', async ({
  page,
}, info) => {
  await cold(page, info.testId)
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  const sheet = page.getByRole('dialog')
  await expect(sheet).toContainText('Look for a passkey prompt', {
    timeout: 10_000,
  })
  await sheet.getByRole('button', { name: 'Cancel' }).tap()
  await expect(
    sheet.getByRole('button', { name: 'Create a passkey and tip $1' })
  ).toBeVisible()
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
})

test('after a double tap and a closed passkey, the next tip is the one its button names', async ({
  page,
}, info) => {
  await cold(page, info.testId)
  await choose(page, '$5')
  await expect(tip(page)).toHaveAccessibleName('Tip this line $5')
  await tapTwice(page)
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  // The reader looks at the passkey sheet: whatever the second tap asked for
  // has come by the time it is closed.
  await page.waitForTimeout(1_000)
  await page.evaluate(() =>
    (window as unknown as { passkey: Passkey }).passkey.stop('cancelled')
  )
  const sheet = page.getByRole('dialog')
  await expect(sheet).toContainText('Create a passkey and tip $5')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)

  // Another amount, then the line let go: the article's own tip. A moment
  // later: a tap at once after a sheet goes is kept from what was under it.
  await page.waitForTimeout(600)
  await choose(page, '$1')
  await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
  await page.keyboard.press('Escape')
  await expect(tip(page)).toHaveAccessibleName('Tip Tomás $1')
  await tip(page).tap()
  const create = sheet.getByRole('button', {
    name: 'Create a passkey and tip $1',
  })
  await create.tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(2)
  await page.evaluate(() =>
    (window as unknown as { passkey: Passkey }).passkey.make()
  )
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  // For the article, not the line of the press before.
  await expect(receipt(page).locator('blockquote')).toHaveText(TITLE)
})

test('many lines chosen, one challenge asked for', async ({ page }, info) => {
  await cold(page, info.testId)
  const lines = page.locator('#read-body p')
  for (let n = 0; n < 4; n++) {
    await page.keyboard.press('Escape')
    await expect(tip(page)).toHaveAccessibleName('Tip Tomás $1')
    const at = await lines.nth(1).evaluate((p) => {
      const text = document.createRange()
      text.selectNodeContents(p)
      const line = text.getClientRects()[0]!
      return { x: line.left + 60, y: line.top + line.height / 2 }
    })
    await page.touchscreen.tap(at.x, at.y)
    await expect(tip(page)).toHaveAccessibleName('Tip this line $1')
    await page.waitForTimeout(600)
  }
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { passkey: { prepared: number } }).passkey
          .prepared
    )
  ).toBe(1)
  // And that one is good for the press.
  await tip(page).tap()
  await expect.poll(() => passkey(page)).toEqual({ asked: 1, inTap: [true] })
})

for (const [name, query] of [
  ['its challenge is not here yet', '&prepareMs=60000'],
  ['there is no practice money now', '&gift=none'],
] as const)
  test(`a signed-out press when ${name}: the sheet answers it, and no passkey is asked for`, async ({
    page,
  }, info) => {
    await cold(page, info.testId, query)
    await tip(page).tap()
    await expect(page.getByRole('dialog')).toBeVisible()
    expect((await passkey(page)).asked).toBe(0)
  })
