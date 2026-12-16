import { expect, test, type Locator, type Page } from '@playwright/test'
import { ARTICLE_PATH, LINES, TITLE } from './fixtures/read/article'

// Tip from wallet on the article's tip bar, built with it on
// (e2e/fixtures/read, READ_FIXTURE_WALLET_TIP=1). An emulated wallet and
// server (e2e/fixtures/read/walletTipLoader.ts) stand in for the wallet kit,
// Quilltip's backend and Stellar testnet; the flow, the bar and the kept tip
// are the real ones. One press and one wallet approval, said on the button:
// on its way until the server has verified it, then the receipt says it
// arrived; a declined approval sends nothing. The sheet only chooses a wallet.
// Real taps only, on what is visible, at phone widths.

let run = ''
test.beforeEach(({}, info) => {
  run = `${info.project.name}-${info.testId}-${Date.now()}`
})

async function open(page: Page, query = '') {
  await page.goto(`${ARTICLE_PATH}?run=${run}${query}`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

/** A finger tap at the middle of `target`, once it is visible and still. */
async function tap(page: Page, target: Locator) {
  let box: Awaited<ReturnType<Locator['boundingBox']>> = null
  await expect
    .poll(async () => {
      if (!(await target.isVisible())) return false
      const first = await target.boundingBox()
      await page.waitForTimeout(80)
      box = await target.boundingBox()
      return (
        first !== null && box !== null && first.x === box.x && first.y === box.y
      )
    })
    .toBe(true)
  const { x, y, width, height } = box!
  await page.touchscreen.tap(x + width / 2, y + height / 2)
}

/** A tap on the middle of a line of the body. */
async function tapLine(page: Page, needle: string) {
  const point = async () =>
    page.evaluate((needle) => {
      const body = document.getElementById('read-body')!
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(needle)
        if (at < 0) continue
        const range = document.createRange()
        const middle = at + Math.floor(needle.length / 2)
        range.setStart(node, middle)
        range.setEnd(node, middle + 1)
        const rect = range.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      }
      throw new Error(`Not in the body: ${needle}`)
    }, needle)
  await page.evaluate((needle) => {
    const body = document.getElementById('read-body')!
    const el = [...body.querySelectorAll('p')].find((p) =>
      p.textContent?.includes(needle)
    )
    el?.scrollIntoView({ block: 'center', behavior: 'instant' })
  }, needle)
  await page.waitForTimeout(300)
  const { x, y } = await point()
  await page.touchscreen.tap(x, y)
}

const action = (page: Page) =>
  page.locator('[data-wallet-tip-action]').filter({ visible: true }).first()
const stands = (page: Page, phase: string) =>
  expect(action(page)).toHaveAttribute('data-wallet-tip-action', phase)
const dock = (page: Page) => page.locator('.qt-read__dock')
const reason = (page: Page) => page.locator('.qt-read__wallet .qt-tip__note')
const receipt = (page: Page) => page.locator('.qt-receipt')
const sheet = (page: Page) => page.locator('[data-wallet-tip]')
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
const declineNext = (page: Page) =>
  page.evaluate(() => {
    ;(window as unknown as { __walletTip: Steer }).__walletTip = {
      next: 'decline',
      approvals: 0,
      connects: 0,
    }
  })
/** The server verifies the sent payment on testnet. */
const verify = (page: Page) =>
  page.evaluate(() => localStorage.setItem('fixture.walletTip.verified', '1'))

/** Nothing in it runs off the screen sideways. */
async function fitsWidth(target: Locator) {
  const overflow = await target.evaluate((el) => {
    const width = document.documentElement.clientWidth
    return [...el.querySelectorAll<HTMLElement>('*')]
      .filter((child) => {
        const r = child.getBoundingClientRect()
        return (
          r.width > 1 &&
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
  await expect(action(page)).toHaveText('Tip $1 from wallet')
  await stands(page, 'idle')
  // The testnet line shows beside the figures.
  await expect(dock(page)).toContainText('testnet')
  await tap(page, action(page))

  await expect(sheet(page)).toContainText('$1 in testnet XLM to Tomás')
  await expect(sheet(page)).toContainText('Stellar testnet. No cash value.')
  await fitsWidth(sheet(page))
  await tap(page, sheet(page).getByRole('button', { name: /Varial/ }))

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
  await expect(action(page)).toHaveText('Tip $1 from wallet')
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

test('with no account: the same one press, and a way to save after it', async ({
  page,
}) => {
  await open(page, '&wallet=connected&pay=signed-out')
  await tapLine(page, LINES.pesos)
  await tap(page, action(page))
  await stands(page, 'sending')
  await verify(page)
  await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
  await expect(
    receipt(page).getByRole('button', { name: /Save with a passkey/ })
  ).toBeVisible()
  await expect(mine(page)).toHaveCount(1)
})

for (const [name, width, height, size] of [
  ['a small phone', 360, 640, '100%'],
  ['large text on the smallest phone', 320, 568, '200%'],
] as const)
  test(`${name}: the terms are in view with the button that makes an account, also after a try that failed`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height })
    await open(page, '&wallet=connected&pay=signed-out')
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size
    }, size)
    await tap(page, action(page))
    await verify(page)
    await expect(receipt(page)).toContainText('97.5% goes to Tomás.')
    await receipt(page).evaluate((el) =>
      Promise.all(el.getAnimations().map((rise) => rise.finished))
    )
    const save = receipt(page).getByRole('button', {
      name: /^Save with a pass/,
    })
    const terms = receipt(page).getByText('By saving you agree to the Terms.')
    // As far as it must scroll for the button, and no further.
    await save.evaluate((el) => el.scrollIntoView({ block: 'end' }))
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
  await tap(page, action(page))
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
  await expect(action(page)).toHaveText('Tip $1 from wallet')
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
  await expect(action(second)).toHaveText('Tip $1 from wallet')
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
