import { expect, test, type Page } from '@playwright/test'
import { ARTICLE, ARTICLE_PATH, TITLE } from './fixtures/read/article'

// The article's own tip bar, built with the first-tip path and the wallet
// tip on (e2e/fixtures/read, READ_FIXTURE_FIRST_TIP=1 and
// READ_FIXTURE_WALLET_TIP=1). A first tip for another article ended unsent
// while no article bar was shown; this bar says it.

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

test('a late first tip stays blocked until confirmation arrives', async ({
  page,
}, info) => {
  await page.clock.install()
  await page.addInitScript((articleId) => {
    // The signed-in reader in the article fixture (convex-react.ts).
    const payload = btoa(JSON.stringify({ sub: 'u1|fixture-session' }))
    localStorage.setItem('__convexAuthJWT_fixture', `x.${payload}.y`)
    localStorage.setItem(
      'qt:first-tip:started',
      JSON.stringify({
        id: 'first-tip',
        articleId,
        user: 'u1',
        at: Date.now(),
        held: { requestId: 'press', until: Date.now() + 600_000 },
      })
    )
  }, ARTICLE._id)
  let accepted = false
  await page.route('**/fixture/api/query', (route) => {
    expect(route.request().postDataJSON().path).toBe('firstTips:state')
    return route.fulfill({
      json: {
        status: 'success',
        value: { status: accepted ? 'accepted' : 'held', lifeMs: 0 },
      },
    })
  })
  await page.goto(`${ARTICLE_PATH}?run=${info.testId}`)
  await expect(bar(page)).toContainText('Your first tip is still on its way.')
  await page.clock.fastForward(66_000)
  await expect(bar(page)).toContainText(
    'Still waiting for confirmation. No need to send again.'
  )
  expect(
    await page.evaluate(() => localStorage.getItem('qt:first-tip:started'))
  ).toContain('press')
  accepted = true
  await page.clock.fastForward(30_000)
  await expect(
    page
      .locator('.qt-toasts')
      .getByText('Your first tip was sent.', { exact: true })
  ).toBeVisible()
  expect(
    await page.evaluate(() => localStorage.getItem('qt:first-tip:started'))
  ).toBeNull()
})

