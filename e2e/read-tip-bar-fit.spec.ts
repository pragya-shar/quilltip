import { expect, test, type Page } from '@playwright/test'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
import { ARTICLE_PATH, TITLE } from './fixtures/read/article'
import { networkQuiet } from './helpers/networkQuiet'
import { setInAWideFont } from './helpers/wideFont'

// The tip bar fits the screen at large text (system/components/money.css):
// on the article, at phone sizes, at 100% and 200% text, in each kind of
// phase. The names change only the idle button, so the other phases run
// with one name. Text is set as the read suite sets it: the root font size.

// The last size is a 390-point phone at 200% page zoom.
const SIZES = [
  { width: 320, height: 568, text: 100 },
  { width: 320, height: 568, text: 200 },
  { width: 360, height: 800, text: 100 },
  { width: 360, height: 800, text: 200 },
  { width: 375, height: 812, text: 200 },
  { width: 390, height: 844, text: 100 },
  { width: 390, height: 844, text: 200 },
  { width: 195, height: 422, text: 100 },
]

/** The narrowest phone at 200% text, in a font as wide as some readers'
 * systems have. */
const IN_A_WIDE_FONT = { width: 320, height: 568, text: 200, wide: true }

/** The widest screen that is a phone under page zoom, where a px is two or
 * more of its own: less than any phone's. */
const ZOOMED = 212

let run = ''
test.beforeEach(({}, info) => {
  test.skip(!info.project.use.hasTouch, 'Phone sizes on the touch projects')
  run = `${info.project.name}-${info.testId}-${Date.now()}`
})

async function open(page: Page, query = '') {
  // A still spinner: its box is measured, and a turning one's grows.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route(/^https:\/\/www\.youtube-nocookie\.com\//, (route) =>
    route.abort()
  )
  await page.goto(`${ARTICLE_PATH}?run=${run}${query}`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

async function resize(page: Page, width: number, height: number, text: number) {
  await page.setViewportSize({ width, height })
  await page.evaluate((text) => {
    document.documentElement.style.fontSize = `${text}%`
  }, text)
  await atRest(page)
}

/** Nothing in the dock moves, and the page does not scroll, for 300 ms:
 * WebKit gives a new root font size to the text some 200 ms late. */
async function atRest(page: Page) {
  let last = ''
  let held = 0
  await expect
    .poll(
      async () => {
        const now = await page.evaluate(() =>
          JSON.stringify([
            scrollY,
            [...document.querySelectorAll('.qt-read__dock *')].map((node) => {
              const { x, y, width, height } = node.getBoundingClientRect()
              return [x, y, width, height]
            }),
          ])
        )
        held = now === last ? held + 1 : 0
        last = now
        return held
      },
      { intervals: [100] }
    )
    .toBeGreaterThanOrEqual(3)
}

const dock = (page: Page) => page.locator('.qt-read__dock')
const tipButton = (page: Page) => dock(page).locator('button.qt-tip__button')

/** What a finger presses in the bar: each amount and the button. Each brought to the middle of the screen as far as
 * the page scrolls, and then measured against the screen. */
const targets = (page: Page) =>
  dock(page)
    .locator('.qt-tip__picks label, .qt-tip__button')
    .filter({ visible: true })
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        node.scrollIntoView({ block: 'center', behavior: 'instant' })
        const { left, right, top, bottom } = node.getBoundingClientRect()
        const under = document.elementFromPoint(
          (left + right) / 2,
          (top + bottom) / 2
        )
        return {
          name: node.textContent!.trim(),
          left,
          right,
          top,
          bottom,
          hit: node.contains(under),
        }
      })
    )

/** The button's words and amount, and the dock against the screen. */
const layout = (page: Page) =>
  tipButton(page).evaluate((button) => {
    const box = (node: Element) => {
      const { left, right, top, bottom } = node.getBoundingClientRect()
      return { left, right, top, bottom }
    }
    const rest = button.querySelector('.qt-tip__rest > span')
    const amount = button.querySelector('.qt-tip__amount')
    const dock = button.closest('.qt-read__dock')!
    const { scrollWidth, clientWidth } = document.documentElement
    return {
      button: box(button),
      first: box(button.querySelector('.qt-tip__first')!),
      amount: amount && box(amount),
      /** The words after the first are whole, or end in an ellipsis. */
      ends:
        !rest ||
        rest.scrollWidth <= rest.clientWidth ||
        getComputedStyle(rest).textOverflow === 'ellipsis',
      sideways: scrollWidth - clientWidth,
      dock: dock.getBoundingClientRect().height,
      inFlow: dock.hasAttribute('data-in-flow'),
    }
  })

