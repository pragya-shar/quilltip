import { expect, test, type Locator, type Page } from '@playwright/test'
import { ARTICLE_PATH, LINES, TITLE } from './fixtures/read/article'
import {
  stillBox,
  tap,
  tapLine,
  tapWallet,
  VIDEO_HOST,
  wideFromTheStart,
} from './helpers/articleBar'
import { passkeysOffered } from './helpers/webAuthn'
import { FONTS, setInAWideFont } from './helpers/wideFont'
import { PENDING_KEY } from '../lib/walletTip/pending'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
import { WITH_PAGE_MS } from '../components/read/pageShown'

// Tip from wallet on the article's tip bar, built with it on
// (e2e/fixtures/read, READ_FIXTURE_WALLET_TIP=1 and READ_FIXTURE_FIRST_TIP=1). An emulated wallet and
// server (e2e/fixtures/read/walletTipLoader.ts) stand in for the wallet kit,
// Quilltip's backend and Stellar testnet; the flow, the bar and the kept tip
// are the real ones. One press and one wallet approval, said on the button:
// on its way until the server has verified it, then the receipt says it
// arrived; a declined approval sends nothing. The sheet only chooses a wallet.
// Real taps only, on what is visible, at phone widths.

let run = ''
test.beforeEach(async ({ context }, info) => {
  run = `${info.project.name}-${info.testId}-${Date.now()}`
  await context.route(VIDEO_HOST, (route) => route.abort())
})

async function open(
  page: Page,
  query = '',
  waitUntil: 'load' | 'domcontentloaded' = 'load'
) {
  await page.goto(`${ARTICLE_PATH}?run=${run}${query}`, { waitUntil })
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  // WebKit answers this only after the load event.
  if (waitUntil === 'load') await page.evaluate(() => document.fonts.ready)
}

const action = (page: Page) =>
  page.locator('[data-wallet-tip-action]').filter({ visible: true }).first()
const stands = (page: Page, phase: string) =>
  expect(action(page)).toHaveAttribute('data-wallet-tip-action', phase)
const dock = (page: Page) => page.locator('.qt-read__dock')
const reason = (page: Page) => page.locator('.qt-read__wallet .qt-tip__note')
const receipt = (page: Page) => page.locator('.qt-receipt')
const sheet = (page: Page) => page.locator('[data-wallet-tip]')
/** A newcomer's bar rests as one row until it is asked for: with no line
 * chosen, the row's own link opens it for the article. A bar too tall to
 * pin (large text) does not rest: it is open in the page already. */
async function openTheBar(page: Page) {
  // Once the bar has been placed (shell/dockMeasure.ts).
  await page.waitForTimeout(300)
  if ((await dock(page).getAttribute('data-in-flow')) !== null) return
  await tap(
    page,
    page
      .locator('.qt-read__rest')
      .getByRole('link', { name: 'Tip the article' })
  )
  await expect(dock(page)).toHaveAttribute('data-open', '')
}
/** A newcomer's way in: a link, which opens the choice of wallet. */
async function chooseAWallet(page: Page) {
  await expect(action(page)).toHaveText('Use a wallet')
  await tap(page, action(page))
  const row = sheet(page).getByRole('button', { name: /Varial/ })
  // At large text the rows are under the sheet's fold.
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await tapWallet(page, row)
}
const ink = (page: Page) => page.locator('.qt-line-motion')
const mine = (page: Page) =>
  page
    .locator('#read-body mark.qt-mark[data-state="mine"]')
    .filter({ hasText: LINES.pesos })
type Steer = { next: string; approvals: number; connects: number }
const wallet = (page: Page) =>
  page.evaluate(() => {
    const steer = (window as unknown as { __walletTip?: Steer }).__walletTip
    return {
      approvals: steer?.approvals ?? 0,
      connects: steer?.connects ?? 0,
    }
  })
const next = (page: Page, answer: string) =>
  page.evaluate((answer) => {
    ;(window as unknown as { __walletTip: Steer }).__walletTip = {
      next: answer,
      approvals: 0,
      connects: 0,
    }
  }, answer)
const declineNext = (page: Page) => next(page, 'decline')
/** The server verifies the sent payment on testnet. */
const verify = (page: Page) =>
  page.evaluate(() => localStorage.setItem('fixture.walletTip.verified', '1'))

/** Nothing in it (the page's wallet tip sheet, or a part named) runs off
 * the screen sideways. */
async function fitsWidth(target: Page | Locator) {
  const part = 'goto' in target ? sheet(target) : target
  const overflow = await part.evaluate((el) => {
    const width = document.documentElement.clientWidth
    return [...el.querySelectorAll<HTMLElement>('*')]
      .filter((child) => {
        const r = child.getBoundingClientRect()
        // The mark of a button with no room for it is moved out of sight, before
        // the start of its place (money.css). In part, or to the other side, it
        // counts.
        const nib = child.closest('.qt-tip__nib')?.getBoundingClientRect()
        const moved = !!nib && r.right <= nib.left
        return (
          r.width > 1 &&
          !moved &&
          !child.closest('.qt-visually-hidden') &&
          (r.left < -0.5 || r.right > width + 0.5)
        )
      })
      .map((child) => child.className || child.tagName)
  })
  expect(overflow).toEqual([])
}

test('no wallet yet: choose one, one approval, on its way, then arrived once verified', async ({
  page,
}) => {
  await open(page)
  await expect(action(page)).toHaveText('Tip Tomás $1 from wallet')
  await stands(page, 'idle')
  // The testnet line shows beside the figures.
  await expect(dock(page)).toContainText('testnet')
  await tap(page, action(page))

  await expect(sheet(page)).toContainText('$1 in testnet XLM to Tomás')
  await expect(sheet(page)).toContainText('Stellar testnet. No cash value.')
  await fitsWidth(sheet(page))
  await tapWallet(page, sheet(page).getByRole('button', { name: /Varial/ }))

  // The sheet was only for the choice: the bar goes on.
  await expect(sheet(page)).toHaveCount(0)
  await stands(page, 'sending')
  await expect(action(page)).toHaveText('On its way $1')
  expect(await wallet(page)).toEqual({ approvals: 1, connects: 1 })
  // Never sent while the server has not verified it.
  await page.waitForTimeout(500)
  await stands(page, 'sending')
  await expect(receipt(page)).toHaveCount(0)

  await verify(page)
  await expect(receipt(page)).toContainText('Sent $1 to Tomás Reyes')
  await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
  await expect(receipt(page)).toContainText('testnet')
  await fitsWidth(receipt(page))
  expect(await wallet(page)).toEqual({ approvals: 1, connects: 1 })
  await page.keyboard.press('Escape')
  await stands(page, 'idle')
})

test('the choice of a wallet closed: nothing is sent', async ({ page }) => {
  await open(page)
  await tap(page, action(page))
  await expect(sheet(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet(page)).toHaveCount(0)
  await expect(action(page)).toHaveText('Tip Tomás $1 from wallet')
  expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
})

test('a connected wallet: one press asks it at once, with no sheet', async ({
  page,
}) => {
  await open(page, '&wallet=connected')
  await tap(page, action(page))
  await expect(action(page)).toHaveText('Approve in your wallet')
  await expect(action(page)).toHaveAttribute('aria-busy', 'true')
  await stands(page, 'sending')
  await expect(sheet(page)).toHaveCount(0)
  expect(await wallet(page)).toEqual({ approvals: 1, connects: 0 })
  await verify(page)
  await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
  // The receipt's title has the focus, so it is read.
  await expect(receipt(page).getByRole('heading')).toBeFocused()
})

test('with no account: a wallet chosen, one approval, and a way to save after it', async ({
  page,
}) => {
  // WebKit on Linux offers no passkey by itself.
  await page.addInitScript(passkeysOffered)
  await open(page, '&wallet=connected&pay=signed-out')
  await tapLine(page, LINES.pesos)
  await chooseAWallet(page)
  await stands(page, 'sending')
  await verify(page)
  await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
  await expect(
    receipt(page).getByRole('button', { name: /Save with a passkey/ })
  ).toBeVisible()
  await expect(mine(page)).toHaveCount(1)
})

test('with no account: while a wallet tip is under way a quiet line says to look in the wallet, also after a reload, until its result is known', async ({
  page,
}) => {
  await page.addInitScript(passkeysOffered)
  const first = dock(page).locator('[data-check-first]')
  await open(page, '&wallet=connected&pay=signed-out')
  await tapLine(page, LINES.pesos)
  await chooseAWallet(page)
  await stands(page, 'sending')
  /** With no button of its own, whole in the bar, over the tip's state. */
  const quietly = async () => {
    await expect(first).toHaveText('Check your wallet before tipping again.')
    await expect(first).toBeVisible()
    await expect(
      dock(page).locator('.qt-read__wallet-tip').getByRole('button')
    ).toHaveText(['On its way $1'])
    await expect.poll(() => inTheBar(first)).toBe(true)
    await expect.poll(() => inTheBar(action(page))).toBe(true)
    await fitsWidth(dock(page))
  }
  await quietly()
  await page.reload()
  await stands(page, 'sending')
  await quietly()
  await verify(page)
  await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
  await expect(first).toHaveCount(0)

  // A reader who is signed in is told how it ended: no such line.
  await page.evaluate(() => {
    localStorage.clear()
    sessionStorage.clear()
  })
  await open(page, '&wallet=connected')
  await tap(page, action(page))
  await stands(page, 'sending')
  await expect(first).toHaveCount(0)
})

test('with no account and no line: a cancelled wallet tip keeps its reason in the bar when the reader reads on', async ({
  page,
}) => {
  await page.addInitScript(passkeysOffered)
  await open(page, '&wallet=connected&pay=signed-out')
  await openTheBar(page)
  await declineNext(page)
  await chooseAWallet(page)
  await stands(page, 'failed')
  await expect(reason(page)).toHaveText(
    'You cancelled in your wallet. Nothing was sent.'
  )
  // The way back is the same quiet link: a press on it asks again.
  await expect(action(page)).toHaveText('Use a wallet')
  // Focus elsewhere, so only the reason keeps the bar open; then a move
  // longer than the one that sends an opened bar to rest.
  await page.evaluate(() => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    scrollBy(0, 400)
  })
  await page.waitForTimeout(400)
  await expect(dock(page)).not.toHaveAttribute('data-open')
  await expect(reason(page)).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.qt-read__rest')).toBeHidden()
  await stands(page, 'failed')
  await expect(action(page)).toBeInViewport({ ratio: 1 })
})

// Page Zoom 200% on a phone upright: a view 201 by 357 (377 with the bars
// put away; and 195 by 422). The bar stays pinned there in any font, whole
// or with its height capped and the rest scrolled inside it
// (shell/dockMeasure.ts); "Use a wallet" is at its foot. What the wallet
// tip says next is in the bar's view, and the page stays.
/** Whether `target` is whole in the bar's view and the page's. */
const inTheBar = (target: Locator) =>
  target.evaluate(async (el) => {
    await new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done))
    )
    const view = el.closest('.qt-read__dock')!.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return (
      box.height > 0 &&
      box.top >= Math.max(0, view.top) - 0.5 &&
      box.bottom <= Math.min(innerHeight, view.bottom) + 0.5
    )
  })
for (const [width, height] of [
  [195, 422],
  [201, 357],
  [201, 377],
] as const)
  for (const [font, wide] of FONTS) {
    /** The bar opened for the article's tip and scrolled inside to its
     * foot. */
    const atTheFoot = async (page: Page) => {
      await page.setViewportSize({ width, height })
      if (wide) await wideFromTheStart(page)
      await open(page, '&wallet=connected&pay=signed-out')
      if (wide) await setInAWideFont(page)
      await openTheBar(page)
      await expect(dock(page)).not.toHaveAttribute('data-in-flow')
      await dock(page).evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      await expect(action(page)).toHaveText('Use a wallet')
      expect(await inTheBar(action(page))).toBe(true)
      return page.evaluate(() => Math.round(scrollY))
    }

    test(`a phone at 200% page zoom, ${width} by ${height}, in ${font}: a wallet tip from the foot of the bar is read in the bar, under way and then its receipt`, async ({
      page,
    }) => {
      const pageAt = await atTheFoot(page)
      await chooseAWallet(page)
      await stands(page, 'sending')
      await expect(action(page)).toHaveText('On its way $1')
      await expect.poll(() => inTheBar(action(page))).toBe(true)
      expect(await page.evaluate(() => Math.round(scrollY))).toBe(pageAt)
      await verify(page)
      await expect(receipt(page)).toContainText('Sent $1 to Tomás Reyes')
      // Once it has risen: its rise may start a frame after it is there.
      await expect
        .poll(() => inTheBar(receipt(page).getByRole('heading')))
        .toBe(true)
    })

    test(`a phone at 200% page zoom, ${width} by ${height}, in ${font}: a wallet tip cancelled from the foot of the bar shows its reason in the bar, and the way back`, async ({
      page,
    }) => {
      const pageAt = await atTheFoot(page)
      await declineNext(page)
      await chooseAWallet(page)
      await stands(page, 'failed')
      await expect(reason(page)).toHaveText(
        'You cancelled in your wallet. Nothing was sent.'
      )
      await expect.poll(() => inTheBar(reason(page))).toBe(true)
      expect(await page.evaluate(() => Math.round(scrollY))).toBe(pageAt)
      // The way back is in view, or a scroll inside the bar away.
      await dock(page).evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      await expect(action(page)).toHaveText('Use a wallet')
      expect(await inTheBar(action(page))).toBe(true)
    })
  }

