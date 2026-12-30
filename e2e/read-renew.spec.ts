import { expect, test, type Locator, type Page } from '@playwright/test'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
import type { NewKeyLog } from './fixtures/newKey'
import { ARTICLE_PATH, LINES, TITLE } from './fixtures/read/article'
import { VIDEO_HOST } from './helpers/articleBar'
import { FONTS, setInAWideFont } from './helpers/wideFont'

// The article's own tip bar, built with the first-tip path on
// (e2e/fixtures/read, READ_FIXTURE_FIRST_TIP=1), for a signed-in passkey
// reader whose phone holds no live key for their practice money. A press
// the practice money covers asks for this phone's key with no sheet, then
// sends that one tip (e2e/fixtures/read/practiceKey.ts answers the key
// request; the fixture server accepts the tip). Every other account keeps
// its own press. Real taps only, on what is visible.

let run = ''
test.beforeEach(async ({ context }, info) => {
  run = `${info.project.name}-${info.testId}-${Date.now()}`
  await context.route(VIDEO_HOST, (route) => route.abort())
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

// Practice money again on such a phone (`refill=`, ./fixtures/read/payments):
// all of it is tipped, so no press can send, and where the server offers more
// with a new key, one press in the line's place asks for it.
const SPENT = `${RENEWING.replace('key=expired', 'key=none')}&practiceLeft=0`
const GET = 'Get practice money'
const SPENT_LINE =
  'Your practice money is spent. Adding your own money comes later.'

type RefillPage = {
  refillAsks: string[]
  answerRefill(): void
  landMoney(): void
  readKey(): void
  answerKind(): void
  setOffer(next: null): void
  newKey: NewKeyLog
}
/** Something the money layer does by itself, with no press on the page. */
const itself = (
  page: Page,
  what: 'answerRefill' | 'landMoney' | 'readKey' | 'answerKind'
) => page.evaluate((what) => (window as unknown as RefillPage)[what](), what)
/** What the presses did: the passkey's prompts (true: inside its tap), and
 * the offer each ask was for. */
const refills = (page: Page) =>
  page.evaluate(() => {
    const { newKey, refillAsks } = window as unknown as RefillPage
    return { prompts: newKey.prompts, asks: refillAsks }
  })
const dockLine = (page: Page) =>
  dock(page).locator('.qt-read__control .qt-read__dock-line').filter({
    visible: true,
  })

/** A tap on the sentence with `needle`, in the middle of the screen. */
async function tapLine(page: Page, needle: string) {
  const at = () =>
    page.evaluate((needle) => {
      const walker = document.createTreeWalker(
        document.getElementById('read-body')!,
        NodeFilter.SHOW_TEXT
      )
      while (walker.nextNode()) {
        const node = walker.currentNode as Text
        const from = node.data.indexOf(needle)
        if (from < 0) continue
        const range = document.createRange()
        range.setStart(node, from)
        range.setEnd(node, from + 1)
        const { left, top, height } = range.getBoundingClientRect()
        return { x: left + 2, y: top + height / 2 }
      }
      throw new Error(`Not in the body: ${needle}`)
    }, needle)
  await page.evaluate(
    (by) => window.scrollBy({ top: by - innerHeight / 2, behavior: 'instant' }),
    (await at()).y
  )
  let last = -1
  await expect
    .poll(
      async () => {
        const { y } = await at()
        const still = y === last
        last = y
        return still
      },
      { intervals: [100] }
    )
    .toBe(true)
  const { x, y } = await at()
  await page.touchscreen.tap(x, y)
}

/** Every state the bar's control and the chosen line are drawn in from now
 * on, in order: the page's own record, so none is missed between looks. */
const recordBar = (page: Page) =>
  page.evaluate(() => {
    const drawn: string[] = []
    const look = () => {
      const control = [
        ...document.querySelectorAll<HTMLElement>(
          '.qt-read__control button, .qt-read__control .qt-read__dock-line'
        ),
      ].find((el) => el.checkVisibility())
      const chosen = document.querySelector(
        '.qt-read__tick[data-kind="chosen"]'
      )
      const now = [
        control?.getAttribute('aria-label') ||
          control?.textContent?.trim() ||
          'nothing',
        control?.getAttribute('aria-busy') === 'true' ? 'busy' : 'idle',
        chosen ? 'line' : 'no line',
      ].join(' | ')
      if (drawn.at(-1) !== now) drawn.push(now)
    }
    look()
    new MutationObserver(look).observe(document.body, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    })
    Object.assign(window, { drawnStates: drawn })
  })
const barDrawn = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { drawnStates: string[] }).drawnStates
  )

