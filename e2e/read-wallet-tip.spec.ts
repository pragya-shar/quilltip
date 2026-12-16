import { expect, test, type Locator, type Page } from '@playwright/test'
import { ARTICLE_PATH, LINES, TITLE } from './fixtures/read/article'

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
  await expect(action(page)).toBeVisible()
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
