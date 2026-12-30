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
//
// Two builds run this file: the article alone, and the article with Tip
// from wallet on (wallet-tip.config.ts, which says so in its metadata). In
// that build a second button, "Tip Tomás $1 from wallet", comes after the
// rest into a row the bar keeps for it. It may join once, and it lies over
// nothing that stood there before; all else stands still.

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
/** The build with Tip from wallet on: its config says so. */
let walletBuild = false
test.beforeEach(({}, info) => {
  test.skip(!info.project.use.hasTouch, 'Phone sizes on the touch projects')
  run = `${info.project.name}-${info.testId}-${Date.now()}`
  walletBuild = info.config.metadata.walletTip === true
})

/** The bar's tip button, and the wallet button of the build that has one. */
const TIP_BUTTON =
  '.qt-read__dock button.qt-tip__button:not([data-wallet-tip-action])'
const WALLET_BUTTON =
  '.qt-read__dock button.qt-tip__button[data-wallet-tip-action]'
/**
 * How far up the bar's top, its amounts and its button may go as the wallet
 * button joins, at 320 px and 200% text: the row kept for that button is
 * one control high (read.css, `.qt-read__wallet`), and at this text size
 * the button is taller. A named limit of this release. With the row's
 * height repaired the bar stands still here too, and this goes.
 */
const WALLET_JOIN_RISE_PX = 6

type Box = {
  /** The wallet button: every other box is an amount, the tip button or
   * the bar. */
  wallet?: boolean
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
              wallet: node.matches('[data-wallet-tip-action]'),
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
          wallet: false,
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
const middle = (box: Pick<Box, 'left' | 'right' | 'top' | 'bottom'>) => ({
  x: (box.left + box.right) / 2,
  y: (box.top + box.bottom) / 2,
})
/**
 * The bar stood still through its record: the amounts, the tip button and
 * the bar are where the first frame of the record had them, with the same
 * words. Gives the record as a failure prints it.
 *
 * The build with Tip from wallet has one more box. `walletButton` says what
 * that button does during this record: it joins (a load), or it is there
 * from the first frame. It joins once and does not leave, it stands in one
 * place, and it lies over no amount and not over the tip button of the
 * first frame. The other build never has it.
 *
 * At 320 px and 200% text the join lifts the rest by `WALLET_JOIN_RISE_PX`
 * at most, and the wallet button may reach that far into what stood above.
 */
async function stoodStill(
  page: Page,
  size: Size,
  walletButton: 'joins' | 'is there'
) {
  const record = await places(page)
  const all = await stood(page)
  const printed = JSON.stringify(all, null, 1)
  const sets = record.map(({ boxes }) => ({
    wallet: boxes.filter((box) => box.wallet),
    rest: boxes.filter((box) => !box.wallet),
  }))
  const first = sets[0]!
  const has = sets.map(({ wallet }) => wallet.length)
  if (!walletBuild) {
    expect(has, `no wallet button in this build\n${printed}`).toEqual(
      has.map(() => 0)
    )
    expect(all, printed).toHaveLength(1)
    return all
  }
  const from = has.indexOf(1)
  expect(
    has,
    `the wallet button ${walletButton}, once, and stays\n${printed}`
  ).toEqual(has.map((_, at) => (from >= 0 && at >= from ? 1 : 0)))
  if (walletButton === 'joins') expect(from, printed).toBeGreaterThan(0)
  else expect(from, printed).toBe(0)
  const limit =
    walletButton === 'joins' && size.width === 320 && size.text === 200
      ? WALLET_JOIN_RISE_PX
      : 0
  const top = (boxes: Box[]) => boxes.find(({ name }) => name === 'bar')!.top
  const joined = sets[from]!.wallet
  for (const { wallet, rest } of sets) {
    // Up by how much this frame stands above the first: only with the
    // wallet button, and by no more than the named limit.
    const rise = wallet.length ? top(first.rest) - top(rest) : 0
    expect(rise, `how far the bar went up\n${printed}`).toBeGreaterThanOrEqual(
      0
    )
    expect(rise, `how far the bar went up\n${printed}`).toBeLessThanOrEqual(
      limit
    )
    expect(
      rest.map((box) => ({
        ...box,
        top: box.top + rise,
        // The bar's foot is the screen's.
        bottom: box.name === 'bar' ? box.bottom : box.bottom + rise,
      })),
      printed
    ).toEqual(first.rest)
    if (wallet.length) expect(wallet, printed).toEqual(joined)
    for (const button of wallet)
      for (const box of first.rest) {
        if (box.name === 'bar') continue
        const across =
          Math.min(button.right, box.right) - Math.max(button.left, box.left)
        const down =
          Math.min(button.bottom, box.bottom) - Math.max(button.top, box.top)
        expect(
          across > 0 && down > rise
            ? `the wallet button lies ${down} px over where "${box.name}" stood`
            : '',
          printed
        ).toBe('')
      }
  }
  return all
}
/**
 * From now, the first press on the page records what stood at a place as
 * the press came (`document.elementFromPoint`): 'the button' (the bar's tip
 * button), 'the wallet button', 'an amount', 'the room kept for the wallet
 * button', 'the bar beside its controls', or what else it was, by its tag.
 * Set before a wait, it adds nothing to the time of the tap.
 */
const watchPress = (page: Page, at: { x: number; y: number }) =>
  page.evaluate(({ x, y }) => {
    const record = window as unknown as { pressMet?: string }
    delete record.pressMet
    const named = (node: Element) =>
      `<${node.tagName.toLowerCase()} class="${node.getAttribute('class') ?? ''}">`
    const read = () => {
      if (record.pressMet !== undefined) return
      const hit = document.elementFromPoint(x, y)
      const dock = document.querySelector('.qt-read__dock')
      const control = hit?.closest(
        'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])'
      )
      record.pressMet = !hit
        ? 'nothing'
        : !dock?.contains(hit)
          ? `${named(hit)}, outside the bar`
          : control && dock.contains(control)
            ? control.matches('button.qt-tip__button[data-wallet-tip-action]')
              ? 'the wallet button'
              : control.matches('button.qt-tip__button')
                ? 'the button'
                : control.closest('.qt-tip__picks')
                  ? 'an amount'
                  : `another control of the bar, ${named(control)}`
            : hit.closest('.qt-read__wallet')
              ? 'the room kept for the wallet button'
              : 'the bar beside its controls'
    }
    for (const type of ['pointerdown', 'touchstart', 'mousedown'])
      window.addEventListener(type, read, { capture: true, once: true })
  }, at)
const pressMet = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { pressMet?: string }).pressMet ?? 'no press came'
  )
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
      boxes.some(
        ({ name, wallet }) => !wallet && name.startsWith('Nothing sent')
      )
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
 * second in which it takes no press; the record of places starts again.
 * In the build with Tip from wallet, the wallet button is there by then. */