// The quiet line of a visitor's wallet tip under way, where it has the least
// room: whole, over the button, and in view with it at once.
for (const [name, width, height, text] of [
  ['a small phone', 320, 568, 100],
  ['large text on a small phone', 320, 568, 200],
  ['a phone at 200% page zoom', 195, 422, 100],
  ['a phone at 200% page zoom', 201, 357, 100],
] as const)
  for (const [font, wide] of FONTS)
    test(`${name}, ${width} by ${height}, in ${font}: the line that says to look in the wallet is in the bar with the tip under way`, async ({
      page,
    }, info) => {
      test.skip(
        info.project.name === 'chromium-320',
        'chromium-390 sets the same sizes'
      )
      await page.setViewportSize({ width, height })
      if (wide) await wideFromTheStart(page)
      await open(page, '&wallet=connected&pay=signed-out')
      if (wide) await setInAWideFont(page)
      await page.evaluate((text) => {
        document.documentElement.style.fontSize = `${text}%`
      }, text)
      await openTheBar(page)
      // At the foot of a capped bar, by the bar's own scroll. Until the button
      // has its focus, a frame after the press, WebKit would move the page for
      // it, and that puts the bar to rest. A bar in the page goes with the page.
      await expect(async () => {
        await action(page).evaluate((el) => {
          const bar = el.closest('.qt-read__dock')!
          if (bar.hasAttribute('data-in-flow'))
            el.scrollIntoView({ block: 'nearest' })
          else bar.scrollTop = bar.scrollHeight
        })
        expect(await inTheBar(action(page))).toBe(true)
      }).toPass({ timeout: 5_000 })
      await chooseAWallet(page)
      await stands(page, 'sending')
      const line = dock(page).locator('[data-check-first]')
      await expect(line).toHaveText('Check your wallet before tipping again.')
      // A bar too tall to pin is in the page: it is where the reader reads.
      if ((await dock(page).getAttribute('data-in-flow')) !== null)
        await line.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await expect.poll(() => inTheBar(line)).toBe(true)
      await expect.poll(() => inTheBar(action(page))).toBe(true)
      expect(
        await line.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      ).toBe(true)
      const over = (await line.boundingBox())!
      const button = (await action(page).boundingBox())!
      expect(over.y + over.height).toBeLessThanOrEqual(button.y + 0.5)
      await fitsWidth(dock(page))
    })

// With larger text there the cap is under half the view, and the receipt
// is taller than the capped bar: it is held to the bar's height, its top in
// view, and the rest scrolls inside it (its heading alone may be taller
// than the bar).
test('a phone at 200% page zoom and 150% text, 201 by 357: the receipt over a bar capped under half the view starts in the bar, its heading first', async ({
  page,
}) => {
  await page.setViewportSize({ width: 201, height: 357 })
  await page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = '150%'
    })
  })
  await open(page, '&wallet=connected&pay=signed-out')
  await openTheBar(page)
  await expect(dock(page)).not.toHaveAttribute('data-in-flow')
  const cap = Number(await dock(page).getAttribute('data-capped'))
  expect(cap).toBeGreaterThan(0)
  expect(cap).toBeLessThan(357 / 2)
  await dock(page).evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await expect(action(page)).toHaveText('Use a wallet')
  await chooseAWallet(page)
  await verify(page)
  await expect(receipt(page)).toContainText('Sent $1 to Tomás Reyes')
  // Once it has risen: its top, and its heading's, at the bar's top, in
  // view, and the receipt no taller than the bar.
  await expect
    .poll(() =>
      receipt(page)
        .getByRole('heading')
        .evaluate((el) => {
          const view = el.closest('.qt-read__dock')!.getBoundingClientRect()
          const stands = el.closest('.qt-receipt')!.getBoundingClientRect()
          const heading = el.getBoundingClientRect()
          return {
            top: Math.round(stands.top - view.top),
            heading:
              heading.top >= view.top - 0.5 &&
              heading.top + 16 <= view.bottom &&
              heading.top >= 0,
            taller: Math.round(stands.height - view.height),
          }
        })
    )
    .toEqual({ top: 0, heading: true, taller: 0 })
})

// The receipt over a capped bar scrolls in its own box: Tab and Shift+Tab over
// its controls bring each one whole into it, and the page stays where it is.
test('a phone at 200% page zoom, 320 by 256: Tab and Shift+Tab over the receipt over a capped bar bring each control whole into it, and the page stays', async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 320, height: 256 })
  await open(page, '&wallet=connected&pay=signed-out')
  await tapLine(page, LINES.pesos)
  await expect(dock(page)).toHaveAttribute('data-open', '')
  await expect(dock(page)).toHaveAttribute('data-capped')
  await dock(page).evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await chooseAWallet(page)
  await verify(page)
  await expect(receipt(page)).toContainText('Sent $1 to Tomás Reyes')
  await stillBox(page, receipt(page))
  const controls = receipt(page)
    .locator('a[href], button')
    .filter({ visible: true })
  const names = await controls.evaluateAll((els) =>
    els.map((el) => (el as HTMLElement).innerText.trim())
  )
  expect(names.length).toBeGreaterThan(1)
  const pageAt = await page.evaluate(() => Math.round(scrollY))
  await controls.first().focus()
  const order = [...names, ...names.toReversed().slice(1)]
  for (const [at, name] of order.entries()) {
    if (at > 0) {
      const back = at >= names.length ? 'Shift+' : ''
      await page.keyboard.press(
        browserName === 'webkit' ? `Alt+${back}Tab` : `${back}Tab`
      )
    }
    const focused = await page.evaluate(async () => {
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done))
      )
      const el = document.activeElement as HTMLElement
      const box = el.getBoundingClientRect()
      const view = el.closest('.qt-receipt')?.getBoundingClientRect()
      return {
        name: el.innerText.trim(),
        whole:
          !!view &&
          box.top >= Math.max(0, view.top) - 0.5 &&
          box.bottom <= Math.min(innerHeight, view.bottom) + 0.5,
        page: Math.round(scrollY),
      }
    })
    expect(focused).toEqual({ name, whole: true, page: pageAt })
  }
})

// On its side the receipt sets its rows in the middle of its height. With the
// way to an account they are taller than it: they start at its top, where what
// was sent and Share are, and a scroll brings the rest.
for (const [font, wide] of FONTS)
  test(`a phone on its side, in ${font}: the receipt of a reader with no account starts with its heading and Share, and a scroll reaches its last row`, async ({
    page,
  }, info) => {
    test.skip(
      info.project.name === 'chromium-320',
      'It sets its own screen: once in each engine'
    )
    // WebKit on Linux offers no passkey by itself.
    await page.addInitScript(passkeysOffered)
    await page.setViewportSize({ width: 812, height: 265 })
    await open(page, '&wallet=connected&pay=signed-out')
    if (wide) await setInAWideFont(page)
    await openTheBar(page)
    await chooseAWallet(page)
    await verify(page)
    await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
    const save = receipt(page).locator('.qt-receipt__save')
    await expect(save).toContainText('Save with a passkey')
    await stillBox(page, receipt(page))
    /** How much of a row the receipt's own box cuts, over and under it. */
    const cut = (row: Locator) =>
      row.evaluate((el) => {
        const view = el.closest('.qt-receipt')!.getBoundingClientRect()
        const box = el.getBoundingClientRect()
        return {
          over: Math.max(0, Math.round(view.top - box.top)),
          under: Math.max(0, Math.round(box.bottom - view.bottom)),
        }
      })
    const whole = { over: 0, under: 0 }
    const scroll = await receipt(page).evaluate((el) => ({
      at: el.scrollTop,
      rest: el.scrollHeight - el.clientHeight,
    }))
    expect(scroll.at).toBe(0)
    expect(scroll.rest).toBeGreaterThan(0)
    const heading = receipt(page).getByRole('heading')
    const share = receipt(page).getByRole('button', { name: 'Share article' })
    expect({ heading: await cut(heading), share: await cut(share) }).toEqual({
      heading: whole,
      share: whole,
    })
    await receipt(page).evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    expect(await cut(save)).toEqual(whole)
  })

/** A passkey the phone makes at once, whose account the server never confirms:
 * the challenge comes, and the sign-in after it gets no answer. */
async function neverConfirmed(page: Page) {
  await page.addInitScript(passkeysOffered)
  await page.addInitScript(() => {
    const bytes = () => new Uint8Array(32).buffer
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: {
        create: async () => ({
          id: 'fixture-credential',
          rawId: bytes(),
          type: 'public-key',
          response: { clientDataJSON: bytes(), attestationObject: bytes() },
          getClientExtensionResults: () => ({}),
        }),
      },
    })
  })
  await page.route('**/api/passkey/registration', (route) =>
    route.fulfill({
      json: {
        ok: true,
        begun: {
          challengeId: 'fixture-challenge',
          expiresAt: Date.now() + 300_000,
          options: {
            challenge: 'AAAA',
            rp: { name: 'Quilltip' },
            user: { id: 'AAAA', name: 'reader', displayName: 'reader' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          },
        },
      },
    })
  )
}

// The button's sentences wrap alike in some fonts and not in others: in Arial's
// widths (the Linux runner's font has them) one takes a row less.
for (const [name, width, height, size, font] of [
  ['a small phone', 360, 640, '100%', ''],
  ['large text on the smallest phone', 320, 568, '200%', ''],
  [
    'large text on the smallest phone, in Arial',
    320,
    568,
    '200%',
    "Arial, 'Liberation Sans'",
  ],
] as const) {
  /** The receipt of a wallet's tip, signed out, scrolled to its way to an
   * account. */
  const toTheReceipt = async (page: Page) => {
    await page.setViewportSize({ width, height })
    await open(page, '&wallet=connected&pay=signed-out')
    if (font)
      await page.addStyleTag({
        content: `:root { --qt-font-ui: ${font} !important; }`,
      })
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size
    }, size)
    await openTheBar(page)
    await chooseAWallet(page)
    await verify(page)
    await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
    await receipt(page).evaluate((el) =>
      Promise.all(el.getAnimations().map((rise) => rise.finished))
    )
    const save = receipt(page).locator('.qt-receipt__save')
    await expect(save).toContainText('Save with a passkey')
    const terms = receipt(page).getByText('By saving you agree to the Terms.')
    // As far as it must scroll for the button, and no further.
    await save.evaluate((el) => el.scrollIntoView({ block: 'end' }))
    return { save, terms }
  }

  test(`${name}: the terms are in view with the button that makes an account, also after a try that failed`, async ({
    page,
  }) => {
    // WebKit on Linux offers no passkey by itself.
    await page.addInitScript(passkeysOffered)
    const { save, terms } = await toTheReceipt(page)
    const inView = async () => {
      const box = (await receipt(page).boundingBox())!
      const line = (await terms.boundingBox())!
      expect(box.height).toBeLessThanOrEqual(height / 2 + 0.5)
      expect(line.y).toBeGreaterThanOrEqual(box.y - 0.5)
      expect(line.y + line.height).toBeLessThanOrEqual(box.y + box.height + 0.5)
      return line.y
    }
    const before = await inView()
    await tap(page, save)
    await expect(save).toContainText('Getting ready. Press again in a moment.')
    // And nothing moved under the finger.
    expect(await inView()).toBeCloseTo(before, 0)
  })

  test(`${name}: an account the server never confirms moves nothing, and leads to the sign-in`, async ({
    page,
  }) => {
    await neverConfirmed(page)
    const { save, terms } = await toTheReceipt(page)
    const places = async () => {
      const [box, button, line] = await Promise.all([
        receipt(page).boundingBox(),
        save.boundingBox(),
        terms.boundingBox(),
      ])
      return [box!.y, box!.height, button!.y, button!.height, line!.y].map(
        Math.round
      )
    }
    const before = await places()
    // Once its challenge is here: a press before it says to press again.
    await expect(async () => {
      await tap(page, save)
      await expect(save).toContainText(
        'Not confirmed yet. Sign in to find out.',
        { timeout: 1_000 }
      )
    }).toPass()
    await expect(save).toContainText('Sign in with your passkey')
    // That press makes no account: it agrees to nothing.
    await expect(terms).toBeHidden()
    // Once let go: a pressed button is drawn a little smaller.
    await expect.poll(places).toEqual(before)
  })

  test(`${name}: blocked browser storage says why without moving the button or clipping the receipt`, async ({
    page,
  }) => {
    await page.addInitScript(passkeysOffered)
    const { save, terms } = await toTheReceipt(page)
    const places = async () => {
      const [box, button, line] = await Promise.all([
        receipt(page).boundingBox(),
        save.boundingBox(),
        terms.boundingBox(),
      ])
      return {
        coords: [box!.y, box!.height, button!.y, button!.height, line!.y].map(
          Math.round
        ),
        whole:
          button!.y + button!.height <= box!.y + box!.height + 0.5 &&
          line!.y >= box!.y - 0.5,
      }
    }
    const before = await places()
    expect(before.whole).toBe(true)
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('blocked', 'SecurityError')
      }
    })
    await tap(page, save)
    await expect(save).toContainText(
      'Site data is blocked. No account was made.'
    )
    await expect.poll(places).toEqual(before)
  })
}

