import { expect, test, type Page } from '@playwright/test'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
import { ARTICLE_PATH, LINES, TITLE } from './fixtures/read/article'
import { stillBox, tap, tapLine } from './helpers/articleBar'
import { unreadableWords } from './helpers/wideFont'

// The article's bar while the account's tips are stopped (a passkey of it is
// being removed, or one changed outside Quilltip): a line in the tip button's
// place, the balance as money that is there, and a way to it on every phone,
// where the reason is. "Tip from wallet" stands under it and still works, so
// the sentence is about the balance alone. Each case sets its own screen. The sentences at large
// text, in both fonts, are with the bar's others (read-bar-notes.spec.ts).

const VIDEO_HOST = /^https:\/\/www\.youtube-nocookie\.com\//
const STOPPED = 'Tips from your balance are on hold. See your balance.'
const UNSENT = `Nothing was sent. ${STOPPED}`

let runs = 0
async function open(page: Page, query: string) {
  await page.route(VIDEO_HOST, (route) => route.abort())
  const { project, testId } = test.info()
  const run = `${project.name}-${testId}-${Date.now()}-${runs++}`
  await page.goto(`${ARTICLE_PATH}?run=${run}&wallet=connected${query}`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await expect(page.locator('html[data-docked]')).toBeAttached()
  await expect(dock(page).locator('[data-live]')).toBeAttached()
  await stillBox(page, dock(page))
  return run
}
const dock = (page: Page) => page.locator('.qt-read__dock')
const slot = (page: Page) => dock(page).locator('.qt-read__control')
const line = (page: Page) =>
  slot(page).locator('.qt-read__dock-line').filter({ visible: true })
const tipButton = (page: Page) =>
  slot(page).locator('.qt-tip__button').filter({ visible: true })
const caption = (page: Page) => dock(page).locator('.qt-balance-caption__open')
/** What the fixture page offers a case (e2e/fixtures/read/payments.ts). */
type FixturePage = { __tipsStop(on: boolean): void }
const stop = (page: Page) =>
  page.evaluate(() => (window as unknown as FixturePage).__tipsStop(true))
/** The tips the fixture's server took. */
const sent = async (page: Page, run: string) =>
  (
    (await (await page.request.get(`/api/tips?run=${run}`)).json()) as {
      accepted: unknown[]
    }
  ).accepted

const SCREENS = [
  { width: 390, height: 844, text: 100 },
  { width: 320, height: 568, text: 100 },
  { width: 320, height: 568, text: 200 },
  { width: 844, height: 390, text: 100 },
]
async function onA(page: Page, { width, height, text }: (typeof SCREENS)[0]) {
  await page.setViewportSize({ width, height })
  await page.addInitScript((text) => {
    addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = `${text}%`
    })
  }, text)
}

for (const [who, query, figure] of [
  ['with money', '&stopped=1', '$18.40'],
  ['with no balance', '&pay=no-balance&stopped=1', ''],
  ['with this phone’s key cut', '&pay=device&key=revoked&stopped=1', '$18.40'],
  ['with no figure', '&pay=no-price&stopped=1', null],
] as const)
  test(`${who}: the line, whole on every phone, and the way to the balance`, async ({
    page,
  }) => {
    for (const screen of SCREENS)
      await test.step(`${screen.width} by ${screen.height}, ${screen.text}%`, async () => {
        await onA(page, screen)
        await open(page, query)
        await expect(line(page)).toHaveText(STOPPED)
        await expect(tipButton(page)).toHaveCount(0)
        await expect(slot(page).locator('.qt-button')).toHaveCount(0)
        await expect(
          dock(page).getByRole('button', { name: 'Tip Tomás $1 from wallet' })
        ).toBeEnabled()
        const bar = await dock(page).evaluate((el: HTMLElement) => ({
          over: el.offsetHeight - innerHeight / 2,
          under: el.scrollHeight - el.clientHeight,
          wider: el.scrollWidth - el.clientWidth,
        }))
        expect(bar.over).toBeLessThanOrEqual(0)
        expect(bar).toMatchObject({ under: 0, wider: 0 })
        expect(await unreadableWords(line(page))).toEqual([])
        await expect(caption(page)).toBeVisible()
        await expect(caption(page)).toHaveAccessibleName(
          figure === null
            ? 'Balance. Open balance'
            : /in your balance\. Open balance$/
        )
        if (figure) await expect(caption(page)).toContainText(figure)
        await expect(dock(page)).not.toContainText('ready to tip')
        // A finger on it reaches it.
        expect(
          await caption(page).evaluate((el) => {
            const { left, right, top, bottom } = el.getBoundingClientRect()
            const at = document.elementFromPoint(
              (left + right) / 2,
              (top + bottom) / 2
            )
            return el.contains(at)
          })
        ).toBe(true)
      })
  })