async function settledOnALine(page: Page, size: Size) {
  await open(page, size, '')
  await liveIn(page)
  await tapLine(page, LINES.pesos)
  await expect(page.locator(TIP_BUTTON)).toContainText('Tip this line')
  await expect(page.locator(WALLET_BUTTON)).toHaveCount(walletBuild ? 1 : 0)
  await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 200)
  await page.evaluate(() => {
    ;(window as unknown as { barPlaces: unknown[] }).barPlaces.length = 0
  })
  // The next frame records the places again.
  await expect.poll(async () => (await places(page)).length).toBe(1)
  const { boxes } = (await places(page))[0]!
  return {
    two: boxes.find(({ name }) => name === '$2')!,
    button: boxes.find(
      ({ name, wallet }) => !wallet && name.startsWith('Tip')
    )!,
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
      const all = await stoodStill(page, size, 'joins')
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

    for (const after of [0, 300, 900])
      test(`with Tip from wallet: a tap on the room kept for the wallet button, ${after} ms after the live part came and before that button, sends nothing`, async ({
        page,
      }) => {
        test.skip(!walletBuild, 'Only the build with Tip from wallet')
        await open(page, size, query)
        await liveIn(page)
        const room = await page.evaluate(() => {
          const row = document.querySelector('.qt-read__dock .qt-read__wallet')
          if (!row) return null
          const { left, right, top, bottom } = row.getBoundingClientRect()
          return { left, right, top, bottom }
        })
        expect(room, 'the row kept for the wallet button').not.toBeNull()
        const { x, y } = middle(room!)
        await watchPress(page, { x, y })
        await page.waitForTimeout(after)
        await page.touchscreen.tap(x, y)
        expect(await pressMet(page), `a tap at ${x}, ${y}`).toBe(
          'the room kept for the wallet button'
        )
        await answered(page)
        // The button comes, and it has begun nothing.
        await expect(page.locator(WALLET_BUTTON)).toHaveAttribute(
          'data-wallet-tip-action',
          'idle',
          { timeout: 10_000 }
        )
        await page.waitForTimeout(PAST_EVERY_WAIT)
        await expect(page.locator(WALLET_BUTTON)).toHaveAttribute(
          'data-wallet-tip-action',
          'idle'
        )
        expect(await sent(page)).toEqual([])
        expect(await asked(page)).toBe(0)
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
      const all = await stoodStill(page, size, 'joins')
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
      await stoodStill(page, size, 'is there')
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
      await expect(page.locator(TIP_BUTTON)).toContainText('Sending')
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
        const button = page.locator(TIP_BUTTON)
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

    // A button that says nothing was sent has no amounts beside it. What
    // stands where "$2" stood then is decided by the text size, before the
    // tap: at 100% the button, which fills the row, and at 200%, where the
    // amounts had a row of their own above the button, free room of the
    // bar. A tap that meets anything else there is a failure, and so is a
    // tap on the button, past its second, that sends nothing.
    const large = size.text === 200
    const there = large ? 'the bar beside its controls' : 'the button'
    for (const after of [0, 300, 600, 1_500]) {
      const tips = !large && after === 1_500 ? [100] : []
      test(`a press on the button waits too long: a tap where "$2" stood, ${after} ms after the button says that nothing was sent, meets ${there} and sends ${tips.length ? 'one tip of $1, which the button states' : 'nothing'}`, async ({
        page,
      }) => {
        const { two, button } = await settledOnALine(page, size)
        await askAgain(page, LONG_CHECK_MS)
        await page.waitForTimeout(300)
        const on = middle(button)
        await page.touchscreen.tap(on.x, on.y)
        const { x, y } = middle(two)
        await watchPress(page, { x, y })
        const said = await saidNothingSentAt(page)
        await page.waitForFunction(
          (at) => performance.now() >= at,
          said + after
        )
        await page.touchscreen.tap(x, y)
        expect(await pressMet(page), `a tap at ${x}, ${y}`).toBe(there)
        await page.waitForTimeout(LONG_CHECK_MS + PAST_EVERY_WAIT)
        expect(await sent(page)).toEqual(tips)
        if (!large || after !== 1_500) return
        // Nothing was sent from the free room. The button takes a press
        // at this size too: one on its middle is one tip of $1.
        const box = (await page.locator(TIP_BUTTON).boundingBox())!
        await page.touchscreen.tap(
          box.x + box.width / 2,
          box.y + box.height / 2
        )
        await expect.poll(() => sent(page), { timeout: 10_000 }).toEqual([100])
      })
    }

    test('a press on the button waits too long: a tap on the middle of the button, 1500 ms after it says that nothing was sent, sends one tip of $1', async ({
      page,
    }) => {
      const { button } = await settledOnALine(page, size)
      await askAgain(page, LONG_CHECK_MS)
      await page.waitForTimeout(300)
      const on = middle(button)
      await page.touchscreen.tap(on.x, on.y)
      const said = await saidNothingSentAt(page)
      // Where the button stands with its new words.
      const now = (await places(page))
        .at(-1)!
        .boxes.find(
          ({ name, wallet }) => !wallet && name.startsWith('Nothing sent')
        )
      expect(now, JSON.stringify(await stood(page))).toBeDefined()
      const { x, y } = middle(now!)
      await watchPress(page, { x, y })
      await page.waitForFunction((at) => performance.now() >= at, said + 1_500)
      await page.touchscreen.tap(x, y)
      expect(await pressMet(page), `a tap at ${x}, ${y}`).toBe('the button')
      await page.waitForTimeout(LONG_CHECK_MS + PAST_EVERY_WAIT)
      expect(await sent(page)).toEqual([100])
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