test('where no passkey can be made, the receipt names the form it opens', async ({
  page,
}) => {
  await page.route('**/api/passkey/registration', (route) =>
    route.fulfill({
      status: 503,
      json: { ok: false, code: 'PASSKEY_UNAVAILABLE' },
    })
  )
  await open(page, '&wallet=connected&pay=signed-out&signin=sheet')
  await openTheBar(page)
  await chooseAWallet(page)
  await verify(page)
  const save = receipt(page).getByRole('button', {
    name: /Save with an account/,
  })
  await expect(save).toContainText('With your email and a password.')
  // Once it has risen: before that, the button is under the screen's foot.
  await receipt(page).evaluate((el) =>
    Promise.all(el.getAnimations().map((rise) => rise.finished))
  )
  await tap(page, save)
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('a declined approval says why, keeps the line and tries again', async ({
  page,
}) => {
  await open(page, '&wallet=connected')
  await tapLine(page, LINES.pesos)
  await declineNext(page)
  const before = await dock(page).boundingBox()
  await tap(page, action(page))
  await stands(page, 'failed')
  await expect(reason(page)).toHaveText(
    'You cancelled in your wallet. Nothing was sent.'
  )
  await expect(reason(page)).toBeFocused()
  await expect(action(page)).toHaveText('Try again')
  await expect(ink(page)).toHaveCount(0)
  await expect(mine(page)).toHaveCount(0)
  await fitsWidth(dock(page))
  // The reason takes the note's place: the bar does not grow over the text.
  expect((await dock(page).boundingBox())!.height).toBeLessThanOrEqual(
    before!.height + 4
  )
  // Nothing is kept: the next press starts a new tip.
  expect(
    await page.evaluate(() => sessionStorage.getItem('quilltip.walletTip.v1'))
  ).toBeNull()
  await tap(page, action(page))
  await stands(page, 'sending')
  expect((await wallet(page)).approvals).toBe(2)
})

/** The bar after a stop: its sentence whole, nothing off the screen, the
 * button in reach, and the bar under half of the screen. */
async function stoppedWhole(page: Page, height: number) {
  const shown = await reason(page).evaluate((el) => {
    const span = el.querySelector('span')!
    const words = document.createRange()
    words.selectNodeContents(span)
    const text = words.getBoundingClientRect()
    const bar = el.closest('.qt-read__dock')!.getBoundingClientRect()
    const button = el
      .closest('.qt-read__wallet-tip')!
      .querySelector('[data-wallet-tip-action]')!
      .getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return {
      // Every word inside the bar, above the button, on the screen.
      whole:
        span.scrollWidth <= span.clientWidth + 1 &&
        text.top >= bar.top - 0.5 &&
        text.bottom <= button.top + 0.5 &&
        text.left >= -0.5 &&
        text.right <= document.documentElement.clientWidth + 0.5,
      sideways:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
      top: box.top,
      bottom: box.bottom,
    }
  })
  expect(shown.whole).toBe(true)
  expect(shown.sideways).toBe(false)
  await fitsWidth(dock(page))
  const button = (await action(page).boundingBox())!
  expect(button.height).toBeGreaterThanOrEqual(44)
  expect(button.y).toBeGreaterThanOrEqual(0)
  expect(button.y + button.height).toBeLessThanOrEqual(height + 0.5)
  // Where the bar is after the press: in the page's flow or pinned.
  const after = (await dock(page).boundingBox())!
  expect(after.height).toBeLessThan(height / 2)
  return { shown, after }
}

const HIGH_FEE =
  'The Stellar testnet fee for this tip is 33.5 XLM right now, far above normal. Nothing was sent. Try again later.'

// A network fee far above normal stops the tip before the wallet is asked.
// The one way on is Keep reading: the bar is then as before the press, and
// a press at a normal fee asks the wallet.
for (const { width, height, text, wide } of [
  { width: 390, height: 844, text: 100, wide: false },
  { width: 320, height: 568, text: 100, wide: false },
  { width: 320, height: 568, text: 200, wide: false },
  { width: 320, height: 568, text: 200, wide: true },
  { width: 375, height: 553, text: 200, wide: true },
])
  for (const line of [false, true])
    test(`a network fee far above normal, ${line ? 'a line' : 'the article'}, ${width} by ${height} at ${text}% text${wide ? ' in a wide font' : ''}: one sentence, the wallet not asked, then Keep reading`, async ({
      page,
    }, info) => {
      // The 390 project runs the same widths; 320 is set here for WebKit.
      test.skip(
        info.project.name === 'chromium-320',
        'chromium-390 sets the same sizes'
      )
      await page.setViewportSize({ width, height })
      if (wide) await wideFromTheStart(page)
      await open(page, '&wallet=connected')
      if (wide) await setInAWideFont(page)
      await page.evaluate((text) => {
        document.documentElement.style.fontSize = `${text}%`
      }, text)
      if (line) await tapLine(page, LINES.pesos)
      const label = 'Tip Tomás $1 from wallet'
      await expect(action(page)).toHaveText(label)
      const pressed = await stillBox(page, dock(page))
      const chosen = page.locator('.qt-read__tick[data-kind="chosen"]')
      const chosenAt = line ? await stillBox(page, chosen) : null
      await next(page, 'fee')
      await tap(page, action(page))
      await stands(page, 'failed')
      await expect(reason(page)).toHaveText(HIGH_FEE)
      await expect(reason(page)).toBeFocused()
      await expect(action(page)).toHaveText('Keep reading')
      expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
      // Said once: by focus here, so the status says nothing.
      await expect(
        dock(page).locator('.qt-read__wallet [role="status"]')
      ).toHaveText('')

      const { shown, after } = await stoppedWhole(page, height)
      const inFlow = (await dock(page).getAttribute('data-in-flow')) !== null
      // The chosen line stays whole above the bar, in a wide font too: the page may move the line up by as
      // much as the bar grew, never more.
      const chosenStopped = line ? await stillBox(page, chosen) : null
      info.annotations.push({
        type: 'bar',
        description: JSON.stringify({
          width,
          height,
          text,
          line,
          wide,
          inFlow,
          before: pressed,
          after,
          reason: { top: shown.top, bottom: shown.bottom },
          lineBefore: chosenAt,
          lineStopped: chosenStopped,
        }),
      })
      if (chosenAt && chosenStopped) {
        expect(chosenStopped.height).toBe(chosenAt.height)
        expect(chosenStopped.y + chosenStopped.height).toBeLessThanOrEqual(
          after.y + 0.5
        )
        expect(chosenAt.y - chosenStopped.y).toBeLessThanOrEqual(
          Math.max(0, pressed.y - after.y) + 0.5
        )
      }
      // Chromium only: WebKit on Linux puts a font that came late to use when
      // a picture is taken, and that moves the line this case measures.
      if (info.project.name.startsWith('chromium'))
        await page.screenshot({
          path: info.outputPath(
            `high-fee-${line ? 'line' : 'article'}-${width}-${text}${wide ? '-wide' : ''}.png`
          ),
        })

      // Keep reading: the bar as before the press, nothing kept.
      await tap(page, action(page))
      await stands(page, 'idle')
      await expect(action(page)).toHaveText(label)
      await expect(reason(page)).toHaveCount(0)
      // The same line stays chosen and Keep reading does not move the page;
      // none is chosen for the article.
      if (line) expect(await stillBox(page, chosen)).toEqual(chosenStopped)
      else await expect(chosen).toHaveCount(0)
      expect(
        await page.evaluate(() =>
          sessionStorage.getItem('quilltip.walletTip.v1')
        )
      ).toBeNull()

      // At a normal fee the same press asks the wallet, once the button takes
      // one: the second tap of a double tap does nothing (holdTips).
      await page.waitForTimeout(SELF_CLOSE_HOLD_MS)
      await tap(page, action(page))
      await stands(page, 'sending')
      expect((await wallet(page)).approvals).toBe(1)
    })

// Other stops before a send say their own cause (lib/walletTip/stopped.ts):
// the longest sentence, and the one with the longer button.
const LOW_BALANCE =
  'This wallet needs more testnet XLM for the tip and fee. Nothing was sent.'
for (const { width, height, text, wide } of [
  { width: 390, height: 844, text: 100, wide: false },
  { width: 320, height: 568, text: 200, wide: false },
  { width: 320, height: 568, text: 200, wide: true },
  { width: 375, height: 553, text: 200, wide: true },
])
  for (const [stop, words, way] of [
    [
      'popup-blocked',
      'Your browser blocked the wallet’s window. Allow pop-ups for this site, then try again. Nothing was sent.',
      'Try again',
    ],
    ['low-balance', LOW_BALANCE, 'Choose another wallet'],
  ] as const)
    test(`a wallet tip stopped (${stop}), a line, ${width} by ${height} at ${text}% text${wide ? ' in a wide font' : ''}: the cause and the way on are whole`, async ({
      page,
    }, info) => {
      test.skip(
        info.project.name === 'chromium-320',
        'chromium-390 sets the same sizes'
      )
      await page.setViewportSize({ width, height })
      if (wide) await wideFromTheStart(page)
      await open(page, '&wallet=connected')
      if (wide) await setInAWideFont(page)
      await page.evaluate((text) => {
        document.documentElement.style.fontSize = `${text}%`
      }, text)
      await tapLine(page, LINES.pesos)
      const pressed = await stillBox(page, dock(page))
      const chosen = page.locator('.qt-read__tick[data-kind="chosen"]')
      const chosenAt = await stillBox(page, chosen)
      await next(page, stop)
      await tap(page, action(page))
      await stands(page, 'failed')
      await expect(reason(page)).toHaveText(words)
      await expect(reason(page)).toBeFocused()
      await expect(action(page)).toHaveText(way)
      expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
      const { after } = await stoppedWhole(page, height)
      const stopped = await stillBox(page, chosen)
      info.annotations.push({
        type: 'bar',
        description: JSON.stringify({ before: pressed, after, stopped }),
      })
      expect(stopped.height).toBe(chosenAt.height)
      expect(stopped.y + stopped.height).toBeLessThanOrEqual(after.y + 0.5)
      expect(chosenAt.y - stopped.y).toBeLessThanOrEqual(
        Math.max(0, pressed.y - after.y) + 0.5
      )
    })

/** Every tip the emulated server was asked to prepare. */
const prepared = (page: Page) =>
  page.evaluate(
    () =>
      Object.keys(localStorage).filter((key) =>
        key.startsWith('fixture.walletTip.submission.')
      ).length
  )

test('too little in the wallet: the way on opens the list, and a wallet from it sends one tip', async ({
  page,
}) => {
  await open(page, '&wallet=connected')
  await tapLine(page, LINES.pesos)
  await next(page, 'low-balance')
  await tap(page, action(page))
  await expect(reason(page)).toHaveText(LOW_BALANCE)
  await tap(page, action(page))
  await expect(sheet(page)).toBeVisible()
  expect(await prepared(page)).toBe(1)
  expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
  await tapWallet(page, sheet(page).getByRole('button', { name: /Varial/ }))
  await stands(page, 'sending')
  await verify(page)
  await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
  expect(await prepared(page)).toBe(2)
  expect(await wallet(page)).toEqual({ approvals: 1, connects: 1 })
})

// The network can run a payment that then fails, and keeps its fee.
for (const { width, height, text, wide } of [
  { width: 390, height: 844, text: 100, wide: false },
  { width: 320, height: 568, text: 200, wide: true },
])
  for (const reload of [false, true])
    test(`a tip that failed on the network, ${width} by ${height} at ${text}% text${wide ? ' in a wide font' : ''}${reload ? ', read after a reload' : ''}: the words claim nothing about the fee, and the next press is one new tip`, async ({
      page,
    }, info) => {
      test.skip(
        info.project.name === 'chromium-320',
        'chromium-390 sets the same sizes'
      )
      /** The page at this size, font and text size. */
      const ready = async () => {
        if (wide) await setInAWideFont(page)
        await page.evaluate((text) => {
          document.documentElement.style.fontSize = `${text}%`
        }, text)
      }
      await page.setViewportSize({ width, height })
      if (wide) await wideFromTheStart(page)
      await open(page, '&wallet=connected')
      await ready()
      await tapLine(page, LINES.pesos)
      await tap(page, action(page))
      await stands(page, 'sending')
      if (reload) {
        await open(page, '&wallet=connected')
        await ready()
        await stands(page, 'sending')
      }
      await page.evaluate(() =>
        localStorage.setItem('fixture.walletTip.verified', 'failed')
      )
      await stands(page, 'failed')
      await expect(reason(page)).toHaveText(
        'The tip did not go through. Your wallet may have paid a network fee.'
      )
      await expect(action(page)).toHaveText('Try again')
      await stoppedWhole(page, height)
      expect(await prepared(page)).toBe(1)
      await page.evaluate(() =>
        localStorage.removeItem('fixture.walletTip.verified')
      )
      await tap(page, action(page))
      await stands(page, 'sending')
      expect(await prepared(page)).toBe(2)
      expect((await wallet(page)).approvals).toBe(reload ? 1 : 2)
    })

/** When the second tap comes, and where: as soon as a wallet is under the
 * finger; there again when the list itself takes presses, with the first tap
 * less than a second ago; there after that second; or, inside it, on another
 * wallet. */
type Again = 'as drawn' | 'inside the second' | 'after it' | 'another wallet'

/** The list takes no press for 400 ms from its first frame (`useFreshAction`),
 * and a frame can be late. */
const LIST_TAKES_MS = 450

/**
 * The second tap of a double one. The page times it by what it has drawn: on a
 * slow machine the tap moves with the list, and never meets what is not there
 * yet. Set before the first tap.
 */
const tapsAgain = (
  page: Page,
  again: Again,
  at: { x: number; y: number },
  other: string
) =>
  page.evaluate(
    ({ again, at, other, takes }) => {
      let first = NaN
      let drawn = NaN
      addEventListener(
        'pointerdown',
        (event) => {
          first = event.timeStamp
        },
        { capture: true, once: true }
      )
      const tap = (x: number, y: number) => {
        const under = document.elementFromPoint(x, y)!
        const finger = {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: x,
          clientY: y,
          pointerId: 7,
          pointerType: 'touch',
          isPrimary: true,
        }
        const second = performance.now()
        under.dispatchEvent(new PointerEvent('pointerdown', finger))
        under.dispatchEvent(new PointerEvent('pointerup', finger))
        under.dispatchEvent(new PointerEvent('click', { ...finger, detail: 1 }))
        Object.assign(window, { __again: { first, drawn, second } })
      }
      const look = () => {
        const now = performance.now()
        const rows = [...document.querySelectorAll('.qt-add__wallet')]
        if (rows.length > 0 && Number.isNaN(drawn)) drawn = now
        const { x, y } = at
        const under = document
          .elementFromPoint(x, y)
          ?.closest('.qt-add__wallet')
        const taken = now - drawn >= takes
        if (again === 'another wallet') {
          const row = rows.find((one) => one.textContent!.includes(other))
          if (row && taken) {
            const box = row.getBoundingClientRect()
            return tap(box.left + box.width / 2, box.top + box.height / 2)
          }
        } else if (
          under &&
          (again === 'as drawn' ||
            (taken && (again !== 'after it' || now - first >= 1_050)))
        )
          return tap(x, y)
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    },
    { again, at, other, takes: LIST_TAKES_MS }
  )

/** The second tap was one the case is about: a machine too slow for that
 * fails the case with the times, and blames no page. */
async function cameInTime(page: Page, again: Again) {
  await page.waitForFunction(() => '__again' in window, null, {
    timeout: 15_000,
  })
  const { first, drawn, second } = await page.evaluate(
    () =>
      (
        window as unknown as {
          __again: { first: number; drawn: number; second: number }
        }
      ).__again
  )
  expect(
    again === 'after it' ||
      second - first < SELF_CLOSE_HOLD_MS ||
      (again === 'as drawn' && second - drawn < 400),
    `This run proves nothing: the second tap (${again}) came ${Math.round(second - first)} ms after the first and ${Math.round(second - drawn)} ms after the list. Run it again on a quieter machine.`
  ).toBe(true)
}

// At these sizes a wallet of the list comes right under the finger, after a
// stop and after the first press alike.
for (const { width, height } of [
  { width: 320, height: 568 },
  { width: 844, height: 390 },
])
  for (const stopped of [true, false])
    test(`the list of wallets, ${width} by ${height}, ${stopped ? 'after a stop' : 'from the first press'}: a second tap opens no wallet, a later or another one does`, async ({
      page,
    }, info) => {
      test.skip(
        info.project.name === 'chromium-320',
        'chromium-390 sets the same sizes'
      )
      await page.setViewportSize({ width, height })
      /** Opens the list with one tap; the page taps again. */
      const taps = async (again: Again, more = '') => {
        run = `${info.project.name}-${info.testId}-${Date.now()}`
        await open(
          page,
          `&wallets=phone&walletconnect=${'a1'.repeat(16)}${stopped ? '&wallet=connected' : ''}${more}`
        )
        await page.evaluate(() => {
          localStorage.clear()
          sessionStorage.clear()
        })
        await tapLine(page, LINES.pesos)
        await next(page, stopped ? 'low-balance' : 'approve')
        if (stopped) {
          await tap(page, action(page))
          await expect(reason(page)).toHaveText(LOW_BALANCE)
        }
        const box = await stillBox(page, action(page))
        const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        await tapsAgain(page, again, at, 'xBull')
        await page.touchscreen.tap(at.x, at.y)
        await cameInTime(page, again)
      }
      for (const [again, more] of [
        ['as drawn', ''],
        // The list comes when the second is over: its own hold is the only one.
        ['as drawn', '&walletsMs=1200'],
        ['inside the second', ''],
      ] as const) {
        await taps(again, more)
        await page.waitForTimeout(900)
        expect([again, more, await wallet(page)]).toEqual([
          again,
          more,
          { approvals: 0, connects: 0 },
        ])
        expect(await prepared(page)).toBe(stopped ? 1 : 0)
        await expect(sheet(page)).toBeVisible()
      }
      for (const again of ['after it', 'another wallet'] as const) {
        await taps(again)
        await expect.poll(async () => (await wallet(page)).connects).toBe(1)
      }
    })

for (const key of ['Enter', ' '])
  test(`too little in the wallet: a held ${key === ' ' ? 'Space' : key} on the way on asks no wallet and starts no tip`, async ({
    page,
  }) => {
    await open(page, '&wallet=connected')
    await tapLine(page, LINES.pesos)
    await next(page, 'low-balance')
    await tap(page, action(page))
    await expect(reason(page)).toHaveText(LOW_BALANCE)
    await action(page).focus()
    // Held: the system repeats it.
    for (let i = 0; i < 30; i += 1) {
      await page.keyboard.down(key)
      await page.waitForTimeout(40)
    }
    await expect(sheet(page)).toHaveCount(key === ' ' ? 0 : 1)
    await page.keyboard.up(key)
    await page.waitForTimeout(500)
    expect(await prepared(page)).toBe(1)
    expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
  })

// The balance tip's longest reason, and the bar whose code did not load, on
// the smallest phone at 200% text: the bar stays under half of the screen, and
// a line that was whole above it stays whole.
const CANNOT_SEND =
  'This tip can’t be sent with practice money right now. You were not charged.'
for (const [font, wide] of FONTS) {
  /** The smallest phone at 200% text, before the bar is placed. */
  const openSmall = async (page: Page, query: string) => {
    await page.setViewportSize({ width: 320, height: 568 })
    if (wide) await wideFromTheStart(page)
    await page.addInitScript(() =>
      addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%'
      })
    )
    await open(page, query)
    if (wide) await setInAWideFont(page)
  }
  const chosen = (page: Page) =>
    page.locator('.qt-read__tick[data-kind="chosen"]')
  /** The chosen line whole on the screen, above a bar under half of it. */
  const wholeAboveTheBar = async (page: Page) => {
    const bar = await stillBox(page, dock(page))
    const line = await stillBox(page, chosen(page))
    expect(bar.height).toBeLessThan(568 / 2)
    expect(line.y).toBeGreaterThanOrEqual(0)
    expect(line.y + line.height).toBeLessThanOrEqual(bar.y + 0.5)
    return line
  }

  test(`a practice tip this phone cannot send, a line, 320 by 568 at 200% text (${font}): the reason and the line are whole`, async ({
    page,
  }, info) => {
    test.skip(
      info.project.name === 'chromium-320',
      'chromium-390 sets the same size'
    )
    await openSmall(
      page,
      '&pay=needs-funds&holds=practice&acct=passkey&refill=ok&afterRefill=TAB_GIFT_TOPPING_UP'
    )
    await tap(
      page,
      dock(page).getByRole('button', { name: 'Get practice money' })
    )
    const tip = dock(page).locator('.qt-read__dock-row button.qt-tip__button')
    await expect(tip).toBeVisible()
    await tapLine(page, LINES.pesos)
    const before = await wholeAboveTheBar(page)
    // The button came by itself: it takes no press at first (TipBar).
    await page.waitForTimeout(SELF_CLOSE_HOLD_MS)
    await tap(page, tip)
    const note = dock(page).locator('.qt-read__dock-row .qt-tip__note')
    await expect(note).toHaveText(CANNOT_SEND)
    await expect(tip).toHaveText('Keep reading')
    const after = await wholeAboveTheBar(page)
    expect(after.height).toBe(before.height)
    // Every word is in the bar, above its button.
    const said = await stillBox(page, note)
    const bar = await stillBox(page, dock(page))
    const button = await stillBox(page, tip)
    expect(await note.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    expect(said.y).toBeGreaterThanOrEqual(bar.y)
    expect(said.y + said.height).toBeLessThanOrEqual(button.y + 0.5)
    expect(button.y + button.height).toBeLessThanOrEqual(568.5)
    await page.screenshot({
      path: info.outputPath(`cannot-send-320-200${wide ? '-wide' : ''}.png`),
    })
  })

  test(`a bar whose code did not load, a line, 320 by 568 at 200% text (${font}): the line stays whole`, async ({
    page,
  }, info) => {
    test.skip(
      info.project.name === 'chromium-320',
      'chromium-390 sets the same size'
    )
    await openSmall(page, '&wallet=connected&tipbar=fail')
    await expect(
      dock(page).getByText('Tipping did not load.', { exact: false })
    ).toBeVisible()
    await tapLine(page, LINES.pesos)
    await wholeAboveTheBar(page)
    await expect(
      dock(page).getByRole('button', { name: 'Try again' })
    ).toBeInViewport({ ratio: 1 })
  })
}

// Between 125% and 150% text a chosen line gives the balance tip a second row
// of words: the bar stays pinned, under half of a small phone's screen.
for (const [font, wide] of FONTS)
  for (const [width, height] of [
    [320, 568],
    [375, 549],
  ] as const)
    test(`a line chosen at 125% to 150% text, ${width} by ${height} (${font}): the bar is pinned and under half of the screen`, async ({
      page,
    }, info) => {
      test.skip(
        info.project.name === 'chromium-320',
        'chromium-390 sets the same size'
      )
      await page.setViewportSize({ width, height })
      if (wide) await wideFromTheStart(page)
      await open(page, '&wallet=connected')
      if (wide) await setInAWideFont(page)
      await tapLine(page, LINES.pesos)
      const chosen = page.locator('.qt-read__tick[data-kind="chosen"]')
      for (const text of [125, 130, 140, 150]) {
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = `${size}%`
        }, text)
        await expect(chosen, `${text}%`).toBeVisible()
        const bar = await stillBox(page, dock(page))
        expect(bar.height, `the bar at ${text}%`).toBeLessThan(height / 2)
        await expect(dock(page), `${text}%`).not.toHaveAttribute('data-in-flow')
        expect(bar.y + bar.height, `${text}%`).toBeCloseTo(height, 0)
        // Each tip button stays as tall as a finger needs.
        for (const button of await dock(page).locator('.qt-tip__button').all())
          if (await button.isVisible())
            expect(
              (await button.boundingBox())!.height,
              `a tip button at ${text}%`
            ).toBeGreaterThanOrEqual(43.9)
      }
    })

