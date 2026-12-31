import { expect, test, type Locator, type Page } from '@playwright/test'
import { horizontalOverflow } from './helpers/systemAudit'
import { everySentence } from './helpers/everySentence'
import { drawnFrame } from './helpers/drawnFrame'
import { pressAsItChanges } from './helpers/heldPress'
import {
  focusOnThePage,
  markSheet,
  signInBecomes,
} from './helpers/signInOfASheet'
import {
  FONTS,
  FONTS_WITH_AMOUNTS,
  notWhole,
  setInAWideFont,
  unreadableWords,
} from './helpers/wideFont'

// Add money, quick tips and turn off, on an emulated wallet and network
// (e2e/fixtures/add-money): the five cases and their defaults, cancelling
// in the wallet, a closed or blocked wallet window, a lost network, and
// turning quick tips off. A top-up and an approval never send a tip.
// Run: bun run test:e2e:fixtures --suite add-money

test.skip(
  !process.env.ADD_MONEY_FIXTURES,
  'Needs the Add money fixture server (bun run test:e2e:fixtures --suite add-money)'
)

const hasTouch = () => Boolean(test.info().project.use.hasTouch)

async function press(target: Locator) {
  await expect(target).toBeVisible()
  // The sheet holds presses for a moment after its content changes, and a
  // money button for 400 ms after the frame that draws it.
  await drawnFrame(target.page())
  await target.page().waitForTimeout(450)
  if (hasTouch()) await target.tap()
  else await target.click()
}

/** The same for a button that took the place of Close, when an answer ended
 * a wait: a press meant for Close is held for a second. */
async function pressAfterWait(target: Locator) {
  await expect(target).toBeVisible()
  await target.page().waitForTimeout(700)
  await press(target)
}

const sheet = (page: Page) => page.getByRole('dialog').last()
/** A toast's text now, read once: a negative check that retries would pass
 * once the toast has gone by itself. */
const shown = async (toast: Locator) =>
  (await toast.allTextContents()).join(' ')
const tipButton = (page: Page) => page.locator('[data-fixture="tip"]')
const log = (page: Page) =>
  page.evaluate(() => window.__wallet.log) as Promise<{
    signed: string[]
    sent: string[]
    proofs: number
    tips: number
    stopped: number[]
    forgotten: number[]
  }>
const answer = (page: Page, next: string) =>
  page.evaluate((n) => {
    ;(window.__wallet as { next: string }).next = n
  }, next)

async function open(page: Page, query: string, path = '/') {
  await page.goto(`${path}?${query}`)
}

async function toReview(page: Page) {
  await press(tipButton(page))
  await expect(sheet(page)).toContainText('Add money to tip $1')
  await press(sheet(page).getByRole('button', { name: 'Review $10' }))
}

async function connectAlbedo(page: Page) {
  await press(sheet(page).getByRole('button', { name: /Albedo/ }))
}

test('a sheet draws the icon of its Close button', async ({ page }) => {
  test.skip(!/-390$/.test(test.info().project.name), 'the same at each width')
  await open(page, 'balance=0')
  await press(tipButton(page))
  const icon = sheet(page)
    .getByRole('button', { name: 'Close', exact: true })
    .locator('use')
  // Without the sprite the button is an empty circle.
  await expect
    .poll(() => icon.evaluate((use: SVGUseElement) => use.getBBox().width))
    .toBeGreaterThan(8)
})

test.describe('from a tip, a first deposit (A)', () => {
  test('adds money and sets up quick tips in one approval, then back to the line, with no tip sent', async ({
    page,
  }) => {
    await open(page, 'balance=0')
    await expect(tipButton(page)).toHaveText('Add money to tip $1')
    await toReview(page)
    const s = sheet(page)
    await expect(s).toContainText('Add $10.00 to your balance.')
    await expect(s).toContainText(
      /Tip from your balance on this device until \w{3} \d{1,2} \w{3}, \d{2}:\d{2}, up to [\d.]+ XLM \(≈ \$[\d.]+\), without asking your wallet each time\./
    )
    await expect(s).toContainText(
      'Quick tips: tip from your balance on this device without approving each tip.'
    )
    await expect(s).toContainText(
      '0.0953987 XLM (≈ $0.01), paid by your wallet'
    )
    await expect(s).not.toContainText(/7 days|a week/)
    await expect(s).toContainText(
      'You can turn quick tips off in Balance, from any device you sign in on. Signing out turns them off on this device.'
    )
    await expect(
      s.getByRole('button', { name: 'Add $10 and set up quick tips' })
    ).toBeVisible()
    await expect(
      s.getByRole('button', { name: 'Add money only' })
    ).toBeVisible()
    // No disabled choice anywhere in the review.
    await expect(
      s.locator('button[disabled], [aria-disabled="true"]')
    ).toHaveCount(0)
    expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })

    // No wallet connected yet: the picker, then the review again, named.
    await press(
      s.getByRole('button', { name: 'Add $10 and set up quick tips' })
    )
    await expect(s).toContainText('Add from a Stellar testnet wallet')
    await expect(s).toContainText('Opens albedo.link in a new window')
    await connectAlbedo(page)
    await expect(s).toContainText('Albedo · GABC…WXYZ')
    expect((await log(page)).signed).toEqual([])

    await press(
      s.getByRole('button', { name: 'Add $10 and set up quick tips' })
    )
    // Confirmed in the balance, with the key listed: the sheet closes over
    // the same line by itself, and says so in a polite toast.
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText('$10.00 added')
    await expect(toast).toContainText(
      /Quick tips are on until \w{3} \d{1,2} \w{3}, \d{2}:\d{2}\. No tip was sent\. Stellar testnet\. No cash value\.$/
    )
    await expect(tipButton(page)).toHaveText('Tip this line $1')
    await expect(tipButton(page)).toBeFocused()
    await expect(page.locator('[data-chosen]')).toHaveCount(1)
    const after = await log(page)
    expect(after.signed).toEqual(['open_session'])
    expect(after.tips).toBe(0)
  })

  test('"Add money only" makes the request money only, and the device still needs setup after', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await toReview(page)
    const s = sheet(page)
    await press(s.getByRole('button', { name: 'Add money only' }))
    await expect(s).toContainText(
      'Only money is added. This device will ask your wallet before it tips.'
    )
    await expect(
      s.getByRole('button', { name: 'Add $10', exact: true })
    ).toBeVisible()
    await expect(
      s.getByRole('button', { name: 'Also set up quick tips' })
    ).toBeVisible()
    await press(s.getByRole('button', { name: 'Add $10', exact: true }))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText('$10.00 added')
    await expect(toast).toContainText('No tip was sent.')
    expect(await shown(toast)).not.toContain('Nothing was sent')
    expect(await shown(toast)).not.toContain('Ready to tip')
    await expect(tipButton(page)).toHaveText('Set up to tip $1')
    expect((await log(page)).signed).toEqual(['deposit'])
  })
})

test.describe('cancelling in the wallet is a choice', () => {
  for (const kind of ['decline', 'close'] as const)
    test(`from a tip (${kind}): back to the same line, one neutral sentence, nothing sent`, async ({
      page,
    }) => {
      await open(page, 'balance=0&connected')
      await toReview(page)
      await answer(page, kind)
      await press(
        sheet(page).getByRole('button', {
          name: 'Add $10 and set up quick tips',
        })
      )
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(
        page.getByText('This request was cancelled, so it added no money.')
      ).toBeVisible()
      await expect(tipButton(page)).toHaveText('Add money to tip $1')
      await expect(page.locator('[data-chosen]')).toHaveCount(1)
      const after = await log(page)
      expect(after.sent).toEqual([])
      expect(after.tips).toBe(0)
    })

  test('Cancel while the wallet is open: nothing is sent, even if the wallet answers after', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await toReview(page)
    await answer(page, 'slow')
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
    )
    await expect(sheet(page)).toContainText('Approve in your wallet.')
    await press(sheet(page).getByRole('button', { name: 'Cancel' }))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // The wallet answers 3 s after the press: still nothing is sent.
    await page.waitForTimeout(3500)
    expect((await log(page)).sent).toEqual([])
  })

  test('from the balance: back to the amount, with the sentence above it', async ({
    page,
  }) => {
    await open(page, 'connected', '/balance')
    await press(page.getByRole('button', { name: 'Add money' }))
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    await answer(page, 'decline')
    await press(
      sheet(page).getByRole('button', { name: 'Add $10', exact: true })
    )
    await expect(sheet(page)).toContainText(
      'This request was cancelled, so it added no money.'
    )
    await expect(
      sheet(page).getByRole('button', { name: 'Review $10' })
    ).toBeVisible()
  })
})

test.describe('a request confirms by its own result', () => {
  test('from the balance: Cancel while the wallet is open, then Review again works', async ({
    page,
  }) => {
    await open(page, 'connected', '/balance')
    await press(page.getByRole('button', { name: 'Add money' }))
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    await answer(page, 'slow')
    await press(
      sheet(page).getByRole('button', { name: 'Add $10', exact: true })
    )
    await expect(sheet(page)).toContainText('Approve in your wallet.')
    await press(sheet(page).getByRole('button', { name: 'Cancel' }))
    await expect(sheet(page)).toContainText(
      'This request was cancelled, so it added no money.'
    )
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    await expect(sheet(page)).toContainText('Add $10.00 to your balance.')
    // The wallet answers 3 s after the first press: still nothing is sent.
    await page.waitForTimeout(3500)
    expect((await log(page)).sent).toEqual([])
  })

  test('a request the network does not confirm never reads Added', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await toReview(page)
    await answer(page, 'poll-fail')
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
    )
    await expect(sheet(page)).toContainText(
      'This did not go through, so it added no money.'
    )
    await expect(sheet(page)).not.toContainText('Added $10.00')
    expect((await log(page)).sent).toHaveLength(1)
  })

  test('the review states the amount in dollars and XLM', async ({ page }) => {
    await open(page, 'balance=0&connected')
    await toReview(page)
    await expect(sheet(page)).toContainText(/Amount\s*\$10\.00 \([\d.]+ XLM\)/)
  })
})

