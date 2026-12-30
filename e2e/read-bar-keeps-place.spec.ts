import { expect, test, type Page } from '@playwright/test'
import { ARTICLE_PATH, LINES, TITLE } from './fixtures/read/article'
import { EARLY_PRESS_LIMIT_MS } from '../hooks/read/useEarlyPress'
import { WITH_PAGE_MS } from '../components/read/pageShown'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'

// The article's bar for a reader whose session this browser holds, while
// the page asks who is here: on every load, and when a session is checked
// a second time. The fixture's money layer says what the app's own says
// during that wait (`?wait=live`, e2e/fixtures/read/payments.ts): it is not
// ready and has no amounts to choose.
//
// The amounts and the button keep their places through the wait, so a tap
// meant for an amount never lands on the button, and nothing is sent that
// the reader did not press for. Phone sizes, at 100% and 200% text, by
// touch, mouse and keyboard.

const SIZES = [
  { width: 390, height: 844, text: 100 },
  { width: 320, height: 568, text: 100 },
  { width: 320, height: 568, text: 200 },
] as const
type Size = (typeof SIZES)[number]
const named = ({ width, text }: Size) => `${width} px, ${text}% text`

/** When the bar's live part loads and when the session answers, from the
 * load: both after a press stops counting as one that came with the page. */
const LIVE_AT = WITH_PAGE_MS + 200
const ANSWER_AT = LIVE_AT + 1_800
/** How long a second check lasts. */
const CHECK_MS = 1_500
/** A second check so short that a press kept through it is still young
 * when the tip before it has ended. */
const SHORT_CHECK_MS = 600
/** A second check that lasts longer than a press may wait, and long enough
 * after that for a tap made a second and a half later to be sent in time. */
const LONG_CHECK_MS = EARLY_PRESS_LIMIT_MS + 3_000
/** After a wait has ended: past the longest a kept press can still be sent. */
const PAST_EVERY_WAIT = EARLY_PRESS_LIMIT_MS + 1_000
/** How long after a change in the bar a tap lands. */
const AFTER = [0, 100, 300, 600, 900]

let run = ''
test.beforeEach(({}, info) => {
  test.skip(!info.project.use.hasTouch, 'Phone sizes on the touch projects')
  run = `${info.project.name}-${info.testId}-${Date.now()}`
})

type Box = {
  name: string
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * From the first frame: the text size, and a record of each place the bar's
 * amounts and its button stood at (`window.barPlaces`, one entry for each
 * change, with the page's time and the text size it was drawn at). An empty
 * record takes the places as they stand, so a bar that does not move gives
 * one entry after the record is emptied.
 *
 * A case counts only at its size: the page's text is 16 px at 100% and 32 px
 * at 200%, and the first entry of the record was made at that size.
 */
async function open(page: Page, size: Size, query: string) {
  await page.setViewportSize({ width: size.width, height: size.height })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route(/^https:\/\/www\.youtube-nocookie\.com\//, (route) =>
    route.abort()
  )
  await page.addInitScript((text) => {
    // The record first: the page has no root element yet when this runs.
    const record: { at: number; text: number; boxes: unknown[] }[] = []
    ;(window as unknown as { barPlaces: typeof record }).barPlaces = record
    // The size as soon as the root element is there, before its first frame.
    const set = () => {
      const root = document.documentElement
      if (root) root.style.fontSize = `${text}%`
      return !!root
    }
    if (text !== 100 && !set()) {
      const rootComes = new MutationObserver(() => {
        if (set()) rootComes.disconnect()
      })
      rootComes.observe(document, { childList: true })
    }
    let last = ''
    const look = () => {
      const dock = document.querySelector('.qt-read__dock')
      if (dock) {
        const boxes = [
          ...dock.querySelectorAll<HTMLElement>(
            '.qt-tip__picks label, .qt-tip__button'
          ),
        ]
          .filter((node) => node.getClientRects().length > 0)
          .map((node) => {
            const { left, right, top, bottom } = node.getBoundingClientRect()
            return {
              // As drawn: the button's hidden words are not its name here.
              name: node.innerText.replace(/\s+/g, ' ').trim(),
              left: Math.round(left),
              right: Math.round(right),
              top: Math.round(top),
              bottom: Math.round(bottom),
            }
          })
        // The bar itself: its height is one of the places.
        const bar = dock.getBoundingClientRect()
        boxes.push({
          name: 'bar',
          left: Math.round(bar.left),
          right: Math.round(bar.right),
          top: Math.round(bar.top),
          bottom: Math.round(bar.bottom),
        })
        const now = JSON.stringify(boxes)
        if (now !== last || record.length === 0) {
          last = now
          record.push({
            at: performance.now(),
            text: parseFloat(
              getComputedStyle(document.documentElement).fontSize
            ),
            boxes,
          })
        }
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  }, size.text)
  await page.goto(`${ARTICLE_PATH}?run=${run}&wait=live${query}`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  const px = (16 * size.text) / 100
  expect(
    await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).fontSize)
    ),
    `the page's text size at ${size.text}%`
  ).toBe(px)
  await expect
    .poll(async () => (await places(page)).length, {
      message: 'the bar has a first record',
    })
    .toBeGreaterThan(0)
  expect(
    (await places(page))[0]!.text,
    `the text size of the bar's first record at ${size.text}%`
  ).toBe(px)
}

const places = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          barPlaces: { at: number; text: number; boxes: Box[] }[]
        }
      ).barPlaces
  )