const PICKS = ['$1', '$2', '$5']

const phases: {
  name: string
  query: string
  press?: boolean
  waits?: boolean
  offline?: boolean
  /** Every target, as read. */
  targets: string[]
  /** The button, as heard. */
  heard: string
}[] = [
  {
    name: 'idle, a usual name',
    query: '',
    targets: [...PICKS, 'Tip Tomás $1'],
    heard: 'Tip Tomás $1',
  },
  {
    name: 'idle, a name of 50 letters',
    query: '&writer=fifty',
    targets: [...PICKS, 'Tip Wolfgangalexandrovic $1'],
    heard: 'Tip Wolfgangalexandrovic $1',
  },
  {
    name: 'idle, an Arabic name',
    query: '&writer=arabic',
    targets: [...PICKS, 'Tip عبدالرحمن $1'],
    heard: 'Tip عبدالرحمن $1',
  },
  {
    name: 'sending',
    query: '',
    press: true,
    waits: true,
    targets: [...PICKS, 'Sending $1'],
    heard: 'Sending $1',
  },
  {
    name: 'being checked',
    query: '&pay=failed-unknown',
    press: true,
    targets: ['Checking this tip $1'],
    heard: 'Checking this tip $1',
  },
  {
    name: 'offline',
    query: '',
    press: true,
    offline: true,
    targets: ['Offline. You can tip when you reconnect.'],
    heard: 'Offline. You can tip when you reconnect.',
  },
  {
    name: 'not available',
    query: '&pay=unavailable',
    targets: ['Tipping is not available now'],
    heard: 'Tipping is not available now',
  },
  {
    name: 'refused for good',
    query: '&pay=failed-final',
    press: true,
    targets: ['Keep reading'],
    heard: 'Keep reading',
  },
  {
    name: 'refused at a limit',
    query: '&pay=failed',
    press: true,
    targets: ['Keep reading'],
    heard: 'Keep reading',
  },
  {
    name: 'not confirmed',
    query: '&pay=unconfirmed',
    press: true,
    targets: ['Open Balance'],
    heard: 'Open Balance',
  },
]

for (const phase of phases)
  test(`the tip bar fits a phone at 100% and 200% text: ${phase.name}`, async ({
    page,
  }) => {
    if (phase.waits) await page.request.post(`/api/hold?run=${run}`)
    await open(page, phase.query)
    if (phase.offline) {
      // The bar's code is here, so the press is its own.
      await expect(tipButton(page)).not.toHaveAttribute('data-early-tip')
      await networkQuiet(page)
      await page.context().setOffline(true)
    }
    if (phase.press) await tipButton(page).tap()
    await expect(tipButton(page)).toHaveAccessibleName(phase.heard)

    for (const { width, height, text, wide } of [
      ...SIZES.map((size) => ({ ...size, wide: false })),
      IN_A_WIDE_FONT,
    ])
      await test.step(`${width} by ${height}, ${text}% text${wide ? ', a wide font' : ''}`, async () => {
        if (wide) await setInAWideFont(page)
        await resize(page, width, height, text)
        // The dock is never more than half the screen: taller, it is in the
        // page's flow, and the text is not under it.
        const at = await layout(page)
        if (!at.inFlow) expect(at.dock).toBeLessThanOrEqual(height / 2 + 1)
        expect(at.sideways, 'the page scrolls sideways').toBeLessThanOrEqual(0)

        const seen = await targets(page)
        expect(seen.map(({ name }) => name)).toEqual(phase.targets)
        const least = width <= ZOOMED ? 24 : 44
        for (const { name, left, right, top, bottom, hit } of seen) {
          expect(left, `${name}: its left edge`).toBeGreaterThanOrEqual(0)
          expect(right, `${name}: its right edge`).toBeLessThanOrEqual(width)
          expect(top, `${name}: its top edge`).toBeGreaterThanOrEqual(0)
          expect(bottom, `${name}: its bottom edge`).toBeLessThanOrEqual(height)
          expect(hit, `${name}: a press at its centre`).toBe(true)
          expect(right - left, `${name}: its width`).toBeGreaterThanOrEqual(
            least
          )
          expect(bottom - top, `${name}: its height`).toBeGreaterThanOrEqual(
            least
          )
        }
        // The first word and the amount are whole, inside the button and
        // apart, on one line or on two; the words between them end in an
        // ellipsis if cut.
        const { button, first, amount, ends } = await layout(page)
        for (const part of [first, amount])
          if (part) {
            expect(part.left).toBeGreaterThanOrEqual(button.left)
            expect(part.right).toBeLessThanOrEqual(button.right)
            expect(part.top).toBeGreaterThanOrEqual(button.top)
            expect(part.bottom).toBeLessThanOrEqual(button.bottom)
          }
        if (amount && amount.top < (first.top + first.bottom) / 2)
          expect(first.right).toBeLessThanOrEqual(amount.left)
        expect(ends).toBe(true)
      })
  })