test('a second tab follows the held request after its owner closes', async ({
  page,
  context,
}, info) => {
  await page.goto(`${ARTICLE_PATH}?run=${info.testId}-owner`)
  await page.evaluate(async (articleId) => {
    await new Promise<void>((ready) => {
      void navigator.locks.request('quilltip:first-tip', async () => {
        const payload = btoa(JSON.stringify({ sub: 'u1|fixture-session' }))
        localStorage.setItem('__convexAuthJWT_fixture', `x.${payload}.y`)
        localStorage.setItem(
          'qt:first-tip:started',
          JSON.stringify({
            id: 'first-tip',
            articleId,
            user: 'u1',
            at: Date.now(),
            askedAt: Date.now(),
            held: { requestId: 'original-press', until: Date.now() + 600000 },
          })
        )
        ready()
        await new Promise(() => {})
      })
    })
  }, ARTICLE._id)
  const other = await context.newPage()
  const calls: string[] = []
  await other.route('**/fixture/api/**', (route) => {
    const { path, args } = route.request().postDataJSON()
    calls.push(path)
    expect(path).toBe('firstTips:state')
    expect(JSON.stringify(args)).toContain('original-press')
    return route.fulfill({
      json: { status: 'success', value: { status: 'accepted' } },
    })
  })
  await other.goto(`${ARTICLE_PATH}?run=${info.testId}-observer`)
  await expect(
    other.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  expect(calls).toEqual([])
  await page.close()
  await expect(
    other
      .locator('.qt-toasts')
      .getByText('Your first tip was sent.', { exact: true })
  ).toBeVisible({ timeout: 10000 })
  expect(calls).toEqual(['firstTips:state'])
  expect(
    await other.evaluate(() => localStorage.getItem('qt:first-tip:started'))
  ).toBeNull()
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
/** Whose line or article the button tips, or why the last press ended. */
const who = (page: Page) => bar(page).locator('.qt-read__who')
const LINE = 'Tomás Reyes wrote this line.'
const WHOLE = 'Tomás Reyes wrote this article.'
const NOT_MADE = 'No account was made. Nothing was sent.'
const receipt = (page: Page) => bar(page).locator('.qt-receipt')
const answer = (page: Page, how: 'make' | 'cancelled') =>
  page.evaluate((how) => {
    const { passkey } = window as unknown as { passkey: Passkey }
    if (how === 'make') passkey.make()
    else passkey.stop(how)
  }, how)
/** The ink on the line while its tip is asked for and sent. */
const ink = (page: Page) => page.locator('.qt-line-motion:not([data-lift])')

const PESOS = 'Two pesos to the boy who carried her bags.'
/** What the fixture's server was asked to send, and took. */
const sent = async (page: Page, run: string) => {
  const { requests, accepted } = (await (
    await page.request.get(`/api/tips?run=${run}`)
  ).json()) as { requests: number; accepted: unknown[] }
  return { requests, accepted }
}

/** A tap on the line about two pesos. */
async function tapPesos(page: Page) {
  const at = await page.evaluate(() => {
    const text = document.createRange()
    text.selectNodeContents(document.querySelectorAll('#read-body p')[1]!)
    const { top } = text.getClientRects()[0]!
    scrollBy({ top: top - 120, behavior: 'instant' })
    const line = text.getClientRects()[0]!
    return { x: line.left + 60, y: line.top + line.height / 2 }
  })
  await page.touchscreen.tap(at.x, at.y)
}

/** The article signed out, with nothing chosen. */
async function signedOut(page: Page, run: string, query = '') {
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
  await expect(who(page)).toHaveText(WHOLE)
}

/** Then a line chosen, and its press made ready. */
async function cold(page: Page, run: string, query = '') {
  await signedOut(page, run, query)
  await tapPesos(page)
  await expect(who(page)).toHaveText(LINE)
  await expect(tip(page)).toHaveAccessibleName('Tip Tomás $1')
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
    'Practice money on Stellar testnet, no cash value. A passkey makes your account, on these Terms.'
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

  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
  await expect(receipt(page)).toContainText(
    'Practice money on testnet, no cash value.'
  )
  // The line is marked over it, so the receipt does not say it again.
  await expect(receipt(page).locator('blockquote')).toHaveCount(0)
  await expect(
    receipt(page).getByRole('button', { name: 'Share this line' })
  ).toBeVisible()
  expect((await passkey(page)).asked).toBe(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

/** The challenges asked of the server, and whether the browser still counted
 * the tap at each passkey asked for. */
const asks = (page: Page) =>
  page.evaluate(() => {
    const { prepared, active } = (
      window as unknown as {
        passkey: { prepared: number; active: boolean[] }
      }
    ).passkey
    return { prepared, active }
  })

test('a signed-out press with no line chosen asks for the passkey on that tap, and tips the article', async ({
  page,
}, info) => {
  // As far as a phone's network may be from the server.
  await signedOut(page, info.testId, '&prepareMs=600')
  // Reading the page costs the server nothing.
  await page.waitForTimeout(800)
  expect(await asks(page)).toEqual({ prepared: 0, active: [] })
  const height = (await bar(page).boundingBox())!.height
  await tip(page).tap()
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await bar(page).boundingBox())!.height).toBe(height)
  // The press is the article's: a line touched meanwhile does not take it.
  await tapPesos(page)
  await expect(who(page)).toHaveText(WHOLE)

  // Closed: the bar says so, with the same button, good for another press.
  await answer(page, 'cancelled')
  await expect(who(page)).toHaveText(NOT_MADE)
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
  await tip(page).tap()
  await expect
    .poll(() => asks(page))
    .toEqual({ prepared: 1, active: [true, true] })
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  const { accepted } = await sent(page, info.testId)
  expect(accepted).toMatchObject([{ cents: 100 }])
  expect(JSON.stringify(accepted)).not.toContain(PESOS)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a press with no line whose challenge is late: the sheet takes it over', async ({
  page,
}, info) => {
  await signedOut(page, info.testId, '&prepareMs=6000')
  await tip(page).tap()
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  const sheet = page.getByRole('dialog')
  await expect(sheet).toBeVisible({ timeout: 10_000 })
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
  expect((await asks(page)).active).toEqual([])
  // On the same challenge, with a tap of its own.
  await sheet.getByRole('button', { name: 'Create a passkey and tip $1' }).tap()
  await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
})

test('signed out, the bar is one line, one button at $1 and what a press agrees to', async ({
  page,
}, info) => {
  await cold(page, info.testId)
  // One price: no amounts to choose before a first tip.
  await expect(bar(page).getByRole('radio')).toHaveCount(0)
  await expect(bar(page).getByRole('button', { name: /^Keep/ })).toHaveCount(0)
  await expect(bar(page).getByRole('button', { name: /^Share/ })).toHaveCount(0)
  await expect(
    bar(page).getByRole('link', { name: 'Terms', exact: true })
  ).toHaveAttribute('href', '/terms')
  for (const name of ['I have an account', 'Use a wallet'])
    await expect(
      bar(page).getByText(name, { exact: true }).filter({ visible: true })
    ).toBeInViewport({ ratio: 1 })
  // Keeping and sharing the line are on the page, after the title.
  const keep = page
    .getByRole('button', { name: /^Keep/ })
    .filter({ visible: true })
  await expect(keep).toHaveCount(1)
  // Said once, and the whole bar keeps under half of the screen.
  await expect(page.getByText(/testnet/).filter({ visible: true })).toHaveCount(
    1
  )
  const { height } = (await bar(page).boundingBox())!
  expect(height).toBeLessThanOrEqual(page.viewportSize()!.height / 2)
  // With the line let go, the same bar is for the article.
  await page.keyboard.press('Escape')
  await expect(who(page)).toHaveText(WHOLE)
  await expect(tip(page)).toHaveAccessibleName('Tip Tomás $1')
  expect((await bar(page).boundingBox())!.height).toBe(height)
})

test('"Use a wallet" opens the wallet sheet, and no passkey is asked for', async ({
  page,
}, info) => {
  await cold(page, info.testId)
  await bar(page).locator('[data-wallet-tip-action]').tap()
  await expect(page.locator('[data-wallet-tip]')).toBeVisible()
  expect((await passkey(page)).asked).toBe(0)
})

test('"Sent $1" stands on the button before the receipt rises over the bar', async ({
  page,
}, info) => {
  await cold(page, info.testId)
  // What each frame shows, from the press on.
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { seen })
    const look = () => {
      // The one shown: the signed-out button, then the new reader's own.
      const button = [
        ...document.querySelectorAll<HTMLElement>(
          '.qt-read__when :is(.qt-read__signin, .qt-tip__button)'
        ),
      ].find((node) => node.getBoundingClientRect().height)
      const drawn = document.querySelectorAll(
        '.qt-line-motion:not([data-lift])'
      ).length
      const now = document.querySelector('.qt-receipt')
        ? 'receipt'
        : button
          ? button.textContent!.replace(/\s+/g, ' ').trim()
          : 'no button'
      const line = `${now} | ink ${drawn}`
      if (seen.at(-1) !== line) seen.push(line)
      requestAnimationFrame(look)
    }
    look()
  })
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await expect(ink(page)).toHaveCount(1)
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toBeVisible({
    timeout: 15_000,
  })
  const seen = await page.evaluate(
    () => (window as unknown as { seen: string[] }).seen
  )
  const words = seen.map((line) => line.split(' | ')[0]!)
  expect(words).not.toContain('no button')
  expect(words[words.indexOf('receipt') - 1]).toBe('Sent $1')
  // Drawn at the press and kept to the end: never put down and drawn again.
  const drawn = seen.map((line) => line.endsWith('ink 1'))
  const first = drawn.indexOf(true)
  const last = words.indexOf('Sent $1')
  expect(first).toBeGreaterThan(-1)
  expect(drawn.slice(first, last)).not.toContain(false)
})