/** Each different set of places the bar has stood at, in order, with no
 * time: what a failure prints. */
const stood = async (page: Page) =>
  (await places(page)).map(({ boxes }) =>
    boxes.map(
      (box) => `${box.name} ${box.left}-${box.right} ${box.top}-${box.bottom}`
    )
  )
const middle = (box: Box) => ({
  x: (box.left + box.right) / 2,
  y: (box.top + box.bottom) / 2,
})
const liveIn = (page: Page) =>
  expect(page.locator('.qt-read__dock-row[data-live]')).toHaveCount(1, {
    timeout: 10_000,
  })
const answered = (page: Page) =>
  expect(page.locator('.qt-read__dock[data-cold]')).toHaveCount(0, {
    timeout: 10_000,
  })
async function sent(page: Page) {
  const response = await page.request.get(`/api/tips?run=${run}`)
  const { accepted } = (await response.json()) as {
    accepted: { cents: number }[]
  }
  return accepted.map(({ cents }) => cents)
}
/** How many tip requests reached the server, accepted or not. */
async function asked(page: Page) {
  const response = await page.request.get(`/api/tips?run=${run}`)
  return ((await response.json()) as { requests: number }).requests
}
/** When the button first said that nothing was sent, on the page's clock. */
async function saidNothingSentAt(page: Page) {
  const said = async () =>
    (await places(page)).find(({ boxes }) =>
      boxes.some(({ name }) => name.startsWith('Nothing sent'))
    )?.at
  await expect.poll(said, { timeout: 10_000 }).toBeDefined()
  return (await said())!
}
/** What is left to spend changes by itself, as when an earlier tip takes
 * its money: other amounts come to stand beside the button. */
const leavesToSpend = (page: Page, cents: number) =>
  page.evaluate(
    (cents) =>
      (
        window as unknown as { __leavesToSpend(cents: number): void }
      ).__leavesToSpend(cents),
    cents
  )
const askAgain = (page: Page, ms = CHECK_MS) =>
  page.evaluate(
    (ms) =>
      (window as unknown as { __askAgain(ms: number): void }).__askAgain(ms),
    ms
  )
/** The middle of `needle` in the body, brought to the middle of the screen:
 * the letter itself and not its paragraph, which at 320 px and 200% text is
 * taller than the screen. Read when the fonts are there and the page is at
 * rest (the same place in two frames), with the element that a tap there
 * meets: '' when it is the element of these words. */