test('a press moves nothing under the finger, and toasts and the last line clear the dock', async ({
  page,
}) => {
  await open(page)
  // Tall enough that the dock stays pinned at the foot of the screen.
  await resize(page, 320, 1200, 200)
  await expect(page.locator('html')).toHaveAttribute('data-docked', '')
  await expect(dock(page)).not.toHaveAttribute('data-in-flow')
  const dockTop = async () => (await dock(page).boundingBox())!.y
  // Toasts stand on the dock's height: the foot of their region is 24 px
  // above the dock's top edge, within the px the height is rounded to.
  await expect
    .poll(async () => {
      const toasts = (await page.locator('.qt-toasts').boundingBox())!
      const over = (await dockTop()) - toasts.y - toasts.height
      return over >= 24 && over <= 26
    })
    .toBe(true)
  await page.evaluate(() =>
    scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })
  )
  await atRest(page)
  const last = (await page.locator('#read-body > :last-child').boundingBox())!
  expect(last.y + last.height).toBeLessThanOrEqual(await dockTop())

  await page.request.post(`/api/hold?run=${run}`)
  // Read in the page, from the moment the finger is down: before it, the tap
  // may itself scroll the page on to its end, where the dock stands higher.
  // Until a second after the tip is sending: from here the calls can take
  // longer on a slow machine than the few seconds after which a tip still
  // sending rightly gets one more line, with the way to Balance.
  const [press] = await Promise.all([
    page.evaluate(
      () =>
        new Promise<{ before: object; after: object; docks: number[] }>(
          (done) => {
            const dock = () => document.querySelector('.qt-read__dock')!
            const button = () => dock().querySelector('button.qt-tip__button')!
            const place = () => {
              const { x, y, width, height } = button().getBoundingClientRect()
              return { x, y, width, height }
            }
            const docks = new Set<number>()
            let before = {}
            let since = 0
            const look = () => {
              docks.add(dock().getBoundingClientRect().y)
              if (!since && button().closest('[data-phase="sending"]'))
                since = performance.now()
              if (since && performance.now() - since >= 1000)
                done({ before, after: place(), docks: [...docks] })
              else requestAnimationFrame(look)
            }
            addEventListener(
              'pointerdown',
              () => {
                before = place()
                look()
              },
              { capture: true, once: true }
            )
          }
        )
    ),
    tipButton(page).tap(),
  ])
  expect(press.after).toEqual(press.before)
  expect(press.docks, 'every place the dock had').toHaveLength(1)
  await expect(tipButton(page)).toHaveAccessibleName('Sending $1')
})