test('a new phone with the practice money spent: one press opens the passkey and brings it here, the bar and the place stay, and the same line is tipped', async ({
  page,
}) => {
  await open(page, `${SPENT}&new-key&refill=slow&figures=slow`)
  await tapLine(page, 'person next to')
  const get = dockButton(page, GET)
  const { x, y } = await middle(get)
  const scrolled = await page.evaluate(() => scrollY)
  await recordBar(page)
  await page.touchscreen.tap(x, y)
  // The passkey's sign-in gave the page a new session, whose figures are not
  // here: what the reader saw stays, and a second tap does nothing.
  await expect
    .poll(() => refills(page))
    .toEqual({ prompts: [true], asks: ['offer-1'] })
  await page.touchscreen.tap(x, y)
  await page.evaluate(() =>
    (window as unknown as RefillPage).newKey.answerFigures()
  )
  await itself(page, 'answerRefill')
  const tip = dockButton(page, 'Tip this line $1')
  await expect(tip).toBeVisible()
  expect(await barDrawn(page)).toEqual([
    `${GET} | idle | line`,
    `${GET} | busy | line`,
    'Tip this line $1 | idle | line',
  ])
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
  expect(await refills(page)).toEqual({ prompts: [true], asks: ['offer-1'] })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await accepted(page)).toBe(0)
  // The button came by itself: it takes a press once that moment is over.
  await page.waitForTimeout(SELF_CLOSE_HOLD_MS)
  await tap(page, tip)
  await expect(dock(page)).toContainText('Sent', { timeout: 10_000 })
  expect(await accepted(page)).toBe(1)
})

test('a line chosen with the practice money spent: the way to more stays, and a tip button comes only after its press', async ({
  page,
}) => {
  await open(page, `${SPENT}&new-key&refill=ok`)
  const get = dockButton(page, GET)
  await expect(get).toBeVisible()
  await recordBar(page)
  await tapLine(page, 'person next to')
  await expect
    .poll(async () => (await barDrawn(page)).at(-1))
    .toBe(`${GET} | idle | line`)
  await tap(page, get)
  await expect(dockButton(page, 'Tip this line $1')).toBeVisible()
  const drawn = await barDrawn(page)
  expect(drawn.slice(0, 3)).toEqual([
    `${GET} | idle | no line`,
    `${GET} | idle | line`,
    `${GET} | busy | line`,
  ])
  expect(drawn.filter((state) => state.startsWith('Tip'))).toEqual([
    'Tip this line $1 | idle | line',
  ])
})

test('a closed passkey prompt leaves the same button for the same line, with the focus, and says nothing', async ({
  page,
}) => {
  await open(page, `${SPENT}&new-key&refill=ok&prompt=closed-once`)
  await tapLine(page, 'person next to')
  const get = dockButton(page, GET)
  await get.focus()
  await recordBar(page)
  await page.keyboard.press('Enter')
  await expect
    .poll(() => barDrawn(page))
    .toEqual([
      `${GET} | idle | line`,
      `${GET} | busy | line`,
      `${GET} | idle | line`,
    ])
  await expect(get).toBeFocused()
  expect(await refills(page)).toEqual({ prompts: [true], asks: [] })
  await expect(page.locator('.qt-read__said')).toHaveText('')
  // The next press opens it again.
  await page.keyboard.press('Enter')
  await expect(dockButton(page, 'Tip this line $1')).toBeFocused()
  expect(await refills(page)).toEqual({
    prompts: [true, true],
    asks: ['offer-1'],
  })
  expect(await accepted(page)).toBe(0)
})

test('a new phone is offered more practice money where the bar has no tip to send and nowhere else, and no passkey is made ready before', async ({
  page,
}) => {
  const challenges = () =>
    page.evaluate(() => (window as unknown as RefillPage).newKey.challenges)
  // The server offers none, or this browser's keys are not read.
  for (const query of [
    SPENT,
    `${SPENT.replace('practiceKey=none', 'practiceKey=unread')}&refill=ok`,
  ]) {
    await open(page, `${query}&new-key`)
    await expect(dockLine(page)).toHaveText(SPENT_LINE)
    await expect(dockButton(page, GET)).toHaveCount(0)
    expect(await challenges(), query).toBe(0)
  }
  // An offer that ends while the reader is on its button: the line takes the
  // place and the focus.
  await open(page, `${SPENT}&new-key&refill=ok`)
  await dockButton(page, GET).focus()
  await expect.poll(challenges).toBe(1)
  await page.evaluate(() => (window as unknown as RefillPage).setOffer(null))
  await expect(dockLine(page)).toHaveText(SPENT_LINE)
  await expect(dockLine(page)).toBeFocused()
  // Less than a gift is left and it covers the tip: the tip, though the
  // server offers more.
  await open(
    page,
    `${SPENT.replace('practiceLeft=0', 'practiceLeft=300')}&new-key&refill=ok`
  )
  await expect(dockButton(page, 'Tip Tomás $1')).toBeVisible()
  await expect(dockButton(page, GET)).toHaveCount(0)
  await page.waitForTimeout(500)
  expect(await challenges()).toBe(0)
  expect(await refills(page)).toEqual({ prompts: [], asks: [] })
})