test.describe('from a tip, the sheet finishes once, on this request alone', () => {
  const steer = (
    page: Page,
    how:
      | 'withhold'
      | 'revokeSent'
      | 'holdPoll'
      | 'deviceLate'
      | 'keyLate'
      | 'keepDevice'
      | 'failRead'
  ) =>
    page.evaluate((h) => {
      window.__chain[h] = true
    }, how)
  const release = (page: Page) => page.evaluate(() => window.__chain.release())
  const move = (page: Page, stroops: number, reader: 'same' | 'other') =>
    page.evaluate(([n, r]) => window.__chain.move(n, r), [
      stroops,
      reader,
    ] as const)
  const addWithQuickTips = async (page: Page) => {
    await toReview(page)
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
    )
  }

  test('one deposit says it was added once, in the sheet and the toast together', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await steer(page, 'withhold')
    await addWithQuickTips(page)
    // Confirmed on the network, not applied yet: the sheet keeps confirming.
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    await page.waitForTimeout(1500)
    await expect(sheet(page)).toContainText('Waiting for Stellar testnet')
    await expect(page.getByText(/\badded\b/i)).toHaveCount(0)
    await release(page)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // The keys land after the balance, and older keys retire: still once.
    await page.waitForTimeout(1500)
    await expect(page.getByText(/\badded\b/i)).toHaveCount(1)
    await expect(page.getByText('$10.00 added')).toHaveCount(1)
    expect((await log(page)).tips).toBe(0)
  })

  test('one renewal says quick tips are on once', async ({ page }) => {
    await open(page, 'balance=40&device=expired&connected')
    await press(tipButton(page))
    await press(sheet(page).getByRole('button', { name: 'Renew quick tips' }))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.waitForTimeout(1500)
    await expect(
      page.getByText('Quick tips are on', { exact: true })
    ).toHaveCount(1)
    expect((await log(page)).tips).toBe(0)
  })

  test('a one-stroop change of the balance is not this deposit: the sheet waits for its own', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await steer(page, 'withhold')
    await addWithQuickTips(page)
    // Confirmed on the network; the index has not applied it.
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    await page.waitForTimeout(1500)
    await expect(sheet(page)).toContainText('Waiting for Stellar testnet')
    await move(page, 1, 'same')
    await page.waitForTimeout(1500)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expect(page.getByText('$10.00 added')).toHaveCount(0)
    // Its own deposit applied: once, with quick tips on.
    await release(page)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.waitForTimeout(1000)
    await expect(page.getByText('$10.00 added')).toHaveCount(1)
    await expect(page.getByRole('status')).toContainText(
      /Quick tips are on until .*No tip was sent\./
    )
  })

  test('another reader signing in ends the request with nothing said, even after it is applied', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await steer(page, 'withhold')
    await addWithQuickTips(page)
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    await page.waitForTimeout(1500)
    await move(page, 100_000_000, 'other')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await release(page)
    await page.waitForTimeout(1500)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText(/\badded\b/i)).toHaveCount(0)
    expect((await log(page)).tips).toBe(0)
  })

  test('another reader signing in before the network confirms: nothing said to them', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await steer(page, 'holdPoll')
    await addWithQuickTips(page)
    await expect(sheet(page)).toContainText('Waiting for Stellar testnet')
    await move(page, 0, 'other')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await release(page)
    await page.waitForTimeout(1500)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText(/\badded\b/i)).toHaveCount(0)
    await expect(page.getByText(/Quick tips are on/)).toHaveCount(0)
  })

  test('another reader signing in while quick tips are set up: the sheet ends, nothing said', async ({
    page,
  }) => {
    await open(page, 'balance=40&device=expired&connected')
    await steer(page, 'holdPoll')
    await press(tipButton(page))
    await press(sheet(page).getByRole('button', { name: 'Renew quick tips' }))
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    await move(page, 0, 'other')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await release(page)
    await page.waitForTimeout(1500)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText(/Quick tips are on/)).toHaveCount(0)
  })

  /**
   * A first deposit from a tip, until the sheet closes by itself, with the
   * page's clock standing still. The close is timed in the page, by the
   * page's clock, as the sheet is marked closing: a slow test run sees the
   * sheet gone later than that, and cannot move it. Returns a function that
   * takes the page to so many ms after the close.
   */
  const closedByItself = async (page: Page) => {
    await page.clock.install()
    await open(page, 'balance=0&connected')
    await steer(page, 'withhold')
    await addWithQuickTips(page)
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 5_000)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await page.evaluate(() => {
      const closing = document.querySelector('dialog[open]')!
      new MutationObserver((_, observer) => {
        if (!closing.hasAttribute('data-closing')) return
        observer.disconnect()
        document.body.dataset.closedAt = String(performance.now())
      }).observe(closing, { attributes: true })
      window.__chain.release()
    })
    const sinceClose = () =>
      page.evaluate(() => {
        const at = document.body.dataset.closedAt
        return at === undefined ? null : performance.now() - Number(at)
      })
    await expect
      .poll(async () => {
        const since = await sinceClose()
        if (since === null) await page.clock.runFor(50)
        return since
      })
      .not.toBeNull()
    return async (ms: number) => {
      await page.clock.runFor(ms - (await sinceClose())!)
      expect(await sinceClose()).toBe(ms)
    }
  }

  test('at phone size, a tap inside a second of the sheet closing by itself does not press Tip, and one after it tips once', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const afterClose = await closedByItself(page)
    const tap = () =>
      hasTouch() ? tipButton(page).tap() : tipButton(page).click()
    // Past the usual hold after a close, inside the one for a close by
    // itself; then its last millisecond.
    for (const ms of [450, 999]) {
      await afterClose(ms)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await tap()
      expect((await log(page)).tips, `a tap ${ms} ms after`).toBe(0)
    }
    await afterClose(1_001)
    await tap()
    expect((await log(page)).tips).toBe(1)
  })

  test('an Enter inside a second of the sheet closing by itself does not press Tip, and one after it tips once', async ({
    page,
  }) => {
    const afterClose = await closedByItself(page)
    for (const ms of [450, 999]) {
      await afterClose(ms)
      await expect(tipButton(page)).toBeFocused()
      await page.keyboard.press('Enter')
      expect((await log(page)).tips, `an Enter ${ms} ms after`).toBe(0)
    }
    await afterClose(1_001)
    await page.keyboard.press('Enter')
    expect((await log(page)).tips).toBe(1)
  })

  test('a slow confirmation is said once, through the receipt', async ({
    page,
  }) => {
    await page.clock.install()
    await open(page, 'balance=0&connected')
    await steer(page, 'holdPoll')
    await steer(page, 'withhold')
    await addWithQuickTips(page)
    await expect(sheet(page)).toContainText('Waiting for Stellar testnet')
    await page.clock.fastForward(21_000)
    const line = sheet(page).locator('.qt-add__status')
    await expect(line).toContainText('Still checking.')
    // The network confirms; the receipt is still to come.
    await page.evaluate(() => window.__chain.answerPoll())
    await page.clock.fastForward(1_000)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expect(line).toContainText('Still checking.')
    await expect(
      page.getByText(/Waiting for Stellar testnet to confirm/)
    ).toHaveCount(0)
  })

  test('a new key that is not listed, on a device with no working key: the sheet ends, and says nothing of quick tips', async ({
    page,
  }) => {
    await page.clock.install()
    await open(page, 'balance=0&connected')
    await steer(page, 'keyLate')
    await addWithQuickTips(page)
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    await page.clock.fastForward(2_000)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await page.clock.fastForward(21_000)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText('$10.00 added')
    await expect(toast).toContainText('No tip was sent.')
    expect(await shown(page.getByRole('status'))).not.toContain(
      'Quick tips are'
    )
  })

  test('a new key that is not listed, while this device’s earlier key still tips: nothing is said of quick tips', async ({
    page,
  }) => {
    await page.clock.install()
    await open(page, 'balance=0&device=ready&connected')
    await steer(page, 'keyLate')
    await toReview(page)
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and renew quick tips' })
    )
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    await page.clock.fastForward(2_000)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await page.clock.fastForward(21_000)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText('$10.00 added')
    await expect(toast).toContainText('No tip was sent.')
    expect(await shown(page.getByRole('status'))).not.toContain(
      'Quick tips are'
    )
    // No read lists the new key: nothing is said of tipping with it either.
    expect(await shown(toast)).not.toContain('Ready to tip')
  })

  test('a deposit that still cannot cover the tip says so, never Ready to tip', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await steer(page, 'withhold')
    await addWithQuickTips(page)
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    // Tips accepted meanwhile: the balance stays below the $1 tip after it.
    await move(page, -780_000_000, 'same')
    await release(page)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText('$10.00 added')
    await expect(toast).toContainText('Still not enough to tip $1.')
    expect(await shown(toast)).not.toContain('Ready to tip')
    await expect(toast).toContainText('No tip was sent.')
  })

  test('regression check: a deposit that covers the tip is never called short while the bar still shows the balance before it', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await steer(page, 'withhold')
    await addWithQuickTips(page)
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    // The bar is a render behind: it still shows the balance before this
    // deposit when the receipt lands.
    await page.evaluate(() => window.__chain.tipBalance(0))
    await release(page)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText('$10.00 added')
    expect(await shown(toast)).not.toContain('Still not enough')
    await expect(toast).toContainText('No tip was sent.')
  })

  test('a device read still running, from a tip: the toast says nothing of quick tips', async ({
    page,
  }) => {
    await page.clock.install()
    await open(page, 'balance=0&connected')
    await steer(page, 'deviceLate')
    await addWithQuickTips(page)
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    await page.clock.fastForward(2_000)
    await page.clock.fastForward(21_000)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText('$10.00 added')
    await expect(toast).toContainText('No tip was sent.')
    expect(await shown(toast)).not.toContain('Quick tips are')
    expect(await shown(toast)).not.toContain('Ready to tip')
  })

  test('a new key listed while this device tips with its earlier approval: the sheet still closes after the wait', async ({
    page,
  }) => {
    await page.clock.install()
    await open(page, 'balance=0&device=ready&connected')
    await steer(page, 'keepDevice')
    await toReview(page)
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and renew quick tips' })
    )
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    await page.clock.fastForward(2_000)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    // The deposit is in: the sheet says what it waits for, not the network.
    await expect(sheet(page)).toContainText(
      'The new approval is turning on for this device.'
    )
    await expect(sheet(page)).not.toContainText('Waiting for Stellar testnet')
    // A second at a time, so the toast is read as the sheet closes.
    for (let s = 0; s < 25; s++) {
      if ((await page.getByRole('dialog').count()) === 0) break
      await page.clock.fastForward(1_000)
    }
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText('$10.00 added')
    await expect(toast).toContainText('No tip was sent.')
    expect(await shown(toast)).not.toContain('Quick tips are')
  })

  test('a new key listed and a device read that fails: the sheet still closes after the wait', async ({
    page,
  }) => {
    await page.clock.install()
    await open(page, 'balance=0&connected')
    await steer(page, 'failRead')
    await addWithQuickTips(page)
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    await page.clock.fastForward(2_000)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expect(sheet(page)).toContainText(
      'Checking this device with Stellar testnet.'
    )
    await expect(sheet(page)).not.toContainText('Waiting for Stellar testnet')
    // A second at a time, so the toast is read as the sheet closes.
    for (let s = 0; s < 25; s++) {
      if ((await page.getByRole('dialog').count()) === 0) break
      await page.clock.fastForward(1_000)
    }
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText('$10.00 added')
    await expect(toast).toContainText('No tip was sent.')
    expect(await shown(toast)).not.toContain('Quick tips are')
  })

  test('a deposit whose new key comes back turned off never says quick tips are on', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await steer(page, 'revokeSent')
    await addWithQuickTips(page)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText('$10.00 added')
    await expect(toast).toContainText('No tip was sent.')
    expect(await shown(toast)).not.toContain('Nothing was sent')
    await expect(page.getByText(/Quick tips are on/)).toHaveCount(0)
    await expect(tipButton(page)).not.toHaveText('Tip this line $1')
  })

  test('a renewal whose device read fails: never "did not turn on", and the sheet ends after the wait', async ({
    page,
  }) => {
    await page.clock.install()
    await open(page, 'balance=40&device=expired&connected')
    await steer(page, 'failRead')
    await press(tipButton(page))
    await press(sheet(page).getByRole('button', { name: 'Renew quick tips' }))
    await expect.poll(async () => (await log(page)).sent.length).toBe(1)
    await page.clock.fastForward(2_000)
    // Confirmed: it waits for this device, not the network.
    await expect(sheet(page)).toContainText(
      'Checking this device with Stellar testnet.'
    )
    await expect(sheet(page)).not.toContainText('Stellar testnet is slow')
    await expect(sheet(page)).not.toContainText('did not turn on')
    await expect(
      sheet(page).getByRole('button', { name: 'Try again' })
    ).toHaveCount(0)
    // A second at a time, so the toast is read as the sheet closes.
    for (let s = 0; s < 25; s++) {
      if ((await page.getByRole('dialog').count()) === 0) break
      await page.clock.fastForward(1_000)
    }
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText(
      'Balance shows when quick tips are on. No tip was sent.'
    )
    expect((await log(page)).sent).toHaveLength(1)
  })

  test('a renewal whose key comes back turned off says so in the sheet', async ({
    page,
  }) => {
    await open(page, 'balance=40&device=expired&connected')
    await steer(page, 'revokeSent')
    await press(tipButton(page))
    await press(sheet(page).getByRole('button', { name: 'Renew quick tips' }))
    await expect(sheet(page)).toContainText(
      'Quick tips did not turn on for this device. No tip was sent.'
    )
    await expect(page.getByText(/Quick tips are on/)).toHaveCount(0)
    await expect(
      sheet(page).getByRole('button', { name: 'Try again' })
    ).toBeVisible()
    expect((await log(page)).tips).toBe(0)
  })
})

for (const { from, url, opens, confirm } of [
  {
    from: 'the balance',
    url: '/balance?connected',
    opens: (page: Page) => page.getByRole('button', { name: 'Add money' }),
    confirm: 'Add $10',
  },
  {
    from: 'a tip',
    url: '/?balance=0&connected',
    opens: tipButton,
    confirm: 'Add $10 and set up quick tips',
  },
])
  test.describe(`from ${from}, while the request has no answer`, () => {
    const WAITS = 'Getting the request ready.'
    const LONG =
      'Still getting the request ready. It is taking longer than usual. Nothing is sent until you approve it in your wallet. You can wait, or close this and open it again.'
    const content = (page: Page) => sheet(page).locator('.qt-add__content')
    const review = (page: Page) =>
      content(page).getByRole('button', { name: confirm, exact: true })

    /** The sheet at its amounts, its next request without an answer. The
     * clock moves only once the request is with the node that holds it:
     * before that, the sheet has not begun to time its wait. */
    async function ask(page: Page) {
      await page.evaluate(() => {
        window.__chain.holdRequest = true
      })
      await press(opens(page))
      await press(sheet(page).getByRole('button', { name: 'Review $10' }))
      await expect(content(page).getByRole('status')).toHaveText(WAITS)
      await expect(content(page).getByRole('button')).toHaveCount(0)
      await expect
        .poll(() => page.evaluate(() => window.__chain.holdRequest))
        .toBe(false)
    }

    async function waitLong(page: Page) {
      await ask(page)
      await page.clock.fastForward(21_000)
      await expect(content(page).getByRole('status')).toHaveText(LONG)
    }

    const nothingAsked = async (page: Page) =>
      expect(await log(page)).toMatchObject({ signed: [], sent: [], tips: 0 })

    test('it says so after a while with a way out, and a late answer still opens the review', async ({
      page,
    }) => {
      await page.clock.install()
      await page.goto(url)
      await waitLong(page)
      await expect(content(page).getByRole('button')).toHaveText(['Close'])
      await page.evaluate(() => window.__chain.answerRequest())
      await expect(review(page)).toBeVisible()
      await expect(content(page)).not.toContainText('request ready')
      await nothingAsked(page)
    })

    test('a press meant for Close as the review arrives asks no wallet and closes nothing', async ({
      page,
    }) => {
      test.skip(!/-390$/.test(test.info().project.name), 'sizes set here')
      await page.clock.install()
      for (const [width, height, text] of [
        [390, 844, 100],
        [360, 800, 100],
        [320, 568, 100],
        [320, 568, 200],
      ] as const) {
        const where = `${width} by ${height} at ${text}% text`
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto(url)
        await waitLong(page)
        await page.setViewportSize({ width, height })
        await page.evaluate((text) => {
          document.documentElement.style.fontSize = `${text}%`
        }, text)
        await pressAsItChanges(
          page,
          content(page).getByRole('button', { name: 'Close' }),
          () => page.evaluate(() => window.__chain.answerRequest()),
          review(page)
        )
        await expect(review(page), where).toBeVisible()
        await nothingAsked(page)
      }
      // The review works as any other after that.
      await press(review(page))
      await expect(review(page)).toHaveCount(0)
    })

    test('closed and opened again it asks again, and the first answer changes nothing', async ({
      page,
    }) => {
      await page.clock.install()
      await page.goto(url)
      await waitLong(page)
      const first = await page.evaluateHandle(
        () => window.__chain.answerRequest
      )
      await press(content(page).getByRole('button', { name: 'Close' }))
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await page.clock.fastForward(1_000)
      await ask(page)
      // The request of the closed sheet is answered: it is not this one.
      await first.evaluate((answered) => answered())
      await page.clock.fastForward(1_000)
      await expect(content(page).getByRole('status')).toHaveText(WAITS)
      await page.evaluate(() => window.__chain.answerRequest())
      await expect(review(page)).toBeVisible()
      await nothingAsked(page)
    })

    for (const [font, wideFont] of FONTS)
      test(`in ${font}, its words are whole and Close is in reach at 320, at 200% text and at 200% Page Zoom`, async ({
        page,
      }) => {
        test.skip(!/-390$/.test(test.info().project.name), 'widths set here')
        test.setTimeout(60_000)
        await page.clock.install()
        for (const { width, height, text } of [
          { width: 320, height: 568, text: 100 },
          { width: 320, height: 568, text: 200 },
          { width: 195, height: 422, text: 100 },
        ]) {
          const where = `${width} wide at ${text}% text`
          await page.setViewportSize({ width: 390, height: 844 })
          await page.goto(url)
          if (wideFont) await setInAWideFont(page)
          await waitLong(page)
          // Narrowed with the sheet open: at 195 the page's own bar covers
          // the tip button.
          await page.setViewportSize({ width, height })
          await page.evaluate((text) => {
            document.documentElement.style.fontSize = `${text}%`
          }, text)
          expect(await unreadableWords(content(page)), where).toEqual([])
          expect(
            await content(page).evaluate(
              (el) => el.scrollWidth - el.clientWidth
            ),
            where
          ).toBeLessThanOrEqual(0)
          const out = content(page).getByRole('button', { name: 'Close' })
          await out.scrollIntoViewIfNeeded()
          const box = (await out.boundingBox())!
          expect(box.y, where).toBeGreaterThanOrEqual(-0.5)
          expect(box.y + box.height, where).toBeLessThanOrEqual(height + 0.5)
          await press(out)
          await expect(page.getByRole('dialog'), where).toHaveCount(0)
        }
      })
  })