for (const { width, height, text, wide } of [
  // Page zoom at 200% on a phone of 390 px.
  { width: 195, height: 422, text: 100 },
  { width: 320, height: 568, text: 100 },
  { width: 360, height: 800, text: 100 },
  { width: 390, height: 844, text: 100 },
  { width: 402, height: 874, text: 100 },
  { width: 430, height: 932, text: 100 },
  { width: 390, height: 844, text: 125 },
  { width: 320, height: 568, text: 200 },
  { width: 390, height: 844, text: 200 },
  { width: 320, height: 568, text: 100, wide: true },
  { width: 402, height: 874, text: 100, wide: true },
] as { width: number; height: number; text: number; wide?: boolean }[])
  test(`with $1 left, "$0.25" and "$0.50" keep room at their sides, ${width} by ${height} at ${text}%${wide ? ' in a wide font' : ''}`, async ({
    page,
  }) => {
    await open(page)
    // The room is measured in letters as wide as a phone's own. A machine
    // with no such font of its own draws wider ones.
    if (wide) await setInAWideFont(page)
    else
      await page.addStyleTag({
        content:
          ":root { --qt-font-ui: Arial, 'Liberation Sans', sans-serif !important }",
      })
    await resize(page, width, height, text)
    const usual = (await dock(page).boundingBox())!.height
    await page.evaluate(() =>
      (
        window as unknown as { __leavesToSpend: (cents: number) => void }
      ).__leavesToSpend(100)
    )
    const amounts = dock(page).locator('.qt-tip__picks label')
    await expect(amounts).toHaveText(['$0.25', '$0.50', '$1'])
    // Amounts that came by themselves take no press for a second.
    await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 100)
    for (const chosen of ['$0.25', '$0.50', '$1']) {
      await amounts.filter({ hasText: chosen }).tap()
      await expect(tipButton(page)).toHaveAccessibleName(
        new RegExp(`${chosen.replace('$', '\\$')}$`)
      )
      await atRest(page)
      const sides = await amounts.evaluateAll((labels) => {
        const thumb = document
          .querySelector('.qt-read__dock .qt-tip__thumb')!
          .getBoundingClientRect()
        return labels.map((label) => {
          const range = document.createRange()
          range.selectNodeContents(label.lastChild!)
          const words = range.getBoundingClientRect()
          const own = label.getBoundingClientRect()
          const room = (box: DOMRect) =>
            Math.min(words.left - box.left, box.right - words.right)
          return {
            track: room(own),
            box: room(label.querySelector('input')!.checked ? thumb : own),
          }
        })
      })
      for (const { track, box } of sides) {
        // In no font do two amounts touch, or reach out of the row.
        expect(track, JSON.stringify(sides)).toBeGreaterThan(1)
        if (!wide) expect(box, JSON.stringify(sides)).toBeGreaterThan(3)
      }
      const { button, first, amount } = await layout(page)
      expect(first.left).toBeGreaterThanOrEqual(button.left)
      expect(first.right).toBeLessThanOrEqual(amount!.left)
      expect(amount!.right).toBeLessThanOrEqual(button.right)
      // Beside the button, as the usual amounts are: the bar is no taller.
      if (text === 100)
        expect((await dock(page).boundingBox())!.height).toBe(usual)
    }
  })

// A tip on its way counts as spent, so the amounts for the next tip change
// from its press. The bar shows them after it: until then nothing moves. The
// sizes are those where an amount more or less is a row more or less: a small
// phone at large text, and Quilltip's own article, whose button is longer.
for (const [left, cents, after] of [
  ['less money', 100, ['$0.25', '$0.50', '$1']],
  ['nothing', 0, []],
] as const)
  test(`a tip that leaves ${left} moves neither the bar nor its button, and the amounts of now come after it`, async ({
    page,
  }) => {
    for (const { width, height, text, query } of [
      { width: 195, height: 422, text: 100, query: '' },
      { width: 320, height: 568, text: 200, query: '' },
      // The answer is late: the tip is checked, and the amounts are away.
      { width: 320, height: 568, text: 200, query: '&pay=late' },
      { width: 390, height: 664, text: 175, query: '' },
      { width: 320, height: 568, text: 100, query: '&credit=library' },
      { width: 390, height: 664, text: 100, query: '&credit=library' },
    ])
      await test.step(`${width} by ${height}, ${text}%${query}`, async () => {
        run = `${test.info().project.name}-${test.info().testId}-${Date.now()}`
        await open(page, query)
        await expect(dock(page).locator('[data-live]')).toBeAttached()
        await resize(page, width, height, text)
        const amounts = dock(page).locator('.qt-tip__picks label')
        await expect(amounts).toHaveText(['$1', '$2', '$5'])
        const boxes = async () => {
          await atRest(page)
          const bar = (await dock(page).boundingBox())!
          return { bar, button: (await tipButton(page).boundingBox())! }
        }
        await page.request.post(`/api/hold?run=${run}`)
        await tipButton(page).tap()
        await expect(tipButton(page)).toContainText('Sending')
        const sending = await boxes()
        await page.evaluate(
          (cents) =>
            (
              window as unknown as { __leavesToSpend: (cents: number) => void }
            ).__leavesToSpend(cents),
          cents
        )
        expect(await boxes()).toEqual(sending)
        await expect(tipButton(page)).toContainText('Sending')
        await expect(amounts).toHaveText(['$1', '$2', '$5'])
        if (query === '&pay=late') {
          await expect(tipButton(page)).toContainText('Checking', {
            timeout: 10_000,
          })
          expect((await boxes()).bar).toEqual(sending.bar)
        }
        await page.request.post(`/api/release?run=${run}`)
        await expect(page.locator('.qt-receipt')).toBeVisible()
        // It listens for Escape from a moment after it is drawn.
        await expect(async () => {
          await page.keyboard.press('Escape')
          await expect(page.locator('.qt-receipt')).toHaveCount(0, {
            timeout: 500,
          })
        }).toPass()
        await expect(amounts).toHaveText([...after])
        await expect(tipButton(page)).toHaveCount(after.length ? 1 : 0)
      })
  })