async function tapLine(page: Page, needle: string) {
  const at = () =>
    page.evaluate(async (needle) => {
      await document.fonts.ready
      const body = document.getElementById('read-body')!
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const start = node.textContent!.indexOf(needle)
        if (start < 0) continue
        const range = document.createRange()
        const middle = start + Math.floor(needle.length / 2)
        range.setStart(node, middle)
        range.setEnd(node, middle + 1)
        const place = () => {
          const rect = range.getBoundingClientRect()
          return {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          }
        }
        window.scrollBy({
          top: place().y - window.innerHeight / 2,
          behavior: 'instant',
        })
        const frame = () =>
          new Promise((done) => requestAnimationFrame(() => done(null)))
        let last = place()
        for (let frames = 0; frames < 120; frames++) {
          await frame()
          const now = place()
          if (now.x !== last.x || now.y !== last.y) {
            last = now
            continue
          }
          const met = document.elementFromPoint(now.x, now.y)
          const named = met
            ? `<${met.tagName.toLowerCase()} class="${met.getAttribute('class') ?? ''}">`
            : 'nothing'
          return {
            ...now,
            meets:
              met === node.parentElement
                ? ''
                : met && body.contains(met)
                  ? `other words of the body, ${named}`
                  : `${named}, outside the body`,
          }
        }
        throw new Error(`The page did not come to rest: ${needle}`)
      }
      throw new Error(`Not in the body: ${needle}`)
    }, needle)
  await at()
  await page.waitForTimeout(300)
  const { x, y, meets } = await at()
  expect(
    meets,
    `A tap at ${Math.round(x)}, ${Math.round(y)} for "${needle}" meets ${meets}`
  ).toBe('')
  await page.touchscreen.tap(x, y)
}
/** A signed-in reader's settled bar for a chosen line, its button past the
 * second in which it takes no press; the record of places starts again. */
async function settledOnALine(page: Page, size: Size) {
  await open(page, size, '')
  await liveIn(page)
  await tapLine(page, LINES.pesos)
  await expect(
    page.locator('.qt-read__dock button.qt-tip__button')
  ).toContainText('Tip this line')
  await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 200)
  await page.evaluate(() => {
    ;(window as unknown as { barPlaces: unknown[] }).barPlaces.length = 0
  })
  // The next frame records the places again.
  await expect.poll(async () => (await places(page)).length).toBe(1)
  const { boxes } = (await places(page))[0]!
  return {
    two: boxes.find(({ name }) => name === '$2')!,
    button: boxes.find(({ name }) => name.startsWith('Tip'))!,
  }
}

