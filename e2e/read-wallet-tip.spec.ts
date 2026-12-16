import { expect, test, type Locator, type Page } from '@playwright/test'
import { ARTICLE_PATH, LINES, TITLE } from './fixtures/read/article'
import { passkeysOffered } from './helpers/webAuthn'
import { FONTS, setInAWideFont } from './helpers/wideFont'

// Tip from wallet on the article's tip bar, built with it on
// (e2e/fixtures/read, READ_FIXTURE_WALLET_TIP=1). An emulated wallet and
// server (e2e/fixtures/read/walletTipLoader.ts) stand in for the wallet kit,
// Quilltip's backend and Stellar testnet; the flow, the sheet and the kept
// tip are the real ones. One press and one wallet approval; Sending until
// the server has verified it, then Sent; a declined approval sends nothing.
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

/** The box of `target` once it is visible and still. */
async function stillBox(page: Page, target: Locator) {
  let box: Awaited<ReturnType<Locator['boundingBox']>> = null
  await expect
    .poll(async () => {
      if (!(await target.isVisible())) return false
      const first = await target.boundingBox()
      await page.waitForTimeout(80)
      box = await target.boundingBox()
      return (
        first !== null &&
        box !== null &&
        first.x === box.x &&
        first.y === box.y &&
        first.width === box.width &&
        first.height === box.height
      )
    })
    .toBe(true)
  return box!
}

/** A finger tap at the middle of `target`, once it is visible and still. */
async function tap(page: Page, target: Locator) {
  const { x, y, width, height } = await stillBox(page, target)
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
const sheet = (page: Page) => page.locator('[data-wallet-tip]')
const phase = (page: Page) => sheet(page).getAttribute('data-wallet-tip')
type Steer = { next: string; approvals: number; connects: number }
const wallet = (page: Page) =>
  page.evaluate(() => {
    const steer = (window as unknown as { __walletTip?: Steer }).__walletTip
    return {
      approvals: steer?.approvals ?? 0,
      connects: steer?.connects ?? 0,
    }
  })
/** The server verifies the sent payment on testnet. */
const verify = (page: Page) =>
  page.evaluate(() => localStorage.setItem('fixture.walletTip.verified', '1'))

/** Nothing in the sheet runs off the screen sideways. */
async function fitsWidth(page: Page) {
  const overflow = await sheet(page).evaluate((el) => {
    const width = document.documentElement.clientWidth
    return [...el.querySelectorAll<HTMLElement>('*')]
      .filter((child) => {
        const r = child.getBoundingClientRect()
        return r.width > 0 && (r.left < -0.5 || r.right > width + 0.5)
      })
      .map((child) => child.className || child.tagName)
  })
  expect(overflow).toEqual([])
}

test('no wallet yet: choose one, one approval, Sending, then Sent once verified', async ({
  page,
}) => {
  await open(page)
  await expect(action(page)).toHaveText('Tip $1 from wallet')
  await expect(action(page)).toHaveAttribute('data-wallet-tip-action', 'idle')
  // The testnet line shows beside the figures.
  await expect(page.locator('.qt-read__dock')).toContainText('testnet')
  await tap(page, action(page))

  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'choose')
  await expect(sheet(page)).toContainText('$1 in testnet XLM to Tomás')
  await expect(sheet(page)).toContainText('Stellar testnet. No cash value.')
  await fitsWidth(page)
  await tap(page, sheet(page).getByRole('button', { name: /Varial/ }))

  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sending')
  await expect(sheet(page)).toContainText('Sending')
  await expect(sheet(page)).not.toContainText('Sent.')
  expect(await wallet(page)).toEqual({ approvals: 1, connects: 1 })
  // Still Sending while the server has not verified it.
  await page.waitForTimeout(500)
  expect(await phase(page)).toBe('sending')

  await verify(page)
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sent')
  await expect(sheet(page)).toContainText('Sent. Tomás received your tip.')
  await expect(sheet(page)).toContainText(
    '10 testnet XLM: 9.75 to the writer, 0.25 to Quilltip.'
  )
  await fitsWidth(page)
  expect(await wallet(page)).toEqual({ approvals: 1, connects: 1 })
  await tap(page, sheet(page).getByRole('button', { name: 'Done' }))
  await expect(sheet(page)).toHaveCount(0)
  await expect(action(page)).toHaveAttribute('data-wallet-tip-action', 'idle')
})