for (const [font, wide] of FONTS)
  test(`a line tipped by wallet at 125% to 200% text, 320 by 568 (${font}): the bar keeps one height from the press to the receipt`, async ({
    page,
  }, info) => {
    test.skip(
      info.project.name === 'chromium-320',
      'chromium-390 sets the same size'
    )
    await page.setViewportSize({ width: 320, height: 568 })
    if (wide) await wideFromTheStart(page)
    for (const text of [125, 150, 175, 200])
      await test.step(`${text}%`, async () => {
        run = `${info.project.name}-${info.testId}-${text}`
        await open(page, '&wallet=connected')
        if (wide) await setInAWideFont(page)
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = `${size}%`
        }, text)
        await tapLine(page, LINES.pesos)
        await stillBox(page, action(page))
        // The bar's height in every frame of the tip, by what its button
        // says.
        await page.evaluate(() => {
          const seen: [string, number][] = []
          Object.assign(window, { __bar: seen })
          const look = () => {
            const bar = document.querySelector<HTMLElement>('.qt-read__dock')!
            const phase = bar
              .querySelector('[data-wallet-tip-action]')!
              .getAttribute('data-wallet-tip-action')!
            if (bar.querySelector('.qt-receipt')) return
            if (phase !== 'idle') seen.push([phase, bar.offsetHeight])
            requestAnimationFrame(look)
          }
          look()
          // The wallet waits until its step has been drawn, however slow the
          // machine.
          window.__walletTip.held = true
        })
        const drawn = () =>
          page.evaluate(
            () =>
              new Promise<void>((done) =>
                requestAnimationFrame(() => requestAnimationFrame(() => done()))
              )
          )
        await tap(page, action(page))
        await stands(page, 'approve')
        await drawn()
        await page.evaluate(() => {
          window.__walletTip.held = false
        })
        await stands(page, 'sending')
        await drawn()
        await verify(page)
        await expect(receipt(page)).toBeVisible()
        const seen = await page.evaluate(
          () => (window as unknown as { __bar: [string, number][] }).__bar
        )
        const phases = seen.map(([phase]) => phase)
        expect(phases).toEqual(expect.arrayContaining(['approve', 'sending']))
        const heights = [...new Set(seen.map(([, height]) => height))]
        expect(heights, JSON.stringify(heights)).toHaveLength(1)
        await page.evaluate(() =>
          localStorage.removeItem('fixture.walletTip.verified')
        )
      })
  })