// Two tabs hold a review, and one of them sent its request first. This
// one's request says nothing of the money by itself: it can be refused as
// the very same request, which went through.
test.describe('a request that the network refuses as it is sent', () => {
  const FALSE = /did not go through|added no money|unchanged|try again/i
  const content = (page: Page) => sheet(page).locator('.qt-add__content')
  const refused = (page: Page, chain: Partial<Window['__chain']>) =>
    page.evaluate((chain) => {
      Object.assign(window.__chain, chain)
      ;(window.__wallet as { next: string }).next = 'fail'
    }, chain)

  test('from the balance, sent by another tab already: Added, and one request', async ({
    page,
  }) => {
    await open(page, 'connected', '/balance')
    await press(page.getByRole('button', { name: 'Add money' }))
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    const seen = await everySentence(content(page))
    await refused(page, { inAlready: true, waitsUnanswered: true })
    await press(
      sheet(page).getByRole('button', { name: 'Add $10', exact: true })
    )
    // No answer yet: it is still adding, and can be closed.
    await expect(content(page).getByRole('status')).toContainText(
      'Adding $10.00.'
    )
    await expect(content(page).getByRole('button')).toHaveText(['Close'])
    await page.evaluate(() => {
      window.__chain.waitsUnanswered = false
    })
    await expect(content(page).getByRole('status').first()).toContainText(
      'Added $10.00.'
    )
    expect((await seen()).filter((one) => FALSE.test(one))).toEqual([])
    expect((await log(page)).signed).toHaveLength(1)
  })

  test('from a tip, sent by another tab already: back to the line with the money added', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await toReview(page)
    const seen = await everySentence(content(page))
    await refused(page, { inAlready: true })
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
    )
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText('$10.00 added')).toHaveCount(1)
    expect((await seen()).filter((one) => FALSE.test(one))).toEqual([])
    expect(await log(page)).toMatchObject({ tips: 0 })
  })

  test('another tab’s own request is read meanwhile: the balance in the words is the one read now', async ({
    page,
  }) => {
    await open(page, 'balance=8&connected', '/balance')
    await press(page.getByRole('button', { name: 'Add money' }))
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    await refused(page, {})
    await press(
      sheet(page).getByRole('button', { name: 'Add $10', exact: true })
    )
    const words = (balance: string) =>
      `This did not go through, so it added no money. Your balance shows ${balance}, and it can take a while to update.`
    const said = content(page).locator('.qt-add__body')
    await expect(said).toHaveText(words('≈ $1.01'))
    await page.evaluate(() => window.__chain.move(80_000_000, 'same'))
    await expect(said).toHaveText(words('≈ $2.03'))
    await expect(
      content(page).getByRole('button', { name: 'Try again' })
    ).toBeVisible()
  })

  for (const [font, wideFont] of FONTS)
    test(`in ${font}, the words of a refused and of a cancelled request are whole at 320, at 200% text and at 200% Page Zoom`, async ({
      page,
    }) => {
      test.skip(!/-390$/.test(test.info().project.name), 'widths set here')
      test.setTimeout(60_000)
      for (const next of ['fail', 'decline'] as const)
        for (const { width, height, text } of [
          { width: 320, height: 568, text: 100 },
          { width: 320, height: 568, text: 200 },
          { width: 195, height: 422, text: 100 },
        ]) {
          const where = `${next}, ${width} wide at ${text}% text`
          await page.setViewportSize({ width: 390, height: 844 })
          await open(page, 'balance=8&connected', '/balance')
          if (wideFont) await setInAWideFont(page)
          await press(page.getByRole('button', { name: 'Add money' }))
          await press(sheet(page).getByRole('button', { name: 'Review $10' }))
          await answer(page, next)
          await press(
            sheet(page).getByRole('button', { name: 'Add $10', exact: true })
          )
          await expect(content(page), where).toContainText(
            next === 'fail'
              ? 'This did not go through, so it added no money. Your balance shows ≈ $1.01, and it can take a while to update.'
              : 'This request was cancelled, so it added no money.'
          )
          // Narrowed with the sheet open: at 195 the page's own bar covers
          // the button that opens it.
          await page.setViewportSize({ width, height })
          await page.evaluate((text) => {
            document.documentElement.style.fontSize = `${text}%`
          }, text)
          expect(await unreadableWords(content(page)), where).toEqual([])
          expect(
            await content(page).evaluate(
              (el) => el.scrollWidth - el.clientWidth
            ),
            where
          ).toBeLessThanOrEqual(0)
          const out = content(page).getByRole('button', {
            name: next === 'fail' ? 'Try again' : 'Review $10',
          })
          await out.scrollIntoViewIfNeeded()
          const box = (await out.boundingBox())!
          expect(box.y, where).toBeGreaterThanOrEqual(-0.5)
          expect(box.y + box.height, where).toBeLessThanOrEqual(height + 0.5)
        }
    })
})

test.describe('from the balance, once added', () => {
  const UNKNOWN = 'Balance shows quick tips once they are on.'
  const steer = (
    page: Page,
    how: 'revokeSent' | 'deviceLate' | 'keyLate' | 'keepDevice' | 'failRead'
  ) =>
    page.evaluate((h) => {
      window.__chain[h] = true
    }, how)
  const addWithQuickTips = async (page: Page) => {
    await press(page.getByRole('button', { name: 'Add money' }))
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    await press(
      sheet(page).getByRole('switch', {
        name: 'Also set up quick tips on this device',
      })
    )
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
    )
  }

  test('a new key that comes back turned off is never said to be on', async ({
    page,
  }) => {
    await page.goto('/balance?connected')
    await steer(page, 'revokeSent')
    await addWithQuickTips(page)
    await expect(sheet(page)).toContainText('Added $10.00.')
    // Said once, as the toast is from a tip.
    await expect(
      sheet(page).getByRole('status').filter({ hasText: 'Added $10.00.' })
    ).toHaveCount(1)
    await expect(sheet(page)).toContainText(
      'Quick tips are not on for this device.'
    )
    await page.waitForTimeout(1000)
    await expect(page.getByText(/Quick tips are on/)).toHaveCount(0)
  })

  test('a new key listed before this device has read it: on only once it has', async ({
    page,
  }) => {
    await page.goto('/balance?connected')
    await steer(page, 'deviceLate')
    await addWithQuickTips(page)
    await expect(sheet(page)).toContainText('Added $10.00.')
    await expect(sheet(page)).toContainText(
      'Quick tips are turning on for this device.'
    )
    await page.waitForTimeout(1000)
    await expect(sheet(page)).not.toContainText('Quick tips are on')
    await page.evaluate(() => window.__chain.release())
    await expect(sheet(page)).toContainText(
      /Quick tips are on for this device until/
    )
  })

  test('a new key that is not listed, with no working key here: "turning on" ends with true words, said once', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto('/balance?connected')
    await steer(page, 'keyLate')
    await addWithQuickTips(page)
    await expect(sheet(page)).toContainText(
      'Quick tips are turning on for this device.'
    )
    // The first sentence is read with the step, not by the live region.
    await expect(
      sheet(page)
        .getByRole('status')
        .filter({ hasText: /Quick tips/ })
    ).toHaveCount(0)
    await page.clock.fastForward(21_000)
    await expect(sheet(page)).toContainText(UNKNOWN)
    await expect(sheet(page)).not.toContainText('turning on')
    await expect(sheet(page)).not.toContainText('not on for this device')
    // Its change is announced.
    await expect(
      sheet(page).getByRole('status').filter({ hasText: UNKNOWN })
    ).toHaveCount(1)
    await expect(
      sheet(page).getByRole('button', { name: 'Done' })
    ).toBeVisible()
  })

  test('once on, the line stays on while this device is read again, and is not said again', async ({
    page,
  }) => {
    await page.goto('/balance?connected')
    await addWithQuickTips(page)
    await expect(sheet(page)).toContainText(
      /Quick tips are on for this device until/
    )
    const said = sheet(page).locator('.qt-visually-hidden[role="status"]')
    const before = await said.textContent()
    // The index moves: this device is read again, not known for a while.
    await page.evaluate(() => window.__chain.blinkDevice(1500))
    for (const ms of [100, 400, 800, 1600]) {
      await page.waitForTimeout(ms === 100 ? 100 : ms / 2)
      await expect(sheet(page)).toContainText(
        /Quick tips are on for this device until/
      )
      await expect(sheet(page)).not.toContainText('turning on')
      expect(await said.textContent()).toBe(before)
    }
  })

  test('after the wait, the line stays while this device is read again', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto('/balance?connected&device=ready')
    await steer(page, 'keyLate')
    await press(page.getByRole('button', { name: 'Add money' }))
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and renew quick tips' })
    )
    await expect(sheet(page)).toContainText('Added $10.00.')
    await page.clock.fastForward(21_000)
    // The earlier approval still works: the new one is named.
    const line = 'Balance shows when the new approval is on.'
    await expect(sheet(page)).toContainText(line)
    await expect(sheet(page)).not.toContainText(UNKNOWN)
    const said = sheet(page).locator('.qt-visually-hidden[role="status"]')
    const before = await said.textContent()
    await page.evaluate(() => window.__chain.blinkDevice(1500))
    for (const ms of [100, 500, 1000]) {
      await page.clock.fastForward(ms)
      await expect(sheet(page)).toContainText(line)
      await expect(sheet(page)).not.toContainText('not on for this device')
      expect(await said.textContent()).toBe(before)
    }
  })

  test('a key turned off while the sheet is open is no longer said to be on', async ({
    page,
  }) => {
    await page.goto('/balance?connected')
    await addWithQuickTips(page)
    await expect(sheet(page)).toContainText(
      /Quick tips are on for this device until/
    )
    await page.evaluate(() => window.__chain.turnOffNewest())
    await expect(sheet(page)).toContainText(
      'Quick tips are not on for this device.'
    )
    await expect(sheet(page)).not.toContainText(
      /Quick tips are on for this device until/
    )
  })

  test('a new key that is not listed, while the earlier key still tips: the new approval is named, never quick tips', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto('/balance?connected&device=ready')
    await steer(page, 'keyLate')
    await press(page.getByRole('button', { name: 'Add money' }))
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and renew quick tips' })
    )
    // Quick tips are already on here with the earlier approval.
    await expect(sheet(page)).toContainText(
      'The new approval is turning on for this device.'
    )
    await expect(sheet(page)).not.toContainText('Quick tips are turning on')
    await page.clock.fastForward(21_000)
    await expect(
      sheet(page)
        .getByRole('status')
        .filter({ hasText: 'Balance shows when the new approval is on.' })
    ).toHaveCount(1)
    await expect(sheet(page)).not.toContainText(UNKNOWN)
    await expect(sheet(page)).not.toContainText('not on for this device')
  })

  test('a device read still running after a while: its last completed read speaks, and the new one replaces it', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto('/balance?connected')
    await steer(page, 'deviceLate')
    await addWithQuickTips(page)
    await expect(sheet(page)).toContainText('Added $10.00.')
    await page.clock.fastForward(21_000)
    // Its last completed read had no key here: the line is conditional.
    await expect(sheet(page)).toContainText(UNKNOWN)
    await expect(sheet(page)).not.toContainText('not on for this device')
    await expect(sheet(page)).not.toContainText('Quick tips are on')
    await expect(sheet(page)).not.toContainText('turning on')
    // The read completes: it speaks.
    await page.evaluate(() => window.__chain.release())
    await expect(sheet(page)).toContainText(
      /Quick tips are on for this device until/
    )
  })

  test('a new key listed while this device tips with its earlier approval: the wait ends with the new approval named', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto('/balance?connected&device=ready')
    await steer(page, 'keepDevice')
    await press(page.getByRole('button', { name: 'Add money' }))
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and renew quick tips' })
    )
    await expect(sheet(page)).toContainText(
      'The new approval is turning on for this device.'
    )
    await page.clock.fastForward(21_000)
    await expect(sheet(page)).toContainText(
      'Balance shows when the new approval is on.'
    )
    await expect(sheet(page)).not.toContainText('turning on')
  })

  test('another reader signing in after Added: the sheet ends, nothing of theirs shown', async ({
    page,
  }) => {
    await page.goto('/balance?connected')
    await addWithQuickTips(page)
    await expect(sheet(page)).toContainText('Added $10.00.')
    await page.evaluate(() => window.__chain.move(0, 'other'))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText('ready to tip')).toHaveCount(0)
  })
})

test.describe('from the balance (B and C)', () => {
  test('a device with no quick tips: money only, the switch off, the consent when it is on', async ({
    page,
  }) => {
    await open(page, 'connected', '/balance')
    await press(page.getByRole('button', { name: 'Add money' }))
    await expect(sheet(page)).toContainText('Add money')
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    const s = sheet(page)
    const toggle = s.getByRole('switch', {
      name: 'Also set up quick tips on this device',
    })
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(
      s.getByRole('button', { name: 'Add $10', exact: true })
    ).toBeVisible()
    await expect(s).not.toContainText('Tip from your balance on this device')
    await press(toggle)
    await expect(
      s.getByRole('button', { name: 'Add $10 and set up quick tips' })
    ).toBeVisible()
    await expect(s).toContainText('Tip from your balance on this device until')
  })

  test('a set-up device: add and renew, with money only as the quiet choice', async ({
    page,
  }) => {
    await open(page, 'connected&device=ready', '/balance')
    await expect(
      page.getByText(/Quick tips are on for this device until/)
    ).toBeVisible()
    await press(page.getByRole('button', { name: 'Add money' }))
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    await expect(
      sheet(page).getByRole('button', { name: 'Add $10 and renew quick tips' })
    ).toBeVisible()
    // 50 XLM is $6.365 at the fixture's price: the limit is one figure
    // here, in the consent line and in the list of devices, rounded.
    await expect(sheet(page)).toContainText(
      /This replaces this device's current approval, which allows up to 50 XLM \(≈ \$6\.37\) until /
    )
    await expect(
      sheet(page).getByRole('button', { name: 'Add money only' })
    ).toBeVisible()
  })
})