test('a connected wallet: one press asks the wallet at once', async ({
  page,
}) => {
  await open(page, '&wallet=connected')
  await tap(page, action(page))
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sending')
  expect(await wallet(page)).toEqual({ approvals: 1, connects: 0 })
  await verify(page)
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sent')
})

test('a declined approval sends nothing and says so', async ({ page }) => {
  await open(page, '&wallet=connected')
  await page.evaluate(() => {
    ;(window as unknown as { __walletTip: Steer }).__walletTip = {
      next: 'decline',
      approvals: 0,
      connects: 0,
    }
  })
  await tap(page, action(page))
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'cancelled')
  await expect(sheet(page)).toContainText(
    'You cancelled in your wallet. Nothing was sent.'
  )
  await expect(sheet(page)).not.toContainText('Sent.')
  await fitsWidth(page)
  expect((await wallet(page)).approvals).toBe(1)
  await tap(page, sheet(page).getByRole('button', { name: 'Done' }))
  // Nothing is kept: the next press starts a new tip.
  await expect(action(page)).toHaveAttribute('data-wallet-tip-action', 'idle')
  expect(
    await page.evaluate(() => sessionStorage.getItem('quilltip.walletTip.v1'))
  ).toBeNull()
})

test('a reload before the check ends keeps the tip and never sends another', async ({
  page,
}) => {
  await open(page, '&wallet=connected')
  await tap(page, action(page))
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sending')

  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await expect(action(page)).toHaveText('Wallet tip: checking')
  await tap(page, action(page))
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sending')
  // The reload's page asked the wallet nothing.
  expect((await wallet(page)).approvals).toBe(0)

  await verify(page)
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sent')
  await tap(page, sheet(page).getByRole('button', { name: 'Done' }))
  await expect(action(page)).toHaveText('Tip $1 from wallet')
})

test('a second tab is not held by the first tab’s open tip', async ({
  page,
  context,
}) => {
  await open(page, '&wallet=connected')
  await tap(page, action(page))
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sending')

  const second = await context.newPage()
  await open(second, '&wallet=connected')
  await expect(action(second)).toHaveText('Tip $1 from wallet')
  await tap(second, action(second))
  await expect(sheet(second)).toHaveAttribute('data-wallet-tip', 'sending')
  expect((await wallet(second)).approvals).toBe(1)

  // The first tab still follows its own tip to its end.
  await verify(page)
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sent')
  await expect(sheet(second)).toHaveAttribute('data-wallet-tip', 'sent')
})

test('a chosen line: the sheet tips that line, and the line is marked once sent', async ({
  page,
}) => {
  await open(page, '&wallet=connected')
  const mine = page
    .locator('#read-body mark.qt-mark[data-state="mine"]')
    .filter({ hasText: LINES.pesos })
  await tapLine(page, LINES.pesos)
  await expect(action(page)).toHaveText('Tip line $1 from wallet')
  await tap(page, action(page))
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sending')
  await expect(sheet(page)).toContainText(LINES.pesos)
  await fitsWidth(page)
  // Not marked while the server still checks it.
  await expect(mine).toHaveCount(0)
  await verify(page)
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sent')
  await tap(page, sheet(page).getByRole('button', { name: 'Done' }))
  await expect(mine).toHaveCount(1)
})

/**
 * The line action at 320 wide: whether its label is cut in its own box, how
 * far its words reach, how far the bar reaches beyond the wallet row, and
 * the same with the wallet row hidden.
 */