for (const size of SIZES) {
  test.describe(`a load of the page, at ${named(size)}`, () => {
    const query = `&tipbar=delay-${LIVE_AT}&auth=delay-${ANSWER_AT}`

    test('the amounts and the button stand in one place from the first paint to the answer', async ({
      page,
    }) => {
      await open(page, size, query)
      await liveIn(page)
      await answered(page)
      await page.waitForTimeout(1_000)
      const all = await stood(page)
      expect(all, JSON.stringify(all, null, 1)).toHaveLength(1)
      expect(all[0]!.map((box) => box.split(' ')[0])).toEqual(
        expect.arrayContaining(['$1', '$2', '$5'])
      )
    })

    for (const after of AFTER)
      test(`a tap where "$2" stood in the first paint, ${after} ms after the live part came, sends nothing`, async ({
        page,
      }) => {
        await open(page, size, query)
        await expect
          .poll(async () => (await places(page)).length)
          .toBeGreaterThan(0)
        const first = (await places(page))[0]!.boxes
        const two = first.find(({ name }) => name === '$2')
        expect(two, JSON.stringify(first)).toBeDefined()
        await liveIn(page)
        await page.waitForTimeout(after)
        const { x, y } = middle(two!)
        await page.touchscreen.tap(x, y)
        await answered(page)
        await page.waitForTimeout(PAST_EVERY_WAIT)
        expect(await sent(page)).toEqual([])
      })
  })

  // A slow phone, as one was recorded: the live part 2.7 s after the load,
  // the session's answer at 5.2 s.
  test.describe(`a load on a slow phone, at ${named(size)}`, () => {
    test("a signed-in reader who touches nothing: the bar's height and the places of the amounts and of the button are the same in every frame, from the first paint to the settled bar", async ({
      page,
    }) => {
      await open(page, size, '&tipbar=delay-2700&auth=delay-5200')
      await liveIn(page)
      await answered(page)
      await page.waitForFunction(() => performance.now() >= 7_000)
      const all = await stood(page)
      expect(all, JSON.stringify(all, null, 1)).toHaveLength(1)
      expect(all[0]!.map((box) => box.split(' ')[0])).toEqual(
        expect.arrayContaining(['$1', '$2', '$5', 'bar'])
      )
    })

    for (const at of [2_600, 2_800, 3_500, 4_800])
      test(`a tap where "$2" stood in the first paint, ${at} ms after the load, sends nothing in the first 10 s`, async ({
        page,
      }) => {
        await open(page, size, '&tipbar=delay-2700&auth=delay-5200')
        await expect
          .poll(async () => (await places(page)).length)
          .toBeGreaterThan(0)
        const first = (await places(page))[0]!.boxes
        const two = first.find(({ name }) => name === '$2')
        expect(two, JSON.stringify(first)).toBeDefined()
        await page.waitForFunction((at) => performance.now() >= at, at)
        const { x, y } = middle(two!)
        await page.touchscreen.tap(x, y)
        await page.waitForFunction(() => performance.now() >= 10_000)
        expect(await sent(page)).toEqual([])
      })
  })

  test.describe(`a second check of the session, at ${named(size)}`, () => {
    test('the amounts and the button stand in one place through the check', async ({
      page,
    }) => {
      await settledOnALine(page, size)
      await askAgain(page)
      await page.waitForTimeout(CHECK_MS + 1_000)
      const all = await stood(page)
      expect(all, JSON.stringify(all, null, 1)).toHaveLength(1)
      expect(await sent(page)).toEqual([])
    })

    for (const after of AFTER)
      test(`a tap where "$2" stands, ${after} ms into the check, sends nothing`, async ({
        page,
      }) => {
        const { two } = await settledOnALine(page, size)
        await askAgain(page)
        await page.waitForTimeout(after)
        const { x, y } = middle(two)
        await page.touchscreen.tap(x, y)
        await page.waitForTimeout(CHECK_MS + PAST_EVERY_WAIT)
        expect(await sent(page)).toEqual([])
      })

    test('a press that goes down on "$2" before the check and up during it sends nothing', async ({
      page,
    }) => {
      const { two } = await settledOnALine(page, size)
      const { x, y } = middle(two)
      await page.mouse.move(x, y)
      await page.mouse.down()
      await askAgain(page)
      await page.waitForTimeout(300)
      await page.mouse.up()
      await page.waitForTimeout(CHECK_MS + PAST_EVERY_WAIT)
      expect(await sent(page)).toEqual([])
    })

    test('a tip is on its way, the page asks again, and the button is tapped again before the result: one request leaves', async ({
      page,
    }) => {
      const { button } = await settledOnALine(page, size)
      const { x, y } = middle(button)
      // The first tip's answer waits until it is released.
      await page.request.post(`/api/hold?run=${run}`)
      await page.touchscreen.tap(x, y)
      await expect(
        page.locator('.qt-read__dock button.qt-tip__button')
      ).toContainText('Sending')
      await askAgain(page, SHORT_CHECK_MS)
      await page.waitForTimeout(150)
      await page.touchscreen.tap(x, y)
      await page.request.post(`/api/release?run=${run}`)
      // Past the check, the receipt and the longest a kept press can wait.
      await page.waitForTimeout(SHORT_CHECK_MS + 3_000 + PAST_EVERY_WAIT)
      expect(await sent(page)).toEqual([100])
      expect(await asked(page)).toBe(1)
    })

    for (const how of ['mouse', 'finger'] as const)
      test(`a ${how} that goes down on "$2" and comes up after the amounts changed by themselves sends nothing; a press on the button after that is one tip of the amount it states`, async ({
        page,
        browserName,
      }) => {
        // A finger that stays down: only Chromium can hold one here.
        test.skip(how === 'finger' && browserName !== 'chromium')
        const { two } = await settledOnALine(page, size)
        const { x, y } = middle(two)
        const finger =
          how === 'finger' ? await page.context().newCDPSession(page) : null
        if (finger)
          await finger.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x, y }],
          })
        else {
          await page.mouse.move(x, y)
          await page.mouse.down()
        }
        // 40 cents are left: "$0.10" and "$0.25" stand where three stood.
        await leavesToSpend(page, 40)
        await page.waitForTimeout(300)
        if (finger)
          await finger.send('Input.dispatchTouchEvent', {
            type: 'touchEnd',
            touchPoints: [],
          })
        else await page.mouse.up()
        await page.waitForTimeout(PAST_EVERY_WAIT)
        expect(await sent(page)).toEqual([])
        const button = page.locator('.qt-read__dock button.qt-tip__button')
        const stated = /\$(\d+(?:\.\d+)?)/.exec(await button.innerText())
        expect(stated, await button.innerText()).not.toBeNull()
        const box = (await button.boundingBox())!
        await page.touchscreen.tap(
          box.x + box.width / 2,
          box.y + box.height / 2
        )
        await expect
          .poll(() => sent(page), { timeout: 10_000 })
          .toEqual([Math.round(Number(stated![1]) * 100)])
      })

    for (const [after, tips] of [
      [0, []],
      [300, []],
      [600, []],
      [1_500, [100]],
    ] as const)
      test(`a press on the button waits too long: a tap where "$2" stood, ${after} ms after the button says that nothing was sent, sends ${tips.length ? 'one tip of $1, which the button states' : 'nothing'}`, async ({
        page,
      }) => {
        const { two, button } = await settledOnALine(page, size)
        await askAgain(page, LONG_CHECK_MS)
        await page.waitForTimeout(300)
        const on = middle(button)
        await page.touchscreen.tap(on.x, on.y)
        const said = await saidNothingSentAt(page)
        await page.waitForFunction(
          (at) => performance.now() >= at,
          said + after
        )
        const { x, y } = middle(two)
        await page.touchscreen.tap(x, y)
        await page.waitForTimeout(LONG_CHECK_MS + PAST_EVERY_WAIT)
        expect(await sent(page)).toEqual([...tips])
      })

    for (const key of ['Enter', 'Space'])
      test(`${key} with the focus on an amount, during the check, sends nothing`, async ({
        page,
      }) => {
        await settledOnALine(page, size)
        await page
          .locator('.qt-read__dock .qt-tip__picks input:checked')
          .focus()
        await askAgain(page)
        await page.waitForTimeout(300)
        await page.keyboard.press(key, { delay: 100 })
        await page.waitForTimeout(CHECK_MS + PAST_EVERY_WAIT)
        expect(await sent(page)).toEqual([])
      })

    test('one press on the button that stood there, during the check, is one tip of $1', async ({
      page,
    }) => {
      const { button } = await settledOnALine(page, size)
      await askAgain(page)
      await page.waitForTimeout(300)
      const { x, y } = middle(button)
      await page.touchscreen.tap(x, y)
      await page.waitForTimeout(CHECK_MS + PAST_EVERY_WAIT)
      expect(await sent(page)).toEqual([100])
    })
  })
}

// Pictures of the bar at each moment of a load, for a reader of the
// change: only with BAR_PLACE_SHOTS, the folder they go to.
const shots = process.env.BAR_PLACE_SHOTS
test.describe('pictures of a load', () => {
  test.skip(!shots, 'Only with BAR_PLACE_SHOTS')
  for (const size of SIZES)
    test(`at ${named(size)}`, async ({ page }, info) => {
      const picture = (moment: string) =>
        page.screenshot({
          path: `${shots}/${info.project.name}-${size.width}-${size.text}-${moment}.png`,
        })
      await open(page, size, `&tipbar=delay-${LIVE_AT}&auth=delay-${ANSWER_AT}`)
      await expect(page.locator('.qt-read__dock')).toBeVisible()
      await page.waitForTimeout(500)
      await picture('1-first-paint')
      await liveIn(page)
      await page.waitForTimeout(300)
      await picture('2-live-part-in')
      await answered(page)
      await page.waitForTimeout(700)
      await picture('3-answered')
    })
})