test.describe('from the balance, a wallet confirmation that is left', () => {
  const NOTHING = 'This request was cancelled, so it added no money.'
  const cancel = (page: Page) =>
    sheet(page).getByRole('button', { name: 'Cancel' })
  const confirm = (page: Page) =>
    sheet(page).getByRole('button', { name: 'Confirm wallet' })

  /** A reader with no linked wallet, at "Step 1 of 2". */
  const toConfirm = async (page: Page) => {
    await open(page, 'linked=no&balance=0', '/balance')
    await press(page.getByRole('button', { name: 'Add money' }))
    await connectAlbedo(page)
    await expect(sheet(page)).toContainText('Step 1 of 2')
  }
  /** The choice of a wallet again, under the one neutral line: never the
   * amounts' "Checking your wallet.", which has nothing to check. */
  const atWallets = async (page: Page) => {
    const s = sheet(page)
    await expect(s.getByRole('button', { name: /Albedo/ })).toBeVisible()
    await expect(s).toContainText(NOTHING)
    await expect(s).not.toContainText('Checking your wallet.')
  }

  test('Cancel, or a decline in the wallet, goes back to the choice of a wallet, and the wallet can be confirmed after all', async ({
    page,
  }) => {
    await toConfirm(page)
    await press(cancel(page))
    await atWallets(page)
    expect((await log(page)).signed).toEqual([])
    // Chosen again: the line is gone, and the wallet declines this time.
    await connectAlbedo(page)
    await expect(sheet(page)).toContainText('Step 1 of 2')
    await expect(sheet(page)).not.toContainText(NOTHING)
    await answer(page, 'decline')
    await press(confirm(page))
    await atWallets(page)
    await connectAlbedo(page)
    await press(confirm(page))
    await expect(
      sheet(page).getByRole('button', { name: 'Review $10' })
    ).toBeVisible()
    expect((await log(page)).signed).toEqual(['link'])
  })

  test('a wallet that never answers: the wait says the way back, and ends by itself at the choice of a wallet', async ({
    page,
  }) => {
    await toConfirm(page)
    await answer(page, 'unanswered')
    await press(confirm(page))
    // Announced, and it names the way back.
    await expect(
      sheet(page).getByText(
        'Waiting for your wallet. Don’t see the request? Open your wallet. To choose another wallet, press Cancel.'
      )
    ).toHaveAttribute('role', 'status')
    await expect(cancel(page)).toBeEnabled()
    await atWallets(page)
  })

  /** Add money opened again: no wallet is linked, so the choice of a wallet
   * and never the amounts. */
  const opensUnlinked = async (page: Page) => {
    await press(page.getByRole('button', { name: 'Add money' }))
    const s = sheet(page)
    await expect(s.getByRole('button', { name: /Albedo/ })).toBeVisible()
    await expect(s).not.toContainText(NOTHING)
    await expect(s).not.toContainText('Checking your wallet.')
    await expect(s.getByRole('button', { name: /^Review/ })).toHaveCount(0)
  }

  test('Cancel while the wallet is asked goes back at once, and a signature that arrives after it links nothing', async ({
    page,
  }) => {
    await toConfirm(page)
    // The wallet signs 3 s after it is asked.
    await answer(page, 'slow')
    await press(confirm(page))
    await press(cancel(page))
    await atWallets(page)
    // The reader goes on: the wallet chosen again, its confirmation shown.
    await connectAlbedo(page)
    const s = sheet(page)
    await expect(s).toContainText('Step 1 of 2')
    // The first request's signature arrives: the sheet stays where the
    // reader is, and nothing was linked.
    await expect.poll(async () => (await log(page)).signed).toEqual(['link'])
    await page.waitForTimeout(600)
    await expect(s).toContainText('Step 1 of 2')
    await expect(confirm(page)).toBeEnabled()
    await expect(s).not.toContainText(NOTHING)
    await expect(s.getByRole('button', { name: /^Review/ })).toHaveCount(0)
    // And the account has no wallet: opened again, it asks for one.
    await press(s.getByRole('button', { name: 'Close' }))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await opensUnlinked(page)
  })

  test('Cancel after the confirmation reached Quilltip: the wallet is linked and the sheet says so, and a second confirmation left open never writes over the deposit', async ({
    page,
  }) => {
    await toConfirm(page)
    // The wallet signs, the proof is sent, and the answer is held.
    await answer(page, 'answer-held')
    await press(confirm(page))
    await expect.poll(async () => (await log(page)).signed).toEqual(['link'])
    await press(cancel(page))
    await atWallets(page)
    // The reader goes on before the answer: the wallet chosen again and
    // asked again, and this time it never answers.
    await connectAlbedo(page)
    const s = sheet(page)
    await expect(s).toContainText('Step 1 of 2')
    await answer(page, 'unanswered')
    await press(confirm(page))
    const asked = Date.now()
    // The first confirmation's answer arrives: linked, and said.
    await page.evaluate(() => window.__wallet.answerLink())
    const linked = s.getByText(
      'Your wallet is linked. Its confirmation reached Quilltip before you pressed Cancel.'
    )
    await expect(linked).toBeVisible()
    await expect(s).not.toContainText(NOTHING)
    // The deposit, while the second confirmation is still open.
    await press(s.getByRole('button', { name: 'Review $10' }))
    await expect(s).toContainText('Step 2 of 2')
    await press(s.getByRole('button', { name: /^Add \$10/ }))
    await expect(s).toContainText('Added $10.00')
    // The second confirmation ends (2 s after it was asked): the sheet
    // keeps the deposit's result, and says nothing about "nothing sent".
    await page.waitForTimeout(Math.max(0, 2600 - (Date.now() - asked)))
    await expect(s).toContainText('Added $10.00')
    await expect(s).not.toContainText(NOTHING)
    await expect(s.getByRole('button', { name: /Albedo/ })).toHaveCount(0)
    expect((await log(page)).signed.filter((k) => k === 'link')).toEqual([
      'link',
    ])
  })

  test('two confirmations that both reached Quilltip: the second one’s answer changes nothing once the sheet has moved on', async ({
    page,
  }) => {
    await toConfirm(page)
    await answer(page, 'answer-held')
    await press(confirm(page))
    await expect.poll(async () => (await log(page)).signed).toEqual(['link'])
    await press(cancel(page))
    await atWallets(page)
    await connectAlbedo(page)
    const s = sheet(page)
    await expect(s).toContainText('Step 1 of 2')
    await answer(page, 'answer-held')
    await press(confirm(page))
    await expect
      .poll(async () => (await log(page)).signed)
      .toEqual(['link', 'link'])
    // The first answer: linked, and on to the deposit.
    await page.evaluate(() => window.__wallet.answerLink())
    await press(s.getByRole('button', { name: 'Review $10' }))
    await expect(s).toContainText('Step 2 of 2')
    await press(s.getByRole('button', { name: /^Add \$10/ }))
    await expect(s).toContainText('Added $10.00')
    // The second answer arrives over the deposit's result.
    await page.evaluate(() => window.__wallet.answerLink())
    await page.waitForTimeout(600)
    await expect(s).toContainText('Added $10.00')
    await expect(s).not.toContainText('Checking your wallet.')
    await expect(s.getByRole('button', { name: /^Review/ })).toHaveCount(0)
  })

  const LINKED =
    'Your wallet is linked. Its confirmation reached Quilltip before you pressed Cancel.'
  /** A confirmation whose proof is with Quilltip, left by Cancel; then the
   * wallet chosen again, with a connect that stays open. */
  const leftWithOpenConnect = async (page: Page) => {
    await toConfirm(page)
    await answer(page, 'answer-held')
    await press(confirm(page))
    await expect.poll(async () => (await log(page)).signed).toEqual(['link'])
    await press(cancel(page))
    await atWallets(page)
    await answer(page, 'connect-held')
    await connectAlbedo(page)
    // The first confirmation's answer arrives: linked, and on to a deposit.
    await page.evaluate(() => window.__wallet.answerLink())
    const s = sheet(page)
    await expect(s.getByText(LINKED)).toBeVisible()
    await press(s.getByRole('button', { name: 'Review $10' }))
    await expect(s).toContainText('Step 2 of 2')
    await press(s.getByRole('button', { name: /^Add \$10/ }))
    await expect(s).toContainText('Added $10.00')
    return s
  }

  for (const [how, title] of [
    ['decline', 'is declined'],
    ['fail', 'fails'],
    ['connect', 'connects after all'],
  ] as const)
    test(`a connect left open that ${title} after the wallet was linked: the deposit’s result stays`, async ({
      page,
    }) => {
      const s = await leftWithOpenConnect(page)
      await page.evaluate((h) => window.__wallet.answerConnect(h), how)
      await page.waitForTimeout(600)
      await expect(s).toContainText('Added $10.00')
      await expect(s).not.toContainText(NOTHING)
      await expect(s).not.toContainText('Step 1 of 2')
      await expect(s).not.toContainText('reported a problem')
      await expect(s.getByRole('button', { name: /Albedo/ })).toHaveCount(0)
      expect((await log(page)).sent).toHaveLength(1)
    })

  test('a connect left open that connects once the wallet is linked and the amounts are shown: the amounts stay', async ({
    page,
  }) => {
    await toConfirm(page)
    await answer(page, 'answer-held')
    await press(confirm(page))
    await expect.poll(async () => (await log(page)).signed).toEqual(['link'])
    await press(cancel(page))
    await atWallets(page)
    await answer(page, 'connect-held')
    await connectAlbedo(page)
    await page.evaluate(() => window.__wallet.answerLink())
    const s = sheet(page)
    await expect(s.getByText(LINKED)).toBeVisible()
    const review = s.getByRole('button', { name: 'Review $10' })
    await expect(review).toBeVisible()
    // No request was built yet: only the sheet's own step says the choice
    // of a wallet is over.
    await page.evaluate(() => window.__wallet.answerConnect('connect'))
    await page.waitForTimeout(600)
    await expect(review).toBeVisible()
    await expect(s.getByText(LINKED)).toBeVisible()
    await expect(s).not.toContainText('Step 1 of 2')
    expect((await log(page)).signed).toEqual(['link'])
  })

  test('a second confirmation still with the wallet when the first one’s answer links: its signature is never sent on', async ({
    page,
  }) => {
    await toConfirm(page)
    await answer(page, 'answer-held')
    await press(confirm(page))
    await expect.poll(async () => (await log(page)).signed).toEqual(['link'])
    await press(cancel(page))
    await atWallets(page)
    await connectAlbedo(page)
    const s = sheet(page)
    await expect(s).toContainText('Step 1 of 2')
    // Asked again: this time the wallet signs 3 s later.
    await answer(page, 'slow')
    await press(confirm(page))
    await page.evaluate(() => window.__wallet.answerLink())
    await expect(s.getByText(LINKED)).toBeVisible()
    // The second signature arrives, and goes no further.
    await expect
      .poll(async () => (await log(page)).signed, { timeout: 8_000 })
      .toEqual(['link', 'link'])
    await page.waitForTimeout(600)
    expect((await log(page)).proofs).toBe(1)
    await expect(s.getByText(LINKED)).toBeVisible()
    await expect(s.getByRole('button', { name: 'Review $10' })).toBeVisible()
  })

  test('a wallet linked from another tab while this one asks to confirm: Cancel reads what it allows, then shows the amounts under the line', async ({
    page,
  }) => {
    await toConfirm(page)
    await page.evaluate(() => window.__chain.linkedElsewhere())
    await press(cancel(page))
    const s = sheet(page)
    await expect(s.getByRole('button', { name: 'Review $10' })).toBeVisible()
    await expect(s).toContainText(NOTHING)
    await expect(s.getByRole('button', { name: /Albedo/ })).toHaveCount(0)
    expect((await log(page)).signed).toEqual([])
    // The amounts work: the deposit goes on from here.
    await press(s.getByRole('button', { name: 'Review $10' }))
    await expect(s).toContainText('Add $10.00 to your balance.')
  })

  test('closed while the wallet is asked, a signature that arrives after it links nothing and opens nothing', async ({
    page,
  }) => {
    await toConfirm(page)
    await answer(page, 'slow')
    await press(confirm(page))
    await press(sheet(page).getByRole('button', { name: 'Close' }))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect.poll(async () => (await log(page)).signed).toEqual(['link'])
    await page.waitForTimeout(600)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await opensUnlinked(page)
  })
})

test('a new reader: confirm the wallet (step 1 of 2), then add (step 2 of 2)', async ({
  page,
}) => {
  await open(page, 'linked=no&balance=0')
  await press(tipButton(page))
  const s = sheet(page)
  await connectAlbedo(page)
  await expect(s).toContainText('Step 1 of 2')
  await expect(s).toContainText(
    'This confirms the wallet is yours. No money moves.'
  )
  await press(s.getByRole('button', { name: 'Confirm wallet' }))
  await press(s.getByRole('button', { name: 'Review $10' }))
  await expect(s).toContainText('Step 2 of 2')
  await press(s.getByRole('button', { name: 'Add $10 and set up quick tips' }))
  // From a tip: once the money and the key are in, the sheet closes over
  // the same line and a toast says what happened.
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const toast = page.getByRole('status')
  await expect(toast).toContainText('$10.00 added')
  await expect(toast).toContainText(
    /Quick tips are on until .*No tip was sent\./
  )
  await expect(tipButton(page)).toHaveText('Tip this line $1')
  await expect(tipButton(page)).toBeFocused()
  await expect(page.locator('[data-chosen]')).toHaveCount(1)
  expect((await log(page)).signed).toEqual(['link', 'open_session'])
})

test.describe('what is not a choice stays in the sheet', () => {
  test('a blocked wallet window: Try again, nothing sent', async ({ page }) => {
    await open(page, 'balance=0&connected')
    await toReview(page)
    await answer(page, 'blocked')
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
    )
    await expect(sheet(page)).toContainText(
      'Your browser blocked the Albedo window. Allow pop-ups for this site, then tap Try again. Nothing was sent.'
    )
    await press(sheet(page).getByRole('button', { name: 'Try again' }))
    await expect(
      sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
    ).toBeVisible()
    expect((await log(page)).sent).toEqual([])
  })

  test('the network lost on the way: offline, Try again', async ({ page }) => {
    await open(page, 'balance=0&connected')
    await press(tipButton(page))
    await answer(page, 'offline')
    await press(sheet(page).getByRole('button', { name: 'Review $10' }))
    await expect(sheet(page)).toContainText(
      'You are offline. Nothing was sent.'
    )
    await press(sheet(page).getByRole('button', { name: 'Try again' }))
    await expect(
      sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
    ).toBeVisible()
  })

  for (const { width, height, text } of [
    { width: 390, height: 844, text: 100 },
    { width: 320, height: 568, text: 100 },
    { width: 320, height: 568, text: 200 },
  ])
    test(`a network fee far above normal, ${width} wide at ${text}% text: refused before the fee row, in one sentence, nothing sent`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      await open(page, 'balance=0&connected')
      await page.evaluate((text) => {
        document.documentElement.style.fontSize = `${text}%`
      }, text)
      await press(tipButton(page))
      await answer(page, 'fee')
      await press(sheet(page).getByRole('button', { name: 'Review $10' }))
      const words = sheet(page).getByText(
        'The Stellar testnet fee for this request is 33.5 XLM right now, far above normal. Nothing was sent. Try again later.'
      )
      await expect(words).toBeVisible()
      expect((await log(page)).sent).toEqual([])
      // Whole, on the screen, with no sideways scroll; its button in reach.
      const box = (await words.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5)
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth
        )
      ).toBe(true)
      const again = sheet(page).getByRole('button', { name: 'Try again' })
      await again.scrollIntoViewIfNeeded()
      const button = (await again.boundingBox())!
      expect(button.y + button.height).toBeLessThanOrEqual(height + 0.5)
    })

  test('a signature made for another network is refused, nothing sent', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await toReview(page)
    await answer(page, 'wrong-network')
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
    )
    await expect(sheet(page)).toContainText(
      'Your wallet signed for another network. Switch it to Testnet, then try again. Nothing was sent.'
    )
    expect((await log(page)).sent).toEqual([])
  })

  test('a setup another tab holds says when to try again, and Try again opens then', async ({
    page,
  }) => {
    await open(page, 'balance=0&connected')
    await toReview(page)
    await answer(page, 'held')
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
    )
    await expect(sheet(page)).toContainText(
      /Quick tips are being set up in another Quilltip tab\. Finish there, or try again here after \d\d:\d\d\. This new request sent no money\./
    )
    const retry = sheet(page).getByRole('button', { name: 'Try again' })
    await expect(retry).toHaveAttribute('aria-disabled', 'true')
    await expect(sheet(page)).toContainText(
      'Quick tips are being set up in another Quilltip tab. Finish there, or try again here now. This new request sent no money.',
      { timeout: 5_000 }
    )
    await expect(retry).not.toHaveAttribute('aria-disabled', 'true')
    expect((await log(page)).sent).toEqual([])
  })

  test('a wallet on another account is refused before signing', async ({
    page,
  }) => {
    await open(page, 'balance=0')
    await toReview(page)
    await press(
      sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
    )
    await answer(page, 'wrong-account')
    await connectAlbedo(page)
    await expect(sheet(page)).toContainText(
      /Switch your wallet to GABC…WXYZ\. That is the wallet linked to your Quilltip account\. Your wallet is on GDEF…STUV\./
    )
    await expect(
      sheet(page).getByRole('button', { name: 'Connect again' })
    ).toBeVisible()
    expect((await log(page)).signed).toEqual([])
  })
})

test.describe('where adding cannot go on, Keep reading is one tap away', () => {
  for (const [query, words] of [
    ['spendable=5', 'Add test XLM to your wallet'],
    ['full', 'Your balance is at its limit'],
    ['price=none', 'Dollar amounts are not available right now'],
    ['paused', 'Adding money is paused on Stellar testnet'],
  ] as const)
    test(`${query}: no amounts, Keep reading`, async ({ page }) => {
      await open(page, `balance=0&${query}`)
      await press(tipButton(page))
      await expect(sheet(page)).toContainText(words)
      await expect(sheet(page).getByRole('radio')).toHaveCount(0)
      await press(sheet(page).getByRole('button', { name: 'Keep reading' }))
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page.locator('[data-chosen]')).toHaveCount(1)
    })
})