test('with less motion asked for, the receipt comes at once', async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await cold(page, info.testId)
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toBeVisible({
    timeout: 15_000,
  })
  expect(
    await receipt(page).evaluate((el) => getComputedStyle(el).transform)
  ).toBe('none')
})

for (const colorScheme of ['light', 'dark'] as const)
  test(`the words stay readable on the ink while the tip is sent: ${colorScheme}`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    await cold(page, info.testId)
    await tip(page).tap()
    await expect(ink(page)).toHaveCount(1)
    await page.waitForTimeout(600)
    const ratios = await page.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d', {
        willReadFrequently: true,
      })!
      const light = (color: string) => {
        ctx.clearRect(0, 0, 1, 1)
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => {
          const c = v / 255
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
      }
      const words = light(
        getComputedStyle(
          document.querySelector(
            '#read-body mark.qt-mark[data-state~="chosen"]'
          )!
        ).color
      )
      return [...document.querySelectorAll('.qt-line-motion > *')]
        .map((part) => getComputedStyle(part).backgroundColor)
        .filter((color) => !/(, ?0\)|\/ ?0\)|transparent)$/.test(color))
        .map((color) => {
          const behind = light(color)
          return (
            (Math.max(words, behind) + 0.05) / (Math.min(words, behind) + 0.05)
          )
        })
    })
    expect(ratios.length).toBeGreaterThan(0)
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5)
  })

