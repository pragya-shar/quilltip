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
  first?: () => Promise<void>
) {
  await open(page, query)
  await skipUnlessPhone(page)
  await first?.()
  await tapLine(page, line)
  await expect(action(page)).toHaveText('Tip line $1 from wallet')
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

test('a first tip at another amount than the sheet shows is not offered in the help', async ({
  page,
}) => {
  await systemSheet(page, 'make')
  // The fixture's usual signed-out offer is $0.10: not this sheet's $1.
  await openHelp(page, '&pay=signed-out&wallets=phone&firstTip=fixture')
  await expect(help(page).locator('.qt-add__wallet')).toHaveCount(2)
  await expect(passkeyButton(page)).toHaveCount(0)
  expect((await asks(page)).prepares).toBe(0)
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
  await expect(action(page)).toHaveText('Tip line $1 from wallet')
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
  await expect(firstTipSheet(page)).toBeVisible()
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
  await open(page, NO_WALLET)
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
})

for (const after of ['before a press', 'after a closed prompt'] as const)
  test(`"No wallet yet" at 200% text, ${after}: the Terms are in view with the button`, async ({
    page,
  }) => {
    await heldSystemSheet(page, true)
    await openHelp(page, NO_WALLET, LONG_LINE, async () => {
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