test.describe('quick tips on this device', () => {
  test('ended: "Renew to tip $1" renews with one approval, sends no money and no tip', async ({
    page,
  }) => {
    await open(page, 'balance=40&device=expired&connected')
    await expect(tipButton(page)).toHaveText('Renew to tip $1')
    await press(tipButton(page))
    const s = sheet(page)
    await expect(s).toContainText('Renew quick tips on this device')
    await expect(s).toContainText('Quick tips on this device ended')
    await expect(s).toContainText('No money leaves your balance')
    await press(s.getByRole('button', { name: 'Renew quick tips' }))
    // Approved from a tip: the sheet closes over the same line by itself,
    // says so in a polite toast, and the next press tips.
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText('Quick tips are on')
    await expect(toast).toContainText(
      /Until \w{3} \d{1,2} \w{3}, \d{2}:\d{2}\. No tip was sent\./
    )
    await expect(tipButton(page)).toHaveText('Tip this line $1')
    await expect(tipButton(page)).toBeFocused()
    await expect(page.locator('[data-chosen]')).toHaveCount(1)
    const after = await log(page)
    expect(after.signed).toEqual(['register_key'])
    expect(after.tips).toBe(0)
  })

  test('from Balance: set up shows its confirmation in the sheet, and Done closes it', async ({
    page,
  }) => {
    await open(page, 'balance=40&device=none&connected', '/balance')
    await press(page.getByRole('button', { name: 'Set up', exact: true }))
    const s = sheet(page)
    await press(s.getByRole('button', { name: 'Set up quick tips' }))
    await expect(s).toContainText(/Quick tips are on for this device until/)
    await expect(
      page.getByText('Quick tips are on', { exact: true })
    ).toHaveCount(0)
    await press(s.getByRole('button', { name: 'Done' }))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect((await log(page)).signed).toEqual(['register_key'])
  })

  test('never set up: "Set up to tip $1"; cancelling says that this request set up nothing', async ({
    page,
  }) => {
    await open(page, 'balance=40&device=none&connected')
    await expect(tipButton(page)).toHaveText('Set up to tip $1')
    await press(tipButton(page))
    await answer(page, 'close')
    await press(sheet(page).getByRole('button', { name: 'Set up quick tips' }))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(
      page.getByText(
        'This request was not sent, so it set up nothing on this device.'
      )
    ).toBeVisible()
    await expect(tipButton(page)).toHaveText('Set up to tip $1')
  })

  test('stopped after a check: the sheet says why, offers a new set-up and promises nothing about the balance', async ({
    page,
  }) => {
    await open(page, 'balance=40&device=stopped&connected')
    await expect(tipButton(page)).toHaveText('Set up to tip $1')
    await press(tipButton(page))
    const s = sheet(page)
    await expect(
      s.getByText(
        'Quick tips stopped on this device after a check did not match.',
        { exact: true }
      )
    ).toBeVisible()
    await expect(
      s.getByRole('button', { name: 'Set up quick tips' })
    ).toBeVisible()
    // The sheet shows no figure of the balance, so it says nothing of it.
    await expect(s).not.toContainText(/\bsafe\b|\blost\b/)
  })

  test('a set-up already sent: no button, a confirming line, never a second approval', async ({
    page,
  }) => {
    await open(page, 'balance=40&device=pending')
    // The line first: before the page is drawn there is no button either.
    await expect(page.locator('[data-fixture="dock-line"]')).toHaveText(
      'Confirming quick tips on this device with Stellar testnet. Tipping turns on by itself.'
    )
    await expect(tipButton(page)).toHaveCount(0)
  })

  test('not checked yet: no button, a waiting line', async ({ page }) => {
    await open(page, 'balance=40&device=unchecked')
    await expect(page.locator('[data-fixture="dock-line"]')).toHaveText(
      'Checking this device with Stellar testnet. Tipping waits a moment.'
    )
    await expect(tipButton(page)).toHaveCount(0)
  })
})

test.describe('turning quick tips off', () => {
  const turnOff = (page: Page) =>
    sheet(page).getByRole('button', { name: 'Turn off quick tips' })
  /** Its press can ask the wallet once the fee shows. */
  const pressTurnOff = async (page: Page) => {
    await expect(sheet(page)).toContainText('paid by your wallet')
    await press(turnOff(page))
  }
  /** Opens the sheet for another device: a lost phone. */
  const openLost = async (page: Page) => {
    await press(
      page
        .locator('.qt-quick__device')
        .nth(1)
        .getByRole('button', { name: 'Turn off' })
    )
    await expect(turnOff(page)).toBeVisible()
  }
  const OFF = 'Quick tips are off for that device in Quilltip.'
  /** The next request waits for its answer. */
  const hold = (page: Page) =>
    page.evaluate(() => {
      window.__chain.holdRequest = true
    })
  const answerHeld = async (page: Page) => {
    await expect
      .poll(() => page.evaluate(() => window.__chain.holdRequest))
      .toBe(false)
    await page.evaluate(() => window.__chain.answerRequest())
  }

  test('another device: off in Quilltip at once, then confirmed by the wallet', async ({
    page,
  }) => {
    await open(page, 'device=ready&other-key', '/balance')
    await expect(page.getByText('Quick tips on your devices')).toBeVisible()
    const rows = page.locator('.qt-quick__device')
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toContainText('This device')
    await expect(rows.first()).toContainText('Off when you sign out.')
    await expect(rows.nth(1)).toContainText('Another device')
    await expect(rows.nth(1)).toContainText(
      /Ends \w{3} \d{1,2} \w{3}, \d{2}:\d{2}/
    )
    await expect(rows.nth(1)).toContainText(/Used 3 of 50 XLM/)
    await press(rows.nth(1).getByRole('button', { name: 'Turn off' }))
    const s = sheet(page)
    await expect(s).toContainText('Turn off quick tips on another device')
    await expect(s).toContainText(
      'Quilltip stops accepting tips from it at once.'
    )
    await pressTurnOff(page)
    await expect.poll(async () => (await log(page)).stopped).toEqual([1])
    // No wallet connected: off in Quilltip, and the wallet confirms next.
    await connectAlbedo(page)
    await expect(s).toContainText(
      'Quick tips are off for that device in Quilltip.'
    )
    await pressAfterWait(s.getByRole('button', { name: 'Confirm in wallet' }))
    await expect(s).toContainText('Quick tips are off for that device.')
    expect((await log(page)).signed).toEqual(['revoke_key:1'])
  })

  test('when Quilltip cannot be told, the wallet still turns it off, and the words say so', async ({
    page,
  }) => {
    await open(page, 'device=ready&connected&stop-fails', '/balance')
    await press(
      page
        .locator('.qt-quick__device')
        .first()
        .getByRole('button', { name: 'Turn off' })
    )
    await answer(page, 'decline')
    await pressTurnOff(page)
    // The stop failed, and the wallet was asked all the same.
    await expect(sheet(page)).toContainText(
      'Quilltip could not turn it off right now. Confirm in your wallet to turn it off on Stellar testnet.'
    )
    await pressAfterWait(
      sheet(page).getByRole('button', { name: 'Confirm in wallet' })
    )
    await expect(sheet(page)).toContainText(
      'Quick tips are off for this device.'
    )
    const after = await log(page)
    expect(after.stopped).toEqual([])
    expect(after.signed).toHaveLength(1)
    // Off on the network only: this browser's copy goes too.
    expect(after.forgotten).toEqual([Number(after.signed[0]!.split(':')[1])])
  })

  test('never says the device is off while another approval held here stayed on', async ({
    page,
  }) => {
    await open(page, 'device=ready&connected&stop-fails&two-here', '/balance')
    await press(
      page
        .locator('.qt-quick__device')
        .first()
        .getByRole('button', { name: 'Turn off' })
    )
    await pressTurnOff(page)
    await expect(sheet(page)).toContainText(
      'This approval is off. Another approval on this device is still on: turn it off in Balance.'
    )
    await expect(sheet(page)).not.toContainText(
      'Quick tips are off for this device.'
    )
  })

  test('declined in the wallet: never "nothing changed", and Confirm in wallet stays', async ({
    page,
  }) => {
    await open(page, 'device=ready&connected', '/balance')
    await press(
      page
        .locator('.qt-quick__device')
        .first()
        .getByRole('button', { name: 'Turn off' })
    )
    await answer(page, 'decline')
    await pressTurnOff(page)
    await expect(sheet(page)).toContainText(
      'Quick tips are off for this device in Quilltip. Your wallet has not confirmed it'
    )
    await expect(sheet(page)).not.toContainText('nothing changed')
    await pressAfterWait(sheet(page).getByRole('button', { name: 'Done' }))
    // Turned off and not yet confirmed: out of the short list, under Show
    // all, where Confirm in wallet stays.
    await press(page.getByRole('button', { name: 'Show all' }))
    await expect(
      page.locator('.qt-quick__device').first().getByRole('button', {
        name: 'Confirm in wallet',
      })
    ).toBeVisible()
  })

  test('another device, a fee above the limit: off in Quilltip on the press, then recorded once the fee allows it', async ({
    page,
  }) => {
    await open(page, 'device=ready&other-key&connected', '/balance')
    await answer(page, 'fee-high')
    await openLost(page)
    const s = sheet(page)
    await expect(s).toContainText('Too high right now')
    await expect(s).toContainText('Stellar testnet cannot record it right now.')
    expect((await log(page)).stopped).toEqual([])
    await press(turnOff(page))
    await expect(s).toContainText(
      `${OFF} Stellar testnet has not recorded it yet, because the fee is 7.52 XLM right now, far above normal. Try again later.`
    )
    expect(await log(page)).toMatchObject({ stopped: [1], signed: [] })
    await expect(s).not.toContainText(/this device|Nothing was/)
    expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })
    await pressAfterWait(s.getByRole('button', { name: 'Done' }))
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // Later: its row opens on what is left to do, and stops nothing again.
    await press(page.getByRole('button', { name: 'Show all' }))
    await press(page.getByRole('button', { name: 'Confirm in wallet' }))
    await expect(s).toContainText(OFF)
    await expect(turnOff(page)).toHaveCount(0)
    await expect(s).toContainText('paid by your wallet')
    await pressAfterWait(s.getByRole('button', { name: 'Confirm in wallet' }))
    await expect(s).toContainText('Quick tips are off for that device.')
    expect(await log(page)).toMatchObject({
      stopped: [1],
      signed: ['revoke_key:1'],
    })
  })

  test('another device, a node that does not answer: the press works while the fee is still being checked', async ({
    page,
  }) => {
    await open(page, 'device=ready&other-key&connected', '/balance')
    await hold(page)
    await openLost(page)
    const s = sheet(page)
    await expect(s).toContainText('Network feeChecking')
    await press(turnOff(page))
    await expect(s).toContainText(OFF)
    expect(await log(page)).toMatchObject({ stopped: [1], signed: [] })
    // Its answer comes at last: the fee shows before any wallet is asked.
    await answerHeld(page)
    await expect(s).toContainText('paid by your wallet')
    expect((await log(page)).signed).toEqual([])
    await pressAfterWait(s.getByRole('button', { name: 'Confirm in wallet' }))
    await expect(s).toContainText('Quick tips are off for that device.')
  })

  test('another device, neither Quilltip nor Stellar testnet can turn it off: it says it is still on', async ({
    page,
  }) => {
    await open(page, 'device=ready&other-key&connected&stop-fails', '/balance')
    await answer(page, 'unreached')
    await openLost(page)
    const s = sheet(page)
    await expect(s).toContainText('Not known right now')
    await press(turnOff(page))
    await expect(s).toContainText(
      'Quick tips are still on for that device. Quilltip could not turn them off right now, and Stellar testnet has not recorded it either.'
    )
    await expect(s).not.toContainText('are off')
    await expect(s.getByRole('button', { name: 'Try again' })).toBeVisible()
    expect(await log(page)).toMatchObject({ stopped: [], signed: [] })
  })

  test('another device, Quilltip does not answer the stop: never said to be off, no wallet, and the sheet closes', async ({
    page,
  }) => {
    await open(page, 'device=ready&other-key&connected&stop-silent', '/balance')
    await openLost(page)
    await pressTurnOff(page)
    const s = sheet(page)
    await expect(turnOff(page)).toHaveAttribute('aria-disabled', 'true')
    await page.waitForTimeout(600)
    await expect(turnOff(page)).toHaveAttribute('aria-disabled', 'true')
    await expect(s).not.toContainText('are off')
    expect((await log(page)).signed).toEqual([])
    await press(s.getByRole('button', { name: 'Close', exact: true }))
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  // The press is there before the fee is. What comes in the fee's place,
  // and the words that go with it, leave the button under the finger.
  for (const [font, wideFont] of FONTS)
    for (const [next, row] of [
      ['approve', 'paid by your wallet'],
      ['fee-high', 'Too high right now'],
      ['unreached', 'Not known right now'],
    ] as const)
      test(`at 320 in ${font}, the button stays where it is when the fee row says: ${row}`, async ({
        page,
      }) => {
        test.skip(!/-390$/.test(test.info().project.name), 'width set here')
        await page.setViewportSize({ width: 320, height: 568 })
        await open(page, 'device=ready&other-key&connected', '/balance')
        if (wideFont) await setInAWideFont(page)
        await hold(page)
        await openLost(page)
        const at = async () => {
          const box = (await turnOff(page).boundingBox())!
          return [Math.round(box.y), Math.round(box.height)]
        }
        // The sheet has come to rest.
        let last: number[] = []
        await expect
          .poll(async () => {
            const before = last
            last = await at()
            return before.join() === last.join()
          })
          .toBe(true)
        await answer(page, next)
        await answerHeld(page)
        await expect(sheet(page)).toContainText(row)
        expect(await at()).toEqual(last)
        expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })
      })
})