test('a reload before the check ends keeps the tip and never sends another', async ({
  page,
}) => {
  await open(page, '&wallet=connected')
  await tap(page, action(page))
  await stands(page, 'sending')

  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await expect(action(page)).toHaveText('On its way $1')
  await tap(page, action(page))
  await stands(page, 'sending')
  // The reload's page asked the wallet nothing.
  expect((await wallet(page)).approvals).toBe(0)

  await verify(page)
  await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
  await page.keyboard.press('Escape')
  await expect(action(page)).toHaveText('Tip Tomás $1 from wallet')
})

test('a sent tip whose row the server lost: said again after a reload, and "Keep reading" puts it away with no wallet asked', async ({
  page,
}) => {
  await open(page, '&wallet=connected')
  await tap(page, action(page))
  await stands(page, 'sending')
  // An older copy of the server's database: it has no tip at all.
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith('fixture.walletTip.submission.'))
        localStorage.removeItem(key)
  })
  await stands(page, 'failed')
  await expect(reason(page)).toHaveText(
    'We couldn’t confirm this tip. Check your wallet before tipping again.'
  )
  // The balance offers no second tip beside it either.
  const only = dock(page).getByRole('button')
  await expect(only).toHaveText(['Keep reading'])

  await open(page, '&wallet=connected')
  await stands(page, 'failed')
  await expect(reason(page)).toHaveText(
    'We couldn’t confirm your last wallet tip. Check your wallet before tipping again.'
  )
  await expect(only).toHaveText(['Keep reading'])
  await fitsWidth(dock(page))
  await tap(page, action(page))
  await stands(page, 'idle')
  await expect(reason(page)).toHaveCount(0)
  await expect(action(page)).toHaveText('Tip Tomás $1 from wallet')
  await expect(page.locator('.qt-read__dock-row')).toBeVisible()
  await expect(sheet(page)).toHaveCount(0)
  // Long enough for a wallet to be asked, had the press been a tip.
  await page.waitForTimeout(500)
  await stands(page, 'idle')
  expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
  expect(await prepared(page)).toBe(0)

  await open(page, '&wallet=connected')
  await stands(page, 'idle')
  await expect(reason(page)).toHaveCount(0)
})

for (const [how, pay, phase, words] of [
  // Its button would send a second tip.
  ['refused', 'failed&code=TAB_PREPARE_EXPIRED', 'failed', 'Try again $1'],
  ['with no answer yet', 'failed-unknown', 'other', 'Checking this tip $1'],
] as const)
  test(`a tip from the balance ${how} still says so beside the warning of a wallet tip, and no second tip is offered`, async ({
    page,
  }) => {
    await open(page, `&wallet=connected&pay=${pay}`)
    const row = page.locator('.qt-read__dock-row')
    // The sign-in link stands in the row too, out of sight for this reader.
    const button = row.locator('.qt-tip__button').filter({ visible: true })
    await tap(page, button)
    await expect(row.locator('.qt-tip')).toHaveAttribute('data-phase', phase)
    await expect(button).toHaveText(words)
    // What the tab keeps of a wallet tip whose time ends now, of the reader who
    // is signed in on this page.
    await page.evaluate((key) => {
      const note = { unconfirmed: true, reader: 'u1' }
      sessionStorage.setItem(key, JSON.stringify(note))
      dispatchEvent(new StorageEvent('storage', { key }))
    }, PENDING_KEY)
    await stands(page, 'failed')
    await expect(reason(page)).toHaveText(
      'We couldn’t confirm your last wallet tip. Check your wallet before tipping again.'
    )
    await expect(action(page)).toHaveText('Keep reading')
    const refused = phase === 'failed'
    const said = refused ? row.locator('.qt-tip__note') : button
    // At 320 wide the bar is the wallet tip's alone (17rem, read.css): the
    // other tip's words are away until the warning is read.
    const alone = page.viewportSize()!.width <= 320
    await expect(said).toBeVisible({ visible: !alone })
    await expect(dock(page).getByRole('button')).toHaveText(
      refused || alone ? ['Keep reading'] : [words, 'Keep reading']
    )
    await expect(row.locator('.qt-tip__picks')).toBeHidden()
    await fitsWidth(dock(page))
    await tap(page, action(page))
    await expect(reason(page)).toHaveCount(0)
    await expect(said).toBeVisible()
    await expect(button).toHaveText(words)
    await expect(row.locator('.qt-tip')).toHaveAttribute('data-phase', phase)
    expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
    expect(await prepared(page)).toBe(0)
  })

// The bar has more to say than room: the warning stands, and the earlier tip's
// own button is away. Its end is then a sentence over the warning.
test('an earlier tip from the balance that is accepted beside the warning of a wallet tip: the bar says that it was sent, and offers no second one', async ({
  page,
}) => {
  await open(page, '&wallet=connected&recent=pending')
  const row = page.locator('.qt-read__dock-row')
  const button = row.locator('.qt-tip__button').filter({ visible: true })
  const picks = row.locator('.qt-tip__picks').filter({ visible: true })
  await expect(button).toHaveText('Checking this tip $1')
  // The amounts are there, so "no amounts" below says something.
  await expect(picks).toHaveCount(1)
  await page.evaluate((key) => {
    const note = { unconfirmed: true, reader: 'u1' }
    sessionStorage.setItem(key, JSON.stringify(note))
    dispatchEvent(new StorageEvent('storage', { key }))
  }, PENDING_KEY)
  await stands(page, 'failed')
  await expect(reason(page)).toBeVisible()
  await expect(picks).toHaveCount(0)
  await page.evaluate(() =>
    (window as unknown as { recent: { end(state: string): void } }).recent.end(
      'accepted'
    )
  )
  const end = dock(page).locator('[data-row="earlier-end"]')
  await expect(end).toBeVisible()
  await expect(end).toHaveText('Your earlier tip was sent.')
  await expect(reason(page)).toBeVisible()
  const offers = dock(page).getByRole('button', { name: /^(Tip|Try|Send)/ })
  await expect(offers).toHaveCount(0)
  await expect(picks).toHaveCount(0)
  await fitsWidth(dock(page))
  // The warning is read: the balance's button comes back for a new tip.
  await tap(page, action(page))
  await expect(reason(page)).toHaveCount(0)
  await expect(button).toHaveText('Tip Tomás $1')
  expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
  expect(await prepared(page)).toBe(0)
})

test('a second tab is not held by the first tab’s open tip', async ({
  page,
  context,
}) => {
  await open(page, '&wallet=connected')
  await tap(page, action(page))
  await stands(page, 'sending')

  const second = await context.newPage()
  await open(second, '&wallet=connected')
  await expect(action(second)).toHaveText('Tip Tomás $1 from wallet')
  await tap(second, action(second))
  await stands(second, 'sending')
  expect((await wallet(second)).approvals).toBe(1)

  // The first tab still follows its own tip to its end.
  await verify(page)
  await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
  await expect(receipt(second)).toContainText('97.5% goes to Tomás.')
})

test('a chosen line: inked from the press, marked once it has arrived', async ({
  page,
}) => {
  await open(page, '&wallet=connected')
  await tapLine(page, LINES.pesos)
  await expect(action(page)).toHaveText('Tip Tomás $1 from wallet')
  await tap(page, action(page))
  await stands(page, 'sending')
  await expect(ink(page)).toHaveCount(1)
  // The wallet has this tip: the balance's button waits.
  await expect(page.locator('.qt-read__dock-row')).toHaveAttribute('inert', '')
  // Not marked while the server still checks it.
  await expect(mine(page)).toHaveCount(0)
  await verify(page)
  await expect(receipt(page)).toContainText('Sent $1 to Tomás Reyes')
  await expect(mine(page)).toHaveCount(1)
  await expect(page.locator('.qt-read__dock-row')).not.toHaveAttribute(
    'inert',
    ''
  )
})

test('large text on a small phone: the line stays in view in every state', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await open(page, '&wallet=connected')
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%'
  })
  await tapLine(page, LINES.pesos)
  const low = async () => {
    const box = (await dock(page).boundingBox())!
    expect(box.height).toBeLessThanOrEqual(284)
    expect(box.y + box.height).toBeLessThanOrEqual(568.5)
  }
  await stands(page, 'idle')
  await low()
  await declineNext(page)
  await tap(page, action(page))
  await stands(page, 'failed')
  await low()
  await tap(page, action(page))
  await stands(page, 'sending')
  await low()
  const box = (await action(page).boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(44)
})

/**
 * The line action at 320 wide: whether its label is cut in its own box, how
 * far its words reach, how far the bar reaches beyond the wallet row, and
 * the same with the wallet row hidden.
 */