async function lineActionBox(page: Page) {
  return action(page).evaluate((el) => {
    const label = el.querySelector<HTMLElement>('.qt-button__label') ?? el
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
// (Linux, where CI runs, draws wider). At 100% text its label is whole and
// on the screen. In every case the wallet row makes the bar no wider.
//
// At 200% text, today, the bar's own line row is wider than the screen, with
// the wallet row or without it, so the action spans past the screen and no
// label of it can be read whole there. That is the tip bar's layout: when
// the bar fits the screen at 200% text, this case should assert the label
// fits instead.
for (const [font, wide] of FONTS)
  for (const text of [100, 200])
    test(`the line action at 320 wide, ${text}% text (${font})`, async ({
      page,
    }) => {
      await open(page, '&wallet=connected')
      if (wide) await setInAWideFont(page)
      await page.setViewportSize({ width: 320, height: 568 })
      await tapLine(page, LINES.pesos)
      await expect(action(page)).toHaveText('Tip line $1 from wallet')
      await page.evaluate((text) => {
        document.documentElement.style.fontSize = `${text}%`
      }, text)
      await stillBox(page, action(page))
      const box = await lineActionBox(page)
      expect(box.bar).toBe(box.barWithoutWallet)
      if (text === 100) {
        expect(box.cut).toBe(false)
        expect(box.left).toBeGreaterThanOrEqual(0)
        expect(box.right).toBeLessThanOrEqual(box.screen)
      } else {
        expect(box.barWithoutWallet).toBeGreaterThan(box.screen)
      }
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
  await fitsWidth(page)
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
  await fitsWidth(page)
})

test('"No wallet on this phone?" helps and never closes the sheet: a wallet that opens here, or Back', async ({
  page,
}) => {
  // Signed in: no first tip with a passkey to offer.
  await open(page, '&wallets=phone')
  await skipUnlessPhone(page)
  await tap(page, action(page))
  await tap(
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
  await fitsWidth(page)

  await tap(page, help(page).getByRole('button', { name: 'Back' }))
  await expect(help(page)).toHaveCount(0)
  await expect(phoneNote(page)).toBeVisible()

  await tap(
    page,
    sheet(page).getByRole('button', { name: 'No wallet on this phone?' })
  )
  await tap(page, walletRow(page, 'Albedo'))
  await expect(sheet(page)).toHaveAttribute('data-wallet-tip', 'sending')
  expect(await wallet(page)).toEqual({ approvals: 1, connects: 1 })
})

test('signed out, with no wallet: "Create a passkey and tip $1" starts the first tip the bar starts', async ({
  page,
}) => {
  // A browser that can make a passkey, in every engine (WebKit on Linux
  // cannot by itself).
  await page.addInitScript(passkeysOffered)
  // A high cap: the signed-out offer is $1, as on the live site.
  await open(page, '&pay=signed-out&offer=high&wallets=phone')
  await skipUnlessPhone(page)
  await tap(page, action(page))
  await tap(
    page,
    sheet(page).getByRole('button', { name: 'No wallet on this phone?' })
  )
  const passkey = help(page).locator('[data-wallet-help-passkey]')
  await expect(passkey).toHaveText('Create a passkey and tip $1')
  await expect(help(page)).toContainText(
    'No wallet needed: a passkey gives you a Quilltip account and practice money for this tip.'
  )
  await fitsWidth(page)
  await tap(page, passkey)
  // The wallet sheet gives way to the bar's own first-tip press: the
  // newcomer's first tip sheet, with the passkey and "I have an account".
  // (This fixture has no first-tip services, so the sheet cannot start the
  // tip itself; e2e/newcomer.spec.ts covers that sheet.)
  await expect(sheet(page)).toHaveCount(0)
  const first = page.getByRole('dialog', { name: 'Tip Tomás' })
  await expect(first).toBeVisible()
  await expect(
    first.getByRole('button', { name: 'I have an account' })
  ).toBeVisible()
  expect(await wallet(page)).toEqual({ approvals: 0, connects: 0 })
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
  await open(page, '&pay=signed-out&offer=high&wallets=phone')
  await skipUnlessPhone(page)
  await tap(page, action(page))
  await tap(
    page,
    sheet(page).getByRole('button', { name: 'No wallet on this phone?' })
  )
  await expect(help(page)).toBeVisible()
  await expect(help(page).locator('.qt-add__wallet')).toHaveCount(2)
  await expect(help(page).locator('[data-wallet-help-passkey]')).toHaveCount(0)
  await expect(help(page)).not.toContainText('passkey')
  await expect(help(page).getByRole('button', { name: 'Back' })).toBeVisible()
})