test('a passkey the reader closes sends nothing, says so in the bar, and the same button asks again', async ({
  page,
}, info) => {
  await cold(page, info.testId)
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await answer(page, 'cancelled')
  await expect(who(page)).toHaveText(NOT_MADE)
  await expect(tip(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
  await expect(ink(page)).toHaveCount(0)
  await expect(receipt(page)).toHaveCount(0)
  // No sheet comes over the line, which is still chosen.
  await page.waitForTimeout(600)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('mark.qt-mark[data-state~="chosen"]')).toHaveCount(
    1
  )
  await tip(page).tap()
  await expect
    .poll(() => passkey(page))
    .toEqual({ asked: 2, inTap: [true, true] })
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
})

test('a press right after a closed passkey waits for the next challenge, then asks again on that tap', async ({
  page,
}, info) => {
  await cold(page, info.testId, '&nextMs=1200')
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  await answer(page, 'cancelled')
  await expect(who(page)).toHaveText(NOT_MADE)
  await tip(page).tap()
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect
    .poll(() => asks(page))
    .toEqual({ prepared: 1, active: [true, true] })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  expect(await sent(page, info.testId)).toMatchObject({
    accepted: [{ cents: 100, target: { passage: { text: PESOS } } }],
  })
})

test('a line pressed before its challenge is here: the same tap asks for the passkey', async ({
  page,
}, info) => {
  await cold(page, info.testId, '&prepareMs=1500')
  await tip(page).tap()
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await answer(page, 'cancelled')
  await expect(who(page)).toHaveText(NOT_MADE)
})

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

const WAITING = 'Getting ready. Press again to stop.'
/** Long enough for the press's wait to have ended, had it gone on. */
const PAST_THE_WAIT = 4_600

test('a press that waits for its challenge says so, with its way out, in the bar', async ({
  page,
}, info) => {
  await signedOut(page, info.testId, '&prepareMs=3000')
  const height = (await bar(page).boundingBox())!.height
  await tip(page).tap()
  await expect(who(page)).toHaveText(WAITING)
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect(
    page.getByRole('status').filter({ hasText: WAITING })
  ).toHaveCount(1)
  expect((await bar(page).boundingBox())!.height).toBe(height)
  await page.screenshot({ path: info.outputPath('waiting.png') })
  // The challenge comes: the same tap asks for the passkey.
  await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
  await expect(who(page)).toHaveText(WHOLE)
})

for (const [how, stop] of [
  [
    'a second press',
    async (page: Page) => {
      // Past a double tap: a press of its own.
      await page.waitForTimeout(600)
      await tip(page).tap()
    },
  ],
  ['Escape', (page: Page) => page.keyboard.press('Escape')],
] as const)
  test(`${how} while the press waits ends the wait: nothing asked, nothing sent`, async ({
    page,
  }, info) => {
    await signedOut(page, info.testId, '&prepareMs=2000')
    await tip(page).tap()
    await expect(who(page)).toHaveText(WAITING)
    await stop(page)
    await expect(who(page)).toHaveText(NOT_MADE)
    await expect(tip(page)).not.toHaveAttribute('aria-busy')
    await page.waitForTimeout(PAST_THE_WAIT)
    expect((await asks(page)).active).toEqual([])
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await sent(page, info.testId)).toMatchObject({ accepted: [] })
    // The same button asks again, on its own tap.
    await tip(page).tap()
    await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
  })