test('a line chosen while tips are stopped has no button either', async ({
  page,
}) => {
  await open(page, '&stopped=1')
  await tapLine(page, LINES.pesos)
  await expect(line(page)).toHaveText(STOPPED)
  await expect(tipButton(page)).toHaveCount(0)
})

test('a tip on its way when the stop comes keeps its words, is sent once, and then the line stands', async ({
  page,
}) => {
  const run = await open(page, '')
  await page.request.post(`/api/hold?run=${run}`)
  await tap(page, tipButton(page))
  await expect(tipButton(page)).toContainText('Sending')
  await stop(page)
  await page.waitForTimeout(300)
  await expect(tipButton(page)).toContainText('Sending')
  await expect(dock(page)).not.toContainText('on hold')
  await page.request.post(`/api/release?run=${run}`)
  // Its receipt first, then the line where the bar comes back.
  await expect(
    dock(page).getByRole('heading', { name: 'Sent $1 to Tomás Reyes' })
  ).toBeVisible()
  // A tap on the page puts it away.
  await page.getByRole('heading', { level: 1, name: TITLE }).tap()
  await expect(line(page)).toHaveText(STOPPED)
  expect(await sent(page, run)).toHaveLength(1)
})

test('refused first, then the stop is read, then it ends: nothing is sent, and the button that comes back takes no press for a second', async ({
  page,
}) => {
  const run = await open(page, '&pay=not-ready')
  await tap(page, tipButton(page))
  await expect(slot(page)).toContainText('Tipping is busy right now.')
  await expect(tipButton(page)).toContainText('Try again')
  await stop(page)
  await expect(line(page)).toHaveText(UNSENT)
  await expect(slot(page)).not.toContainText('busy')
  // The stop ends, and two presses meant for what stood there follow, as the
  // button comes and half a second on, timed in the page.
  const pressed = await page.evaluate(async () => {
    const from = performance.now()
    ;(window as unknown as FixturePage).__tipsStop(false)
    const button = () =>
      document.querySelector<HTMLElement>(
        '.qt-read__control [data-when="held"] .qt-tip__button'
      )
    while (!button()) await new Promise(requestAnimationFrame)
    button()!.click()
    await new Promise((resolve) => setTimeout(resolve, 500))
    button()!.click()
    const last = performance.now() - from
    await new Promise((resolve) => setTimeout(resolve, 100))
    const control = button()!.closest<HTMLElement>('.qt-tip')!
    return { last, phase: control.dataset.phase }
  })
  expect(pressed.last).toBeLessThan(SELF_CLOSE_HOLD_MS)
  expect(pressed.phase).toBe('other')
  await expect(tipButton(page)).toContainText('Nothing sent. Tap to tip')
  // After it, a press goes: here to the same refusal.
  await page.waitForTimeout(SELF_CLOSE_HOLD_MS)
  await tap(page, tipButton(page))
  await expect(slot(page)).toContainText('Tipping is busy right now.')
  expect(await sent(page, run)).toHaveLength(0)
})