for (const by of ['a tap', 'a key'] as const)
  test(`practice money that lands by itself on a new phone: ${by} meant for the control before the tip button sends no tip`, async ({
    page,
  }) => {
    await page.clock.install()
    await open(page, `${SPENT}&refill=ok&renew=ok`)
    const get = dockButton(page, GET)
    await get.focus()
    const { x, y } = await middle(get)
    const tip = dockButton(page, 'Tip Tomás $1')
    const press = async () => {
      if (by === 'a tap') return page.touchscreen.tap(x, y)
      await expect(tip).toBeFocused()
      await page.keyboard.press('Enter')
    }
    const nothing = async () => {
      await expect(tip).not.toHaveAttribute('aria-busy', 'true')
      expect({
        asks: await keyAsks(page),
        tips: await accepted(page),
      }).toEqual({ asks: 0, tips: 0 })
    }
    // The page's clock stands, so each press is at its own time in the hold
    // on any machine.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
    // Another phone got it: this one has no key for it, and its tip goes
    // through the key step.
    await itself(page, 'landMoney')
    await expect(tip).toBeVisible()
    await press()
    await page.clock.runFor(SELF_CLOSE_HOLD_MS - 100)
    await press()
    await nothing()
    // The tap that the hold took and the next are one gesture for 400 ms.
    await page.clock.runFor(100 + 400)
    await nothing()
    // The moment is over: one press, one key, one tip.
    await page.clock.resume()
    await press()
    await expect(dock(page)).toContainText('Sent', { timeout: 10_000 })
    expect({ asks: await keyAsks(page), tips: await accepted(page) }).toEqual({
      asks: 1,
      tips: 1,
    })
  })

test('a browser that cannot keep a key is not offered practice money: the line alone, and no passkey prompt', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const { subtle } = crypto
    const generateKey = subtle.generateKey.bind(subtle) as (
      ...a: unknown[]
    ) => Promise<unknown>
    subtle.generateKey = ((algorithm: AlgorithmIdentifier, ...rest: never[]) =>
      (typeof algorithm === 'string' ? algorithm : algorithm.name) === 'Ed25519'
        ? Promise.reject(new DOMException('No Ed25519', 'NotSupportedError'))
        : generateKey(algorithm, ...rest)) as typeof subtle.generateKey
  })
  await open(page, `${SPENT}&new-key&refill=ok`)
  await expect(page.locator('.qt-read__dock-row')).toHaveAttribute(
    'data-key-hold',
    'no'
  )
  await expect(dockLine(page)).toHaveText(SPENT_LINE)
  await expect(dockButton(page, GET)).toHaveCount(0)
  expect(await refills(page)).toEqual({ prompts: [], asks: [] })
})

test('the tip button that stood from the first paint takes a press at once when the account’s kind answers', async ({
  page,
}) => {
  // The page's own clock stands from its start: a hold would not end.
  await page.addInitScript(() => {
    performance.now = () => 1
  })
  await open(page, `${RENEWING}&kind=late&renew=ok`)
  // Its line is empty, and busy.
  await expect(
    dock(page).locator('.qt-read__dock-line[aria-busy="true"]')
  ).toBeAttached()
  await itself(page, 'answerKind')
  await tap(page, dockButton(page, 'Tip Tomás $1'))
  await expect(dock(page)).toContainText('Sent', { timeout: 10_000 })
  expect(await accepted(page)).toBe(1)
})

// A line is chosen by a tap on it, and the button under the text then tips that
// line. Until the bar has the line, it cancels every press in it.
/** A point on `words` in the text, brought well above the bar. */
const pointOn = (page: Page, words: string) =>
  page.evaluate((words) => {
    const text = document.createTreeWalker(
      document.getElementById('read-body')!,
      NodeFilter.SHOW_TEXT
    )
    while (text.nextNode()) {
      const node = text.currentNode as Text
      const from = node.data.indexOf(words)
      if (from < 0) continue
      const range = document.createRange()
      range.setStart(node, from)
      range.setEnd(node, from + words.length)
      scrollBy({
        top: range.getClientRects()[0]!.top - 200,
        behavior: 'instant',
      })
      const { left, top, height } = range.getClientRects()[0]!
      return { x: left + 12, y: top + height / 2 }
    }
    throw new Error(`not in the text: ${words}`)
  }, words)