test('a double tap while the press waits is one press: it still waits, then asks on that tap', async ({
  page,
}, info) => {
  await signedOut(page, info.testId, '&prepareMs=1500')
  await tapTwice(page)
  await expect(who(page)).toHaveText(WAITING)
  await expect(tip(page)).toHaveAttribute('aria-busy', 'true')
  await expect.poll(() => asks(page)).toEqual({ prepared: 1, active: [true] })
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('the page changes while the press waits: its wait ends, with no passkey, sheet or words for it', async ({
  page,
}, info) => {
  await signedOut(page, info.testId, '&prepareMs=2000')
  await tip(page).tap()
  await expect(who(page)).toHaveText(WAITING)
  // The app's own navigation: the address changes, the bar stays.
  await page.evaluate(() => history.pushState(null, '', '/tomas'))
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
  await expect(who(page)).not.toHaveText(WAITING)
  await expect(who(page)).not.toHaveText(NOT_MADE)
  await page.waitForTimeout(PAST_THE_WAIT)
  expect((await asks(page)).active).toEqual([])
  await expect(page.getByRole('dialog')).toHaveCount(0)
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
  // The sheet goes, and the bar says it; nothing was sent.
  await expect(sheet).toHaveCount(0)
  await expect(who(page)).toHaveText(NOT_MADE)
  await expect(tip(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(tip(page)).not.toHaveAttribute('aria-busy')
  expect(await sent(page, info.testId)).toEqual({ requests: 0, accepted: [] })
})

test('"Try again" after a press on something else sends the tip the sheet names', async ({
  page,
}, info) => {
  // Its first challenge is late, so the press on the line opens the sheet.
  await cold(page, info.testId, '&prepareMs=6000&laterMs=60')
  await tip(page).tap()
  const sheet = page.getByRole('dialog')
  await expect(sheet).toContainText(PESOS, { timeout: 10_000 })
  await sheet.getByRole('button', { name: 'Create a passkey and tip $1' }).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  const again = sheet.getByRole('button', { name: 'Try again' })
  await expect(again).toBeVisible({ timeout: 12_000 })
  // Closed with the passkey still up; then the line let go, and the article's
  // own tip pressed.
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await page.waitForTimeout(600)
  await page.keyboard.press('Escape')
  await expect(who(page)).toHaveText(WHOLE)
  await page.waitForTimeout(600)
  await tip(page).tap()
  // The passkey that is up is the line's, and the sheet says so.
  await expect(sheet).toContainText(PESOS)
  await again.tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(2)
  await expect(sheet).toContainText(PESOS)
  await answer(page, 'make')
  await expect
    .poll(async () => (await sent(page, info.testId)).accepted, {
      timeout: 15_000,
    })
    .toMatchObject([{ cents: 100, target: { passage: { text: PESOS } } }])
})

test('a line chosen while the article’s tip is under way: the bar says it was not sent, and nothing is, then or after a reload', async ({
  page,
}, info) => {
  // Its challenge is late, so the press opens the sheet.
  await signedOut(page, info.testId, '&prepareMs=6000')
  await tip(page).tap()
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('button', { name: 'Create a passkey and tip $1' }).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  // The sheet closed with the passkey still up, then a line chosen.
  await expect(sheet).toContainText('Look for a passkey prompt', {
    timeout: 12_000,
  })
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await page.waitForTimeout(600)
  await tapPesos(page)
  await expect(who(page)).toHaveText(LINE)
  await answer(page, 'make')
  await expect(bar(page)).toContainText(
    'Your account is ready. The tip was not sent.',
    { timeout: 15_000 }
  )
  const nothing = async () => {
    // Longer than a tip waits to be taken up.
    await page.waitForTimeout(2_000)
    expect(await sent(page, info.testId)).toEqual({ requests: 0, accepted: [] })
    expect(
      await page.evaluate(() =>
        [localStorage, sessionStorage].flatMap((kept) =>
          Object.entries({ ...kept }).filter(
            ([key, value]) =>
              /first-?tip|intent|outbox/i.test(key) &&
              /"(amount|cents)"/.test(String(value))
          )
        )
      )
    ).toEqual([])
  }
  await nothing()
  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await nothing()
})

for (const [name, width, height, size] of [
  ['a phone on its side at 200% text', 740, 360, '200%'],
  ['a phone at 200% page zoom', 195, 422, '100%'],
] as const)
  test(`${name}: after a closed passkey the bar, its sentence and its button are in view`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height })
    await page.addInitScript((size) => {
      addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = size
      })
    }, size)
    await cold(page, info.testId)
    await expect(bar(page)).toHaveAttribute('data-in-flow', '')
    await tip(page).scrollIntoViewIfNeeded()
    await page.waitForTimeout(500)
    await tip(page).tap()
    await expect.poll(async () => (await passkey(page)).asked).toBe(1)
    await answer(page, 'cancelled')
    await expect(who(page)).toHaveText(NOT_MADE)
    // Longer than a move of the page takes.
    await page.waitForTimeout(900)
    // Every line of each, with nothing over it (the page's header is).
    for (const part of [who(page), tip(page)]) {
      await expect(part).toBeInViewport({ ratio: 1 })
      expect(
        await part.evaluate((el) => {
          const words = document.createRange()
          words.selectNodeContents(el)
          return [...words.getClientRects()]
            .filter((line) => line.width > 1 && line.height > 1)
            .filter((line) => {
              const top = document.elementFromPoint(
                line.left + line.width / 2,
                line.top + line.height / 2
              )
              return !top || !el.contains(top)
            }).length
        })
      ).toBe(0)
    }
  })