async function lineActionBox(page: Page) {
  return action(page).evaluate((el) => {
    const label = el.querySelector<HTMLElement>('.qt-tip__label') ?? el
    const dock = el.closest('.qt-read__dock')!
    const row = el.closest<HTMLElement>('.qt-read__wallet')!
    const barRight = () =>
      Math.max(
        ...[...dock.querySelectorAll('*')]
          .filter((n) => !row.contains(n))
          .map((n) => n.getBoundingClientRect().right)
      )
    const words = document.createRange()
    words.selectNodeContents(label)
    const text = words.getBoundingClientRect()
    const shown = barRight()
    row.style.display = 'none'
    const hidden = barRight()
    row.style.display = ''
    return {
      cut: label.scrollWidth > label.clientWidth + 1,
      left: text.left,
      right: text.right,
      screen: document.documentElement.clientWidth,
      bar: shown,
      barWithoutWallet: hidden,
    }
  })
}

// The line action on a 320 wide phone, in its usual font and in a wide one
// (Linux, where CI runs, draws wider): its label is whole and on the screen,
// at 100% and at 200% text, and the wallet row makes the bar no wider.
for (const [font, wide] of FONTS)
  for (const text of [100, 200])
    test(`the line action at 320 wide, ${text}% text (${font})`, async ({
      page,
    }) => {
      await open(page, '&wallet=connected')
      if (wide) await setInAWideFont(page)
      await page.setViewportSize({ width: 320, height: 568 })
      await tapLine(page, LINES.pesos)
      await expect(action(page)).toHaveText('Tip Tomás $1 from wallet')
      await page.evaluate((text) => {
        document.documentElement.style.fontSize = `${text}%`
      }, text)
      await stillBox(page, action(page))
      const box = await lineActionBox(page)
      expect(box.bar).toBe(box.barWithoutWallet)
      expect(box.cut).toBe(false)
      expect(box.left).toBeGreaterThanOrEqual(0)
      expect(box.right).toBeLessThanOrEqual(box.screen)
    })

/** A stand-in WalletConnect project ID: 32 lowercase hexadecimal. */
const STAND_IN_PROJECT_ID = '0123456789abcdef0123456789abcdef'

const walletRow = (page: Page, name: string) =>
  sheet(page).getByRole('button', { name: new RegExp(`^${name} `) })
const help = (page: Page) => sheet(page).locator('[data-wallet-help]')
const phoneNote = (page: Page) => sheet(page).locator('[data-phone-note]')

/** The page reports a phone: no hover, a coarse pointer. */
async function skipUnlessPhone(page: Page) {
  const phone = await page.evaluate(
    () => matchMedia('(hover: none) and (pointer: coarse)').matches
  )
  test.skip(!phone, 'The phone lines show only where the page reports a phone')
}

test('on a phone with no WalletConnect: the sheet names only the wallets that work here', async ({
  page,
}) => {
  await open(page, '&wallets=phone')
  await skipUnlessPhone(page)
  await tap(page, action(page))
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'choose')
  await expect(walletRow(page, 'xBull')).toContainText(
    'Opens wallet.xbull.app in a new window'
  )
  await expect(walletRow(page, 'Albedo')).toContainText(
    'Opens albedo.link in a new window'
  )
  await expect(walletRow(page, 'Mobile wallet')).toHaveCount(0)
  await expect(phoneNote(page)).toHaveText(
    'On this phone, xBull and Albedo work in this browser.'
  )
  await expect(sheet(page)).not.toContainText('extension')
  await expect(
    sheet(page).getByRole('button', { name: 'No wallet on this phone?' })
  ).toBeVisible()
  await fitsWidth(sheet(page))
})

test('on a phone with a WalletConnect project ID: the mobile wallet row leads', async ({
  page,
}) => {
  await open(page, `&wallets=phone&walletconnect=${STAND_IN_PROJECT_ID}`)
  await skipUnlessPhone(page)
  await tap(page, action(page))
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'choose')
  const first = sheet(page).locator('.qt-add__wallet').first()
  await expect(first).toContainText('Mobile wallet')
  await expect(first).toContainText('Opens a wallet app on your phone')
  await expect(first).toBeFocused()
  await expect(walletRow(page, 'xBull')).toBeVisible()
  await expect(walletRow(page, 'Albedo')).toBeVisible()
  await expect(phoneNote(page)).toHaveText(
    'A wallet app on this phone connects through Mobile wallet. xBull and Albedo also work in this browser.'
  )
  await expect(sheet(page)).not.toContainText('extension')
  await fitsWidth(sheet(page))
})

test('"No wallet on this phone?" helps and never closes the sheet: a wallet that opens here, or Back', async ({
  page,
}) => {
  // Signed in: no first tip with a passkey to offer.
  await open(page, '&wallets=phone')
  await skipUnlessPhone(page)
  await tap(page, action(page))
  await tapWallet(
    page,
    sheet(page).getByRole('button', { name: 'No wallet on this phone?' })
  )
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'choose')
  await expect(help(page)).toContainText(
    'A Stellar wallet is an app or website that holds your XLM and approves each payment you make.'
  )
  await expect(help(page).locator('.qt-add__wallet')).toHaveCount(2)
  await expect(walletRow(page, 'xBull')).toBeVisible()
  await expect(walletRow(page, 'Albedo')).toBeVisible()
  await expect(help(page).locator('[data-wallet-help-passkey]')).toHaveCount(0)
  await fitsWidth(sheet(page))

  await tap(page, help(page).getByRole('button', { name: 'Back' }))
  await expect(help(page)).toHaveCount(0)
  await expect(phoneNote(page)).toBeVisible()

  await tap(
    page,
    sheet(page).getByRole('button', { name: 'No wallet on this phone?' })
  )
  await tapWallet(page, walletRow(page, 'Albedo'))
  await expect(sheet(page)).toHaveCount(0)
  await stands(page, 'sending')
  expect(await wallet(page)).toEqual({ approvals: 1, connects: 1 })
})

// The tip without a wallet, in "No wallet yet": the first tip's own start,
// on the fixture's first-tip services (e2e/fixtures/read/firstTipServices.ts,
// `firstTip=fixture`). Signed out, at a $1 cap (the live site's signed-out
// offer), with the wallets a phone browser offers.
const NO_WALLET = '&pay=signed-out&offer=high&wallets=phone&firstTip=fixture'
const NOTICE =
  'A passkey gives you a Quilltip account and $5 of practice money. This $1 comes out of it, and the rest is ready to tip from this phone.'
const FINE =
  'Quilltip runs on Stellar testnet. Tips have no cash value. By continuing you agree to the Terms.'
/** A long line of the article: the sheet shows three rows of it. */
const LONG_LINE =
  'Every evening after the dishes she sat at the kitchen table and wrote down what had gone out and what had come in.'

type Asks = { asked: boolean[]; prepares: number; creates: number }
/** The passkeys the page asked the system for, with whether each ask came
 * inside the press's user activation, and the challenges it prepared. */
const asks = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      __passkeyAsks?: boolean[]
      __firstTip?: { prepares: number; creates: number }
    }
    return {
      asked: w.__passkeyAsks ?? [],
      prepares: w.__firstTip?.prepares ?? 0,
      creates: w.__firstTip?.creates ?? 0,
    } satisfies Asks
  })

/**
 * A browser that can make a passkey, in every engine (WebKit on Linux
 * cannot by itself), and a stand-in for the system's passkey sheet: it
 * makes the passkey (`make`), the person closes it (`cancel`), or the
 * browser refuses to make one after all (`refuse`).
 */
async function systemSheet(page: Page, answer: 'make' | 'cancel' | 'refuse') {
  await page.addInitScript(passkeysOffered)
  await page.addInitScript((answer) => {
    const asked: boolean[] = ((
      window as unknown as { __passkeyAsks: boolean[] }
    ).__passkeyAsks = [])
    const create = () => {
      asked.push(navigator.userActivation?.isActive ?? false)
      return answer === 'make'
        ? new Promise((made) =>
            setTimeout(() => made({ id: 'fixture-credential' }), 150)
          )
        : Promise.reject(
            answer === 'cancel'
              ? new DOMException('The person closed it.', 'NotAllowedError')
              : new DOMException('Not on this browser.', 'SecurityError')
          )
    }
    // In place of the browser's own (WebKit keeps its method read-only).
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: { create, get: create },
    })
  }, answer)
}

/** "No wallet on this phone?" on a chosen line; `first` runs once the
 * article shows. */
async function openHelp(
  page: Page,
  query: string,
  line: string = LINES.pesos,
  first?: () => Promise<void>,
  waitUntil?: 'load' | 'domcontentloaded'
) {
  await open(page, query, waitUntil)
  await skipUnlessPhone(page)
  await first?.()
  await tapLine(page, line)
  await expect(action(page)).toHaveText('Use a wallet')
  await tap(page, action(page))
  const ask = sheet(page).getByRole('button', {
    name: 'No wallet on this phone?',
  })
  // Under the rows: on a short screen the sheet scrolls to it.
  await ask.scrollIntoViewIfNeeded()
  await tap(page, ask)
  await expect(help(page)).toBeVisible()
}

const passkeyButton = (page: Page) =>
  help(page).locator('[data-wallet-help-passkey]')

test('"Create a passkey and tip $1" in the help: one press makes the passkey, and the bar sends this tip', async ({
  page,
}) => {
  await systemSheet(page, 'make')
  await openHelp(page, NO_WALLET)
  // The first tip's own sentences are in view before the press.
  await expect(passkeyButton(page)).toHaveText('Create a passkey and tip $1')
  await expect(passkeyButton(page)).toBeEnabled()
  await expect(help(page)).toContainText(NOTICE)
  await expect(help(page)).toContainText(FINE)
  for (const part of [
    help(page).getByText(NOTICE),
    passkeyButton(page),
    help(page).getByRole('link', { name: 'Terms' }),
  ])
    await expect(part).toBeInViewport({ ratio: 1 })
  // Its passkey was prepared while the help showed: one challenge.
  expect(await asks(page)).toEqual({ asked: [], prepares: 1, creates: 0 })

  await tap(page, passkeyButton(page))
  // The system's sheet, asked once, inside the press.
  await expect.poll(async () => (await asks(page)).asked).toEqual([true])
  expect((await asks(page)).creates).toBe(1)
  // No second sheet with the same button: the wallet sheet closes, and the
  // bar sends this line's $1 as the account opens.
  await expect(sheet(page)).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.qt-read__dock')).toContainText('Sending $1')
  expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
})

// The network costs too much for a first gift: the same press saves the tip.
const SAVE = `${NO_WALLET}&firstTipMode=save`
const SAVE_NOTICE =
  'This $1 will be saved, not sent. The network is too expensive for a first tip right now. When it is cheaper, Quilltip gives you $5 of practice money and sends this tip from it. If that does not happen within 7 days, or if you sign out here or link a wallet, the tip is dropped.'

test('at a high network price the help says the tip is saved, not sent, before the passkey', async ({
  page,
}) => {
  await systemSheet(page, 'cancel')
  await openHelp(page, SAVE)
  await expect(passkeyButton(page)).toHaveText('Save this $1 with a passkey')
  await expect(passkeyButton(page)).toBeEnabled()
  await expect(help(page)).toContainText(SAVE_NOTICE)
  await expect(help(page)).toContainText(FINE)
  await expect(help(page)).not.toContainText('comes out of it')
  await passkeyButton(page).scrollIntoViewIfNeeded()
  for (const part of [
    help(page).getByText(SAVE_NOTICE),
    passkeyButton(page),
    help(page).getByRole('link', { name: 'Terms' }),
  ])
    await expect(part).toBeInViewport({ ratio: 1 })
  // Closed at the prompt: no account, and nothing kept.
  await tap(page, passkeyButton(page))
  await expect.poll(async () => (await asks(page)).asked).toEqual([true])
  await expect(
    help(page).getByText('No account was made. Nothing was saved.')
  ).toBeVisible()
  await expect(passkeyButton(page)).toHaveText('Save this $1 with a passkey')
  await expect(page.locator('.qt-read__dock')).not.toContainText('Saving')
  expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
})

test('a closed passkey sheet comes back to the help: no passkey was made, nothing was sent', async ({
  page,
}) => {
  await systemSheet(page, 'cancel')
  await openHelp(page, NO_WALLET)
  await expect(passkeyButton(page)).toBeEnabled()
  await tap(page, passkeyButton(page))
  await expect.poll(async () => (await asks(page)).asked).toEqual([true])
  await expect(
    help(page).getByText('No passkey was made. Nothing was sent.')
  ).toBeVisible()
  await expect(passkeyButton(page)).toHaveText('Create a passkey and tip $1')
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'choose')
  await expect(page.locator('.qt-read__dock')).not.toContainText('Sending')
  // Asked again from the next press, with the same help.
  await expect(passkeyButton(page)).toBeEnabled()
  await tap(page, passkeyButton(page))
  await expect.poll(async () => (await asks(page)).asked).toEqual([true, true])
  expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
})