/** The tips the server took: the line of each, and its amount. */
async function tipped(page: Page) {
  const response = await page.request.get(`/api/tips?run=${run}`)
  const { accepted } = (await response.json()) as {
    accepted: { cents: number; target: { passage?: { text: string } } }[]
  }
  return accepted.map(({ cents, target }) => [target.passage?.text, cents])
}

test('the bar names a tapped line before the page takes another task', async ({
  page,
}) => {
  await open(page, '')
  await expect(dockButton(page, 'Tip Tomás $1')).toBeVisible()
  const at = await pointOn(page, LINES.gate)
  const names = await page.evaluate(async ({ x, y }) => {
    const line = document.elementFromPoint(x, y)!
    const how = { clientX: x, clientY: y, bubbles: true, cancelable: true }
    const press = { ...how, pointerId: 1, isPrimary: true }
    line.dispatchEvent(new PointerEvent('pointerdown', press))
    line.dispatchEvent(new PointerEvent('pointerup', press))
    line.dispatchEvent(new MouseEvent('click', { ...how, detail: 1 }))
    // Microtasks only: no timer, no frame, so no press can come in here.
    for (let i = 0; i < 100; i++) await Promise.resolve()
    return [
      ...document.querySelectorAll<HTMLElement>('.qt-read__dock button'),
    ].flatMap((button) =>
      button.checkVisibility()
        ? [button.innerText.replace(/\s+/g, ' ').trim()]
        : []
    )
  }, at)
  expect(names).toContain('Tip this line $1')
  expect(names).not.toContain('Tip Tomás $1')
})

for (const chosen of ['no line', 'another line'] as const)
  for (const after of [0, 15, 30])
    test(`${chosen} chosen: a line is tapped, and ${after} ms later the button: one tip, for that line`, async ({
      page,
    }) => {
      await open(page, '')
      const before = chosen === 'no line' ? 'Tip Tomás $1' : 'Tip this line $1'
      if (chosen === 'another line') {
        const other = await pointOn(page, 'My money moves faster')
        await page.touchscreen.tap(other.x, other.y)
      }
      // Where the button is before the tap that chooses the line.
      const button = await middle(dockButton(page, before))
      await page.waitForTimeout(400)
      const at = await pointOn(page, LINES.gate)
      void page.touchscreen.tap(at.x, at.y)
      if (after) await new Promise((next) => setTimeout(next, after))
      await page.touchscreen.tap(button.x, button.y)
      await expect(dock(page)).toContainText('Sent', { timeout: 10_000 })
      await page.waitForTimeout(600)
      expect(await tipped(page)).toEqual([[LINES.gate, 100]])
      await expect(page.getByRole('dialog')).toHaveCount(0)
    })

for (const [font, wideFont] of FONTS)
  for (const [width, height, scale, what] of [
    [1440, 900, 100, 'button and its answer are'],
    [390, 844, 100, 'button and its answer are'],
    [320, 568, 100, 'button and its answer are'],
    // A line in the slot has two rows at any text size (read.css).
    [320, 568, 200, 'button is'],
  ] as const)
    test(`at ${width} by ${height} and ${scale}% text in ${font}, a new phone’s practice money ${what} whole`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      await page.addInitScript((scale) => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = `${scale}%`
        })
      }, scale)
      await open(page, `${SPENT}&refill=none`)
      if (wideFont) await setInAWideFont(page)
      const cut = (target: Locator) =>
        target.evaluate((el) => {
          const words = document.createRange()
          words.selectNodeContents(el)
          const inner = words.getBoundingClientRect()
          const box = el.getBoundingClientRect()
          const bar = el.closest('.qt-read__dock')!.getBoundingClientRect()
          return {
            words:
              inner.left < box.left - 1 ||
              inner.right > box.right + 1 ||
              inner.bottom > box.bottom + 1,
            screen:
              Math.round(bar.left) < 0 ||
              box.right > innerWidth ||
              box.bottom > innerHeight,
          }
        })
      const whole = { words: false, screen: false }
      const get = dockButton(page, GET)
      await expect.poll(() => cut(get)).toEqual(whole)
      await tap(page, get)
      await expect(dockLine(page)).toHaveText(
        'No answer came. Check your connection and try again.'
      )
      if (scale === 100)
        await expect.poll(() => cut(dockLine(page))).toEqual(whole)
    })