test('after a double tap and a closed passkey, the next tip is for what the bar names', async ({
  page,
}, info) => {
  await cold(page, info.testId)
  await tapTwice(page)
  await expect.poll(async () => (await passkey(page)).asked).toBe(1)
  // The reader looks at the passkey sheet: whatever the second tap asked for
  // has come by the time it is closed.
  await page.waitForTimeout(1_000)
  await answer(page, 'cancelled')
  await expect(who(page)).toHaveText(NOT_MADE)

  // The line let go: the article's own tip.
  await page.waitForTimeout(600)
  await page.keyboard.press('Escape')
  await expect(who(page)).toHaveText(WHOLE)
  await tip(page).tap()
  await expect.poll(async () => (await passkey(page)).asked).toBe(2)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await answer(page, 'make')
  await expect(receipt(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes',
    { timeout: 15_000 }
  )
  // For the article, not the line of the press before.
  await expect(
    receipt(page).getByRole('button', { name: 'Share article' })
  ).toBeVisible()
})

test('many lines chosen, one challenge asked for', async ({ page }, info) => {
  await cold(page, info.testId)
  const lines = page.locator('#read-body p')
  for (let n = 0; n < 4; n++) {
    await page.keyboard.press('Escape')
    await expect(who(page)).toHaveText(WHOLE)
    const at = await lines.nth(1).evaluate((p) => {
      const text = document.createRange()
      text.selectNodeContents(p)
      const line = text.getClientRects()[0]!
      return { x: line.left + 60, y: line.top + line.height / 2 }
    })
    await page.touchscreen.tap(at.x, at.y)
    await expect(who(page)).toHaveText(LINE)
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
  ['its challenge does not come', '&prepareMs=60000'],
  ['there is no practice money now', '&gift=none'],
] as const)
  test(`a signed-out press when ${name}: the sheet answers it, and no passkey is asked for`, async ({
    page,
  }, info) => {
    await cold(page, info.testId, query)
    await tip(page).tap()
    // A challenge that may still come is waited for first.
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 10_000 })
    expect((await passkey(page)).asked).toBe(0)
  })