test('a browser that refuses the passkey at the press: the help says so, and the wallets stay', async ({
  page,
}) => {
  await systemSheet(page, 'refuse')
  await openHelp(page, NO_WALLET)
  await expect(passkeyButton(page)).toBeEnabled()
  await tap(page, passkeyButton(page))
  await expect(
    help(page).getByText(
      'This browser cannot make a passkey. Nothing was sent.'
    )
  ).toBeVisible()
  await expect(passkeyButton(page)).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(help(page).locator('.qt-add__wallet')).toHaveCount(2)
  expect((await asks(page)).asked).toEqual([true])
  // The testnet line is said again under the sheet.
  await expect(sheet(page).locator('.qt-add__foot')).toBeVisible()
})

test('signed out, in a browser that cannot make a passkey: the help offers no passkey, only the wallets and Back', async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, 'PublicKeyCredential', {
      value: undefined,
      configurable: true,
    })
  )
  await openHelp(page, NO_WALLET)
  await expect(help(page).locator('.qt-add__wallet')).toHaveCount(2)
  await expect(passkeyButton(page)).toHaveCount(0)
  await expect(help(page)).not.toContainText('passkey')
  await expect(help(page).getByRole('button', { name: 'Back' })).toBeVisible()
  // No passkey was prepared for it.
  expect((await asks(page)).prepares).toBe(0)
})

test('the help closed, the bar’s press is as before it opened: the passkey, with no sheet, each time', async ({
  page,
}) => {
  await systemSheet(page, 'cancel')
  await openHelp(page, NO_WALLET)
  await expect(passkeyButton(page)).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // The sheet is off the screen.
  await page.waitForTimeout(600)
  const press = dock(page).locator('[data-when="signed-out"] .qt-read__signin')
  for (const asked of [[true], [true, true]]) {
    await tap(page, press)
    await expect.poll(async () => (await asks(page)).asked).toEqual(asked)
    await expect(dock(page)).toContainText(
      'No account was made. Nothing was sent.'
    )
    await expect(press).not.toHaveAttribute('aria-busy')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  // One challenge served the line, the help and both presses.
  expect((await asks(page)).prepares).toBe(1)
})

test('a first tip at another amount than the sheet shows is not offered in the help', async ({
  page,
}) => {
  await systemSheet(page, 'make')
  // The fixture's usual signed-out offer is $0.10: not this sheet's $1.
  await openHelp(page, '&pay=signed-out&wallets=phone&firstTip=fixture')
  await expect(help(page).locator('.qt-add__wallet')).toHaveCount(2)
  await expect(passkeyButton(page)).toHaveCount(0)
  // The bar made its own press ready on this line; the help asked for none.
  expect((await asks(page)).prepares).toBe(1)
})

test('"No wallet yet" moves nothing while the wallets are read', async ({
  page,
}) => {
  await systemSheet(page, 'make')
  // The kit takes a second to list its wallets, as on the live site.
  await openHelp(page, `${NO_WALLET}&walletsMs=1000`)
  const places = () =>
    help(page).evaluate((el) =>
      [...el.querySelectorAll('button, a')].map((b) => {
        const r = b.getBoundingClientRect()
        return `${(b as HTMLElement).innerText.trim().split('\n')[0]} ${Math.round(r.top)}`
      })
    )
  const at0 = await places()
  await page.waitForTimeout(1000)
  const at1 = await places()
  await page.waitForTimeout(1000)
  const at2 = await places()
  expect(at0).toHaveLength(5)
  expect(at1).toEqual(at0)
  expect(at2).toEqual(at0)
})

for (const [font, wide] of FONTS)
  test(`"No wallet yet" at its width, 844 high (${font}): every action on screen without a scroll, the line in three rows`, async ({
    page,
  }) => {
    await systemSheet(page, 'make')
    await openHelp(page, NO_WALLET, LONG_LINE, async () => {
      if (wide) await setInAWideFont(page)
      const width = page.viewportSize()!.width
      await page.setViewportSize({ width, height: 844 })
    })
    await expect(passkeyButton(page)).toBeEnabled()
    await stillBox(page, passkeyButton(page))
    for (const part of [
      help(page).getByRole('button', { name: 'Back' }),
      passkeyButton(page),
      help(page).getByRole('link', { name: 'Terms' }),
      walletRow(page, 'xBull'),
      walletRow(page, 'Albedo'),
    ])
      await expect(part).toBeInViewport({ ratio: 1 })
    const fit = await sheet(page).evaluate((el) => {
      const body = el.closest('.qt-modal__body') as HTMLElement
      const line = el.querySelector<HTMLElement>('.qt-wallet-tip__line p')!
      const label = el.querySelector<HTMLElement>(
        '[data-wallet-help-passkey] .qt-button__label'
      )!
      return {
        scrolls: body.scrollHeight > body.clientHeight + 1,
        rows: Math.round(
          line.clientHeight / parseFloat(getComputedStyle(line).lineHeight)
        ),
        lineCut: line.scrollHeight > line.clientHeight + 1,
        labelCut: label.scrollWidth > label.clientWidth + 1,
      }
    })
    expect(fit).toEqual({
      scrolls: false,
      rows: 3,
      lineCut: true,
      labelCut: false,
    })
    await fitsWidth(page)
  })

/**
 * A system passkey sheet the test answers by hand: `__passkeyMade()` makes
 * the passkey, `__passkeyClosed()` closes it. `honorsAbort`: the page
 * closing it (an aborted call) ends it, as a browser's own sheet does;
 * without it the sheet stays up until the test answers, as a slow one can.
 */
async function heldSystemSheet(page: Page, honorsAbort: boolean) {
  await page.addInitScript(passkeysOffered)
  await page.addInitScript((honorsAbort) => {
    const w = window as unknown as {
      __passkeyAsks: boolean[]
      __passkeyAborts: number
      __passkeyMade?: () => void
      __passkeyClosed?: () => void
    }
    w.__passkeyAsks = []
    w.__passkeyAborts = 0
    const create = (options?: { signal?: AbortSignal }) => {
      w.__passkeyAsks.push(navigator.userActivation?.isActive ?? false)
      return new Promise((made, closed) => {
        w.__passkeyMade = () => made({ id: 'fixture-credential' })
        w.__passkeyClosed = () =>
          closed(new DOMException('The person closed it.', 'NotAllowedError'))
        options?.signal?.addEventListener('abort', () => {
          w.__passkeyAborts++
          if (honorsAbort)
            closed(new DOMException('The page closed it.', 'AbortError'))
        })
      })
    }
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: { create, get: create },
    })
  }, honorsAbort)
}

const answer = (page: Page, how: '__passkeyMade' | '__passkeyClosed') =>
  page.evaluate(
    (how) => (window as unknown as Record<string, () => void>)[how]!(),
    how
  )

type FirstTipNow = { phase: string; passage?: { text: string } | null }
/** The first tip the bar carries: its phase and the line it sends. */
const firstTipNow = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __firstTipNow: () => FirstTipNow }).__firstTipNow()
  )

/** The help again, on another line of the same page. */
async function helpOnLine(page: Page, line: string) {
  await tapLine(page, line)
  await expect(action(page)).toHaveText('Use a wallet')
  await tap(page, action(page))
  const ask = sheet(page).getByRole('button', {
    name: 'No wallet on this phone?',
  })
  await ask.scrollIntoViewIfNeeded()
  await tap(page, ask)
  await expect(help(page)).toBeVisible()
}

/** The tip bar's own first-tip sheet, on a chosen line. */
const firstTipSheet = (page: Page) => page.locator('.qt-newcomer')
const firstTipCreate = (page: Page) =>
  firstTipSheet(page).getByRole('button', {
    name: 'Create a passkey and tip $1',
  })
async function firstTipOnLine(page: Page, line: string) {
  await tapLine(page, line)
  await tap(
    page,
    page
      .locator(
        '.qt-read__control button:not([data-wallet-tip-action]), .qt-read__control a'
      )
      .filter({ hasText: /Tip/ })
      .filter({ visible: true })
      .first()
  )
  await expect(firstTipSheet(page)).toBeVisible({ timeout: 10_000 })
}

test('a passkey prompt left up on one line, then the help on another: the press sends the line the help shows', async ({
  page,
}) => {
  await heldSystemSheet(page, false)
  await openHelp(page, NO_WALLET, LINES.pesos)
  await expect(passkeyButton(page)).toBeEnabled()
  await tap(page, passkeyButton(page))
  await expect.poll(async () => (await asks(page)).creates).toBe(1)
  // The sheet closes; this prompt stays up.
  await page.keyboard.press('Escape')
  await expect(sheet(page)).toHaveCount(0)
  await helpOnLine(page, LINES.gate)
  await expect(sheet(page)).toContainText(LINES.gate)
  // The prompt ends with no passkey: the help's own line is the tip now.
  await answer(page, '__passkeyClosed')
  await expect(passkeyButton(page)).toBeEnabled()
  await tap(page, passkeyButton(page))
  await expect.poll(async () => (await asks(page)).creates).toBe(2)
  await answer(page, '__passkeyMade')
  await expect.poll(async () => (await firstTipNow(page)).phase).toBe('opening')
  expect((await firstTipNow(page)).passage?.text).toBe(LINES.gate)
})

test("the first-tip sheet: a prompt left up on one line, then the sheet on another: the press sends the sheet's line", async ({
  page,
}) => {
  await heldSystemSheet(page, false)
  // A press whose passkey is late opens the sheet, not the prompt.
  await open(page, `${NO_WALLET}&prepareMs=6000`)
  await skipUnlessPhone(page)
  await firstTipOnLine(page, LINES.pesos)
  await expect(firstTipCreate(page)).toBeEnabled()
  await tap(page, firstTipCreate(page))
  await expect.poll(async () => (await asks(page)).creates).toBe(1)
  await page.keyboard.press('Escape')
  await expect(firstTipSheet(page)).toHaveCount(0)
  await firstTipOnLine(page, LINES.gate)
  await answer(page, '__passkeyClosed')
  await expect(firstTipSheet(page)).toContainText(LINES.gate)
  await expect(firstTipCreate(page)).toBeEnabled()
  await tap(page, firstTipCreate(page))
  await expect.poll(async () => (await asks(page)).creates).toBe(2)
  await answer(page, '__passkeyMade')
  await expect.poll(async () => (await firstTipNow(page)).phase).toBe('opening')
  expect((await firstTipNow(page)).passage?.text).toBe(LINES.gate)
})

test('while the passkey prompt is up no wallet and no Back work, and closing the sheet closes the prompt', async ({
  page,
}) => {
  await heldSystemSheet(page, true)
  await openHelp(page, NO_WALLET)
  await expect(passkeyButton(page)).toBeEnabled()
  await tap(page, passkeyButton(page))
  await expect.poll(async () => (await asks(page)).creates).toBe(1)
  await expect(walletRow(page, 'xBull')).toBeDisabled()
  await expect(walletRow(page, 'Albedo')).toBeDisabled()
  await expect(help(page).getByRole('button', { name: 'Back' })).toBeDisabled()
  // The sheet closes: so does the prompt, and nothing is sent.
  await page.keyboard.press('Escape')
  await expect(sheet(page)).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __passkeyAborts: number }).__passkeyAborts
      )
    )
    .toBe(1)
  expect((await firstTipNow(page)).phase).toBe('idle')
  expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
  // The help again (on another line: a second tap on the chosen one lets it
  // go): the wallets work, and the passkey is offered afresh.
  await helpOnLine(page, LINES.gate)
  await expect(passkeyButton(page)).toBeEnabled()
  await expect(walletRow(page, 'xBull')).toBeEnabled()
})

test('signed in from another tab while the help is open: no passkey is offered', async ({
  page,
}) => {
  await heldSystemSheet(page, true)
  await openHelp(page, NO_WALLET)
  await expect(passkeyButton(page)).toBeEnabled()
  await page.evaluate(() =>
    (window as unknown as { __signInElsewhere: () => void }).__signInElsewhere()
  )
  await expect(passkeyButton(page)).toHaveCount(0)
  await expect(help(page)).not.toContainText('passkey')
  await expect(help(page).locator('.qt-add__wallet')).toHaveCount(2)
  expect((await asks(page)).creates).toBe(0)
})