// Each of these sheets waits for an answer that can take long, or that is
// about the reader's money or device and is not known yet. It says which,
// with a way out, and the words that follow are true by then.
test.describe('a device sheet that waits, or whose request did not do its work', () => {
  const content = (page: Page) => sheet(page).locator('.qt-add__content')
  const line = (page: Page) => content(page).getByRole('status')
  const button = (page: Page, name: string) =>
    content(page).getByRole('button', { name, exact: true })
  const chain = (page: Page, now: Partial<Window['__chain']>) =>
    page.evaluate((now) => void Object.assign(window.__chain, now), now)
  const held = (page: Page) =>
    expect
      .poll(() => page.evaluate(() => window.__chain.holdRequest))
      .toBe(false)

  const SLOW =
    'This is taking longer than usual. Nothing is sent until you approve it in your wallet. You can wait, or close this and open it again.'
  const NOTHING_HERE =
    'This did not go through, so it set up nothing on this device.'
  const OFF = 'Quick tips are off for this device in Quilltip.'
  const CHECKING = `${OFF} Checking whether Stellar testnet has recorded it.`
  const STILL = `${OFF} Still checking whether Stellar testnet has recorded it. It is taking longer than usual. You can wait, or close this. If it is not recorded, you can finish it in Balance.`
  const NOT_YET =
    'Your wallet has not confirmed it on Stellar testnet, so it is not recorded there yet.'
  const DONE = 'Quick tips are off for this device.'

  /** The Quick tips review, opened from Balance. */
  const setUp = async (page: Page) => {
    await page.goto('/balance?balance=40&device=none&connected')
    await press(page.getByRole('button', { name: 'Set up', exact: true }))
  }
  /** The Turn off review, its press ready to ask the wallet. */
  const turnOff = async (page: Page) => {
    await page.goto('/balance?device=ready&connected')
    await press(
      page
        .locator('.qt-quick__device')
        .first()
        .getByRole('button', { name: 'Turn off' })
    )
    await expect(content(page)).toContainText('paid by your wallet')
  }
  /** Turned off here, the request is declined in the wallet or refused by
   * the network as it is sent, and what became of the approval is not known
   * until a case says so. */
  const notKnown = (end: 'decline' | 'fail') => async (page: Page) => {
    await turnOff(page)
    await chain(page, { waitsUnanswered: true })
    await answer(page, end)
    await press(button(page, 'Turn off quick tips'))
    await expect(line(page)).toHaveText(CHECKING)
  }
  const refused = notKnown('fail')
  const network = (page: Page) => chain(page, { waitsUnanswered: false })

  /** Each wait that got slow: its words, and what comes in its place. */
  const waits: {
    name: string
    words: string
    until: (page: Page) => Promise<void>
    answers: (page: Page) => Promise<unknown>
    then: string
  }[] = [
    {
      name: 'setting up quick tips from Balance, this device being checked',
      words: `Checking this device. ${SLOW}`,
      async until(page) {
        await page.goto('/balance?balance=40&device=none&connected')
        await chain(page, { holdRequest: true })
        await press(page.getByRole('button', { name: 'Set up', exact: true }))
        await expect(line(page)).toHaveText('Checking this device.')
        await held(page)
      },
      answers: (page) => page.evaluate(() => window.__chain.answerRequest()),
      then: 'Set up quick tips',
    },
    {
      name: 'setting up quick tips from a tip, this device being checked',
      words: `Checking this device. ${SLOW}`,
      async until(page) {
        await page.goto('/?balance=40&device=none&connected')
        await chain(page, { holdRequest: true })
        await press(tipButton(page))
        await expect(line(page)).toHaveText('Checking this device.')
        await held(page)
      },
      answers: (page) => page.evaluate(() => window.__chain.answerRequest()),
      then: 'Set up quick tips',
    },
    {
      name: 'adding money, the wallet being checked',
      words: `Checking your wallet. ${SLOW}`,
      async until(page) {
        await page.goto('/balance?connected&facts=held')
        await press(page.getByRole('button', { name: 'Add money' }))
        await expect(line(page)).toHaveText('Checking your wallet.')
      },
      answers: (page) => page.evaluate(() => window.__chain.answerFacts()),
      then: 'Review $10',
    },
    {
      name: 'turning quick tips off, refused, the network being asked',
      words: STILL,
      until: refused,
      answers: network,
      then: 'Confirm in wallet',
    },
    {
      name: 'turning quick tips off, declined, the network being asked',
      words: STILL,
      until: notKnown('decline'),
      answers: network,
      then: 'Confirm in wallet',
    },
  ]
  for (const { name, words, until, answers, then } of waits) {
    const waitLong = async (page: Page) => {
      await until(page)
      await page.clock.fastForward(21_000)
      await expect(line(page)).toHaveText(words)
      await expect(content(page).getByRole('button')).toHaveText(['Close'])
    }

    test(`${name}: it says so after a while with a way out, and a late answer still counts`, async ({
      page,
    }) => {
      await page.clock.install()
      await waitLong(page)
      await answers(page)
      await page.clock.runFor(4_000)
      await expect(button(page, then)).toBeVisible()
      await expect(content(page)).not.toContainText('longer than usual')
      expect(await log(page)).toMatchObject({ sent: [], tips: 0 })
    })

    test(`${name}: a press meant for Close as the answer arrives asks no wallet`, async ({
      page,
    }) => {
      test.skip(!/-390$/.test(test.info().project.name), 'sizes set here')
      test.setTimeout(60_000)
      await page.clock.install()
      for (const [width, height, text] of [
        [390, 844, 100],
        [320, 568, 100],
        [320, 568, 200],
      ] as const) {
        const where = `${width} by ${height} at ${text}% text`
        await page.setViewportSize({ width: 390, height: 844 })
        await waitLong(page)
        const { signed } = await log(page)
        await page.setViewportSize({ width, height })
        await page.evaluate((text) => {
          document.documentElement.style.fontSize = `${text}%`
        }, text)
        await pressAsItChanges(
          page,
          button(page, 'Close'),
          () => answers(page),
          button(page, then)
        )
        await expect(button(page, then), where).toBeVisible()
        expect((await log(page)).signed, where).toEqual(signed)
      }
    })
  }

  test('quick tips refused as they are sent: of this request only, and Try again opens a new review', async ({
    page,
  }) => {
    await setUp(page)
    const seen = await everySentence(content(page))
    await answer(page, 'fail')
    await press(button(page, 'Set up quick tips'))
    await expect(content(page)).toContainText(NOTHING_HERE)
    expect(
      (await seen()).filter((one) => /nothing changed|Nothing was/.test(one))
    ).toEqual([])
    await press(button(page, 'Try again'))
    await expect(button(page, 'Set up quick tips')).toBeVisible()
  })

  test('quick tips refused here, and set up by the same request from another tab: they are on', async ({
    page,
  }) => {
    await setUp(page)
    const seen = await everySentence(content(page))
    await chain(page, { inAlready: true })
    await answer(page, 'fail')
    await press(button(page, 'Set up quick tips'))
    await expect(content(page)).toContainText(
      /Quick tips are on for this device until/
    )
    expect(
      (await seen()).filter((one) => /did not go|set up nothing/.test(one))
    ).toEqual([])
    expect((await log(page)).signed).toEqual(['register_key'])
  })

  test('a turn off that the network refuses, and the approval still on: it says so once the network has, and the wallet can confirm it', async ({
    page,
  }) => {
    await refused(page)
    await expect(content(page).getByRole('button')).toHaveText(['Close'])
    await network(page)
    await expect(content(page)).toContainText(`${OFF} ${NOT_YET}`)
    await expect(content(page)).toContainText('This did not go through.')
    await expect(content(page)).toContainText('paid by your wallet')
    expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })
    await pressAfterWait(button(page, 'Confirm in wallet'))
    await expect(content(page)).toContainText(DONE)
    expect(await log(page)).toMatchObject({
      stopped: [0],
      signed: ['revoke_key:0', 'revoke_key:0'],
    })
  })

  for (const [how, next, now] of [
    ['refused, sent by another tab already', 'fail', { inAlready: true }],
    ['refused, and another device turned it off', 'fail', {}],
    ['declined, and another device turned it off', 'decline', {}],
    ['sent, and its answer is lost', 'approve', { pollUnanswered: true }],
  ] as const)
    test(`a turn off that is ${how}: it says off, never that it is not recorded`, async ({
      page,
    }) => {
      await turnOff(page)
      const seen = await everySentence(content(page))
      await chain(page, now)
      if (how.includes('another device'))
        await page.evaluate(() => window.__chain.turnedOffElsewhere(0))
      await answer(page, next)
      await press(button(page, 'Turn off quick tips'))
      await expect(content(page)).toContainText(DONE)
      await expect(content(page).getByRole('button')).toHaveText(['Done'])
      expect(
        (await seen()).filter((one) =>
          /not recorded there|did not go|timed out|has not confirmed/.test(one)
        )
      ).toEqual([])
      expect((await log(page)).signed.length).toBeLessThanOrEqual(1)
    })

  test('an approval that Quilltip stopped before, off on the network since: its row opens on off', async ({
    page,
  }) => {
    await turnOff(page)
    await answer(page, 'decline')
    await press(button(page, 'Turn off quick tips'))
    await expect(content(page)).toContainText(NOT_YET)
    await pressAfterWait(button(page, 'Done'))
    await press(page.getByRole('button', { name: 'Show all' }))
    await page.evaluate(() => window.__chain.turnedOffElsewhere(0))
    await press(
      page
        .locator('.qt-quick__device')
        .first()
        .getByRole('button', { name: 'Confirm in wallet' })
    )
    await expect(content(page)).toContainText(DONE)
    expect((await log(page)).signed).toEqual([])
  })

  for (const [font, wideFont] of FONTS)
    test(`in ${font}, the words are whole and the way out is in reach at 320, at 200% text and at 200% Page Zoom`, async ({
      page,
    }) => {
      test.skip(!/-390$/.test(test.info().project.name), 'widths set here')
      test.setTimeout(120_000)
      await page.clock.install()
      const slow = waits.map(({ words, until }) => ({
        words,
        out: 'Close',
        async show(page: Page) {
          await until(page)
          await page.clock.fastForward(21_000)
        },
      }))
      const all = [
        ...slow.filter((_, i) => i !== 1),
        { words: CHECKING, out: 'Close', show: refused },
        {
          words: NOTHING_HERE,
          out: 'Try again',
          async show(page: Page) {
            await setUp(page)
            await answer(page, 'fail')
            await press(button(page, 'Set up quick tips'))
          },
        },
        {
          words: 'This did not go through.',
          out: 'Confirm in wallet',
          async show(page: Page) {
            await refused(page)
            await network(page)
            await page.clock.runFor(4_000)
            await expect(content(page)).toContainText('paid by your wallet')
          },
        },
      ]
      for (const { words, out, show } of all)
        for (const { width, height, text } of [
          { width: 320, height: 568, text: 100 },
          { width: 320, height: 568, text: 200 },
          { width: 195, height: 422, text: 100 },
        ]) {
          const where = `${words.slice(-60)}, ${width} wide at ${text}% text`
          await page.setViewportSize({ width: 390, height: 844 })
          await show(page)
          if (wideFont) await setInAWideFont(page)
          await expect(content(page), where).toContainText(words)
          // Narrowed with the sheet open: at 195 the page's own bar covers
          // the button that opens it.
          await page.setViewportSize({ width, height })
          await page.evaluate((text) => {
            document.documentElement.style.fontSize = `${text}%`
          }, text)
          expect(await unreadableWords(content(page)), where).toEqual([])
          expect(
            await content(page).evaluate(
              (el) => el.scrollWidth - el.clientWidth
            ),
            where
          ).toBeLessThanOrEqual(0)
          const way = button(page, out)
          await way.scrollIntoViewIfNeeded()
          const box = (await way.boundingBox())!
          expect(box.y, where).toBeGreaterThanOrEqual(-0.5)
          expect(box.y + box.height, where).toBeLessThanOrEqual(height + 0.5)
        }
    })
})

// A request belongs to the reader and the wallet it was made for. Another
// reader signs in, in this browser, with the sheet open: nothing of the
// first request is approved or sent for them.
test.describe('two readers in one browser', () => {
  const another = (page: Page) =>
    page.evaluate(() => window.__chain.move(0, 'other'))
  const signedOut = (page: Page, yes: boolean) =>
    page.evaluate((out) => window.__chain.signedOut(out), yes)
  const line = (page: Page) =>
    sheet(page).locator('.qt-add__content').getByRole('status')
  /** One line, Sign in back to this page, and Close: no amount, no wallet. */
  const saysSignedOut = async (page: Page, words: string) => {
    await expect(line(page)).toHaveText(words)
    const content = sheet(page).locator('.qt-add__content')
    await expect(content.getByRole('link')).toHaveText(['Sign in'])
    await expect(content.getByRole('link')).toHaveAttribute(
      'href',
      '/login?returnTo=%2Fbalance'
    )
    await expect(content.getByRole('button')).toHaveText(['Close'])
    await expect(content).not.toContainText(/GABC|\$10|XLM/)
    expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })
  }
  const sheets = [
    {
      name: 'add money',
      query: 'connected',
      open: async (page: Page) => {
        await press(page.getByRole('button', { name: 'Add money' }))
        await press(sheet(page).getByRole('button', { name: 'Review $10' }))
      },
      confirm: 'Add $10',
    },
    {
      name: 'set up quick tips',
      query: 'balance=40&device=none&connected',
      open: (page: Page) =>
        press(page.getByRole('button', { name: 'Set up', exact: true })),
      confirm: 'Set up quick tips',
    },
    {
      name: 'turn off quick tips',
      query: 'device=ready&connected',
      open: (page: Page) =>
        press(
          page
            .locator('.qt-quick__device')
            .first()
            .getByRole('button', { name: 'Turn off' })
        ),
      confirm: 'Turn off quick tips',
      // The key it names is the first reader’s: the sheet closes.
      ends: true,
    },
  ]
  for (const { name, query, open: toConfirm, confirm, ends } of sheets) {
    const button = (page: Page) =>
      sheet(page).getByRole('button', { name: confirm, exact: true })

    test(`${name}: another reader before the press gets a review of their own, or none`, async ({
      page,
    }) => {
      await open(page, query, '/balance')
      await toConfirm(page)
      await expect(button(page)).toBeVisible()
      await expect(sheet(page)).toContainText('GABC')
      await another(page)
      if (ends) await expect(page.getByRole('dialog')).toHaveCount(0)
      else {
        await expect(sheet(page)).not.toContainText('GABC')
        if (name === 'add money')
          await press(sheet(page).getByRole('button', { name: 'Review $10' }))
        await expect(sheet(page)).toContainText('GDEF')
        // The wallet connected here is not theirs: it is not asked.
        await press(button(page))
        await expect(
          sheet(page).getByRole('button', { name: /Albedo/ })
        ).toBeVisible()
      }
      expect(await log(page)).toMatchObject({
        signed: [],
        sent: [],
        stopped: [],
      })
    })

    test(`${name}: another reader while the wallet is open, and what it approves is never sent`, async ({
      page,
    }) => {
      await open(page, query, '/balance')
      await toConfirm(page)
      await answer(page, 'slow')
      await press(button(page))
      // The wallet is asked. A turn off tells Quilltip first, which takes a
      // moment, and its review names the wallet too.
      await expect(sheet(page)).toContainText('Open your wallet.')
      await another(page)
      if (ends) await expect(page.getByRole('dialog')).toHaveCount(0)
      await page.waitForTimeout(3500)
      expect((await log(page)).signed).toHaveLength(1)
      expect((await log(page)).sent).toEqual([])
      if (ends) await expect(page.getByRole('dialog')).toHaveCount(0)
      else await expect(sheet(page)).not.toContainText('GABC')
      await expect(page.getByText(/\badded\b/i)).toHaveCount(0)
    })

    test(`${name}: signed out before the press: it says so, with a way back to this page`, async ({
      page,
    }) => {
      await open(page, query, '/balance')
      await toConfirm(page)
      await expect(button(page)).toBeVisible()
      await signedOut(page, true)
      await saysSignedOut(
        page,
        'You are signed out. Sign in to see your balance.'
      )
      expect(await log(page)).toMatchObject({
        signed: [],
        sent: [],
        stopped: [],
      })
      // The same reader again: a new review, or the sheet ends.
      await signedOut(page, false)
      if (ends) await expect(page.getByRole('dialog')).toHaveCount(0)
      else {
        if (name === 'add money')
          await press(sheet(page).getByRole('button', { name: 'Review $10' }))
        await expect(button(page)).toBeVisible()
      }
    })

    test(`${name}: signed out while the wallet is open, and what it approves is never sent`, async ({
      page,
    }) => {
      await open(page, query, '/balance')
      await toConfirm(page)
      await answer(page, 'slow')
      await press(button(page))
      await expect(sheet(page)).toContainText('Open your wallet.')
      await signedOut(page, true)
      const words = 'You are signed out. Sign in to see your balance.'
      await saysSignedOut(page, words)
      await page.waitForTimeout(3500)
      await saysSignedOut(page, words)
      expect((await log(page)).signed).toHaveLength(1)
      expect((await log(page)).sent).toEqual([])
    })

    if (!ends)
      test(`${name}: signed out once it is sent: followed until Stellar testnet confirms it`, async ({
        page,
      }) => {
        await open(page, query, '/balance')
        await toConfirm(page)
        await page.evaluate(() => {
          window.__chain.holdPoll = true
        })
        await press(button(page))
        await expect.poll(async () => (await log(page)).sent).toHaveLength(1)
        await signedOut(page, true)
        await expect(line(page)).toHaveText(
          'Waiting for Stellar testnet to confirm.'
        )
        await expect(sheet(page)).not.toContainText(/GABC|\$10|XLM/)
        // Past the pause before the held answer.
        await page.waitForTimeout(600)
        await page.evaluate(() => window.__chain.answerPoll())
        await saysSignedOut(
          page,
          'Stellar testnet confirmed it. Sign in to see your balance.'
        )
        expect((await log(page)).sent).toHaveLength(1)
      })
  }
})