test('refused as signed in at the press: the help says so, offers no passkey again, and asks the phone for none', async ({
  page,
}) => {
  await heldSystemSheet(page, true)
  await openHelp(page, `${NO_WALLET}&firstTipCreate=signed-in`)
  await expect(passkeyButton(page)).toBeEnabled()
  await tap(page, passkeyButton(page))
  await expect(help(page).locator('[data-wallet-help-note]')).toHaveText(
    'You are already signed in. Nothing was sent.'
  )
  await expect(passkeyButton(page)).toHaveCount(0)
  // The wallets stay; no passkey was asked for.
  await expect(help(page).locator('.qt-add__wallet')).toHaveCount(2)
  expect((await asks(page)).creates).toBe(0)
  // That session signed out in another tab: the passkey is offered again.
  await page.evaluate(() => dispatchEvent(new StorageEvent('storage')))
  await expect(passkeyButton(page)).toHaveText('Create a passkey and tip $1')
  await expect(passkeyButton(page)).toBeEnabled()
  await expect(help(page).locator('[data-wallet-help-note]')).toHaveCount(0)
})

for (const [after, query] of [
  ['before a press', NO_WALLET],
  ['after a closed prompt', NO_WALLET],
  ['at a high network price', SAVE],
] as const)
  test(`"No wallet yet" at 200% text, ${after}: the Terms are in view with the button`, async ({
    page,
  }) => {
    await heldSystemSheet(page, true)
    await openHelp(page, query, LONG_LINE, async () => {
      const width = page.viewportSize()!.width
      await page.setViewportSize({ width, height: 844 })
    })
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await expect(passkeyButton(page)).toBeEnabled()
    if (after === 'after a closed prompt') {
      await passkeyButton(page).scrollIntoViewIfNeeded()
      await tap(page, passkeyButton(page))
      await expect.poll(async () => (await asks(page)).creates).toBe(1)
      await answer(page, '__passkeyClosed')
      await expect(
        help(page).getByText('No passkey was made. Nothing was sent.')
      ).toBeVisible()
      await expect(passkeyButton(page)).toBeEnabled()
    }
    // Scrolled to the button, as a person does to press it.
    await passkeyButton(page).scrollIntoViewIfNeeded()
    await stillBox(page, passkeyButton(page))
    await expect(passkeyButton(page)).toBeInViewport({ ratio: 1 })
    await expect(
      help(page).getByRole('link', { name: 'Terms' })
    ).toBeInViewport({ ratio: 1 })
    await expect(
      help(page).getByText('Quilltip runs on Stellar testnet.', {
        exact: false,
      })
    ).toBeInViewport()
  })

test('a passkey made for one line while the help shows another: the bar sends the first line, and no sheet still shows the other', async ({
  page,
}) => {
  await heldSystemSheet(page, false)
  await openHelp(page, NO_WALLET, LINES.pesos)
  await expect(passkeyButton(page)).toBeEnabled()
  await tap(page, passkeyButton(page))
  await expect.poll(async () => (await asks(page)).creates).toBe(1)
  await page.keyboard.press('Escape')
  await expect(sheet(page)).toHaveCount(0)
  await helpOnLine(page, LINES.gate)
  // The prompt for the first line is answered: a passkey is made.
  await answer(page, '__passkeyMade')
  await expect.poll(async () => (await firstTipNow(page)).phase).toBe('opening')
  expect((await firstTipNow(page)).passage?.text).toBe(LINES.pesos)
  // Nothing on screen still offers or names the other line's tip.
  await expect(sheet(page)).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const dock = page.locator('.qt-read__dock')
  await expect(dock).toContainText('Sending $1')
  await expect(dock).not.toContainText(LINES.gate)
})

/** The bar's names and money, as drawn: how much of the row's name and of the
 * wallet button's shows, in percent, and each piece of the figure and of the
 * button's "$1 from wallet" that is cut, or out of the screen. */
const named = (page: Page) =>
  dock(page).evaluate((bar) => {
    /** The part of a piece of text that no box around it hides. */
    const seen = (text: Text) => {
      const range = document.createRange()
      range.selectNodeContents(text)
      const all = range.getBoundingClientRect()
      let [left, right] = [all.left, all.right]
      for (let el = text.parentElement; el; el = el.parentElement) {
        if (getComputedStyle(el).overflowX === 'visible') continue
        const box = el.getBoundingClientRect()
        left = Math.max(left, box.left)
        right = Math.min(right, box.right)
      }
      left = Math.max(left, 0)
      right = Math.min(right, innerWidth)
      return { all: all.width, shown: Math.max(0, right - left), top: all.top }
    }
    const pieces = (root: Element | null | undefined) => {
      const found: Text[] = []
      if (!root || !root.checkVisibility()) return found
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        if (
          node.textContent!.trim() &&
          !node.parentElement!.closest('.qt-visually-hidden')
        )
          found.push(node as Text)
      return found
    }
    const button = [...bar.querySelectorAll('[data-wallet-tip-action]')].find(
      (el) => el.checkVisibility()
    )
    const cut = [
      ...pieces(bar.querySelector('.qt-balance-caption .qt-money__figure')),
      ...pieces(button?.querySelector('.qt-tip__first')),
      ...pieces(button?.querySelector('.qt-tip__amount')),
    ]
      .filter((text) => {
        const { all, shown, top } = seen(text)
        return shown < all - 1 || top < 0 || top > innerHeight
      })
      .map((text) => text.textContent)
    const share = (root: Element | null | undefined) => {
      const text = pieces(root).map(seen)[0]
      return text ? Math.round((text.shown / text.all) * 100) : 0
    }
    return {
      cut,
      name: share(bar.querySelector('.qt-read__by bdi')),
      paid: share(button?.querySelector('.qt-tip__rest')),
      button: button?.textContent,
      sideways:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    }
  })

for (const [who, query, first] of [
  ['a writer', '', 'Tomás'],
  ['a writer with a long name', '&writer=fifty', 'Wolfgangalexandrovic'],
] as const)
  for (const [width, height, text] of [
    [320, 568, 100],
    [390, 844, 100],
    [1440, 900, 100],
    [320, 568, 200],
    [390, 844, 200],
  ] as const)
    test(`a line opened from its link, signed in with too little to tip, at ${width} and ${text}% text: the bar names ${who}, and no money is cut`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      if (text > 100)
        await page.addInitScript(() =>
          addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = '200%'
          })
        )
      await page.goto(
        `${ARTICLE_PATH}?run=${run}&pay=needs-funds${query}#s-2-0`
      )
      await expect(action(page)).toHaveText(`Tip ${first} $1 from wallet`)
      await page.evaluate(() => document.fonts.ready)
      await expect
        .poll(() => named(page))
        .toMatchObject({ cut: [], sideways: 0 })
      const { name, paid } = await named(page)
      // The button's name is whole: twenty letters too, but for the last one
      // or two of them on a small phone at twice the text size.
      expect(paid).toBeGreaterThanOrEqual(
        query && width === 320 && text > 100 ? 75 : 100
      )
      // The row's name is whole from 390 px. A small phone may cut it, and at
      // twice the text size it leaves the row: the wallet button has it whole.
      if (text === 100 && !query && width >= 390) expect(name).toBe(100)
      else if (text === 100)
        expect(name).toBeGreaterThan(width >= 390 ? 25 : 15)
      await expect(page.locator('.qt-read__by')).toHaveText(
        query
          ? 'By Wolfgangalexandrovic Featherstonehaugh-Montgomerys'
          : 'By Tomás Reyes'
      )
    })

for (const text of [100, 200])
  test(`a balance of five figures, at 320 and ${text}% text: none of the money is cut`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await open(page)
    await page.evaluate(
      ({ text }) => {
        document.documentElement.style.fontSize = `${text}%`
        ;(
          window as unknown as { __leavesToSpend: (cents: number) => void }
        ).__leavesToSpend(1_234_567)
      },
      { text }
    )
    const figure = dock(page).locator('.qt-balance-caption .qt-money__figure')
    // Its words for a screen reader follow it.
    await expect(figure).toHaveText(/^≈\$12,345\.67about/)
    await expect.poll(() => named(page)).toMatchObject({ cut: [], sideways: 0 })
    // The row opens Balance: its sign for that is whole too.
    const row = dock(page).locator('.qt-balance-caption')
    const ends = await row.evaluate((el) => {
      const { left, right } = el.getBoundingClientRect()
      const sign = el.querySelector('svg')!.getBoundingClientRect()
      return { left, right, sign: { from: sign.left, to: sign.right } }
    })
    expect(ends.left).toBeGreaterThanOrEqual(0)
    expect(ends.right).toBeLessThanOrEqual(320)
    expect(ends.sign.from).toBeGreaterThanOrEqual(ends.left)
    expect(ends.sign.to).toBeLessThanOrEqual(ends.right)
  })

test('the name in the row stands in the same place before the balance comes', async ({
  page,
}) => {
  await open(page)
  const name = page.locator('.qt-read__by bdi')
  await expect(name).toBeVisible()
  const withFigure = await stillBox(page, name)
  await page.addStyleTag({
    content: '.qt-read__dock .qt-balance-caption { display: none !important }',
  })
  const without = await stillBox(page, name)
  expect(without.x).toBe(withFigure.x)
  // Its row takes the figure's line: up to a pixel lower.
  expect(Math.abs(without.y - withFigure.y)).toBeLessThanOrEqual(1)
})

test('with a wallet connected, the button names the writer before the wallet is asked', async ({
  page,
}) => {
  await open(page, '&wallet=connected')
  await tapLine(page, LINES.pesos)
  await expect(action(page)).toHaveText('Tip Tomás $1 from wallet')
  expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
  expect((await named(page)).cut).toEqual([])
  await tap(page, action(page))
  await stands(page, 'sending')
  expect((await wallet(page)).approvals).toBe(1)
})

/** A video that starts with the page and never gets an answer, as behind a
 * network that drops its host: the load event does not come. The app's page
 * has the video in its first HTML. This page draws the article by script, so
 * a frame with the same kind of address stands in for it. */
async function videoNeverAnswers(page: Page) {
  let asked = 0
  await page.route(VIDEO_HOST, () => {
    asked += 1
  })
  await page.addInitScript(() =>
    addEventListener('DOMContentLoaded', () => {
      const frame = document.createElement('iframe')
      frame.src = 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'
      frame.hidden = true
      document.body.append(frame)
    })
  )
  return async () => {
    expect(asked).toBeGreaterThan(0)
    expect(await page.evaluate(() => document.readyState)).toBe('interactive')
  }
}

test('a video that never answers holds up no tip from the balance', async ({
  page,
}) => {
  const stillWaits = await videoNeverAnswers(page)
  await open(page, '', 'domcontentloaded')
  const tip = dock(page).locator('.qt-read__dock-row button.qt-tip__button')
  await tapLine(page, LINES.pesos)
  await expect(tip).toContainText('$1')
  // Past the time in which a button that came with the page takes no press.
  await page.waitForTimeout(WITH_PAGE_MS)
  await tap(page, tip)
  await expect(dock(page)).toContainText('Sent', { timeout: 10_000 })
  const response = await page.request.get(`/api/tips?run=${run}`)
  expect((await response.json()).accepted).toHaveLength(1)
  await stillWaits()
})

test('a video that never answers holds up no tip from a wallet', async ({
  page,
}) => {
  const stillWaits = await videoNeverAnswers(page)
  await open(page, '&wallet=connected', 'domcontentloaded')
  await tapLine(page, LINES.pesos)
  await expect(action(page)).toHaveText('Tip Tomás $1 from wallet')
  await tap(page, action(page))
  await stands(page, 'sending')
  await verify(page)
  await expect(receipt(page)).toContainText('Sent $1 to Tomás Reyes')
  await expect(mine(page)).toHaveCount(1)
  await stillWaits()
})

test('a video that never answers holds up no first tip with a passkey', async ({
  page,
}) => {
  const stillWaits = await videoNeverAnswers(page)
  await systemSheet(page, 'make')
  await openHelp(page, NO_WALLET, LINES.pesos, undefined, 'domcontentloaded')
  await expect(passkeyButton(page)).toBeEnabled()
  await tap(page, passkeyButton(page))
  await expect.poll(async () => (await asks(page)).asked).toEqual([true])
  await expect(sheet(page)).toHaveCount(0)
  await expect(page.locator('.qt-read__dock')).toContainText('Sending $1')
  await stillWaits()
})