test('a withdrawal under way: adding money says it cancels it, on its own button, and is not the primary action', async ({
  page,
}) => {
  await open(page, 'connected&closing&unlock=later', '/balance')
  await press(page.getByRole('button', { name: 'Add money' }))
  const s = sheet(page)
  await expect(s).toContainText(
    'A withdrawal of your balance is under way. Adding money cancels it.'
  )
  await press(s.getByRole('button', { name: 'Review $10' }))
  const keep = s.getByRole('button', { name: 'Keep the withdrawal' })
  const add = s.getByRole('button', {
    name: 'Add $10 and cancel the withdrawal',
  })
  await expect(keep).toHaveAttribute('data-variant', 'primary')
  await expect(add).toHaveAttribute('data-variant', 'secondary')
  await expect(s).not.toContainText('quick tips')
  await press(keep)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await log(page)).signed).toEqual([])
})

test('a withdrawal that can be made now: the review offers it first, and its sheet opens with nothing signed', async ({
  page,
}) => {
  await open(page, 'connected&closing', '/balance')
  await press(page.getByRole('button', { name: 'Add money' }))
  const s = sheet(page)
  await press(s.getByRole('button', { name: 'Review $10' }))
  const first = s.getByRole('button', { name: 'Withdraw first' })
  await expect(first).toHaveAttribute('data-variant', 'primary')
  await expect(
    s.getByRole('button', { name: 'Add $10 and cancel the withdrawal' })
  ).toHaveAttribute('data-variant', 'secondary')
  await expect(s).toContainText(
    'Your balance can now be withdrawn to your wallet. Adding money cancels the withdrawal, and your balance stays here. To withdraw it later, you start again and wait about 3 days.'
  )
  expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })
  await press(first)
  // One sheet in the other's place, at the review of the withdrawal.
  await expect(page.getByRole('dialog')).toHaveCount(1)
  const withdraw = page.getByRole('dialog', { name: 'Withdraw your balance' })
  await expect(
    withdraw.getByRole('button', { name: 'Withdraw 4 XLM' })
  ).toBeVisible()
  expect(await log(page)).toMatchObject({ signed: [], sent: [] })
})

/** Every long button the review shows, by the balance it is opened from. */
const LONG_BUTTONS = [
  {
    state: 'connected&closing',
    quickTips: false,
    names: ['Withdraw first', 'Add $10 and cancel the withdrawal'],
  },
  {
    state: 'connected&closing&unlock=later',
    quickTips: false,
    names: ['Keep the withdrawal', 'Add $10 and cancel the withdrawal'],
  },
  {
    state: 'connected',
    quickTips: true,
    names: ['Add $10 and set up quick tips'],
  },
]
async function reviewOf(page: Page, quickTips: boolean) {
  await press(page.getByRole('button', { name: 'Add money' }))
  const s = sheet(page)
  await press(s.getByRole('button', { name: 'Review $10' }))
  if (quickTips)
    await press(
      s.getByRole('switch', { name: 'Also set up quick tips on this device' })
    )
  return s
}

for (const { state, quickTips, names } of LONG_BUTTONS)
  test(`the review at 320 px never cuts a button's words: ${names.join(', ')}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await open(page, state, '/balance')
    const s = await reviewOf(page, quickTips)
    for (const name of names) {
      const label = s
        .getByRole('button', { name, exact: true })
        .locator('.qt-button__label')
      await expect(label).toBeVisible()
      expect(
        await label.evaluate((el) => el.scrollWidth - el.clientWidth)
      ).toBeLessThanOrEqual(0)
    }
    expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })
  })

for (const [font, wideFont] of FONTS)
  test(`the review at 320 px and 200% text in ${font} cuts and breaks no word`, async ({
    page,
  }) => {
    test.skip(!/-390$/.test(test.info().project.name), 'width set here')
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%'
      })
    })
    await page.setViewportSize({ width: 320, height: 640 })
    for (const { state, quickTips, names } of LONG_BUTTONS) {
      await open(page, state, '/balance')
      if (wideFont) await setInAWideFont(page)
      const s = await reviewOf(page, quickTips)
      for (const name of names)
        await expect(s.getByRole('button', { name, exact: true })).toBeVisible()
      expect(await unreadableWords(s.locator('.qt-add')), state).toEqual([])
    }
  })

for (const [font, setFonts] of FONTS_WITH_AMOUNTS)
  test(`at 200% text in ${font} the balance after a deposit stays whole at 320 and 375`, async ({
    page,
  }) => {
    test.skip(!/-390$/.test(test.info().project.name), 'widths set here')
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%'
      })
    })
    await page.setViewportSize({ width: 320, height: 844 })
    await open(page, 'connected&balance=900', '/balance')
    await setFonts(page)
    await press(page.getByRole('button', { name: 'Add money' }))
    const s = sheet(page)
    await press(s.getByRole('button', { name: 'Review $10' }))
    await press(s.getByRole('button', { name: 'Add $10', exact: true }))
    await expect(s).toContainText('Added $10.00.')
    const figure = s.locator('.qt-add__figure')
    const amount = figure.locator('.qt-money__digits')
    await expect(amount).toHaveText(/^≈\$1\d\d\.\d{2}$/)
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 844 })
      expect(await unreadableWords(s.locator('.qt-add')), `${width}`).toEqual(
        []
      )
      const right = async (part: Locator) => {
        const box = (await part.boundingBox())!
        return box.x + box.width
      }
      expect(await right(amount), `${width}`).toBeLessThanOrEqual(
        (await right(figure)) + 0.5
      )
    }
  })

test('a withdrawal that can be made now, with practice money in the balance: only the money the reader added is said to be withdrawn', async ({
  page,
}) => {
  await open(page, 'connected&closing&gift=1', '/balance')
  await press(page.getByRole('button', { name: 'Add money' }))
  const s = sheet(page)
  await press(s.getByRole('button', { name: 'Review $10' }))
  await expect(s).toContainText(
    'The money you added can now be withdrawn to your wallet. Adding money cancels the withdrawal, and your balance stays here. To withdraw it later, you start again and wait about 3 days.'
  )
  await expect(s).not.toContainText('Your balance can now be withdrawn')
  expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })
  await press(s.getByRole('button', { name: 'Withdraw first' }))
  await expect(
    page
      .getByRole('dialog', { name: 'Withdraw your balance' })
      .getByRole('button', { name: 'Withdraw 3 XLM' })
  ).toBeVisible()
})

test('a doubled tap on “Withdraw first” asks no wallet: its second tap does nothing in the sheet that opens, for a second', async ({
  page,
}) => {
  await page.clock.install()
  await open(page, 'connected&closing', '/balance')
  await press(page.getByRole('button', { name: 'Add money' }))
  const s = sheet(page)
  await press(s.getByRole('button', { name: 'Review $10' }))
  const first = s.getByRole('button', { name: 'Withdraw first' })
  await expect(first).toBeVisible()
  // The page's clock stands still from here, past the hold on this review.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000)
  // The opening is timed in the page, by the page's clock: a slow test run
  // cannot move it.
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      if (!document.querySelector('[data-sheet="balance-withdraw"]')) return
      observer.disconnect()
      document.body.dataset.openedAt = String(performance.now())
    }).observe(document.body, { childList: true, subtree: true })
  })
  const sinceOpening = () =>
    page.evaluate(() => {
      const at = document.body.dataset.openedAt
      return at === undefined ? null : performance.now() - Number(at)
    })
  const tap = (target: Locator) => (hasTouch() ? target.tap() : target.click())
  await tap(first)
  await expect
    .poll(async () => {
      const since = await sinceOpening()
      // Small steps: the sheet must open on the heels of the tap.
      if (since === null) await page.clock.runFor(5)
      return since
    })
    .not.toBeNull()
  const flow = page.locator('[data-sheet="balance-withdraw"]')
  const withdraw = flow.getByRole('button', { name: 'Withdraw 4 XLM' })
  const afterOpening = async (ms: number) => {
    await page.clock.runFor(ms - (await sinceOpening())!)
    expect(await sinceOpening()).toBe(ms)
  }
  // The request takes 200 ms: its review draws under the finger. Then past
  // the usual hold after a change, and the last millisecond of the second.
  for (const ms of [300, 700, 999]) {
    await afterOpening(ms)
    await expect(flow).toHaveAttribute('data-step', 'review')
    await tap(withdraw)
    await expect(flow, `a tap ${ms} ms after`).toHaveAttribute(
      'data-step',
      'review'
    )
  }
  await page.clock.runFor(500)
  await expect(flow).toHaveAttribute('data-step', 'review')
  expect(await log(page)).toMatchObject({ signed: [], sent: [] })
  // Later, one press goes to the wallet.
  await tap(withdraw)
  await expect(flow).toHaveAttribute('data-step', 'signing')
})

// Stellar testnet confirms a start in seconds; the balance read follows a
// minute or more later and says "open" until then. The tab that sent the
// start knows better from its own note (lib/pocket/balanceWithdraw.ts).
test.describe('a withdrawal this tab started that the balance read does not show yet', () => {
  const noted = (page: Page, over: Record<string, unknown>) =>
    page.evaluate((extra) => {
      sessionStorage.setItem(
        'quilltip-balance-withdraw-sent',
        JSON.stringify({
          kind: 'start',
          address: 'GREADER',
          userId: 'reader',
          hash: 'tx-withdraw_start',
          maxTime: Math.floor(Date.now() / 1000) + 300,
          nothingSent: true,
          ...extra,
        })
      )
    }, over)

  for (const [name, over] of [
    ['confirmed by the network', { confirmedAt: Date.now() }],
    ['sent, and not answered yet', {}],
  ] as const)
    test(`${name}: adding money says it cancels the withdrawal, on its own button, with no quick tips`, async ({
      page,
    }) => {
      // The balance reads open: no `closing` in the query.
      await open(page, 'connected', '/balance')
      await noted(page, over)
      await press(page.getByRole('button', { name: 'Add money' }))
      const s = sheet(page)
      await expect(s).toContainText(
        'A withdrawal of your balance is under way. Adding money cancels it.'
      )
      await press(s.getByRole('button', { name: 'Review $10' }))
      const keep = s.getByRole('button', { name: 'Keep the withdrawal' })
      const add = s.getByRole('button', {
        name: 'Add $10 and cancel the withdrawal',
      })
      await expect(keep).toHaveAttribute('data-variant', 'primary')
      await expect(add).toHaveAttribute('data-variant', 'secondary')
      await expect(s).not.toContainText('quick tips')
      await press(keep)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect((await log(page)).signed).toEqual([])
    })

  // The note's time ends while the review stands. Its first button is then
  // another one: "Add $10" asks the wallet, "Keep the withdrawal" does not.
  test('a key or a mouse button that is down on “Keep the withdrawal” as the note ends asks no wallet on the button that takes its place', async ({
    page,
  }) => {
    await page.clock.install()
    for (const by of hasTouch() ? ['a key'] : ['a key', 'a mouse']) {
      await open(page, 'connected', '/balance')
      // A note holds for a minute past its time bound: 30 s more here.
      const now = await page.evaluate(() => Date.now())
      await noted(page, { maxTime: Math.floor(now / 1000) - 30 })
      await press(page.getByRole('button', { name: 'Add money' }))
      const s = sheet(page)
      await press(s.getByRole('button', { name: 'Review $10' }))
      const keep = s.getByRole('button', { name: 'Keep the withdrawal' })
      const add = s.getByRole('button', { name: 'Add $10', exact: true })
      await expect(keep).toBeVisible()
      await expect(add).toHaveCount(0)
      if (by === 'a key') {
        await keep.focus()
        await page.keyboard.down('Space')
      } else {
        await keep.hover()
        await page.mouse.down()
      }
      await page.clock.fastForward(32_000)
      await expect(add, by).toBeVisible()
      await expect(keep, by).toHaveCount(0)
      if (by === 'a key') await page.keyboard.up('Space')
      else await page.mouse.up()
      // In this time a wallet that was asked has signed.
      await page.clock.fastForward(1_000)
      await expect(add, by).toBeVisible()
      expect((await log(page)).signed, by).toEqual([])
      // One press of its own asks once.
      await press(add)
      await expect
        .poll(async () => (await log(page)).signed, by)
        .toEqual(['deposit'])
    }
  })

  test('another account’s note, a note already shown by the balance and one past its time say nothing: the sheet is the open balance’s', async ({
    page,
  }) => {
    for (const over of [
      { userId: 'another-reader', confirmedAt: Date.now() },
      { confirmedAt: Date.now(), shown: true },
      { maxTime: Math.floor(Date.now() / 1000) - 120 },
      { confirmedAt: Date.now() - 16 * 60_000 },
    ]) {
      await open(page, 'connected', '/balance')
      await noted(page, over)
      await press(page.getByRole('button', { name: 'Add money' }))
      const s = sheet(page)
      await expect(s.getByRole('button', { name: 'Review $10' })).toBeVisible()
      await expect(s).not.toContainText('A withdrawal of your balance')
    }
  })
})

/** Enter goes down, and goes down again while it is held. A button clicks
 * from the keypress, which a keyboard sends to Chromium as an input of its
 * own, often one task after the keydown; `keyboard.down` sends both as one. */
async function enterHeld(page: Page, browserName: string) {
  if (browserName !== 'chromium')
    return {
      down: () => page.keyboard.down('Enter'),
      up: () => page.keyboard.up('Enter'),
    }
  const session = await page.context().newCDPSession(page)
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }
  const send = (
    type: 'rawKeyDown' | 'char' | 'keyUp',
    more: { text?: string; autoRepeat?: boolean } = {}
  ) => session.send('Input.dispatchKeyEvent', { type, ...key, ...more })
  let autoRepeat = false
  return {
    async down() {
      await send('rawKeyDown', { autoRepeat })
      await send('char', { text: '\r', autoRepeat })
      autoRepeat = true
    },
    async up() {
      await send('keyUp')
      autoRepeat = false
    },
  }
}

// The list takes the focus to its first wallet as it comes, and a key that is
// held down clicks again and again.
test('Enter held down as the list of wallets comes opens none of them; pressed anew it opens the first', async ({
  page,
  browserName,
}) => {
  // With no wallet linked the list is the first thing the sheet shows.
  await open(page, 'linked=no&balance=0', '/balance')
  await answer(page, 'connect-held')
  const enter = await enterHeld(page, browserName)
  await page.getByRole('button', { name: 'Add money' }).focus()
  await enter.down()
  const first = sheet(page).locator('.qt-add__wallet').first()
  await expect(first).toBeFocused()
  // As a keyboard repeats a key, for longer than the list holds a finger.
  for (let i = 0; i < 12; i++) {
    await enter.down()
    await page.waitForTimeout(50)
  }
  await expect(first).toBeFocused()
  await expect(first).not.toHaveAttribute('aria-busy', 'true')
  await enter.up()
  await enter.down()
  await enter.up()
  await expect(first).toHaveAttribute('aria-busy', 'true')
})

test('nothing moves under the pointer: leaving the amount field with a wrong amount does not move the button', async ({
  page,
}) => {
  await open(page, 'balance=0&connected')
  await press(tipButton(page))
  const s = sheet(page)
  // The deployed contract's 1 XLM floor: the smallest amount is $1.
  await expect(s).toContainText('You can add between $1 and')
  await press(s.getByRole('radio', { name: 'Other' }))
  const field = s.getByLabel('Amount in dollars')
  await field.fill('0.5')
  const review = s.getByRole('button', { name: /^Review/ })
  const before = await review.boundingBox()
  await field.evaluate((el) => (el as HTMLInputElement).blur())
  const after = await review.boundingBox()
  expect(after).toEqual(before)
  // The press lands: the error is said after it, never during it.
  await press(review)
  await expect(s).toContainText('The smallest you can add is $1.')
  // Too much: the room is a converted figure, and says so.
  await field.fill('99999')
  await press(review)
  await expect(s).toContainText(/Your balance can take ≈ \$[\d,]+\.\d\d more\./)
})

test('no deposit reads back as the dollars stated: no lumens are named, and the add is refused in words before the wallet', async ({
  page,
}) => {
  // A price far under any a Lumen has had, with room for $20: the amount
  // in stroops passes what a number holds exactly, and no amount near it
  // reads back as $20.00. $10.00 still has one.
  await open(
    page,
    'balance=0&connected&price=0.000000001&ceiling=30000000000&spendable=30000000000'
  )
  await press(tipButton(page))
  const s = sheet(page)
  await press(s.getByRole('button', { name: 'In lumens' }))
  await expect(s).toContainText('Your wallet shows it in lumens.')
  await press(s.getByRole('radio', { name: '$20' }))
  await expect(s).not.toContainText('Your wallet shows it in lumens.')
  await press(s.getByRole('button', { name: 'Review $20' }))
  await expect(s).toContainText(
    'Quilltip could not prepare this. No money was sent.'
  )
  await expect(s.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(s.getByRole('button', { name: 'Cancel' })).toBeVisible()
  expect(await log(page)).toMatchObject({ signed: [], sent: [] })
  // The same price and the same room: refused again, and still nothing
  // sent. A fresh price is what lets it through.
  await press(s.getByRole('button', { name: 'Try again' }))
  await expect(s).toContainText(
    'Quilltip could not prepare this. No money was sent.'
  )
  expect(await log(page)).toMatchObject({ signed: [], sent: [] })
  await press(s.getByRole('button', { name: 'Cancel' }))
  await expect(s).toBeHidden()
  expect(await log(page)).toMatchObject({ signed: [], sent: [] })
})

test('a limit tipped in full reads as one figure in the list of devices and in the sheet that renews it', async ({
  page,
}) => {
  // A $50 limit at $0.123 a Lumen is 406.504065 XLM. Floored again it
  // would read $49.99 beside the limit's own $50.00.
  await open(
    page,
    'device=ready&connected&other-key&price=0.123&limit=406.504065&used=406.504065',
    '/balance'
  )
  const rows = page.locator('.qt-quick__device')
  await expect(rows.first()).toContainText('This device')
  await expect(rows.first()).toContainText(
    'Used 406.504065 of 406.504065 XLM (≈ $50.00 of $50.00)'
  )
  await press(page.getByRole('button', { name: 'Open for a reached limit' }))
  await expect(sheet(page)).toContainText(
    'This device has tipped ≈ $50.00, the most its approval allows.'
  )
})

test('the smallest amount is a whole dollar a quarter above the contract floor', async ({
  page,
}) => {
  // A 10 XLM floor on purpose ($1.27 at the fixture's price): $2.
  await open(page, 'balance=0&connected&floor=10')
  await press(tipButton(page))
  const s = sheet(page)
  await expect(s).toContainText('You can add between $2 and')
  await press(s.getByRole('radio', { name: 'Other' }))
  await s.getByLabel('Amount in dollars').fill('1.5')
  await press(s.getByRole('button', { name: /^Review/ }))
  await expect(s).toContainText('The smallest you can add is $2.')
})

for (const [font, wideFont] of FONTS)
  for (const text of [100, 200])
    test(`the device list at 320 px and ${text}% text in ${font} breaks no word, beside a button that is whole`, async ({
      page,
    }) => {
      test.skip(!/-390$/.test(test.info().project.name), 'width set here')
      await page.addInitScript((text) => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = `${text}%`
        })
      }, text)
      await page.setViewportSize({ width: 320, height: 640 })
      await open(page, 'device=ready&other-key&connected', '/balance')
      if (wideFont) await setInAWideFont(page)
      const rows = page.locator('.qt-quick__device')
      await expect(rows).toHaveCount(2)
      const whole = async (row: Locator) => {
        expect(await unreadableWords(row)).toEqual([])
        const label = row.locator('.qt-button__label')
        expect(
          await label.evaluate((el) => el.scrollWidth - el.clientWidth)
        ).toBeLessThanOrEqual(0)
      }
      const other = rows.filter({ hasText: 'Another device' })
      await whole(rows.filter({ hasText: 'This device' }))
      await whole(other)
      // Off in Quilltip only: more words, and a longer button.
      await press(other.getByRole('button', { name: 'Turn off' }))
      await answer(page, 'decline')
      await press(
        sheet(page).getByRole('button', { name: 'Turn off quick tips' })
      )
      await pressAfterWait(sheet(page).getByRole('button', { name: 'Done' }))
      // The short list leaves a stopped device to "Show all".
      await press(page.getByRole('button', { name: 'Show all' }))
      await expect(other).toContainText('Your wallet has not confirmed')
      await whole(other)
      // The list alone: this test page has wide buttons of its own.
      expect(
        await page
          .locator('.qt-quick')
          .evaluate((el) => el.scrollWidth - el.clientWidth)
      ).toBeLessThanOrEqual(0)
    })

test('Balance lists five devices, this one first, then Show all', async ({
  page,
}) => {
  await open(page, 'device=ready&many=25', '/balance')
  const rows = page.locator('.qt-quick__device')
  await expect(rows).toHaveCount(5)
  await expect(rows.first()).toContainText('This device')
  await press(page.getByRole('button', { name: 'Show all' }))
  await expect(rows).toHaveCount(26)
})

test('the wallet choice says what a wallet is for, and names the passkey path only when it is on', async ({
  page,
}) => {
  await open(page, 'balance=0')
  await toReview(page)
  await press(
    sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
  )
  await expect(sheet(page)).toContainText(
    'A wallet holds your own testnet XLM; it is how you add money here.'
  )
  await expect(sheet(page)).not.toContainText('passkey')
  await open(page, 'balance=0&passkey')
  await toReview(page)
  await press(
    sheet(page).getByRole('button', { name: 'Add $10 and set up quick tips' })
  )
  await expect(sheet(page)).toContainText(
    'Practice money with a passkey needs no wallet.'
  )
})

/** Words of a wallet's "how" line broken anywhere but after a dot, or out
 * of the line's box: each piece up to a dot is measured on its own. */
const hostsWhole = (wallet: Locator) =>
  wallet.locator('.qt-add__wallet-how').evaluate((el) => {
    const box = el.getBoundingClientRect()
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const bad: string[] = []
    while (texts.nextNode())
      for (const word of texts.currentNode.textContent!.matchAll(/\S+/g)) {
        const range = document.createRange()
        range.setStart(texts.currentNode, word.index)
        range.setEnd(texts.currentNode, word.index + word[0].length)
        const lines = [...range.getClientRects()]
        const inside = lines.every(
          ({ left, right }) =>
            left >= box.left - 0.5 && right <= box.right + 0.5
        )
        if (lines.length !== 1 || !inside) bad.push(word[0])
      }
    return bad
  })

for (const [font, wideFont] of FONTS)
  test(`320 wide in ${font}: the toast after a first deposit keeps whole words, with its testnet line`, async ({
    page,
  }) => {
    test.skip(!/-390$/.test(test.info().project.name), 'widths set here')
    await page.setViewportSize({ width: 320, height: 800 })
    await open(page, 'balance=0')
    if (wideFont) await setInAWideFont(page)
    await toReview(page)
    const add = sheet(page).getByRole('button', {
      name: 'Add $10 and set up quick tips',
    })
    await press(add)
    await connectAlbedo(page)
    await press(add)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const toast = page.getByRole('status')
    await expect(toast).toContainText(
      'No tip was sent. Stellar testnet. No cash value.'
    )
    expect(await notWhole(toast)).toEqual([])
    expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })
  })

// A phone page zoomed to 200% is half as wide: 320 and 375 become 160 and
// 188. Each in both fonts, and a 375 page with its text at twice the size.
for (const [font, wideFont] of FONTS)
  for (const [width, scale] of [
    [160, 100],
    [188, 100],
    [375, 200],
  ] as const)
    test(`${width} wide at ${scale}% text in ${font}: every amount and wallet keeps whole words`, async ({
      page,
    }) => {
      test.skip(!/-390$/.test(test.info().project.name), 'widths set here')
      await page.addInitScript((scale) => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = `${scale}%`
        })
      }, scale)
      await open(page, 'balance=0')
      if (wideFont) await setInAWideFont(page)
      await press(tipButton(page))
      // Narrowed with the sheet open: at 160 the page's own bar covers the
      // tip button.
      await page.setViewportSize({ width, height: 800 })
      const s = sheet(page)
      const amounts = s.getByRole('radio')
      await expect(s.getByRole('radio', { name: 'Other' })).toBeVisible()
      for (const amount of await amounts.all())
        expect(await notWhole(amount), await amount.innerText()).toEqual([])
      expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })

      await press(s.getByRole('button', { name: 'Review $10' }))
      await press(
        s.getByRole('button', { name: 'Add $10 and set up quick tips' })
      )
      const wallets = s.locator('.qt-add__wallet')
      await expect(wallets.first()).toBeVisible()
      await expect(s).toContainText('Opens albedo.link in a new window')
      for (const wallet of await wallets.all()) {
        const name = await wallet.innerText()
        const box = (await wallet.boundingBox())!
        // The words and Connect, each whole and inside the row. A host name
        // may wrap after a dot.
        for (const part of await wallet
          .locator('.qt-add__wallet-name, .qt-add__wallet-go')
          .all())
          expect(await notWhole(part), name).toEqual([])
        expect(await hostsWhole(wallet), name).toEqual([])
        for (const part of await wallet
          .locator('.qt-add__wallet-text, .qt-add__wallet-go')
          .all()) {
          const at = (await part.boundingBox())!
          expect(at.x, name).toBeGreaterThanOrEqual(box.x - 0.5)
          expect(at.x + at.width, name).toBeLessThanOrEqual(
            box.x + box.width + 0.5
          )
        }
      }
      expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })
    })

test.describe('a browser without Web Locks', () => {
  const NO_LOCK = 'connected&device=storage-unavailable&cause=no-lock'

  test('Balance says it once, with no set-up', async ({ page }) => {
    await open(page, NO_LOCK, '/balance')
    const panel = page.getByRole('region', { name: 'Quick tips' })
    await expect(panel).toContainText(
      'This browser cannot use quick tips. An updated browser can.'
    )
    await expect(panel.getByRole('button')).toHaveCount(0)
  })

  test('the quick tips sheet says it once, under "Quick tips", with Close only', async ({
    page,
  }) => {
    await open(page, NO_LOCK, '/balance')
    await press(page.getByRole('button', { name: 'Open the quick tips sheet' }))
    const s = sheet(page)
    // One heading: the sheet's own title. No set-up title below it.
    await expect(s.getByRole('heading')).toHaveCount(1)
    await expect(s.getByRole('heading', { name: 'Quick tips' })).toBeVisible()
    await expect(s).not.toContainText('Set up quick tips')
    await expect(s).toContainText(
      'This browser cannot use quick tips. An updated browser can.'
    )
    await expect(s.getByRole('button', { name: 'Try again' })).toHaveCount(0)
    // The sheet's own Close is the one way out.
    await expect(s.getByRole('button', { name: 'Close' })).toHaveCount(1)
    expect((await log(page)).signed).toEqual([])
  })

  test('Add money says it in the review, offers money only, and asks for no key', async ({
    page,
  }) => {
    await open(page, NO_LOCK, '/balance')
    await press(page.getByRole('button', { name: 'Add money' }))
    const s = sheet(page)
    await press(s.getByRole('button', { name: 'Review $10' }))
    await expect(s).toContainText(
      'This browser cannot use quick tips. An updated browser can. Adding money works as usual.'
    )
    await expect(s.getByRole('switch')).toHaveCount(0)
    await expect(s.getByText(/Set up quick tips|Renew quick tips/)).toHaveCount(
      0
    )
    await press(s.getByRole('button', { name: /^Add \$10/ }))
    await expect(s).toContainText(/Added \$10\.00\./)
    expect((await log(page)).signed).toEqual(['deposit'])
  })
})

// Another tab signs out, or the page asks again whether the sign-in still
// stands, while a request is on its way (shell/sheets/sheetOwner.ts).
test('the amount leaves the title too, a request under way goes on, and nothing is asked again', async ({
  page,
}) => {
  await open(page, 'balance=0&connected')
  await toReview(page)
  await page.evaluate(() => {
    window.__chain.holdPoll = true
  })
  await press(sheet(page).getByRole('button', { name: /^Add \$10/ }))
  await expect(sheet(page).getByRole('status').first()).toContainText(
    'Adding $10.00.'
  )
  await expect(sheet(page)).toHaveAccessibleName('Add money to tip $1.00')
  const signed = (await log(page)).signed
  await markSheet(page)

  expect(await signInBecomes(page, 'checking')).toEqual({
    left: 0,
    text: '',
    title: 'Add money',
    checked: true,
    focusInside: true,
  })
  await expect(sheet(page)).toHaveAccessibleName('Add money')
  await expect(sheet(page)).not.toContainText('$')

  // The sign-in still stands: the same request, still followed.
  expect(await signInBecomes(page, 'current')).toMatchObject({
    title: 'Add money to tip $1.00',
    checked: false,
  })
  await expect(sheet(page).getByRole('status').first()).toContainText(
    'Adding $10.00.'
  )

  // It ended: the sheet closes as by Close, and the request is as it was.
  expect(await signInBecomes(page, 'checking', 'signed-out')).toMatchObject({
    left: 0,
    title: 'Add money',
  })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await focusOnThePage(page)).toBe(true)
  expect((await log(page)).signed).toEqual(signed)
})

// The next reader's own button is under the sheet, and has the focus.
for (const [name, once] of [
  ['Enter', (page: Page) => page.keyboard.press('Enter')],
  [
    'an assistive press',
    (page: Page) => tipButton(page).evaluate((el: HTMLElement) => el.click()),
  ],
] as const)
  test(`${name} meant for a sheet that closed with its sign-in does not tip from the button under it`, async ({
    page,
  }) => {
    await page.clock.install()
    await open(page, 'balance=0&device=ready&connected')
    await press(tipButton(page))
    await expect(sheet(page)).toContainText('Add money to tip $1')
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000))
    // In one step, as when another tab signs in as somebody else.
    await page.evaluate(() => {
      window.__signIn('signed-out')
      window.__chain.move(100_000_000, 'other')
      window.__signIn('current')
    })
    const tip = tipButton(page)
    await expect(tip).toHaveText('Tip this line $1')
    await once(page)
    expect((await log(page)).tips, 'at once').toBe(0)
    for (const [step, at] of [
      [500, 500],
      [499, 999],
    ] as const) {
      await page.clock.runFor(step)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(tip).toBeFocused()
      await once(page)
      expect((await log(page)).tips, `at ${at} ms`).toBe(0)
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    await page.clock.runFor(1)
    await once(page)
    expect((await log(page)).tips, 'at 1,000 ms').toBe(1)
  })
