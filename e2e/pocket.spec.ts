import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  auditControlContrast,
  auditHitAreas,
  auditTextContrast,
  pastTheEdge,
} from './helpers/systemAudit'
import { drawnFrame } from './helpers/drawnFrame'
import { everySentence } from './helpers/everySentence'
import { pressAsItChanges } from './helpers/heldPress'
import { goesWithItsReader, signInBecomes } from './helpers/signInOfASheet'
import {
  FONTS,
  FONTS_WITH_AMOUNTS,
  notWhole,
  setInAWideFont,
  SHEET_HEAD_VIEWS,
  sheetHeadFaults,
  showSheetHeadView,
  unreadableWords,
} from './helpers/wideFont'
import { PRESS_HOLD_MS, SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
import { SETTLE_MS } from '../hooks/addMoney/useSettlingPresses'
import type { NewKeyLog } from './fixtures/newKey'
import {
  EARNINGS_PAID_IN_XLM,
  EARNINGS_WITHDRAW_LABEL,
  EARNINGS_WITHDRAW_LEAD,
  WAITING_TIP,
} from '../components/pocket/copy'

/** Every Withdraw button but the earnings' own wallet withdrawal. */
const NOT_EARNINGS_WITHDRAW = new RegExp(
  `^Withdraw(?!${EARNINGS_WITHDRAW_LABEL.replace(/^Withdraw/, '')}$)`
)

// The balance (the Pocket) on the application shell, on fixture money
// (e2e/fixtures/pocket): it opens over a place or an article and gives
// them back, every money scenario says what it should, and money sheets
// follow the focus rules. Run: bun run test:e2e:fixtures --suite pocket-chromium-phone,pocket-chromium-wide,pocket-webkit-phone,pocket-webkit-wide

test.skip(
  !process.env.POCKET_FIXTURES,
  'Needs the Pocket fixture server (bun run test:e2e:fixtures --suite pocket-chromium-phone)'
)

const wide = () => (test.info().project.use.viewport?.width ?? 0) >= 1024
const hasTouch = () => Boolean(test.info().project.use.hasTouch)
const tabKey = (browserName: string) =>
  browserName === 'webkit' ? 'Alt+Tab' : 'Tab'

async function press(target: Locator) {
  if (hasTouch()) await target.tap()
  else await target.click()
}

/**
 * A press on a money sheet after its last change has settled. A sheet holds
 * pointer presses for `SETTLE_MS` after its content changes, so a double tap
 * never presses what took its place. The page does not say when that hold
 * ends, so this waits for the button first (a step that follows a network
 * answer draws it later) and then a fixed time longer than the hold.
 */
const signedOut = (page: Page, yes: boolean) =>
  page.evaluate((out) => window.__chain.signedOut(out), yes)

/** A balance sheet whose reader signed out: one line, Sign in back to
 * Pocket, and Close. No amount and no wallet. */
async function saysSignedOut(sheet: Locator, words: string) {
  const content = sheet.locator('.qt-add__content')
  await expect(content.getByRole('status')).toHaveText(words)
  await expect(content.getByRole('link')).toHaveText(['Sign in'])
  await expect(content.getByRole('link')).toHaveAttribute(
    'href',
    '/login?returnTo=%2Fpocket'
  )
  await expect(content.getByRole('button')).toHaveText(['Close'])
  await expect(content).not.toContainText(/GABC|XLM|\$/)
}

/** Enter on a money button that has the focus, once it is drawn. */
async function enterOnceDrawn(page: Page) {
  await drawnFrame(page)
  await page.keyboard.press('Enter')
}

async function settledPress(target: Locator) {
  await expect(target).toBeVisible()
  await expect(target).toBeEnabled()
  await drawnFrame(target.page())
  await target.page().waitForTimeout(SETTLE_MS + 50)
  await press(target)
}

/** The same after a check of a sent request ended: Close stood in this place
 * while it ran, so the sheet holds presses for longer. */
async function pressAfterCheck(target: Locator) {
  await expect(target).toBeVisible()
  await expect(target).toBeEnabled()
  await drawnFrame(target.page())
  await target.page().waitForTimeout(SELF_CLOSE_HOLD_MS + 50)
  await press(target)
}

/** Two presses at one place with no pause between them: the second lands on
 * whatever is there then. The place must be at rest. */
async function pressTwice(target: Locator) {
  const page = target.page()
  const box = (await target.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  if (!hasTouch()) return page.mouse.dblclick(x, y)
  await page.touchscreen.tap(x, y)
  await page.touchscreen.tap(x, y)
}

/** The same after the button's step has settled (`settledPress`): the time is
 * counted from the button, which can come long after its sheet. */
async function settledDoublePress(target: Locator) {
  await expect(target).toBeVisible()
  await expect(target).toBeEnabled()
  await drawnFrame(target.page())
  await target.page().waitForTimeout(SETTLE_MS + 50)
  await pressTwice(target)
}

/** The open Pocket: a sheet on a phone, the right panel on a desktop. */
const pocket = (page: Page) =>
  wide()
    ? page.getByRole('complementary', { name: 'Balance' })
    : page.getByRole('dialog', { name: 'Balance' })

const balanceItem = (page: Page) => page.locator('[data-balance]:visible')

/** Until the sample page has drawn what the case is about. It draws itself in
 * the browser, which can come after the load that `goto` waits for, and the
 * balance on /pocket comes later still, with its own code; its placeholder is
 * a `.qt-pocket` too. Before that, a read that waits for nothing (a scroll,
 * the page's width) and a check that something is absent see an empty page:
 * the case fails, or passes and proves nothing. Signed out, the balance is
 * there but not shown, so this asks only that it is there. */
const drawn = (page: Page) =>
  expect(
    new URL(page.url()).pathname === '/pocket'
      ? page.locator('.qt-pocket-page__live')
      : page.getByRole('heading', { level: 1 })
  ).toBeAttached()

/** What the person sees in a figure: "≈$2.54". */
const digits = (root: Locator, label: string) =>
  root
    .locator('.qt-money', {
      has: root.page().locator('.qt-money__label', { hasText: label }),
    })
    .locator('.qt-money__digits')
    .first()

const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return {
      text: el?.textContent?.trim() ?? '',
      label: el?.getAttribute('aria-label') ?? null,
      balance: el?.hasAttribute('data-balance') ?? false,
      caption: el?.getAttribute('data-fixture') === 'balance-caption',
    }
  })

/** Until every finite animation (a sheet or panel arriving) has ended, so
 * colours are measured as they rest. */
const settled = async (page: Page) => {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) =>
          a.playState !== 'running' ||
          a.effect?.getComputedTiming().iterations === Infinity
      )
  )
  // WebKit ends an animation by its running clock, while everything still
  // stands where the last frame drew it. When the next frame is late, a sheet
  // is measured far from its place: so one more frame. An observer's first
  // answer comes with a frame that was drawn. `requestAnimationFrame` is only
  // a timer where a case holds the page's clock.
  await drawnFrame(page)
}

async function openFromBar(page: Page) {
  await press(balanceItem(page))
  await expect(pocket(page)).toBeVisible()
  await settled(page)
}

test.describe('over what the person is doing', () => {
  test('opens over Today and gives back its place and focus', async ({
    page,
  }) => {
    await page.goto('/?scenario=ready')
    await drawn(page)
    await page.evaluate(() => window.scrollTo(0, 900))
    const before = await page.evaluate(() => window.scrollY)
    expect(before).toBeGreaterThan(0)
    await balanceItem(page).focus()
    await openFromBar(page)
    expect(new URL(page.url()).pathname).toBe('/')
    await expect.poll(async () => (await focused(page)).text).toBe('Balance')
    await page.keyboard.press('Escape')
    await expect(pocket(page)).toBeHidden()
    expect(new URL(page.url()).pathname).toBe('/')
    expect(
      Math.abs((await page.evaluate(() => window.scrollY)) - before)
    ).toBeLessThan(2)
    await expect.poll(async () => (await focused(page)).balance).toBe(true)
  })

  test('opens over an article and gives it back', async ({ page }) => {
    await page.goto('/article?scenario=ready')
    await drawn(page)
    // Long enough to scroll on a tablet too, which holds all of the sample.
    await page.addStyleTag({ content: 'main { min-height: 200vh; }' })
    await page.evaluate(() => window.scrollTo(0, 600))
    const before = await page.evaluate(() => window.scrollY)
    expect(before).toBeGreaterThan(0)
    const opener = wide()
      ? balanceItem(page)
      : page.locator('[data-fixture="balance-caption"]')
    await opener.focus()
    await press(opener)
    await expect(pocket(page)).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    expect(new URL(page.url()).pathname).toBe('/article')
    await press(pocket(page).getByRole('button', { name: /^Close/ }))
    await expect(pocket(page)).toBeHidden()
    expect(new URL(page.url()).pathname).toBe('/article')
    expect(
      Math.abs((await page.evaluate(() => window.scrollY)) - before)
    ).toBeLessThan(2)
    await expect
      .poll(async () => {
        const f = await focused(page)
        return wide() ? f.balance : f.caption
      })
      .toBe(true)
  })

  test('on a desktop it is a panel beside the page, not over it', async ({
    page,
  }) => {
    test.skip(!wide(), 'desktop only')
    await page.goto('/?scenario=ready')
    await openFromBar(page)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const panel = await pocket(page).boundingBox()
    const main = await page.locator('#content').boundingBox()
    expect(panel!.x).toBeGreaterThanOrEqual(main!.x + main!.width - 1)
    // The page stays usable beside it.
    await expect(page.locator('#p-1')).toBeVisible()
    await expect(digits(pocket(page), 'Ready to tip')).toHaveText('≈$2.54')
  })

  test('/pocket is a page with the same content', async ({ page }) => {
    await page.goto('/pocket?scenario=ready')
    await expect(
      page.getByRole('heading', { level: 1, name: 'Balance' })
    ).toBeVisible()
    await expect(
      digits(page.locator('.qt-pocket:visible'), 'Ready to tip')
    ).toHaveText('≈$2.54')
    // The page's own sign-in prompt is for a visit with no session.
    await expect(
      page.getByText('Sign in to tip and keep your lines.')
    ).toBeHidden()
  })
})

type Expect = {
  spend?: string
  /** `withdraw` null: nothing arrived yet, and no zero says so. */
  earnings?: {
    withdraw: string | null
    onWay: string
    onWayLabel?: string
  } | null
  rows?: number
  texts?: (string | RegExp)[]
  absent?: (string | RegExp)[]
  noFigures?: boolean
  /** The reader's unlocked balance offers its one Withdraw control. */
  withdraw?: true
  /** An unlocked balance with only practice money offers its one control
   * that ends the withdrawal. */
  end?: true
}

const A_READER = 'A reader'
// Money text: figures stored at tip time exact to six decimals; the
// reader's converted balance two decimals, marked "≈" by the figure from
// its flag (the fixture writes it as the money layer will).
const NO_EARNINGS_YET = 'No earnings yet. Tips on your writing show up here'
const SCENARIOS: Record<string, Expect> = {
  ready: {
    spend: '≈$2.54',
    earnings: { withdraw: '$0.6825', onWay: '$0.00' },
    rows: 6,
    texts: [
      'Held in Lumens. The dollar figure moves with the price.',
      'Money comes from a Stellar testnet wallet.',
      'Quilltip records a new tip first and shows it as on its way. Your share arrives in your earnings only after Stellar testnet confirms it.',
      // Quilltip's withdrawal off, a wallet account: its own wallet.
      'Withdraw what has arrived with your own wallet. Your wallet pays a Stellar testnet network fee.',
      'These are your share. You keep 97.5% of every tip.',
      'Quilltip runs on Stellar testnet. Tips have no cash value.',
    ],
    // No "Pocket" on screen; "≈" only on the converted balance, and no
    // earnings line about prices while their figures are not converted.
    absent: [
      /Pocket/,
      /≈.*≈/,
      /Figures move with the price/,
      /Ready to withdraw/,
      // No sentence promises when a tip arrives.
      /within a minute/,
    ],
  },
  available: {
    spend: '≈$2.54',
    earnings: { withdraw: '$0.6825', onWay: '$0.00' },
    rows: 6,
  },
  sending: {
    spend: '≈$2.44',
    rows: 1,
    texts: ['Sending', NO_EARNINGS_YET],
  },
  sent: {
    spend: '≈$2.44',
    earnings: {
      withdraw: null,
      onWay: '$0.0975',
      onWayLabel: 'On its way, 1 tip',
    },
    rows: 2,
    texts: ['in tips on its way to writers', 'On its way'],
  },
  pending: {
    spend: '≈$2.54',
    earnings: {
      withdraw: '$0.0975',
      onWay: '$0.4875',
      onWayLabel: 'On its way, 1 tip',
    },
    rows: 4,
    texts: ['in tips on its way to writers'],
  },
  lagging: {
    earnings: { withdraw: null, onWay: '$0.0975' },
    rows: 2,
    texts: [
      'On its way, slower than usual',
      'Some tips are taking longer than usual. Quilltip has recorded them, but they have not arrived in your earnings yet.',
    ],
    absent: [/within a minute/],
  },
  failed: {
    spend: '≈$2.54',
    rows: 4,
    // Held and incomplete tips are told by their rows, with no notice.
    texts: [/^Did not complete$/m, 'Waiting for balance'],
    absent: [/not charged/, /The reader kept that money/],
  },
  'partly-paid': {
    earnings: { withdraw: '$0.195', onWay: '$0.00' },
    rows: 4,
    texts: ['Paid in part, the rest is waiting', /^Paid in part$/m],
    absent: [/not charged/],
  },
  empty: {
    spend: '≈$2.54',
    rows: 0,
    texts: ['Your tips show up here.', NO_EARNINGS_YET],
  },
  none: { spend: '$0.00', rows: 0, absent: [/≈/, /Held in Lumens/] },
  'no-price': {
    earnings: { withdraw: '$0.6825', onWay: '$0.00' },
    rows: 6,
    texts: [
      'Dollar amounts are not available right now, so tipping is paused.',
    ],
    absent: [/≈/, /Held in Lumens/],
  },
  offline: {
    spend: '≈$2.54',
    rows: 6,
    texts: ['Offline. These figures are from 6 minutes ago.'],
  },
  loading: { noFigures: true, earnings: null },
  unavailable: {
    noFigures: true,
    earnings: null,
    texts: [
      'Not available right now',
      'Payments are not answering right now',
      'Your activity cannot be shown right now.',
    ],
    // Nothing could be read, so nothing is promised about the money.
    absent: [/\bsafe\b/, /\blost\b/],
  },
  // Practice money is counted in cents: exact dollars, never "≈", and no
  // token amount or wallet words.
  practice: {
    spend: '$4.00',
    earnings: null,
    texts: [
      'Practice money from Quilltip. On this phone, tips from it need no approval. It can only be tipped.',
      'Adding your own money comes later. Stellar testnet. No cash value.',
      /\$1\.00[\s\S]* in tips on its way to writers\. It is already taken out of what you can tip\./,
    ],
    absent: [
      /≈/,
      /Lumens/,
      /XLM/,
      /Exact amount/,
      /Stellar testnet wallet/,
      /Add testnet money/,
    ],
  },
  'practice-spent': {
    spend: '$0.00',
    earnings: null,
    texts: [
      'Adding your own money comes later. Stellar testnet. No cash value.',
    ],
    absent: [
      /≈/,
      /Lumens/,
      /XLM/,
      /Exact amount/,
      /Practice money from Quilltip/,
      /Stellar testnet wallet/,
      /Add testnet money/,
    ],
  },
  // Both pots in one balance (not offered in the first release): one
  // figure, converted, and one line for the practice money in it.
  'practice-and-own': {
    earnings: null,
    texts: [
      'Includes $2.00 of practice money. It can only be tipped.',
      'Held in Lumens. The dollar figure moves with the price.',
    ],
    absent: [/Practice money from Quilltip/, /Adding your own money/],
  },
  // A balance being withdrawn (#671): the day, "soon" or unlocked, and that
  // adding money cancels it; never "Ready to tip". The day itself is checked
  // in 'a balance being withdrawn' below, at a fixed time.
  closing: {
    earnings: null,
    texts: [
      /^Unlocks around \w+/m,
      'The day is an estimate from Stellar testnet ledgers.',
      'Adding money cancels the withdrawal.',
    ],
    absent: [/Ready to tip/, /Unlocks soon/, /^Unlocked$/m],
  },
  'closing-overdue': {
    earnings: null,
    texts: ['Unlocks soon', 'Adding money cancels the withdrawal.'],
    absent: [/Ready to tip/, /Unlocks around/, /^Unlocked$/m],
  },
  // An older deployment's answer, with no unlock ledger: the 3-day wait.
  'closing-no-day': {
    earnings: null,
    texts: [
      'Unlocks about 3 days after the withdrawal started',
      'Adding money cancels the withdrawal.',
    ],
    absent: [/Ready to tip/, /Unlocks around/, /Unlocks soon/, /^Unlocked$/m],
  },
  'closing-ready': {
    earnings: null,
    texts: [
      /^Unlocked$/m,
      'Your balance can now be withdrawn to your wallet.',
      'Adding money cancels the withdrawal.',
    ],
    absent: [/Ready to tip/, /Unlocks around/, /Unlocks soon/],
    withdraw: true,
  },
  // The reader's own money and practice money: only the first is paid, so
  // the words name it and never the whole balance.
  'closing-ready-both': {
    earnings: null,
    texts: [
      /^Unlocked$/m,
      'In your balance',
      'Includes $0.38 of practice money. It stays in your balance.',
      'The money you added can now be withdrawn to your wallet. Tipping stays paused. Adding money cancels the withdrawal.',
    ],
    absent: [
      /Ready to tip/,
      /Comes back to you/,
      /Your balance can now be withdrawn/,
    ],
    withdraw: true,
  },
  // Only practice money left: withdrawing would send nothing, so the
  // control says it ends the withdrawal.
  'closing-ready-practice': {
    earnings: null,
    texts: [
      /^Unlocked$/m,
      'Nothing of your own is left to withdraw, only practice money. Ending the withdrawal sends nothing to your wallet, and your wallet pays a Stellar testnet network fee. After that you can tip with your practice money again.',
    ],
    // One set of words: none of the practice lines that say otherwise.
    absent: [
      /Ready to tip/,
      /can now be withdrawn/,
      /Adding money/,
      /comes later/,
      /can only be tipped/,
      /Practice money from Quilltip/,
    ],
    end: true,
  },
  // Nothing left at all, for a wallet reader who can add money: ending it
  // or adding money both end the withdrawal.
  'closing-ready-empty': {
    earnings: null,
    texts: [
      /^Unlocked$/m,
      'Nothing is left in your balance to withdraw. Ending the withdrawal sends nothing to your wallet, and your wallet pays a Stellar testnet network fee. Adding money cancels the withdrawal.',
      'Add testnet money',
    ],
    absent: [/Ready to tip/, /can now be withdrawn/, /comes later/],
    end: true,
  },
  // Nothing left for a practice reader, who cannot add money: ending it is
  // the way out, and adding money is never named.
  'closing-ready-practice-spent': {
    earnings: null,
    texts: [
      /^Unlocked$/m,
      'Nothing is left in your balance to withdraw. Ending the withdrawal sends nothing to your wallet, and your wallet pays a Stellar testnet network fee. Until it ends, no new practice money can reach your balance.',
    ],
    absent: [
      /Ready to tip/,
      /can now be withdrawn/,
      /Adding money/,
      /comes later/,
      /can only be tipped/,
      /Add testnet money/,
    ],
    end: true,
  },
}

test.describe('a writer with earnings and nothing to tip with', () => {
  for (const kind of ['wallet', 'passkey'] as const)
    test(`a first tip on its way is the one figure, with its words, above what the writer sent (${kind} account)`, async ({
      page,
    }) => {
      await page.goto(
        `/pocket?scenario=first-tip${kind === 'passkey' ? '&passkey' : ''}`
      )
      const root = page.locator('.qt-pocket:visible')
      const earnings = root.locator('[aria-labelledby="pocket-earnings"]')
      const figures = earnings.locator('.qt-money')
      await expect(figures).toHaveCount(1)
      await expect(figures).toHaveAttribute('data-size', 'xl')
      await expect(figures.locator('.qt-money__label')).toHaveText(
        'On its way, 1 tip'
      )
      await expect(figures.locator('.qt-money__digits')).toHaveText('$0.0975')
      await expect(root).not.toContainText('Arrived')
      const words = earnings.locator('blockquote')
      await expect(words).toHaveText('Leave it overnight.')
      await expect(earnings.locator('figcaption')).toHaveText(
        'From Leave It Overnight'
      )
      // Seen with no scrolling, on the smallest phone too.
      await expect(words).toBeInViewport({ ratio: 1 })
      await expect(root.locator('.qt-pocket__list-title')).toHaveText([
        'Tips to you',
        'Your tips',
      ])
    })

  test('a first tip on a whole article says so, and two tips on their way show no one tip\u2019s words', async ({
    page,
  }) => {
    const earnings = page.locator(
      '.qt-pocket:visible [aria-labelledby="pocket-earnings"]'
    )
    await page.goto('/pocket?scenario=first-tip&first=article')
    await expect(earnings.locator('figcaption')).toHaveText(
      'For the whole of Leave It Overnight'
    )
    await expect(earnings.locator('blockquote')).toHaveCount(0)
    await page.goto('/pocket?scenario=first-tip&first=two')
    await expect(earnings.locator('.qt-money__label')).toHaveText(
      'On its way, 2 tips'
    )
    await expect(earnings.locator('figure, blockquote')).toHaveCount(0)
  })

  test('a deposit confirmed from this tab that the balance does not show yet is said above the quiet line', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=writer-zero')
    await page.evaluate(() => {
      sessionStorage.setItem(
        'quilltip-balance-deposit-added',
        JSON.stringify({
          userId: 'reader',
          address: 'GREADER',
          hash: 'tx-deposit',
          amount: '785373993',
          cents: 1000,
          confirmedAt: Date.now(),
        })
      )
    })
    await page.reload()
    const root = page.locator('.qt-pocket:visible')
    await expect(
      root.getByRole('status').filter({
        hasText: '$10.00 added on Stellar testnet. Your balance is updating.',
      })
    ).toBeVisible()
    await expect(root.locator('section[aria-label="Add money"]')).toBeVisible()
  })

  for (const kind of ['wallet', 'passkey'] as const)
    test(`sees the earnings first, then one quiet line (${kind} account)`, async ({
      page,
    }, info) => {
      await page.goto(
        `/pocket?scenario=writer-zero${kind === 'passkey' ? '&passkey' : ''}`
      )
      const root = page.locator('.qt-pocket:visible')
      const earnings = root.locator('[aria-labelledby="pocket-earnings"]')
      const spend = root.locator('section[aria-label="Add money"]')
      await expect(earnings).toBeVisible()
      // The earnings come first: no reader's "$0.00 Ready to tip" above them.
      const order = await earnings.evaluate(
        (a, b) =>
          Boolean(
            a.compareDocumentPosition(b!) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
        await spend.elementHandle()
      )
      expect(order).toBe(true)
      await expect(root).not.toContainText('Ready to tip')
      await expect(root).not.toContainText('Stellar testnet wallet.')
      await expect(digits(root, 'Arrived')).toHaveText('$0.6825')
      await expect(root).toContainText(
        'Quilltip records a new tip first and shows it as on its way. Your share arrives in your earnings only after Stellar testnet confirms it.'
      )
      await expect(root).toContainText(
        kind === 'wallet'
          ? 'Withdraw what has arrived with your own wallet. Your wallet pays a Stellar testnet network fee.'
          : 'Withdrawing to a passkey account comes later. Your earnings stay yours here.'
      )
      // A wallet account withdraws with its own wallet; a passkey account
      // is offered nothing.
      await expect(root.getByRole('button', { name: /^Withdraw/ })).toHaveCount(
        kind === 'wallet' ? 1 : 0
      )
      if (kind === 'wallet')
        await expect(
          root.getByRole('button', { name: EARNINGS_WITHDRAW_LABEL })
        ).toBeVisible()
      if (kind === 'wallet') {
        await expect(spend).toHaveText('Add testnet money')
        await expect(
          spend.getByRole('link', { name: 'Add testnet money' })
        ).toHaveAttribute('data-variant', 'quiet')
      } else {
        await expect(spend).toHaveText('Adding your own money comes later.')
        await expect(root).not.toContainText(/wallet/i)
      }
      if (info.project.name === 'chromium-390')
        await page.screenshot({
          path: info.outputPath(`writer-zero-${kind}.png`),
          fullPage: true,
        })
    })
})

test.describe('who is here', () => {
  test('while auth loads, only a neutral placeholder shows', async ({
    page,
  }) => {
    await page.goto('/pocket?auth=loading')
    await drawn(page)
    const root = page.locator('.qt-pocket:visible')
    await expect(root).toHaveAttribute('data-auth', 'loading')
    await expect(root).toHaveAttribute('aria-busy', 'true')
    await expect(root.locator('[data-skeleton]')).toHaveCount(1)
    const text = await root.innerText()
    for (const words of [
      'Ready to tip',
      'Activity',
      'shows up here',
      'Sign in',
    ])
      expect(text).not.toContain(words)
    expect(await root.textContent()).not.toMatch(/\$\s?\d/)
  })

  test('signed out with no session, /pocket asks to sign in and shows no money', async ({
    page,
  }) => {
    await page.goto('/pocket?auth=signed-out')
    await drawn(page)
    const root = page.locator('.qt-pocket:visible')
    await expect(root).toHaveCount(1)
    await expect(root).toContainText('Sign in to tip and keep your lines.')
    await expect(root.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login?returnTo=%2Fpocket'
    )
    expect(await root.textContent()).not.toMatch(/\$\s?\d/)
    // The testnet line, once on the screen.
    await expect(root.locator('.qt-testnet')).toHaveText(
      'Quilltip runs on Stellar testnet. Tips have no cash value.'
    )
    await expect(page.locator('.qt-testnet:visible')).toHaveCount(1)
  })

  test('signed out with a session that ended, one prompt asks to sign in and shows no money', async ({
    page,
  }) => {
    // The page opens as for a held session; auth then reads signed out.
    await page.goto('/pocket?auth=signed-out&held=yes')
    await drawn(page)
    const root = page.locator('.qt-pocket:visible')
    await expect(root).toHaveCount(1)
    await expect(root).toContainText(/Sign in to/)
    await expect(root.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login?returnTo=%2Fpocket'
    )
    await expect(root).not.toContainText('Ready to tip')
    await expect(root).not.toContainText('Activity')
    expect(await root.textContent()).not.toMatch(/\$\s?\d/)
    await expect(page.locator('.qt-testnet:visible')).toHaveCount(1)
  })
})

test.describe('every money scenario', () => {
  for (const [name, want] of Object.entries(SCENARIOS)) {
    test(`${name}`, async ({ page }) => {
      await page.goto(`/pocket?scenario=${name}`)
      await drawn(page)
      const root = page.locator('.qt-pocket:visible')
      await expect(root).toBeVisible()
      if (want.spend)
        await expect(digits(root, 'Ready to tip')).toHaveText(want.spend)
      if (want.earnings === null)
        await expect(
          root.getByRole('heading', { name: 'Your earnings' })
        ).toHaveCount(0)
      else if (want.earnings) {
        if (want.earnings.withdraw === null)
          await expect(digits(root, 'Arrived')).toHaveCount(0)
        else
          await expect(digits(root, 'Arrived')).toHaveText(
            want.earnings.withdraw
          )
        await expect(digits(root, 'On its way')).toHaveText(want.earnings.onWay)
        if (want.earnings.onWayLabel)
          await expect(
            root.locator('.qt-money__label', {
              hasText: want.earnings.onWayLabel,
            })
          ).toHaveCount(1)
        await expect(root.getByText('Paid to your wallet')).toHaveCount(0)
      }
      if (want.rows !== undefined)
        await expect(root.locator('.qt-pocket__rows > li')).toHaveCount(
          want.rows
        )
      for (const expected of want.texts ?? [])
        await expect(root).toContainText(expected, { useInnerText: true })
      for (const absent of want.absent ?? [])
        await expect(root).not.toContainText(absent, { useInnerText: true })
      // The first release offers no control that does nothing. An
      // unlocked balance's Withdraw does something: its own sheet. The
      // wallet account's own earnings withdrawal acts too (its tests are
      // below), so it is not counted here.
      await expect(root.getByRole('button', { name: /Add money/ })).toHaveCount(
        0
      )
      await expect(
        root.getByRole('button', { name: NOT_EARNINGS_WITHDRAW })
      ).toHaveCount(want.withdraw ? 1 : 0)
      if (want.withdraw)
        await expect(
          root.getByRole('button', { name: 'Withdraw to your wallet' })
        ).toBeVisible()
      await expect(
        root.getByRole('button', { name: 'End the withdrawal' })
      ).toHaveCount(want.end ? 1 : 0)
      if (want.noFigures) {
        // No dollar figure of any kind while loading or unavailable.
        expect(await root.textContent()).not.toMatch(/\$\s?\d/)
        if (name === 'loading')
          await expect(root.locator('[aria-busy="true"]').first()).toBeVisible()
      }
    })
  }

  test('a tip to you shows your share and the tip it came from', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=writer')
    const rows = page.locator('.qt-pocket__rows > li')
    await expect(rows).toHaveCount(3)
    for (const row of await rows.all())
      await expect(row).toContainText(A_READER)
    await expect(rows.first().locator('.qt-money__digits')).toHaveText(
      '+$0.0975'
    )
    await expect(rows.first()).toContainText('from a $0.10 tip')
    await expect(page.locator('.qt-pocket__rows')).not.toContainText('Wen Hsu')
  })

  test('a passkey account is never sent to a wallet, at any balance', async ({
    page,
  }) => {
    for (const scenario of ['ready', 'none', 'empty']) {
      await page.goto(`/pocket?scenario=${scenario}&role=reader&passkey`)
      const root = page.locator('.qt-pocket:visible')
      // No wallet line names testnet here, so this line does.
      await expect(root, scenario).toContainText(
        'Adding your own money comes later. Stellar testnet. No cash value.'
      )
      await expect(root, scenario).not.toContainText(/wallet/i)
      await expect(
        root.getByRole('link', { name: 'Add testnet money' }),
        scenario
      ).toHaveCount(0)
    }
  })

  // A passkey account that did not open, or never had its first gift
  // (`BeforeMoney`): what is so, and a press only where the reader alone can
  // ask for the account again.
  const LATER =
    'Adding your own money comes later. Stellar testnet. No cash value.'
  const FIRST_TIP =
    'You can still send your first tip. Open an article and tap a sentence. Quilltip gives you practice money for it.'
  const WAITS = 'Your account opens when Quilltip sends your saved tip.'
  const ENDED_SENT =
    'Your account did not open, so you cannot use your practice money yet.'
  const accountPage = (query: string) =>
    `/pocket?scenario=none&role=reader&account=${query}`
  const toTip = (root: Locator) =>
    root.getByRole('region', { name: 'Ready to tip' })
  const tryAgain = (root: Locator) =>
    toTip(root).getByRole('button', { name: /^Try(ing)? again$/ })
  /** By the keyboard: Safari gives a pressed button no focus to pass on. */
  const enterTryAgain = async (page: Page, root: Locator) => {
    await tryAgain(root).focus()
    await page.keyboard.press('Enter')
  }
  const accountSays = (page: Page, next: Record<string, unknown>) =>
    page.evaluate(
      (next) =>
        (window as unknown as { accountSays(next: object): void }).accountSays(
          next
        ),
      next
    )
  const openingAsks = (page: Page) =>
    page.evaluate(() =>
      (window as unknown as { openingAsks(): number }).openingAsks()
    )

  test('an account that did not open says what is so, and is never sent to a wallet', async ({
    page,
  }) => {
    for (const [query, said, press] of [
      ['ended&first', FIRST_TIP, false],
      ['open&first', FIRST_TIP, false],
      ['opening&gift-sent', 'Your practice money is on its way.', false],
      ['soon&gift-sent', 'Your practice money is on its way.', false],
      [
        'soon',
        'Your account is not open yet. Quilltip is trying again.',
        false,
      ],
      [
        'trying&gift-sent',
        'Your practice money was sent, but your account is not open yet. Quilltip tries again about once an hour.',
        false,
      ],
      ['waits', WAITS, false],
      ['waits&gift-sent', WAITS, false],
      ['ended&gift-sent', ENDED_SENT, true],
      ['ended', 'Your account did not open.', true],
    ] as const) {
      await page.goto(accountPage(query))
      const root = page.locator('.qt-pocket:visible')
      await expect(toTip(root).getByRole('status'), query).toHaveText(said)
      await expect(toTip(root), query).toContainText(LATER)
      await expect(tryAgain(root), query).toHaveCount(press ? 1 : 0)
      await expect(root, query).not.toContainText(/wallet|spent|quick tips/i)
      await expect(
        root.getByRole('link', { name: 'Add testnet money' }),
        query
      ).toHaveCount(0)
    }
    // A wallet account with no balance keeps its way to add money.
    await page.goto('/pocket?scenario=none&role=reader')
    const root = page.locator('.qt-pocket:visible')
    await expect(
      root.getByRole('link', { name: 'Add testnet money' })
    ).toBeVisible()
    await expect(root).not.toContainText(LATER)
  })

  test('a writer with earnings reads the same line below them', async ({
    page,
  }) => {
    const writer = '/pocket?scenario=writer-zero&role=writer&account='
    for (const [query, said, press] of [
      ['ended&first', FIRST_TIP, false],
      ['trying&gift-sent', /^Your practice money was sent, but/, false],
      ['waits&gift-sent', WAITS, false],
      ['ended&gift-sent', ENDED_SENT, true],
      ['ended', 'Your account did not open.', true],
    ] as const) {
      await page.goto(`${writer}${query}`)
      const quiet = page
        .locator('.qt-pocket:visible')
        .getByRole('region', { name: 'Add money' })
      await expect(quiet.getByRole('status'), query).toHaveText(said)
      await expect(
        quiet.getByRole('button', { name: 'Try again' }),
        query
      ).toHaveCount(press ? 1 : 0)
      await expect(quiet.getByRole('link'), query).toHaveCount(0)
    }
  })

  test('Try again asks once, keeps its focus while it asks, and leaves it on the line', async ({
    page,
  }) => {
    await page.goto(accountPage('ended&gift-sent&ask-opening=slow'))
    const root = page.locator('.qt-pocket:visible')
    const said = toTip(root).getByRole('status')
    await enterTryAgain(page, root)
    const busy = toTip(root).getByRole('button', { name: 'Trying again' })
    await expect(busy).toHaveAttribute('aria-busy', 'true')
    await expect(busy).toBeFocused()
    await busy.dispatchEvent('click')
    await page.keyboard.press('Enter')
    expect(await openingAsks(page)).toBe(1)
    await expect(said).toHaveText(ENDED_SENT)
    await page.evaluate(() =>
      (window as unknown as { answerOpening(): void }).answerOpening()
    )
    // An attempt starts, and is said until the account is open or it ended,
    // also where the server's next one would be in an hour.
    const trying = 'Your account is not open yet. Quilltip is trying again.'
    await expect(said).toHaveText(trying)
    await accountSays(page, { account: 'trying' })
    await expect(said).toHaveText(trying)
    await expect(tryAgain(root)).toHaveCount(0)
    await expect(said).toBeFocused()
    // The line stays the same element, so focus stays on it as it changes.
    await accountSays(page, { account: 'ended' })
    await expect(said).toHaveText(ENDED_SENT)
    await expect(said).toBeFocused()
    await expect(tryAgain(root)).toBeVisible()
    expect(await openingAsks(page)).toBe(1)
  })

  test('an account tried again can start the first tip once it did not open or is open', async ({
    page,
  }) => {
    await page.goto(accountPage('ended'))
    const root = page.locator('.qt-pocket:visible')
    const said = toTip(root).getByRole('status')
    await enterTryAgain(page, root)
    await expect(said).toHaveText(
      'Your account is not open yet. Quilltip is trying again.'
    )
    await accountSays(page, { account: 'open', first: true })
    await expect(said).toHaveText(FIRST_TIP)
    await expect(said).toBeFocused()
  })

  test('Try again with no attempt or no answer says so in the same line', async ({
    page,
  }) => {
    for (const [query, words] of [
      ['ended&gift-sent', ENDED_SENT],
      ['ended', 'Your account did not open.'],
    ] as const) {
      await page.goto(accountPage(`${query}&ask-opening=refused`))
      const root = page.locator('.qt-pocket:visible')
      const said = toTip(root).getByRole('status')
      await enterTryAgain(page, root)
      await expect(said, query).toHaveText(
        `${words} Quilltip cannot try again now.`
      )
      await expect(tryAgain(root), query).toHaveCount(0)
      await expect(said, query).toBeFocused()
      // No answer: it may be pressed again.
      await page.goto(accountPage(`${query}&ask-opening=none`))
      await press(tryAgain(root))
      await expect(said, query).toHaveText(
        `${words} No answer came. Check your connection and try again.`
      )
      await expect(tryAgain(root), query).toBeEnabled()
      await press(tryAgain(root))
      await expect.poll(() => openingAsks(page), query).toBe(2)
    }
  })

  // Practice money again for a passkey account (`PracticeRefill`), where
  // the server offers it: one press, no approval, and one true sentence for
  // each answer.
  const REFILL = '/pocket?scenario=practice-spent&role=reader&passkey'
  const refillButton = (root: Locator) =>
    root.getByRole('button', { name: 'Get practice money' })
  /** The press's answer: the status line beside it, not the Activity
   * list's own. */
  const refillSaid = (root: Locator) =>
    root.getByRole('region', { name: 'Ready to tip' }).getByRole('status')
  /** The offer each ask was for. */
  const refillAsks = (page: Page) =>
    page.evaluate(
      () => (window as unknown as { refillAsks: string[] }).refillAsks
    )
  /** The server's next offer; null: it offers none. */
  const setOffer = (page: Page, next: string | null) =>
    page.evaluate(
      (next) =>
        (window as unknown as { setOffer(next: string | null): void }).setOffer(
          next
        ),
      next
    )

  test('a passkey reader out of practice money gets it again with one press, and tips on', async ({
    page,
  }) => {
    await page.goto(`${REFILL}&refill=ok`)
    const root = page.locator('.qt-pocket:visible')
    await expect(digits(root, 'Ready to tip')).toHaveText('$0.00')
    await expect(refillButton(root)).toBeVisible()
    // What the money is, and that it is not the reader's own.
    await expect(root).toContainText(
      'Testnet practice money from Quilltip. It has no cash value.'
    )
    await expect(root).toContainText('Adding your own money comes later.')
    await expect(root).not.toContainText(/wallet|tomorrow|once a day/i)
    await press(refillButton(root))
    await expect(digits(root, 'Ready to tip')).toHaveText('$5.00')
    // A whole gift, added to nothing left: no more is offered, and no sheet
    // opened.
    await expect(refillButton(root)).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: /practice/i })).toHaveCount(0)
    await expect(root).toContainText('It can only be tipped.')
    await expect(root).toContainText('Adding your own money comes later.')
    expect(await refillAsks(page)).toEqual(['offer-1'])
  })

  test('a second press while the first has no answer asks nothing more', async ({
    page,
  }) => {
    await page.goto(`${REFILL}&refill=slow`)
    const root = page.locator('.qt-pocket:visible')
    await press(refillButton(root))
    const busy = root.getByRole('button', { name: 'Getting practice money' })
    await expect(busy).toHaveAttribute('aria-busy', 'true')
    await busy.dispatchEvent('click')
    await busy.dispatchEvent('click')
    expect(await refillAsks(page)).toHaveLength(1)
    await expect(digits(root, 'Ready to tip')).toHaveText('$0.00')
    await page.evaluate(() =>
      (window as unknown as { answerRefill(): void }).answerRefill()
    )
    await expect(digits(root, 'Ready to tip')).toHaveText('$5.00')
    expect(await refillAsks(page)).toHaveLength(1)
  })

  test('each refusal of practice money says its own true sentence, and stays once none is offered', async ({
    page,
  }) => {
    for (const [code, said] of [
      ['PRACTICE_TODAY_USED', 'You have had today’s practice money.'],
      [
        'PRACTICE_CAP_REACHED',
        'You have had all the practice money for this account.',
      ],
      ['PRACTICE_KEY_NEEDED', 'This device can’t get more practice money.'],
      [
        'PRACTICE_BUSY',
        'There isn’t enough in the shared practice budget for this refill.',
      ],
    ] as const) {
      await page.goto(`${REFILL}&refill=${code}`)
      const root = page.locator('.qt-pocket:visible')
      await press(refillButton(root))
      await expect(refillSaid(root), code).toHaveText(said)
      await setOffer(page, null)
      await expect(refillSaid(root), code).toHaveText(said)
      await expect(refillButton(root), code).toHaveCount(0)
      await expect(digits(root, 'Ready to tip'), code).toHaveText('$0.00')
      await expect(root, code).toContainText(
        'Adding your own money comes later.'
      )
      await expect(root, code).not.toContainText(/tomorrow|come back/i)
      expect(await refillAsks(page), code).toHaveLength(1)
    }
  })

  test('an answer that could pass asks for nothing more once none is offered', async ({
    page,
  }) => {
    for (const [code, said, gone] of [
      [
        'PRACTICE_RATE_LIMITED',
        'Too many requests for practice money right now.',
        'No practice money was added.',
      ],
      [
        'PRACTICE_PRICE_UNAVAILABLE',
        'No dollar price right now, so practice money is paused.',
        'No practice money was added.',
      ],
      [
        'PRACTICE_PAUSED',
        'Practice money is not available right now.',
        'No practice money was added.',
      ],
      [
        'none',
        'No answer came. Check your connection and try again.',
        'No answer came.',
      ],
    ] as const) {
      await page.goto(`${REFILL}&refill=${code}`)
      const root = page.locator('.qt-pocket:visible')
      await press(refillButton(root))
      await expect(refillSaid(root), code).toHaveText(said)
      await expect(refillButton(root), code).toBeVisible()
      await setOffer(page, null)
      await expect(refillSaid(root), code).toHaveText(gone)
      await expect(refillButton(root), code).toHaveCount(0)
    }
  })

  test('a press for an offer that changed waits for the new one', async ({
    page,
  }) => {
    await page.goto(`${REFILL}&refill=PRACTICE_REFILL_CHANGED`)
    const root = page.locator('.qt-pocket:visible')
    await press(refillButton(root))
    // The balance still shows the old offer: no press for it.
    await expect(refillSaid(root)).toHaveText(
      'Something changed first, so this press added nothing.'
    )
    await expect(refillButton(root)).toHaveCount(0)
    await setOffer(page, 'offer-2')
    await press(refillButton(root))
    await expect.poll(() => refillAsks(page)).toEqual(['offer-1', 'offer-2'])
  })

  test('practice money that waits for Stellar testnet is a state, with no press, until it shows', async ({
    page,
  }) => {
    await page.goto(`${REFILL}&refill=PRACTICE_INDEX_WAITING`)
    let root = page.locator('.qt-pocket:visible')
    await press(refillButton(root))
    await expect(refillSaid(root)).toHaveText(
      'Waiting for Stellar testnet to confirm your last practice money.'
    )
    await expect(refillButton(root)).toHaveCount(0)

    // Granted, not yet indexed: on its way, then in the balance.
    await page.goto(`${REFILL}&refill=late`)
    root = page.locator('.qt-pocket:visible')
    await press(refillButton(root))
    await expect(refillSaid(root)).toHaveText(
      'Your practice money is on its way.'
    )
    await expect(refillButton(root)).toHaveCount(0)
    await expect(digits(root, 'Ready to tip')).toHaveText('$0.00')
    await page.evaluate(() =>
      (window as unknown as { landRefill(): void }).landRefill()
    )
    await expect(digits(root, 'Ready to tip')).toHaveText('$5.00')
    expect(await refillAsks(page)).toHaveLength(1)
  })

  test('no answer about practice money is said plainly, and a press asks again', async ({
    page,
  }) => {
    await page.goto(`${REFILL}&refill=none`)
    const root = page.locator('.qt-pocket:visible')
    await press(refillButton(root))
    await expect(refillSaid(root)).toHaveText(
      'No answer came. Check your connection and try again.'
    )
    await press(refillButton(root))
    await expect.poll(() => refillAsks(page)).toHaveLength(2)
  })

  test('with practice money left, a whole gift is added to it', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=practice&role=reader&passkey&refill=ok')
    const root = page.locator('.qt-pocket:visible')
    await expect(digits(root, 'Ready to tip')).toHaveText('$4.00')
    await expect(root).toContainText('It can only be tipped.')
    await press(refillButton(root))
    await expect(digits(root, 'Ready to tip')).toHaveText('$9.00')
    await expect(refillButton(root)).toHaveCount(0)
  })

  test('where the server offers no more practice money, nothing on the page names it', async ({
    page,
  }) => {
    // The widths are set here: one phone project of each browser.
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    const LINE =
      'Adding your own money comes later. Stellar testnet. No cash value.'
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 })
      for (const url of [
        // A passkey account, with practice money left and with none.
        REFILL,
        '/pocket?scenario=practice&role=reader&passkey',
        // An account with a wallet, whatever the server answers.
        '/pocket?scenario=practice-spent&role=reader&refill=ok',
      ]) {
        const at = `${url} at ${width}`
        await page.goto(url)
        const root = page.locator('.qt-pocket:visible')
        const section = root.getByRole('region', { name: 'Ready to tip' })
        await expect(section.getByText(LINE), at).toBeVisible()
        await expect(section.getByRole('button'), at).toHaveCount(0)
        await expect(section.getByRole('status'), at).toHaveCount(0)
        await expect(section, at).not.toContainText(
          /get practice|refill|today|tomorrow|again|more practice/i
        )
        expect(await refillAsks(page), at).toEqual([])
      }
      // An offer that ends while the reader is on its button: the button
      // goes, nothing takes its place, and focus stays in the section.
      await page.goto(`${REFILL}&refill=ok`)
      const root = page.locator('.qt-pocket:visible')
      const section = root.getByRole('region', { name: 'Ready to tip' })
      await refillButton(root).focus()
      await expect(refillButton(root)).toBeFocused()
      await setOffer(page, null)
      await expect(refillButton(root)).toHaveCount(0)
      await expect(section.getByText(LINE)).toBeVisible()
      await expect(section).toBeFocused()
      await expect(section).not.toContainText(/get practice|refill/i)
    }
  })

  test('the answer takes the focus its button had, and every line is whole at 320 and 390', async ({
    page,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 })
      for (const code of [
        'PRACTICE_TODAY_USED',
        'PRACTICE_CAP_REACHED',
        'PRACTICE_KEY_NEEDED',
        'PRACTICE_BUSY',
        'PRACTICE_REFILL_CHANGED',
        'PRACTICE_INDEX_WAITING',
      ]) {
        const at = `${code} at ${width}`
        await page.goto(`${REFILL}&refill=${code}`)
        const root = page.locator('.qt-pocket:visible')
        await refillButton(root).focus()
        await page.keyboard.press('Enter')
        await expect(refillSaid(root), at).not.toHaveText('')
        await expect(refillButton(root), at).toHaveCount(0)
        await expect(refillSaid(root), at).toBeFocused()
        expect(await brokenOrWide(refillSaid(root)), at).toEqual([])
        expect(await pastTheEdge(page), at).toEqual([])
      }
    }
  })

  // The same press on a phone with no practice key of its own: it brings a new
  // key, which the reader's passkey agrees to. The one press opens the
  // passkey's prompt first where no sign-in of theirs counts, and then asks.
  // That sign-in gives the page a new session of the same reader.
  const NEW_KEY = `${REFILL}&new-key`
  const NO_ANSWER = 'No answer came. Check your connection and try again.'
  const newKey = (page: Page) =>
    page.evaluate(() => {
      const { prompts, asks } = (window as unknown as { newKey: NewKeyLog })
        .newKey
      return { prompts, asks }
    })
  const answerNewKey = (
    page: Page,
    call: 'answerChallenge' | 'answerPrompt' | 'answerFigures' | 'endTap'
  ) =>
    page.evaluate((call) => {
      ;(window as unknown as { newKey: NewKeyLog }).newKey[call]('ok')
    }, call)
  /** Every state the amount, the press and its line are drawn in from now
   * on, in order: the page's own record, so none is missed between looks. */
  const recordDrawn = (page: Page) =>
    page.evaluate(() => {
      const drawn: string[] = []
      const look = () => {
        const root = [...document.querySelectorAll('.qt-pocket')].find((el) =>
          el.checkVisibility()
        )
        const text = (selector: string, none: string) =>
          root?.querySelector(selector)?.textContent?.trim() || none
        const now = [
          text('.qt-money__digits', 'no amount'),
          text('.qt-pocket__refill .qt-button__label', 'no button'),
          text('.qt-pocket__refill [role="status"]', 'no line'),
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
  const drawnStates = (page: Page) =>
    page.evaluate(
      () => (window as unknown as { drawnStates: string[] }).drawnStates
    )

  test('on a phone without its key, one press opens the passkey prompt in its tap and brings the money', async ({
    page,
  }) => {
    await page.goto(`${NEW_KEY}&refill=ok`)
    const root = page.locator('.qt-pocket:visible')
    await expect(digits(root, 'Ready to tip')).toHaveText('$0.00')
    await expect(root).toContainText(
      'Testnet practice money from Quilltip. It has no cash value.'
    )
    expect(await newKey(page)).toEqual({ prompts: [], asks: [] })
    await press(refillButton(root))
    await expect(digits(root, 'Ready to tip')).toHaveText('$5.00')
    await expect(refillButton(root)).toHaveCount(0)
    expect(await newKey(page)).toEqual({ prompts: [true], asks: ['offer-1'] })
    expect(await refillAsks(page)).toEqual(['offer-1'])
  })

  test('the amount and the busy press stay through the new session of a passkey sign-in', async ({
    page,
  }) => {
    await page.goto(`${NEW_KEY}&refill=slow&figures=slow`)
    const root = page.locator('.qt-pocket:visible')
    await expect(refillButton(root)).toBeVisible()
    await recordDrawn(page)
    await press(refillButton(root))
    // The new session is here, and its figures are not.
    await expect.poll(() => refillAsks(page)).toEqual(['offer-1'])
    await expect(digits(root, 'Ready to tip')).toHaveText('$0.00')
    expect(await drawnStates(page)).toEqual([
      '$0.00 | Get practice money | no line',
      '$0.00 | Getting practice money | no line',
    ])
    await answerNewKey(page, 'answerFigures')
    await page.evaluate(() =>
      (window as unknown as { answerRefill(): void }).answerRefill()
    )
    await expect(digits(root, 'Ready to tip')).toHaveText('$5.00')
    await expect(refillButton(root)).toHaveCount(0)
    // Each part as it changed: never a loading state, never a second press.
    const drawn = (await drawnStates(page)).map((state) => state.split(' | '))
    const changes = (part: number) =>
      drawn
        .map((state) => state[part])
        .filter((value, i, all) => value !== all[i - 1])
    expect(changes(0)).toEqual(['$0.00', '$5.00'])
    expect(changes(1)).toEqual([
      'Get practice money',
      'Getting practice money',
      'no button',
    ])
    expect(await newKey(page)).toEqual({ prompts: [true], asks: ['offer-1'] })
  })

  test('a passkey prompt that was closed asks for nothing and says nothing, and the next press opens it again', async ({
    page,
  }) => {
    await page.goto(`${NEW_KEY}&refill=ok&prompt=closed-once`)
    const root = page.locator('.qt-pocket:visible')
    await refillButton(root).focus()
    await recordDrawn(page)
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await newKey(page)).prompts).toEqual([true])
    await expect(refillButton(root)).toBeVisible()
    await expect(refillButton(root)).toBeFocused()
    expect(await drawnStates(page)).toEqual([
      '$0.00 | Get practice money | no line',
      '$0.00 | Getting practice money | no line',
      '$0.00 | Get practice money | no line',
    ])
    expect((await newKey(page)).asks).toEqual([])
    await page.keyboard.press('Enter')
    await expect(digits(root, 'Ready to tip')).toHaveText('$5.00')
    expect(await newKey(page)).toEqual({
      prompts: [true, true],
      asks: ['offer-1'],
    })
  })

  test('a doubled press opens one passkey prompt and asks once', async ({
    page,
  }) => {
    await page.goto(`${NEW_KEY}&refill=ok&prompt=slow`)
    const root = page.locator('.qt-pocket:visible')
    await refillButton(root).dblclick()
    const busy = root.getByRole('button', { name: 'Getting practice money' })
    await expect(busy).toHaveAttribute('aria-busy', 'true')
    await expect.poll(() => newKey(page)).toEqual({ prompts: [true], asks: [] })
    await busy.dispatchEvent('click')
    await answerNewKey(page, 'answerPrompt')
    await expect(digits(root, 'Ready to tip')).toHaveText('$5.00')
    expect(await newKey(page)).toEqual({ prompts: [true], asks: ['offer-1'] })
  })

  test('a press made before the prompt can open waits for it inside its tap', async ({
    page,
  }) => {
    await page.goto(`${NEW_KEY}&refill=ok&challenge=slow`)
    const root = page.locator('.qt-pocket:visible')
    await expect(refillButton(root)).toBeVisible()
    await page.evaluate(() =>
      addEventListener(
        'click',
        () =>
          setTimeout(
            () =>
              (
                window as unknown as { newKey: NewKeyLog }
              ).newKey.answerChallenge(),
            50
          ),
        { capture: true, once: true }
      )
    )
    await press(refillButton(root))
    await expect(digits(root, 'Ready to tip')).toHaveText('$5.00')
    expect(await newKey(page)).toEqual({ prompts: [true], asks: ['offer-1'] })
  })

  test('a press whose tap ends before the prompt can open asks for nothing, and the next one opens it', async ({
    page,
  }) => {
    await page.goto(`${NEW_KEY}&refill=ok&challenge=slow`)
    const root = page.locator('.qt-pocket:visible')
    await press(refillButton(root))
    await expect(
      root.getByRole('button', { name: 'Getting practice money' })
    ).toBeVisible()
    await answerNewKey(page, 'endTap')
    await expect(refillButton(root)).toBeVisible()
    await expect(refillSaid(root)).toHaveText('')
    expect(await newKey(page)).toEqual({ prompts: [], asks: [] })
    // Late, it opens nothing by itself.
    await answerNewKey(page, 'answerChallenge')
    await expect(refillButton(root)).toBeVisible()
    expect(await newKey(page)).toEqual({ prompts: [], asks: [] })
    await press(refillButton(root))
    await expect(digits(root, 'Ready to tip')).toHaveText('$5.00')
    expect(await newKey(page)).toEqual({ prompts: [true], asks: ['offer-1'] })
  })

  test('no prompt opens while the passkey sign-in still counts, and a newer one is asked for only by a press', async ({
    page,
  }) => {
    await page.goto(`${NEW_KEY}&refill=ok&signed-in=now`)
    let root = page.locator('.qt-pocket:visible')
    await press(refillButton(root))
    await expect(digits(root, 'Ready to tip')).toHaveText('$5.00')
    expect(await newKey(page)).toEqual({ prompts: [], asks: ['offer-1'] })

    // The server does not agree that it still counts.
    await page.goto(`${NEW_KEY}&refill=ok&signed-in=stale`)
    root = page.locator('.qt-pocket:visible')
    await press(refillButton(root))
    await expect(refillSaid(root)).toHaveText(
      'Sign in again to get practice money.'
    )
    expect(await newKey(page)).toEqual({ prompts: [], asks: ['offer-1'] })
    expect(await refillAsks(page)).toEqual([])
    await press(refillButton(root))
    await expect(digits(root, 'Ready to tip')).toHaveText('$5.00')
    expect(await newKey(page)).toEqual({
      prompts: [true],
      asks: ['offer-1', 'offer-1'],
    })
  })

  test('what fails before the ask is said, with the press still there and nothing asked for', async ({
    page,
  }) => {
    for (const [how, said, prompts] of [
      ['prompt=lost', NO_ANSWER, [true]],
      ['challenge=none', NO_ANSWER, []],
      ['challenge=refused', 'Practice money is not available right now.', []],
    ] as const) {
      await page.goto(`${NEW_KEY}&refill=ok&${how}`)
      const root = page.locator('.qt-pocket:visible')
      await press(refillButton(root))
      await expect(refillSaid(root), how).toHaveText(said)
      await expect(refillButton(root), how).toBeVisible()
      await expect(digits(root, 'Ready to tip'), how).toHaveText('$0.00')
      expect(await newKey(page), how).toEqual({ prompts, asks: [] })
      // A new press is a new try.
      await press(refillButton(root))
      await expect
        .poll(async () => (await newKey(page)).prompts.length, how)
        .toBe(2 * prompts.length)
      await expect(refillSaid(root), how).toHaveText(said)
      expect((await newKey(page)).asks, how).toEqual([])
    }
  })

  for (const [font, setFonts] of FONTS_WITH_AMOUNTS)
    test(`at 200% text in ${font} the press with a passkey prompt and each of its lines stay whole at 320 and 375`, async ({
      page,
    }) => {
      test.skip(
        !test.info().project.name.endsWith('-390'),
        'one project per browser'
      )
      await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = '200%'
        })
      })
      const root = page.locator('.qt-pocket:visible')
      const whole = async (at: string) => {
        for (const width of [320, 375]) {
          await page.setViewportSize({ width, height: 844 })
          await settled(page)
          expect
            .soft(await unreadableWords(root), `${at}, ${width}`)
            .toEqual([])
          expect.soft(await pastTheEdge(page), `${at}, ${width}`).toEqual([])
        }
      }
      for (const how of [
        'prompt=slow',
        'prompt=lost',
        'challenge=refused',
        'signed-in=stale',
      ]) {
        await page.goto(`${NEW_KEY}&refill=ok&${how}`)
        await setFonts(page)
        await drawn(page)
        await whole(`${how}, before`)
        await refillButton(root).focus()
        await page.keyboard.press('Enter')
        if (how === 'prompt=slow')
          await expect(
            root.getByRole('button', { name: 'Getting practice money' })
          ).toBeVisible()
        else await expect(refillSaid(root), how).not.toHaveText('')
        await whole(`${how}, after`)
      }
    })

  // Quick tips off on the reader's other devices (`OtherDevices`), where the
  // balance holds practice money: one press, no approval, and one true
  // sentence for each answer.
  const OTHERS = '/pocket?scenario=practice&role=reader&passkey'
  const otherDevices = (root: Locator) =>
    root.getByRole('region', { name: 'Other devices' })
  const stopButton = (root: Locator) =>
    otherDevices(root).getByRole('button', {
      name: 'Stop tips from other devices',
    })
  const stopSaid = (root: Locator) => otherDevices(root).getByRole('status')
  const OTHERS_OFF =
    'Other devices can no longer tip from this balance. They stay signed in, and tips already sent still go through.'
  /** The keys each press named. */
  const stopAsks = (page: Page) =>
    page.evaluate(
      () => (window as unknown as { stopAsks: number[][] }).stopAsks
    )
  /** The other devices the balance lists; null: this browser's own keys are
   * being read. */
  const setOthers = (page: Page, keyIds: number[] | null) =>
    page.evaluate(
      (keyIds) =>
        (
          window as unknown as { setOthers(keyIds: number[] | null): void }
        ).setOthers(keyIds),
      keyIds
    )
  /** The button comes by itself, so it takes no press for a second. */
  const pressStop = async (root: Locator) => {
    await expect(stopButton(root)).toBeVisible()
    await root.page().waitForTimeout(SELF_CLOSE_HOLD_MS)
    await press(stopButton(root))
  }

  test('a passkey reader turns quick tips off on the other devices with one press', async ({
    page,
  }) => {
    await page.goto(`${OTHERS}&others=ok`)
    const root = page.locator('.qt-pocket:visible')
    await expect(otherDevices(root)).toContainText(
      'Another device may still be able to tip from this balance. Lost a phone? This stops it from tipping. To tip there again, sign in on it with your passkey.'
    )
    await expect(otherDevices(root)).not.toContainText(/wallet|network/i)
    await pressStop(root)
    await expect(stopSaid(root)).toHaveText(OTHERS_OFF)
    await expect(stopButton(root)).toHaveCount(0)
    await expect(otherDevices(root)).not.toContainText('Another device')
    expect(await stopAsks(page)).toEqual([[3, 5]])
    // This device's money is as it was, and nothing opened.
    await expect(digits(root, 'Ready to tip')).toHaveText('$4.00')
    await expect(page.getByRole('dialog', { name: /quick tips/i })).toHaveCount(
      0
    )
    // While the keys are read again, and with a new key there later.
    await setOthers(page, null)
    await expect(stopSaid(root)).toHaveText(OTHERS_OFF)
    await setOthers(page, [])
    await expect(stopSaid(root)).toHaveText(OTHERS_OFF)
    await setOthers(page, [7])
    await expect(stopButton(root)).toBeVisible()
    await expect(stopSaid(root)).toHaveText('')
    await pressStop(root)
    await expect(stopSaid(root)).toHaveText(OTHERS_OFF)
    expect(await stopAsks(page)).toEqual([[3, 5], [7]])
  })

  test('a second press while the other devices are turned off asks nothing more', async ({
    page,
  }) => {
    await page.goto(`${OTHERS}&others=slow`)
    const root = page.locator('.qt-pocket:visible')
    await pressStop(root)
    const busy = otherDevices(root).getByRole('button', {
      name: 'Stopping tips from other devices',
    })
    await expect(busy).toHaveAttribute('aria-busy', 'true')
    await busy.dispatchEvent('click')
    expect(await stopAsks(page)).toHaveLength(1)
    await expect(stopSaid(root)).toHaveText('')
    await page.evaluate(() =>
      (window as unknown as { answerStop(): void }).answerStop()
    )
    await expect(stopSaid(root)).toHaveText(OTHERS_OFF)
    expect(await stopAsks(page)).toHaveLength(1)
  })

  test('other devices that were not turned off are never said to be off', async ({
    page,
  }) => {
    await page.goto(`${OTHERS}&others=none`)
    const root = page.locator('.qt-pocket:visible')
    await pressStop(root)
    await expect(stopSaid(root)).toHaveText(
      'No answer came, so other devices may still be able to tip. Try again.'
    )
    await expect(stopButton(root)).toBeVisible()
    // The balance shows later that it was turned off after all.
    await setOthers(page, [])
    await expect(stopSaid(root)).toHaveText(OTHERS_OFF)

    // One of two is refused: the next press names that one alone.
    await page.goto(`${OTHERS}&others=refused`)
    await pressStop(root)
    await expect(stopSaid(root)).toHaveText(
      'Other devices can still tip. Try again.'
    )
    await press(stopButton(root))
    await expect.poll(() => stopAsks(page)).toEqual([[3, 5], [5]])
  })

  test('a press the moment another device is found turns nothing off', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto(`${OTHERS}&others=ok`)
    const root = page.locator('.qt-pocket:visible')
    await expect(stopButton(root)).toBeVisible()
    await setOthers(page, [])
    await expect(stopButton(root)).toHaveCount(0)
    // The page's clock stands, so each press is at its own time.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
    await setOthers(page, [7])
    await press(stopButton(root))
    await page.clock.runFor(SELF_CLOSE_HOLD_MS - 100)
    await press(stopButton(root))
    expect(await stopAsks(page)).toEqual([])
    await page.clock.runFor(100)
    await press(stopButton(root))
    expect(await stopAsks(page)).toEqual([[7]])
  })

  test('where no other device can tip, or nothing is left to tip, nothing on the page names one', async ({
    page,
  }) => {
    for (const url of [
      OTHERS,
      '/pocket?scenario=practice-spent&role=reader&passkey&others=ok',
    ]) {
      await page.goto(url)
      const root = page.locator('.qt-pocket:visible')
      await expect(root).toContainText('Adding your own money comes later.')
      await expect(otherDevices(root), url).toHaveCount(0)
      await expect(root, url).not.toContainText(/another device/i)
    }
  })

  for (const scale of [100, 200])
    for (const [font, wideFont] of FONTS)
      test(`at ${scale}% text in ${font} the press for the other devices and its answers are whole at 320 and 375`, async ({
        page,
      }) => {
        // The widths are set here: one phone project of each browser.
        test.skip(
          !test.info().project.name.endsWith('-390'),
          'one project per browser'
        )
        await page.addInitScript((scale) => {
          document.addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = `${scale}%`
          })
        }, scale)
        for (const width of [320, 375])
          for (const answer of ['ok', 'none', 'refused']) {
            const at = `${answer} at ${width}`
            await page.setViewportSize({ width, height: 844 })
            await page.goto(`${OTHERS}&others=${answer}`)
            if (wideFont) await setInAWideFont(page)
            const root = page.locator('.qt-pocket:visible')
            await expect(stopButton(root), at).toBeVisible()
            await settled(page)
            const whole = async (when: string) => {
              expect(
                await brokenOrWide(otherDevices(root)),
                `${at}, ${when}`
              ).toEqual([])
              expect(await pastTheEdge(page), `${at}, ${when}`).toEqual([])
            }
            await whole('the press')
            // By keyboard: the answer takes the focus of a press that goes.
            await page.waitForTimeout(SELF_CLOSE_HOLD_MS)
            await stopButton(root).focus()
            await page.keyboard.press('Enter')
            await expect(stopSaid(root), at).not.toHaveText('')
            await expect(
              answer === 'ok' ? stopSaid(root) : stopButton(root),
              at
            ).toBeFocused()
            await whole('its answer')
          }
      })

  for (const scale of [100, 200])
    for (const [font, wideFont] of FONTS)
      test(`at ${scale}% text in ${font} the line under a passkey reader’s money stays whole at 320 and 375`, async ({
        page,
      }) => {
        // The widths are set here: one phone project of each browser.
        test.skip(
          !test.info().project.name.endsWith('-390'),
          'one project per browser'
        )
        await page.addInitScript((scale) => {
          document.addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = `${scale}%`
          })
        }, scale)
        for (const scenario of [
          'practice',
          'practice-spent',
          'ready&role=reader&passkey',
        ])
          for (const width of [320, 375]) {
            const at = `${scenario} at ${width}`
            await page.setViewportSize({ width, height: 844 })
            await page.goto(`/pocket?scenario=${scenario}`)
            if (wideFont) await setInAWideFont(page)
            const line = page
              .locator('.qt-pocket:visible')
              .getByText(
                'Adding your own money comes later. Stellar testnet. No cash value.'
              )
            await expect(line, at).toBeVisible()
            await settled(page)
            // Width alone: a font's tall line box is not a broken word.
            expect(await brokenOrWide(line), at).toEqual([])
            expect(await pastTheEdge(page), at).toEqual([])
          }
      })

  test('says how money arrives today, at any balance, and promises no practice money', async ({
    page,
  }) => {
    for (const scenario of ['ready', 'none', 'empty', 'no-price']) {
      await page.goto(`/pocket?scenario=${scenario}`)
      const root = page.locator('.qt-pocket:visible')
      await expect(root).toContainText(
        'Money comes from a Stellar testnet wallet.'
      )
      await expect(
        root.getByRole('link', { name: 'Add testnet money' })
      ).toHaveAttribute('href', '/pocket')
      await expect(
        root.locator('a[href="/dashboard/tab"]'),
        scenario
      ).toHaveCount(0)
      // No line speaks of practice money; the testnet line says once that
      // tips have no cash value.
      const text = await root.innerText()
      expect(text, scenario).not.toMatch(/practice money/i)
      expect(text.match(/Tips have no cash value\./g), scenario).toHaveLength(1)
    }
  })

  test('Add testnet money on the balance opens the sheet and stays on the page', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=empty&role=reader')
    const add = page
      .locator('.qt-pocket:visible')
      .getByRole('link', { name: 'Add testnet money' })
    await expect(add).toBeVisible()
    const stay = await stayingPut(page)
    await press(add)
    await expect(page.getByRole('dialog', { name: 'Add money' })).toBeVisible()
    await stay()
  })

  test('Tips to you and Your tips are two labelled lists', async ({ page }) => {
    await page.goto('/pocket?scenario=ready')
    const titles = page.locator('.qt-pocket__list-title')
    await expect(titles).toHaveText(['Tips to you', 'Your tips'])
    await expect(page.locator('[data-role="reader"] > li')).toHaveCount(3)
    await expect(page.locator('[data-role="writer"] > li')).toHaveCount(3)
    await expect(
      page.locator('[data-role="reader"] .qt-money__digits').first()
    ).toHaveText('−$0.10')
  })

  test('a writer with nothing yet sees one plain line', async ({ page }) => {
    await page.goto('/pocket?scenario=empty&role=writer')
    const earn = page.locator('.qt-pocket__earn')
    await expect(earn).toContainText(
      'No earnings yet. Tips on your writing show up here, and you keep 97.5% of each.'
    )
    await expect(earn.locator('.qt-money')).toHaveCount(0)
  })

  test('the 97.5% is read with the testnet line right under it, said once on the screen', async ({
    page,
  }) => {
    for (const scenario of ['ready', 'empty']) {
      await page.goto(`/pocket?scenario=${scenario}&role=writer`)
      const root = page.locator('.qt-pocket:visible')
      await expect(
        root.locator('.qt-pocket__earn .qt-pocket__share')
      ).toHaveText(
        /97\.5% of (every tip|each)\.\s*Quilltip runs on Stellar testnet\. Tips have no cash value\.$/
      )
      await expect(root.locator('.qt-testnet')).toHaveCount(1)
    }
    // No earnings: the line keeps its place at the foot.
    await page.goto('/pocket?scenario=ready&role=reader')
    const reader = page.locator('.qt-pocket:visible')
    await expect(reader.locator('.qt-testnet')).toHaveCount(1)
    await expect(reader.locator('.qt-pocket__share')).toHaveCount(0)
  })

  test('a person who only reads sees no earnings', async ({ page }) => {
    await page.goto('/pocket?scenario=ready&role=reader')
    await drawn(page)
    await expect(
      page.getByRole('heading', { name: 'Your earnings' })
    ).toHaveCount(0)
    await expect(page.locator('.qt-pocket__rows > li')).toHaveCount(3)
  })

  test('writer figures carry "≈" and the section line only when converted', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=writer&writer-converted')
    const root = page.locator('.qt-pocket:visible')
    await expect(digits(root, 'Arrived')).toHaveText('≈$0.68')
    await expect(root.getByText('Paid to your wallet')).toHaveCount(0)
    await expect(root).toContainText(
      'Held in Lumens. Figures move with the price; each tip below shows its dollars at the time.'
    )
    // Rows stay exact: the share at the time of the tip.
    await expect(
      root.locator('.qt-pocket__rows .qt-money__digits').first()
    ).toHaveText('+$0.0975')
  })

  test('pending stays apart from available while settlement lags', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=lagging&role=writer')
    const root = page.locator('.qt-pocket:visible')
    await expect(digits(root, 'On its way')).toHaveText('$0.0975')
    await expect(digits(root, 'Arrived')).toHaveCount(0)
  })

  test('the converted figure opens the exact token amount', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready')
    const figure = page.getByRole('button', { name: /Show the exact amount/ })
    await expect(figure).toContainText('Ready to tip')
    await figure.focus()
    await press(figure)
    const sheet = page.getByRole('dialog', { name: 'Exact amount' })
    await expect(sheet).toBeVisible()
    await expect(sheet.locator('.qt-pocket__token-figure')).toHaveText(
      /^[\d,]+\.\d+ XLM$/
    )
    await expect(sheet).toContainText('Your balance is held in Lumens.')
    await expect(sheet).toContainText('At today’s price of $0.1273')
    await expect(sheet).toContainText('Tips are sent in dollars.')
    await page.keyboard.press('Escape')
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.activeElement?.classList.contains('qt-pocket__figure-button')
        )
      )
      .toBe(true)
  })

  test('with no price, the balance is the token amount and no dollar value', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=no-price')
    const spend = page.locator('.qt-pocket__spend')
    await expect(spend.locator('.qt-pocket__token-figure')).toHaveText(
      /^[\d,]+(\.\d+)? XLM$/
    )
    await expect(spend.locator('.qt-money__label')).toHaveText('Ready to tip')
    await expect(spend).toContainText(
      'Dollar amounts are not available right now, so tipping is paused.'
    )
    // Never a dollar figure for it, zero or converted, and nothing to open.
    expect(await spend.textContent()).not.toMatch(/\$|≈/)
    await expect(
      page.getByRole('button', { name: /Show the exact amount/ })
    ).toHaveCount(0)
    await expect(spend.locator('[data-skeleton]')).toHaveCount(0)
  })

  test('with no price, a passkey account reads no token figure; the exact amount is one tap away', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=no-price&passkey')
    const spend = page.locator('.qt-pocket__spend')
    await expect(spend).toContainText('Dollar value not known')
    await expect(spend.locator('.qt-money__label')).toHaveText('Ready to tip')
    await expect(spend).toContainText(
      'Dollar amounts are not available right now, so tipping is paused.'
    )
    expect(await spend.textContent()).not.toMatch(/XLM|Lumens|wallet|\$|≈/)
    await press(page.getByRole('button', { name: /Show the exact amount/ }))
    const sheet = page.getByRole('dialog', { name: 'Exact amount' })
    await expect(sheet.locator('.qt-pocket__token-figure')).toHaveText(
      /^[\d,]+(\.\d+)? XLM$/
    )
    // With no dollar figure on the page, the sheet explains none.
    await expect(sheet).toContainText(
      'With no price known, it has no dollar figure now.'
    )
    await expect(sheet).not.toContainText('moves with the price')
  })

  test('with no price, while the account kind loads, the figure reads no dollar value and no token figure', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=no-price&passkey=loading')
    const spend = page.locator('.qt-pocket__spend')
    await expect(spend).toContainText('Dollar value not known')
    await expect(spend.locator('.qt-money__label')).toHaveText('Ready to tip')
    await expect(spend.locator('.qt-pocket__token-balance')).toHaveCount(0)
    expect(await spend.textContent()).not.toMatch(/XLM|Lumens/)
  })

  test('an exact balance is not a button and says nothing about prices', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=none')
    await drawn(page)
    await expect(
      page.getByRole('button', { name: /Show the exact amount/ })
    ).toHaveCount(0)
    await expect(page.locator('.qt-pocket:visible')).not.toContainText(
      'Held in Lumens'
    )
  })

  test('a tip sent elsewhere shows once, and once after a reload', async ({
    page,
    context,
  }) => {
    await page.goto('/pocket?scenario=ready')
    const elsewhere = await context.newPage()
    await elsewhere.goto('/elsewhere')
    await elsewhere.getByRole('button', { name: /Send a 25¢ tip/ }).click()
    const row = page.locator('[data-request="request-elsewhere"]')
    await expect(row).toHaveCount(1)
    await page.reload()
    await expect(row).toHaveCount(1)
    await expect(page.locator('.qt-pocket__rows > li')).toHaveCount(7)
    await page.goto('/?scenario=ready')
    await openFromBar(page)
    await expect(
      pocket(page).locator('[data-request="request-elsewhere"]')
    ).toHaveCount(1)
  })
})

/**
 * Marks the page before a press; the returned check fails if the press
 * navigated: a full load drops the mark, and a client-side one changes the
 * address (to `/pocket` with no query). Opening a sheet adds a history
 * entry by design (Back closes it), so the entry count says nothing here.
 */
async function stayingPut(page: Page) {
  const url = page.url()
  await page.evaluate(() => {
    ;(window as unknown as { __stay?: true }).__stay = true
  })
  return async () => {
    expect(page.url()).toBe(url)
    expect(
      await page.evaluate(
        () => (window as unknown as { __stay?: true }).__stay === true
      )
    ).toBe(true)
  }
}

/** Opens Add money the way the tip bar does: a tip the balance cannot cover. */
async function openAddMoney(page: Page) {
  const tip = page.locator('[data-fixture="needs-funds"]')
  await tip.focus()
  await press(tip)
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $1.00' })
  await expect(sheet).toBeVisible()
  await settled(page)
  return sheet
}

test.describe('a balance being withdrawn', () => {
  // A fixed time, so the day the fixture estimates is known: two days of
  // ledgers after it (e2e/fixtures/pocket/closingSessions.ts).
  const AT = new Date('2026-12-21T12:00:00')
  const DAY_MS = 86_400_000
  const WEEKDAY =
    /\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/

  /** The closing lines under the figure. */
  const notice = (root: Locator) => root.locator('.qt-pocket__closing')

  /** The day as the money layer writes it, in this browser's locale. */
  const dayIn = (page: Page, at: number) =>
    page.evaluate(
      (ms) =>
        new Intl.DateTimeFormat(undefined, {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
        }).format(new Date(ms)),
      at
    )

  test('a closing balance says the day it unlocks', async ({ page }) => {
    await page.clock.setFixedTime(AT)
    await page.goto('/pocket?scenario=closing')
    const root = page.locator('.qt-pocket:visible')
    const day = await dayIn(page, AT.getTime() + 2 * DAY_MS)
    await expect(notice(root).locator('.qt-pocket__closing-title')).toHaveText(
      `Unlocks around ${day}`
    )
    await expect(notice(root).locator('.qt-pocket__fine')).toHaveText(
      'Your balance is being withdrawn. The day is an estimate from Stellar testnet ledgers. Tipping is paused until the withdrawal ends. Adding money cancels the withdrawal.'
    )
    // How much comes back, never offered as ready to tip.
    await expect(digits(root, 'Comes back to you')).toHaveText('≈$2.54')
    await expect(root.getByText('Ready to tip')).toHaveCount(0)
    await expect(root).toContainText(
      'Stellar testnet. Tips have no cash value.'
    )
  })

  test('an overdue unlock says soon, never a past date', async ({ page }) => {
    await page.clock.setFixedTime(AT)
    await page.goto('/pocket?scenario=closing-overdue')
    const root = page.locator('.qt-pocket:visible')
    await expect(notice(root).locator('.qt-pocket__closing-title')).toHaveText(
      'Unlocks soon'
    )
    // The estimate (two days ago) is never shown, nor any other day.
    const past = await dayIn(page, AT.getTime() - 2 * DAY_MS)
    await expect(root).not.toContainText(past)
    expect(await notice(root).innerText()).not.toMatch(WEEKDAY)
    await expect(notice(root).locator('.qt-pocket__fine')).toHaveText(
      'Your balance is being withdrawn. The estimated day has passed. It unlocks as soon as Stellar testnet confirms the wait is over. Tipping is paused until the withdrawal ends. Adding money cancels the withdrawal.'
    )
  })

  test('an answer without the unlock ledger says the 3-day wait, never a day', async ({
    page,
  }) => {
    await page.clock.setFixedTime(AT)
    await page.goto('/pocket?scenario=closing-no-day')
    const root = page.locator('.qt-pocket:visible')
    await expect(notice(root).locator('.qt-pocket__closing-title')).toHaveText(
      'Unlocks about 3 days after the withdrawal started'
    )
    await expect(notice(root).locator('.qt-pocket__fine')).toHaveText(
      'Your balance is being withdrawn. Tipping is paused until the withdrawal ends. Adding money cancels the withdrawal.'
    )
    expect(await notice(root).innerText()).not.toMatch(WEEKDAY)
    await expect(digits(root, 'Comes back to you')).toHaveText('≈$2.54')
  })

  test('an unlocked balance says it can be withdrawn', async ({ page }) => {
    await page.goto('/pocket?scenario=closing-ready')
    const root = page.locator('.qt-pocket:visible')
    await expect(notice(root).locator('.qt-pocket__closing-title')).toHaveText(
      'Unlocked'
    )
    await expect(notice(root).locator('.qt-pocket__fine')).toHaveText(
      'Your balance can now be withdrawn to your wallet. Tipping stays paused. Adding money cancels the withdrawal.'
    )
    expect(await notice(root).innerText()).not.toMatch(WEEKDAY)
    await expect(digits(root, 'Comes back to you')).toHaveText('≈$2.54')
    // Its one control, under the words: the reader's own wallet signs.
    await expect(
      notice(root).getByRole('button', { name: 'Withdraw to your wallet' })
    ).toBeVisible()
    await expect(root.getByRole('button', { name: /Withdraw/ })).toHaveCount(1)
    // A passkey account is offered no wallet step, is told so, and is not
    // told to add money it cannot add.
    await page.goto('/pocket?scenario=closing-ready&passkey')
    const passkeyRoot = page.locator('.qt-pocket:visible')
    await expect(passkeyRoot.locator('.qt-pocket__closing-title')).toHaveText(
      'Unlocked'
    )
    await expect(notice(passkeyRoot).locator('.qt-pocket__fine')).toHaveText(
      'Your balance has unlocked. Withdrawing or ending it is not offered for a passkey account here, so tipping stays paused.'
    )
    await expect(
      passkeyRoot.getByRole('button', { name: /Withdraw|End the withdrawal/ })
    ).toHaveCount(0)
    await expect(passkeyRoot).not.toContainText(/Adding money|comes later/)
  })

  for (const scale of [100, 200])
    for (const [font, setFonts] of FONTS_WITH_AMOUNTS)
      test(`at ${scale}% text in ${font} every closing form stays whole at 320, 375 and 1440`, async ({
        page,
      }) => {
        // The widths are set here: one phone project of each browser.
        test.skip(
          !test.info().project.name.endsWith('-390'),
          'one project per browser'
        )
        await page.clock.setFixedTime(AT)
        await page.addInitScript((scale) => {
          document.addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = `${scale}%`
          })
        }, scale)
        for (const scenario of [
          'closing',
          'closing-overdue',
          'closing-ready',
          'closing-no-day',
          'closing-ready-both',
          'closing-ready-practice',
          'closing-ready-empty',
          'closing-ready-practice-spent',
        ])
          for (const width of [320, 375, 1440]) {
            const at = `${scenario} at ${width}`
            await page.setViewportSize({ width, height: 844 })
            await page.goto(`/pocket?scenario=${scenario}`)
            await setFonts(page)
            const root = page.locator('.qt-pocket:visible')
            await expect(notice(root), at).toBeVisible()
            await settled(page)
            expect(await notWhole(notice(root)), at).toEqual([])
            const figure = root.locator('.qt-pocket__spend .qt-money').first()
            expect(
              await notWhole(figure.locator('.qt-money__digits')),
              at
            ).toEqual([])
            expect(await pastTheEdge(page), at).toEqual([])
          }
      })

  test('no quick tips while closing', async ({ page }) => {
    // The same reader with an open balance has them.
    await page.goto('/pocket?scenario=ready&role=reader')
    await expect(
      page.locator('.qt-pocket:visible').getByRole('region', {
        name: 'Quick tips',
      })
    ).toBeVisible()
    for (const scenario of [
      'closing',
      'closing-overdue',
      'closing-ready',
      'closing-no-day',
    ]) {
      await page.goto(`/pocket?scenario=${scenario}`)
      const root = page.locator('.qt-pocket:visible')
      await expect(
        notice(root).locator('.qt-pocket__closing-title'),
        scenario
      ).toBeVisible()
      await expect(
        root.getByRole('region', { name: 'Quick tips' }),
        scenario
      ).toHaveCount(0)
      await expect(root, scenario).not.toContainText('Quick tips')
    }
  })
})

/** Words broken over two lines, or wider than the sheet. Across, not
 * down: a long sheet scrolls, and a line's glyphs may rise a pixel above
 * a box whose top it touches. */
const brokenOrWide = (root: Locator) =>
  root.evaluate((el) => {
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

/** The large amounts that run past their own section of the balance. The page
 * has a margin beside it, so its edge does not tell. */
const pastTheirSection = (root: Locator) =>
  root.evaluate((el) =>
    [
      ...el.querySelectorAll(
        '.qt-money__digits, .qt-pocket__token-figure, .qt-pocket__withdraw-words'
      ),
    ].flatMap((amount) => {
      const section = amount.closest('.qt-pocket__spend, .qt-pocket__earn')
      return section &&
        amount.checkVisibility() &&
        amount.getBoundingClientRect().right >
          section.getBoundingClientRect().right + 0.5
        ? [amount.textContent]
        : []
    })
  )

/** What is on its way, drawn larger than what can be withdrawn now. */
const largerThanReady = (root: Locator) =>
  root.evaluate((el) => {
    const size = (selector: string) => {
      const amount = el.querySelector(`.qt-pocket__earn ${selector}`)
      return amount ? parseFloat(getComputedStyle(amount).fontSize) : null
    }
    const pending = size('.qt-money[data-size="pending"] .qt-money__digits')
    const ready =
      size('.qt-pocket__token-figure') ??
      size('.qt-money:not([data-size="pending"]) .qt-money__digits')
    return pending !== null && ready !== null && pending > ready
      ? `${pending} px over ${ready} px`
      : null
  })

test('a first tip saved, not sent, stands where the balance would: no $0, and one press shows it', async ({
  page,
}, info) => {
  await page.goto('/pocket?scenario=none&role=reader&passkey&saved-tip')
  const spend = page.locator('.qt-pocket:visible .qt-pocket__spend')
  await expect(spend).toContainText('Saved, not sent')
  await expect(spend).toContainText(
    'Your first tip: $1 to Wen Hsu for “The ledger my grandmother kept”. Your practice money comes with it.'
  )
  await expect(spend).not.toContainText('$0')
  // The page's one testnet line is in view with the amount.
  const testnet = page.locator('.qt-pocket:visible .qt-testnet')
  await expect(testnet).toHaveCount(1)
  await expect(testnet).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('saved-tip.png') })
  await press(spend.getByRole('button', { name: 'See your saved tip' }))
  const shown = page.getByRole('dialog', { name: 'Saved, not sent' })
  await expect(shown).toContainText('After that, or if you sign out here')
  await expect(
    shown.getByRole('button', { name: 'Drop this tip' })
  ).toBeVisible()
  await expect(shown.locator('.qt-testnet')).toHaveText(
    'Quilltip runs on Stellar testnet. Tips have no cash value.'
  )
  await expect(shown.locator('.qt-testnet')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('saved-tip-sheet.png') })
  // Sent meanwhile: the sheet closes, and that is said once.
  await page.evaluate(() =>
    (window as unknown as { endSavedTip: () => void }).endSavedTip()
  )
  await expect(shown).toBeHidden()
  await expect(
    page.getByText('Your saved $1 tip to Wen Hsu was sent.').first()
  ).toBeVisible()
  await expect(spend).not.toContainText('Saved, not sent')
})

for (const [font, setFonts] of FONTS_WITH_AMOUNTS)
  test(`at 200% text in ${font} every word and amount of the balance page stays whole at 320 and 375`, async ({
    page,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%'
      })
    })
    for (const scenario of [
      // No money, some money, and more digits than usual.
      'none',
      // A first tip saved, not sent, and nothing else to tip with.
      'none&role=reader&passkey&saved-tip',
      // An account that did not open, and how it stands.
      'none&role=reader&account=ended&gift-sent',
      'none&role=reader&account=trying&gift-sent',
      'none&role=reader&account=ended&first',
      'none&role=reader&account=waits&gift-sent',
      'empty',
      'ready',
      'ready&role=reader',
      'practice-and-own',
      'awkward',
      'lagging',
      'writer-zero',
      // A withdrawal under way, and one that can be made now.
      'closing',
      'closing-ready',
      'closing-ready-practice',
      'closing-ready-empty',
      // An amount in XLM: what is ready to tip, and what is ready to withdraw.
      'no-price',
      'ready&role=writer&withdraw=long&ready=1199484795',
      // Earnings with five places after the point, here and on their way.
      'ready&role=writer&cents=25&on-its-way=24.375',
      // Words where an amount goes: payments, or only the earnings, do not
      // answer, or the money layer is not connected.
      'unavailable',
      'ready&earnings=unavailable',
      'ready&unwired',
      'no-price&unwired',
    ]) {
      await page.setViewportSize({ width: 320, height: 844 })
      await page.goto(`/pocket?scenario=${scenario}`)
      await setFonts(page)
      const root = page.locator('.qt-pocket:visible')
      await expect(root.locator('.qt-pocket__spend')).toBeVisible()
      for (const width of [320, 375]) {
        await page.setViewportSize({ width, height: 844 })
        await settled(page)
        const at = `${scenario} at ${width}`
        expect.soft(await unreadableWords(root), at).toEqual([])
        expect.soft(await pastTheirSection(root), at).toEqual([])
        expect.soft(await largerThanReady(root), at).toBeNull()
      }
    }
  })

for (const [font, setFonts] of FONTS_WITH_AMOUNTS)
  test(`at 200% text in ${font} the words for a balance that did not load stay whole at 320 and 375`, async ({
    page,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%'
      })
    })
    await page.setViewportSize({ width: 320, height: 844 })
    await page.goto('/pocket?page=fails')
    await setFonts(page)
    const notice = page
      .locator('.qt-notice')
      .filter({ hasText: 'The balance did not load' })
    await expect(
      notice.getByRole('button', { name: 'Try again' })
    ).toBeVisible()
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 844 })
      await settled(page)
      expect.soft(await unreadableWords(notice), `at ${width}`).toEqual([])
    }
  })

for (const [font, setFonts] of FONTS_WITH_AMOUNTS)
  test(`at 200% text in ${font} a receipt and the earnings Withdraw sheet keep every amount whole at 320, 375 and 390`, async ({
    page,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%'
      })
    })
    /** Every word of the open sheet, and its amount clear of the border
     * around it. */
    const whole = async (part: Locator, amount: Locator, what: string) => {
      await expect(amount, what).toBeVisible()
      await setFonts(page)
      for (const width of [320, 375, 390]) {
        await page.setViewportSize({ width, height: 844 })
        await settled(page)
        const at = `${what} at ${width}`
        expect.soft(await unreadableWords(part), at).toEqual([])
        const room = await amount.evaluate((el) => {
          const box = el.closest('.qt-pocket__slip, .qt-pocket__sheet')!
          const { paddingRight, borderRightWidth } = getComputedStyle(box)
          return (
            box.getBoundingClientRect().right -
            parseFloat(paddingRight) -
            parseFloat(borderRightWidth) -
            el.getBoundingClientRect().right
          )
        })
        expect
          .soft(room, `${at}: the amount in its box`)
          .toBeGreaterThanOrEqual(-0.5)
      }
    }
    const root = page.locator('.qt-pocket:visible')
    // Shares of four, five and three places after the point, and a larger tip.
    for (const [cents, tip, share] of [
      [70, '$0.70', '$0.6825'],
      [25, '$0.25', '$0.24375'],
      [100, '$1.00', '$0.975'],
      [1250, '$12.50', '$12.1875'],
    ] as const) {
      for (const role of ['writer', 'reader'] as const) {
        const amount = role === 'writer' ? share : tip
        await page.goto(`/pocket?scenario=ready&role=${role}&cents=${cents}`)
        await press(root.locator('.qt-activity__link'))
        const receipt = page.locator('.qt-pocket__receipt')
        const figure = receipt.locator('.qt-money__digits').first()
        await expect(figure).toHaveText(amount)
        await whole(receipt, figure, `the ${role}’s receipt of ${amount}`)
      }
      await page.goto(
        `/pocket?scenario=ready&role=writer&cents=${cents}&withdraw=ready`
      )
      await press(root.getByRole('button', { name: `Withdraw ${share}` }))
      const sheet = page.locator('.qt-pocket__sheet')
      await whole(
        sheet,
        sheet.locator('.qt-money__digits'),
        `the Withdraw sheet for ${share}`
      )
    }
    // An amount that "Your earnings" has no dollars for is stated in lumens.
    await page.goto(
      '/pocket?scenario=ready&role=writer&withdraw=long&ready=1199484795'
    )
    await press(root.getByRole('button', { name: 'Withdraw 119.9484795 XLM' }))
    const sheet = page.locator('.qt-pocket__sheet')
    await whole(
      sheet,
      sheet.locator('.qt-pocket__token-figure'),
      'the Withdraw sheet for 119.9484795 XLM'
    )
    // The exact amount behind a converted balance of over a thousand dollars.
    await page.goto('/pocket?scenario=awkward&role=reader')
    await press(root.locator('.qt-pocket__figure-button'))
    const exact = page.locator('.qt-pocket__sheet')
    await whole(
      exact,
      exact.locator('.qt-pocket__token-figure'),
      'the exact amount of a large balance'
    )
  })

/** Whether the whole of `target` shows: inside the visible area and inside
 * every box around it that clips (the sheet's body, its panel). */
const wholeInView = (target: Locator) =>
  target.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const view = window.visualViewport
    const edges = [
      {
        top: view?.offsetTop ?? 0,
        bottom: (view?.offsetTop ?? 0) + (view?.height ?? innerHeight),
      },
    ]
    for (let up = el.parentElement; up; up = up.parentElement)
      if (getComputedStyle(up).overflowY !== 'visible')
        edges.push(up.getBoundingClientRect())
    return edges.every(
      (edge) => box.top >= edge.top - 0.5 && box.bottom <= edge.bottom + 0.5
    )
  })

// Safari's Page Zoom at 200% on an iPhone 17, an iPhone SE and an iPhone
// 17 on its side, then a phone at 100%.
for (const view of [
  { width: 201, height: 357 },
  { width: 188, height: 277 },
  { width: 406, height: 146 },
  { width: 390, height: 844 },
])
  for (const by of ['a tap', 'a key'] as const)
    test(`opened by ${by} at ${view.width} by ${view.height}, the Withdraw sheet shows its amount first, and Tab brings its button whole into view`, async ({
      page,
      browserName,
    }) => {
      test.skip(
        !test.info().project.name.endsWith('-390'),
        'one project per browser'
      )
      await page.setViewportSize(view)
      await page.goto(
        '/pocket?scenario=ready&role=writer&cents=70&withdraw=ready'
      )
      const opener = page
        .locator('.qt-pocket:visible')
        .getByRole('button', { name: 'Withdraw $0.6825' })
      if (by === 'a tap') await press(opener)
      else {
        await opener.focus()
        await page.keyboard.press('Enter')
      }
      const sheet = page.getByRole('dialog', { name: 'Withdraw', exact: true })
      const button = sheet.locator('.qt-pocket__act button')
      await expect(button).toBeVisible()
      await settled(page)
      // The sheet's late parts (its body, the fit to the view) have landed.
      await page.waitForTimeout(700)
      const amount = sheet.locator('.qt-money__digits')
      expect(await wholeInView(amount), 'the amount, as it opens').toBe(true)
      // Focus is on the button only where it shows whole; else on the title.
      const shown = await wholeInView(button)
      await expect(
        shown ? button : sheet.locator('[data-modal-title]')
      ).toBeFocused()
      for (let i = 0; i < 8; i += 1) {
        if (await button.evaluate((el) => el === document.activeElement)) break
        await page.keyboard.press(tabKey(browserName))
      }
      await expect(button).toBeFocused()
      await settled(page)
      expect(await wholeInView(button), 'the button, after Tab').toBe(true)
    })

// On a slow connection the sheet opens before its code is there: its title
// has the focus, over a placeholder. The code that then comes leaves the
// focus, and so the top of the sheet, as they are.
for (const view of [
  { width: 201, height: 357 },
  { width: 188, height: 277 },
  { width: 406, height: 146 },
  { width: 390, height: 844 },
])
  test(`at ${view.width} by ${view.height}, a Withdraw sheet whose code comes late shows its amount first, and Tab brings its button whole into view`, async ({
    page,
    browserName,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    await page.setViewportSize(view)
    await page.goto(
      '/pocket?scenario=ready&role=writer&cents=70&withdraw=ready&late-sheet=withdraw'
    )
    await press(
      page
        .locator('.qt-pocket:visible')
        .getByRole('button', { name: 'Withdraw $0.6825' })
    )
    const sheet = page.getByRole('dialog', { name: 'Withdraw', exact: true })
    await expect(sheet.locator('.qt-sheet-loading')).toBeVisible()
    await settled(page)
    const title = sheet.locator('[data-modal-title]')
    await expect(title).toBeFocused()
    await page.evaluate(() =>
      (window as unknown as { answerSheet: () => void }).answerSheet()
    )
    const button = sheet.locator('.qt-pocket__act button')
    await expect(button).toBeVisible()
    await settled(page)
    await page.waitForTimeout(700)
    expect(
      await wholeInView(sheet.locator('.qt-money__digits')),
      'the amount, once the code came'
    ).toBe(true)
    await expect(title).toBeFocused()
    await page.keyboard.press(tabKey(browserName))
    await expect(button).toBeFocused()
    await settled(page)
    expect(await wholeInView(button), 'the button, after Tab').toBe(true)
  })

// A step's message taller than the sheet's body: at 320 with 200% text, and
// at Safari's Page Zoom at 200% on an iPhone SE.
for (const view of [
  { width: 320, height: 568, text: 200 },
  { width: 188, height: 277, text: 100 },
])
  test(`at ${view.width} by ${view.height} with ${view.text}% text, after a press the next step of Withdraw your balance shows from its first line`, async ({
    page,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    await page.setViewportSize(view)
    await page.goto('/pocket?start&role=reader&balance=20&connected')
    await page.evaluate((text) => {
      document.documentElement.style.fontSize = `${text}%`
    }, view.text)
    await press(
      page
        .locator('.qt-pocket:visible')
        .getByRole('button', { name: 'Start a withdrawal' })
    )
    const sheet = page.getByRole('dialog', { name: 'Withdraw your balance' })
    await settledPress(
      sheet.getByRole('button', { name: 'Start the withdrawal' })
    )
    await settled(page)
    await page.waitForTimeout(700)
    // The step's message holds the focus; its first line shows whole.
    const message = sheet.locator('.qt-modal__body [tabindex="-1"]:focus')
    await expect(message).toHaveCount(1)
    // The first word of the message, as drawn: its first line.
    const first = await message.evaluate((el) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        const text = t.textContent!
        const start = text.search(/\S/)
        if (start < 0 || !t.parentElement!.getClientRects().length) continue
        const word = document.createRange()
        word.setStart(t, start)
        word.setEnd(t, start + text.slice(start).search(/\s|$/))
        const box = word.getBoundingClientRect()
        const view = window.visualViewport!
        const edges = [
          { top: view.offsetTop, bottom: view.offsetTop + view.height },
        ]
        for (let up = t.parentElement; up; up = up.parentElement)
          if (getComputedStyle(up).overflowY !== 'visible')
            edges.push(up.getBoundingClientRect())
        return {
          text: text.trim().slice(0, 40),
          whole: edges.every(
            (edge) =>
              box.top >= edge.top - 0.5 && box.bottom <= edge.bottom + 0.5
          ),
        }
      }
      return { text: '', whole: false }
    })
    expect(first.text).not.toBe('')
    expect(first.whole, `"${first.text}", the first line of the step`).toBe(
      true
    )
  })

// The reader scrolls a sheet just opened; a later change of the view (a
// pan of the pinch-zoomed page, a resize) leaves that scroll.
for (const view of [
  { width: 320, height: 568, text: 200 },
  { width: 188, height: 277, text: 100 },
])
  test(`at ${view.width} by ${view.height} with ${view.text}% text, a change of the view keeps where the reader scrolled Withdraw your balance`, async ({
    page,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    await page.setViewportSize(view)
    await page.goto('/pocket?start&role=reader&balance=20&connected')
    await page.evaluate((text) => {
      document.documentElement.style.fontSize = `${text}%`
    }, view.text)
    await press(
      page
        .locator('.qt-pocket:visible')
        .getByRole('button', { name: 'Start a withdrawal' })
    )
    const sheet = page.getByRole('dialog', { name: 'Withdraw your balance' })
    await expect(
      sheet.getByRole('button', { name: 'Start the withdrawal' })
    ).toBeVisible()
    await settled(page)
    await page.waitForTimeout(300)
    // The part of the sheet that scrolls: its body, or its panel when the
    // sheet scrolls as one.
    const scroller = () =>
      page.evaluate(() =>
        [
          ...document.querySelectorAll<HTMLElement>(
            'dialog[open] .qt-modal__body, dialog[open] .qt-modal__panel'
          ),
        ].findIndex(
          (el) =>
            el.scrollHeight > el.clientHeight + 1 &&
            /auto|scroll/.test(getComputedStyle(el).overflowY)
        )
      )
    const at = (index: number) =>
      page.evaluate(
        (i) =>
          document.querySelectorAll<HTMLElement>(
            'dialog[open] .qt-modal__body, dialog[open] .qt-modal__panel'
          )[i]!.scrollTop,
        index
      )
    const index = await scroller()
    expect(index, 'a part of the sheet scrolls').toBeGreaterThanOrEqual(0)
    await page.evaluate((i) => {
      document.querySelectorAll<HTMLElement>(
        'dialog[open] .qt-modal__body, dialog[open] .qt-modal__panel'
      )[i]!.scrollTop = 1e5
    }, index)
    const reader = await at(index)
    expect(reader).toBeGreaterThan(0)
    for (const event of ['scroll', 'resize']) {
      await page.evaluate(
        (name) => window.visualViewport!.dispatchEvent(new Event(name)),
        event
      )
      await page.waitForTimeout(100)
      expect(await at(index), `after a ${event} of the view`).toBe(reader)
    }
    await expect(
      sheet.getByRole('button', { name: 'Start the withdrawal' })
    ).toBeVisible()
  })

/** The part of the open sheet that scrolls (its panel when the sheet
 * scrolls as one, else its body), and whether it is at its end. */
const sheetScroll = (page: Page) =>
  page.evaluate(() => {
    const dialog = document.querySelector('dialog[open]')!
    const whole = dialog.hasAttribute('data-whole')
    const part = dialog.querySelector<HTMLElement>(
      whole ? '.qt-modal__panel' : '.qt-modal__body'
    )!
    const max = part.scrollHeight - part.clientHeight
    return {
      whole,
      top: Math.round(part.scrollTop),
      max,
      end: max > 0 && part.scrollTop >= max - 1,
    }
  })

/** The reader scrolls the open sheet to its end. */
const toSheetEnd = (page: Page) =>
  page.evaluate(() => {
    const dialog = document.querySelector('dialog[open]')!
    dialog.querySelector<HTMLElement>(
      dialog.hasAttribute('data-whole') ? '.qt-modal__panel' : '.qt-modal__body'
    )!.scrollTop = 1e5
  })

/** What no scroll of the open sheet shows whole and uncovered: words of its
 * body, and the button named `name`. The sheet is left where that button
 * shows whole. A sheet longer than its place is one the reader can scroll. */
const outOfReach = (page: Page, name: string) =>
  page.evaluate((name) => {
    const dialog = document.querySelector('dialog[open]')!
    const body = dialog.querySelector<HTMLElement>('.qt-modal__body')!
    const part = dialog.hasAttribute('data-whole')
      ? dialog.querySelector<HTMLElement>('.qt-modal__panel')!
      : body
    if (
      part.scrollHeight > part.clientHeight + 1 &&
      !/auto|scroll/.test(getComputedStyle(part).overflowY)
    )
      return ['the sheet does not scroll']
    const button = [...body.querySelectorAll('button')].find(
      (one) => one.textContent === name
    )
    if (!button) return [`no button ${name}`]
    const words: Range[] = []
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    for (let text = walk.nextNode(); text; text = walk.nextNode()) {
      if (!text.parentElement!.checkVisibility()) continue
      for (const word of text.textContent!.matchAll(/[^\s…]+…?|…/g)) {
        const range = document.createRange()
        range.setStart(text, word.index!)
        range.setEnd(text, word.index! + word[0].length)
        words.push(range)
      }
    }
    const shows = (box: DOMRect, inside: Element) => {
      const edges = [{ top: 0, bottom: innerHeight }]
      for (let up = inside.parentElement; up; up = up.parentElement)
        if (getComputedStyle(up).overflowY !== 'visible')
          edges.push(up.getBoundingClientRect())
      const over = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2
      )
      return (
        edges.every(
          (edge) => box.top >= edge.top - 0.5 && box.bottom <= edge.bottom + 0.5
        ) && inside.contains(over)
      )
    }
    let left = words
    let place = -1
    for (let top = 0; ; top += 20) {
      part.scrollTop = top
      left = left.filter(
        (word) =>
          !shows(
            word.getBoundingClientRect(),
            word.startContainer.parentElement!
          )
      )
      if (place < 0 && shows(button.getBoundingClientRect(), button))
        place = part.scrollTop
      if (part.scrollTop < top) break
    }
    part.scrollTop = Math.max(place, 0)
    return [...left.map(String), ...(place < 0 ? [`the button ${name}`] : [])]
  }, name)

const openWithdrawYourBalance = async (page: Page) => {
  await page.goto('/pocket?start&role=reader&balance=20&connected')
  await press(
    page
      .locator('.qt-pocket:visible')
      .getByRole('button', { name: 'Start a withdrawal' })
  )
  const sheet = page.getByRole('dialog', { name: 'Withdraw your balance' })
  await expect(
    sheet.getByRole('button', { name: 'Start the withdrawal' })
  ).toBeVisible()
  await settled(page)
  await page.waitForTimeout(300)
}

/** The words of the open sheet's body that show whole now. With `mark`,
 * they are kept on the page and their count is returned; else the count of
 * those that showed whole when they were kept. */
const shownWords = (page: Page, mark: boolean) =>
  page.evaluate((mark) => {
    const kept = window as unknown as { shownWords?: Range[] }
    const body = document.querySelector('dialog[open] .qt-modal__body')!
    const view = window.visualViewport!
    const shown: Range[] = []
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    for (let text = walk.nextNode(); text; text = walk.nextNode()) {
      const edges = [
        { top: view.offsetTop, bottom: view.offsetTop + view.height },
      ]
      for (let up = text.parentElement; up; up = up.parentElement)
        if (getComputedStyle(up).overflowY !== 'visible')
          edges.push(up.getBoundingClientRect())
      for (const word of text.textContent!.matchAll(/\S+/g)) {
        const range = document.createRange()
        range.setStart(text, word.index!)
        range.setEnd(text, word.index! + word[0].length)
        const box = range.getBoundingClientRect()
        if (
          box.height > 0 &&
          edges.every(
            (edge) =>
              box.top >= edge.top - 0.5 && box.bottom <= edge.bottom + 0.5
          )
        )
          shown.push(range)
      }
    }
    if (mark) {
      kept.shownWords = shown
      return shown.length
    }
    return shown.filter((range) =>
      (kept.shownWords ?? []).some(
        (was) =>
          was.startContainer === range.startContainer &&
          was.startOffset === range.startOffset
      )
    ).length
  }, mark)

// A pinch of the page leaves part of the layout below what is visible, as
// a keyboard does; it is no keyboard. The sheet fits what is visible and
// gets shorter, its surface still reaches the foot of the layout (where
// Safari's bar floats), and its first shown line stays the first shown
// line: text that showed still shows, also where the pinch is deep enough
// that the sheet scrolls as one (5 at 402 by 680, 3 at 201 by 357).
// Zoomed out again, the reader is where they were. Chromium only:
// Playwright drives no pinch of the page in WebKit. Chromium on Linux does
// not zoom the page on a synthesized pinch: there the page's scale is set.
// The zoom out sets it everywhere, as a synthesized pinch out does not come
// back to 1.
for (const { width, height, scale, where, deep } of [
  { width: 402, height: 680, scale: 1.4, where: 'end', deep: false },
  { width: 402, height: 680, scale: 5, where: 'end', deep: true },
  { width: 201, height: 357, scale: 1.4, where: 'end', deep: false },
  { width: 201, height: 357, scale: 3, where: 'end', deep: true },
  { width: 201, height: 357, scale: 3, where: 'middle', deep: true },
] as const)
  test(`at ${width} by ${height}, in a pinch to ${scale} the sheet reaches the foot of the layout, and a reader at the ${where} of Withdraw your balance keeps the place`, async ({
    page,
  }) => {
    test.skip(
      test.info().project.name !== 'chromium-390',
      'Playwright drives a pinch of the page only in Chromium (CDP)'
    )
    await page.setViewportSize({ width, height })
    await openWithdrawYourBalance(page)
    if (where === 'end') await toSheetEnd(page)
    else
      await page.evaluate(() => {
        const body = document.querySelector<HTMLElement>(
          'dialog[open] .qt-modal__body'
        )!
        body.scrollTop = Math.round((body.scrollHeight - body.clientHeight) / 2)
      })
    await page.waitForTimeout(100)
    const before = await sheetScroll(page)
    expect(before.whole, 'the body scrolls, before the pinch').toBe(false)
    if (where === 'end')
      expect(before.end, 'at the end, before the pinch').toBe(true)
    else expect(before.top, 'in the middle').toBeGreaterThan(0)
    expect(await shownWords(page, true), 'words shown').toBeGreaterThan(0)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.synthesizePinchGesture', {
      x: Math.round(width / 2),
      // Lower down: at 201 by 357 a pinch at the middle of the view does
      // not zoom the page in Chromium.
      y: Math.round(height * 0.75),
      scaleFactor: scale,
      relativeSpeed: 800,
      gestureSourceType: 'touch',
    })
    await page.waitForTimeout(400)
    if ((await page.evaluate(() => window.visualViewport!.scale)) < 1.01) {
      await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: scale })
      await page.waitForTimeout(400)
    }
    // Just above the foot of the visible area and of the layout, the sheet
    // shows: the panel, or with the sheet whole the dialog's own fill (a
    // hit there is the dialog, as on the dimmed page, so its fill is
    // measured).
    const zoomed = await page.evaluate(() => {
      const view = window.visualViewport!
      const dialog = document.querySelector<HTMLElement>('dialog[open]')!
      const panel = dialog.querySelector('.qt-modal__panel')!
      const layout = document.documentElement.clientHeight
      const x = view.offsetLeft + view.width / 2
      const sheetAt = (y: number) =>
        !!document.elementFromPoint(x, y)?.closest('.qt-modal__panel')
      const fill = getComputedStyle(dialog, '::after')
      const box = dialog.getBoundingClientRect()
      return {
        scale: view.scale,
        layout,
        visibleFoot: sheetAt(view.offsetTop + view.height - 2),
        layoutFoot: dialog.hasAttribute('data-whole')
          ? fill.content !== 'none' &&
            box.bottom >= layout - 1 &&
            box.bottom - parseFloat(fill.height) <=
              panel.getBoundingClientRect().bottom + 1
          : sheetAt(layout - 2),
        dialogFoot: Math.round(box.bottom),
      }
    })
    expect(zoomed.scale, 'the page is zoomed in').toBeGreaterThan(1.01)
    expect(
      zoomed.visibleFoot,
      'the sheet at the foot of the visible area'
    ).toBe(true)
    expect(
      zoomed.layoutFoot,
      `the sheet at the foot of the layout (${zoomed.layout}; the dialog ends at ${zoomed.dialogFoot})`
    ).toBe(true)
    expect(
      (await sheetScroll(page)).whole,
      'the sheet scrolls as one, in the pinch'
    ).toBe(deep)
    expect(
      await shownWords(page, false),
      'words shown before the pinch that still show in it'
    ).toBeGreaterThan(0)
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
    await page.waitForTimeout(400)
    const after = await sheetScroll(page)
    expect(after.whole, 'the body scrolls, zoomed out again').toBe(false)
    if (where === 'end')
      expect(after.end, 'at the end, zoomed out again').toBe(true)
    else
      expect(
        Math.abs(after.top - before.top),
        `the scroll zoomed out again (${after.top} against ${before.top})`
      ).toBeLessThanOrEqual(2)
  })

// The phone turns: the text wraps anew, so the same scroll is another
// place. A reader at the end stays at the end on its side and upright
// again; a reader in the middle still sees some of the same text on its
// side, and upright again is back where they were. Safari's Page Zoom at
// 200% on an iPhone 17; on its side with its insets at that zoom (62 and
// 20 px, halved).
for (const where of ['end', 'middle'] as const)
  test(`at 201 by 357, a reader at the ${where} of Withdraw your balance keeps the place when the phone turns on its side and back`, async ({
    page,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    await page.setViewportSize({ width: 201, height: 357 })
    await openWithdrawYourBalance(page)
    if (where === 'end') await toSheetEnd(page)
    else
      await page.evaluate(() => {
        const dialog = document.querySelector('dialog[open]')!
        const part = dialog.querySelector<HTMLElement>(
          dialog.hasAttribute('data-whole')
            ? '.qt-modal__panel'
            : '.qt-modal__body'
        )!
        part.scrollTop = Math.round((part.scrollHeight - part.clientHeight) / 2)
      })
    await page.waitForTimeout(100)
    const upright = await sheetScroll(page)
    if (where === 'end')
      expect(upright, 'at the end, upright').toMatchObject({ end: true })
    else {
      expect(upright.top, 'in the middle, upright').toBeGreaterThan(0)
      expect(upright.end, 'in the middle, upright').toBe(false)
      expect(
        await shownWords(page, true),
        'words shown upright'
      ).toBeGreaterThan(0)
    }
    for (const [width, height, side] of [
      [406, 146, true],
      [201, 357, false],
    ] as const) {
      await page.evaluate((side) => {
        const root = document.documentElement.style
        for (const [name, px] of [
          ['--qt-safe-left', 31],
          ['--qt-safe-right', 31],
          ['--qt-safe-bottom', 10],
        ] as const)
          if (side) root.setProperty(name, `${px}px`)
          else root.removeProperty(name)
      }, side)
      await page.setViewportSize({ width, height })
      await settled(page)
      await page.waitForTimeout(300)
      const now = await sheetScroll(page)
      if (where === 'end')
        expect(now, `at the end, at ${width} by ${height}`).toMatchObject({
          end: true,
        })
      else if (side)
        expect(
          await shownWords(page, false),
          'words shown upright that still show on its side'
        ).toBeGreaterThan(0)
      else {
        expect(now.whole, 'the part that scrolls, upright again').toBe(
          upright.whole
        )
        expect(
          Math.abs(now.top - upright.top),
          `the scroll upright again (${now.top} against ${upright.top})`
        ).toBeLessThanOrEqual(2)
      }
    }
  })

// A screen reader moves focus with no key and no press in the page. A plain
// focus() scrolls the button into view by itself in Chromium; one that
// does not scroll leaves that to the sheet in both engines.
for (const scroll of [true, false])
  test(`at 188 by 277, focus moved to the Withdraw button with no key and no press${scroll ? '' : ' and no scroll'} stays there, whole in view, also after the view changes`, async ({
    page,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    await page.setViewportSize({ width: 188, height: 277 })
    await page.goto(
      '/pocket?scenario=ready&role=writer&cents=70&withdraw=ready'
    )
    await press(
      page
        .locator('.qt-pocket:visible')
        .getByRole('button', { name: 'Withdraw $0.6825' })
    )
    const sheet = page.getByRole('dialog', { name: 'Withdraw', exact: true })
    const button = sheet.locator('.qt-pocket__act button')
    await expect(button).toBeVisible()
    await settled(page)
    await page.waitForTimeout(700)
    await expect(sheet.locator('[data-modal-title]')).toBeFocused()
    await button.evaluate(
      (el, scroll) => (el as HTMLElement).focus({ preventScroll: !scroll }),
      scroll
    )
    await settled(page)
    await page.waitForTimeout(300)
    await expect(button).toBeFocused()
    expect(await wholeInView(button), 'the button, focused').toBe(true)
    // The phone turned on its side.
    await page.setViewportSize({ width: 277, height: 188 })
    await settled(page)
    await page.waitForTimeout(300)
    await expect(button).toBeFocused()
    expect(await wholeInView(button), 'the button, after the turn').toBe(true)
  })

for (const [font, wideFont] of FONTS)
  test(`in ${font} the Withdraw and Receipt sheets keep each word of their title whole beside the close button, at 200% text from 320 to 390 and at 200% Page Zoom (201 and 188)`, async ({
    page,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%'
      })
    })
    const root = page.locator('.qt-pocket:visible')
    const whole = async (title: string) => {
      const sheet = page.getByRole('dialog', { name: title, exact: true })
      await expect(sheet).toBeVisible()
      if (wideFont) await setInAWideFont(page)
      for (const view of SHEET_HEAD_VIEWS) {
        await showSheetHeadView(page, view)
        await settled(page)
        expect
          .soft(
            await sheetHeadFaults(sheet),
            `${title} at ${view.width}, ${view.text}% text`
          )
          .toEqual([])
      }
    }
    await page.goto(
      '/pocket?scenario=ready&role=writer&cents=70&withdraw=ready'
    )
    await press(root.getByRole('button', { name: 'Withdraw $0.6825' }))
    await whole('Withdraw')
    await showSheetHeadView(page, SHEET_HEAD_VIEWS[3])
    await page.goto('/pocket?scenario=ready&role=writer&cents=70')
    await press(root.locator('.qt-activity__link'))
    await whole('Receipt')
  })

for (const [font, wideFont] of FONTS)
  test(`the icon of the earnings Withdraw button stays beside a long amount at 320 in ${font}, and over it only at 200% text`, async ({
    page,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    await page.setViewportSize({ width: 320, height: 844 })
    for (const [units, amount] of [
      ['1199484795', '119.9484795 XLM'],
      ['12345678901', '1234.5678901 XLM'],
    ] as const) {
      await page.goto(
        `/pocket?scenario=ready&role=writer&withdraw=long&ready=${units}`
      )
      if (wideFont) await setInAWideFont(page)
      const button = page.getByRole('button', { name: `Withdraw ${amount}` })
      const boxes = async () => ({
        icon: (await button.locator('svg').boundingBox())!,
        words: (await button.locator('.qt-button__label').boundingBox())!,
      })
      await expect(button).toBeVisible()
      const beside = await boxes()
      expect(beside.icon.x + beside.icon.width, amount).toBeLessThanOrEqual(
        beside.words.x
      )
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%'
      })
      const over = await boxes()
      expect(over.icon.y + over.icon.height, amount).toBeLessThanOrEqual(
        over.words.y
      )
    }
  })

test.describe('withdrawing an unlocked balance to the wallet', () => {
  // The balance (20 XLM, unlocked) and the emulated wallet and network
  // (e2e/fixtures/add-money/emulated.ts, `?closing`) start alike; the
  // balance follows the emulated chain, so a withdrawal or a deposit that
  // ends it shows without a reload.
  const READY = '/pocket?scenario=closing-ready&closing&balance=20'
  const LABEL = 'Withdraw to your wallet'
  const TITLE = 'Withdraw your balance'

  const log = (page: Page) =>
    page.evaluate(() => window.__wallet.log) as Promise<{
      signed: string[]
      sent: string[]
    }>
  const answer = (page: Page, next: string) =>
    page.evaluate((n) => {
      ;(window.__wallet as { next: string }).next = n
    }, next)
  const root = (page: Page) => page.locator('.qt-pocket:visible')
  const sheetOf = (page: Page) => page.getByRole('dialog', { name: TITLE })

  async function openSheet(page: Page, query = '') {
    await page.goto(`${READY}${query}`)
    await press(root(page).getByRole('button', { name: LABEL }))
    const sheet = sheetOf(page)
    await expect(sheet).toBeVisible()
    return sheet
  }
  const withdrawButton = (sheet: Locator) =>
    sheet.getByRole('button', { name: 'Withdraw 20 XLM' })

  for (const open of [false, true])
    test(`another reader ${open ? 'while the wallet is open' : 'before the press'}: a new review, and nothing of the first is sent`, async ({
      page,
    }) => {
      const sheet = await openSheet(page, '&connected')
      if (open) {
        await answer(page, 'slow')
        await settledPress(withdrawButton(sheet))
      }
      // Another account, with its own wallet and 5 XLM less.
      await page.evaluate(() => window.__chain.move(-50_000_000, 'other'))
      await expect(
        sheet.getByRole('button', { name: 'Withdraw 15 XLM' })
      ).toBeVisible()
      await expect(sheet).not.toContainText('20 XLM')
      await expect(sheet.locator('.qt-add__facts')).toContainText('15 XLM')
      await expect(sheet.locator('.qt-add__facts')).toContainText('GDEF')
      if (open) await page.waitForTimeout(3500)
      // What the first reader’s wallet approved is dropped, never sent.
      expect((await log(page)).signed).toHaveLength(open ? 1 : 0)
      expect((await log(page)).sent).toEqual([])
      // The wallet connected here is not this reader’s: it is not asked.
      await settledPress(sheet.getByRole('button', { name: 'Withdraw 15 XLM' }))
      await expect(sheet.getByRole('button', { name: /Albedo/ })).toBeVisible()
      expect((await log(page)).signed).toHaveLength(open ? 1 : 0)
    })

  test('signed out before the press, and once it is sent: it says what is known, with a way to sign in', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await expect(withdrawButton(sheet)).toBeEnabled()
    await signedOut(page, true)
    await saysSignedOut(
      sheet,
      'You are signed out. Sign in to see your balance.'
    )
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
    // The same reader again: a new review, and it is sent this time.
    await signedOut(page, false)
    await expect(withdrawButton(sheet)).toBeEnabled()
    await page.evaluate(() => {
      window.__chain.holdPoll = true
    })
    await settledPress(withdrawButton(sheet))
    await expect.poll(async () => (await log(page)).sent).toHaveLength(1)
    await signedOut(page, true)
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toHaveText('Waiting for Stellar testnet to confirm.')
    // Past the pause before the held answer.
    await page.waitForTimeout(600)
    await page.evaluate(() => window.__chain.answerPoll())
    await saysSignedOut(
      sheet,
      'Stellar testnet confirmed it. Sign in to see your balance.'
    )
    expect((await log(page)).sent).toHaveLength(1)
  })

  test('a tip that settles while the wallets are listed: the smaller amount is reviewed again before an installed wallet is asked', async ({
    page,
  }) => {
    await page.goto(
      '/pocket?scenario=closing-ready&closing&balance=4&installed'
    )
    await press(root(page).getByRole('button', { name: LABEL }))
    const sheet = sheetOf(page)
    await settledPress(sheet.getByRole('button', { name: 'Withdraw 4 XLM' }))
    const installed = sheet.getByRole('button', { name: /Freighter/ })
    await expect(installed).toBeVisible()
    await page.evaluate(() => window.__chain.move(-10_000_000, 'same'))
    await settledPress(installed)
    const again = sheet.getByRole('button', { name: 'Withdraw 3 XLM' })
    await expect(again).toBeVisible()
    await expect(sheet.locator('.qt-add__facts')).toContainText('3 XLM')
    await expect(sheet).not.toContainText('Withdraw 4 XLM')
    await page.waitForTimeout(1500)
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
    await settledPress(again)
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Withdrawn. The money is in your wallet.')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw'],
      sent: ['withdraw'],
    })
  })

  test('the reader’s wallet signs, Withdrawn follows the balance read back, and the balance updates without a reload', async ({
    page,
  }) => {
    const sheet = await openSheet(page)
    // The review: how much, from where, to which wallet, the fee, testnet.
    await expect(sheet).toContainText('Withdraw 20 XLM to your wallet.')
    const facts = sheet.locator('.qt-add__facts')
    await expect(facts).toContainText('Amount')
    await expect(facts).toContainText('20 XLM')
    await expect(facts).toContainText('Your Quilltip balance')
    await expect(facts).toContainText('GABC')
    await expect(facts).toContainText('paid by your wallet')
    await expect(sheet).toContainText(
      'Your wallet asks you to approve it on Stellar testnet. Quilltip never holds your wallet’s keys.'
    )
    await expect(sheet).toContainText(
      'Quilltip runs on Stellar testnet. Tips have no cash value.'
    )
    // No wallet connected yet: the press connects one first.
    await settledPress(withdrawButton(sheet))
    await expect(
      sheet.getByRole('heading', {
        name: 'Withdraw to your Stellar testnet wallet',
      })
    ).toBeVisible()
    await settledPress(sheet.getByRole('button', { name: /Albedo/ }))
    // A web wallet opens a window, which needs a fresh press.
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toHaveText('Albedo is connected. Tap Withdraw to approve it there.')
    expect((await log(page)).signed).toEqual([])
    await settledPress(withdrawButton(sheet))
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Withdrawn. The money is in your wallet.')
    await expect(sheet).toContainText(
      'It went to your wallet GABC…WXYZ on Stellar testnet.'
    )
    await expect(sheet).toContainText('Your Quilltip balance is empty now.')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw'],
      sent: ['withdraw'],
    })
    // Behind the sheet the balance already reads it.
    await settledPress(sheet.getByRole('button', { name: 'Done' }))
    await expect(sheet).toHaveCount(0)
    await expect(root(page).locator('.qt-pocket__closing')).toHaveCount(0)
    await expect(root(page).getByText('Comes back to you')).toHaveCount(0)
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
  })

  test('declining in the wallet withdraws nothing and returns to the review', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await answer(page, 'decline')
    await settledPress(withdrawButton(sheet))
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toHaveText(
      'This request was cancelled, so it was not sent. Stellar testnet shows the withdrawal still waiting, so nothing has been withdrawn yet.'
    )
    expect((await log(page)).sent).toEqual([])
    await expect(root(page).getByText('Comes back to you')).toBeVisible()
    // The same review works again.
    await settledPress(withdrawButton(sheet))
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Withdrawn.')
    expect((await log(page)).sent).toEqual(['withdraw'])
  })

  test('a balance not yet unlocked is refused before the wallet', async ({
    page,
  }) => {
    // The balance offers no control; a sheet opened anyway says when.
    await page.goto(
      '/pocket?scenario=closing&closing&unlock=later&open=balance-withdraw'
    )
    await drawn(page)
    const sheet = sheetOf(page)
    await expect(sheet).toContainText(/Unlocks around \w+/)
    await expect(sheet).toContainText(
      'The money you added can be withdrawn here once it unlocks.'
    )
    await expect(sheet.getByRole('button', { name: /^Withdraw/ })).toHaveCount(
      0
    )
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
  })

  test('a balance not yet unlocked with only practice money names no money of the reader’s own', async ({
    page,
  }) => {
    await page.goto(
      '/pocket?scenario=closing&closing&unlock=later&balance=3&gift=3&open=balance-withdraw'
    )
    const sheet = sheetOf(page)
    await expect(sheet).toContainText(/Unlocks around \w+/)
    await expect(sheet.locator('.qt-add__body')).toHaveText(
      'Nothing of your own is left to withdraw, only practice money.'
    )
    await expect(sheet.getByRole('button', { name: /^Withdraw/ })).toHaveCount(
      0
    )
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
  })

  test('another account in the wallet is refused before anything is signed', async ({
    page,
  }) => {
    const sheet = await openSheet(page)
    await settledPress(withdrawButton(sheet))
    await answer(page, 'wrong-account')
    await settledPress(sheet.getByRole('button', { name: /Albedo/ }))
    await expect(
      sheet.locator('.qt-add__content').getByRole('alert')
    ).toContainText('That is the wallet linked to your Quilltip account.')
    await expect(
      sheet.locator('.qt-add__content').getByRole('alert')
    ).toContainText('Nothing was signed.')
    expect((await log(page)).signed).toEqual([])
    // The way on: connect the linked account.
    await settledPress(sheet.getByRole('button', { name: 'Connect again' }))
    await expect(sheet.getByRole('button', { name: /Albedo/ })).toBeVisible()
  })

  test('another account in the wallet signs: nothing is sent, and it never says nothing was signed', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await answer(page, 'signs-other')
    await settledPress(withdrawButton(sheet))
    await expect(
      sheet.locator('.qt-add__content').getByRole('alert')
    ).toHaveText(
      'Your wallet signed with another account. Switch it to GABC…WXYZ, the one linked to your Quilltip account, then connect again. Nothing was sent.'
    )
    expect(await log(page)).toMatchObject({ signed: ['withdraw'], sent: [] })
    await expect(root(page).getByText('Comes back to you')).toBeVisible()
    await settledPress(sheet.getByRole('button', { name: 'Connect again' }))
    await expect(sheet.getByRole('button', { name: /Albedo/ })).toBeVisible()
  })

  test('a withdrawal that ended elsewhere and still shows here: the sheet says where the money is, signs nothing and offers no second try', async ({
    page,
  }) => {
    await page.goto(`${READY}&connected`)
    await page.evaluate(() => {
      window.__chain.finishedUnseen = true
    })
    await press(root(page).getByRole('button', { name: LABEL }))
    const sheet = sheetOf(page)
    await expect(
      sheet.locator('.qt-add__content').getByRole('alert')
    ).toHaveText(
      'No withdrawal is waiting on Stellar testnet any more. If you withdrew it, the money is in your wallet. If you added money, that cancelled it. Your balance here can take a while to show it. This new request sent no money.'
    )
    await expect(withdrawButton(sheet)).toHaveCount(0)
    await expect(sheet.getByRole('button', { name: 'Try again' })).toHaveCount(
      0
    )
    // The balance catches up while the sheet is open: the read says it now.
    await page.evaluate(() => window.__chain.withdrawnElsewhere())
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toHaveText(
      'No withdrawal is waiting on your balance. If you withdrew it, the money is in your wallet.'
    )
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
    await settledPress(
      sheet.locator('.qt-add__content').getByRole('button', { name: 'Close' })
    )
    await expect(sheetOf(page)).toHaveCount(0)
  })

  // Two tabs hold the same review, and the first one was paid. The balance
  // here still shows the withdrawal: the index has not read its end yet.
  for (const next of ['poll-fail', 'fail', 'decline'] as const)
    test(`the first tab was paid, and this one ${next === 'decline' ? 'is declined' : next === 'fail' ? 'is refused as it is sent' : 'fails on the network'}: it never says that nothing was withdrawn`, async ({
      page,
    }) => {
      const sheet = await openSheet(page, '&connected')
      const content = sheet.locator('.qt-add__content')
      await expect(withdrawButton(sheet)).toBeEnabled()
      await page.evaluate(() => {
        window.__chain.finishedUnseen = true
        window.__chain.waitsUnanswered = true
      })
      await answer(page, next)
      const seen = await everySentence(content)
      await settledPress(withdrawButton(sheet))
      const none =
        'No withdrawal is waiting on Stellar testnet any more. If you withdrew it, the money is in your wallet. If you added money, that cancelled it. Your balance here can take a while to show it.'
      if (next === 'decline') {
        // No answer in time: the review again, with the request's own end.
        await expect(content.getByRole('status')).toHaveText(
          'This request was cancelled, so it was not sent.'
        )
        await page.evaluate(() => {
          window.__chain.waitsUnanswered = false
        })
        await answer(page, next)
        await settledPress(withdrawButton(sheet))
        await expect(content.getByRole('alert')).toHaveText(
          `This request was cancelled, so it was not sent. ${none}`
        )
      } else {
        await expect(content.getByRole('status')).toHaveText(
          'Checking your withdrawal on Stellar testnet.'
        )
        await expect(content.getByRole('button')).toHaveText(['Close'])
        await page.evaluate(() => {
          window.__chain.waitsUnanswered = false
        })
        await expect(content.getByRole('alert')).toHaveText(
          `${none} This new request sent no money.`
        )
      }
      await expect(content.getByRole('button')).toHaveText(['Close'])
      expect(
        (await seen()).filter((one) =>
          /nothing (has been|was) withdrawn/i.test(one)
        )
      ).toEqual([])
      // The balance reads the first tab's withdrawal: said from there now.
      await page.evaluate(() => window.__chain.withdrawnElsewhere())
      await expect(content.getByRole('status')).toHaveText(
        'No withdrawal is waiting on your balance. If you withdrew it, the money is in your wallet.'
      )
    })

  test('no answer about the withdrawal: it says so after a while, stays open to a late answer, and can be closed', async ({
    page,
  }) => {
    await page.clock.install()
    const sheet = await openSheet(page, '&connected')
    const content = sheet.locator('.qt-add__content')
    await expect(withdrawButton(sheet)).toBeEnabled()
    await page.evaluate(() => {
      window.__chain.waitsUnanswered = true
    })
    await answer(page, 'fail')
    await settledPress(withdrawButton(sheet))
    await expect(content.getByRole('status')).toHaveText(
      'Checking your withdrawal on Stellar testnet.'
    )
    await page.clock.fastForward(21_000)
    await expect(content.getByRole('status')).toHaveText(
      'Still checking your withdrawal on Stellar testnet. It is taking longer than usual, so this page cannot say yet whether it was paid. You can wait, or close this. If it was paid, the money is in your wallet.'
    )
    await expect(content.getByRole('button')).toHaveText(['Close'])
    await page.evaluate(() => {
      window.__chain.waitsUnanswered = false
    })
    await page.clock.fastForward(4_000)
    await expect(content.getByRole('alert')).toHaveText(
      'This did not go through. Stellar testnet shows the withdrawal still waiting, so nothing has been withdrawn yet. You can try again.'
    )
    await pressAfterCheck(sheet.getByRole('button', { name: 'Try again' }))
    await expect(withdrawButton(sheet)).toBeEnabled()
    expect((await log(page)).signed).toEqual(['withdraw'])
  })

  test('timed out here, and the request lands late: checking until then, and never a second request', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    const content = sheet.locator('.qt-add__content')
    await expect(withdrawButton(sheet)).toBeEnabled()
    // The network shows the withdrawal waiting, and can still take the
    // request: no answer yet (`withdrawalNow`).
    await page.evaluate(() => {
      window.__chain.expireNext = true
      window.__chain.waitsUnanswered = true
    })
    await settledPress(withdrawButton(sheet))
    await expect(content.getByRole('status')).toHaveText(
      'Checking your withdrawal on Stellar testnet.'
    )
    // Past the first question, and the next one three seconds later.
    await page.waitForTimeout(3_500)
    await expect(content.getByRole('status')).toHaveText(
      'Checking your withdrawal on Stellar testnet.'
    )
    await expect(content.getByRole('button')).toHaveText(['Close'])
    // It lands one ledger later.
    await page.evaluate(() => {
      window.__chain.finishedUnseen = true
      window.__chain.waitsUnanswered = false
    })
    await expect(content.getByRole('alert')).toHaveText(
      'No withdrawal is waiting on Stellar testnet any more. If you withdrew it, the money is in your wallet. If you added money, that cancelled it. Your balance here can take a while to show it.'
    )
    await expect(content.getByRole('button')).toHaveText(['Close'])
    expect(await log(page)).toMatchObject({
      signed: ['withdraw'],
      sent: ['withdraw'],
    })
  })

  test('timed out on the network too: it says that the withdrawal still waits, and Try again asks for a new review', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.expireNext = true
    })
    await settledPress(withdrawButton(sheet))
    await expect(
      sheet.locator('.qt-add__content').getByRole('alert')
    ).toHaveText(
      'This timed out. Stellar testnet shows the withdrawal still waiting, so nothing has been withdrawn yet. You can try again.'
    )
    await pressAfterCheck(sheet.getByRole('button', { name: 'Try again' }))
    await settledPress(withdrawButton(sheet))
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Withdrawn. The money is in your wallet.')
  })

  test('a withdrawal on its way is followed after the sheet is reopened, never signed twice', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.holdPoll = true
      window.__chain.withhold = true
    })
    await settledPress(withdrawButton(sheet))
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText(
      'Withdrawing 20 XLM. Waiting for Stellar testnet to confirm.'
    )
    await settledPress(
      sheet.locator('.qt-add__content').getByRole('button', { name: 'Close' })
    )
    await expect(sheet).toHaveCount(0)
    // Still closing: opened again, it follows the one already sent.
    await settledPress(root(page).getByRole('button', { name: LABEL }))
    await expect(
      sheetOf(page).locator('.qt-add__content').getByRole('status')
    ).toContainText('Withdrawing the money you added.')
    await expect(withdrawButton(sheetOf(page))).toHaveCount(0)
    await page.evaluate(() => window.__chain.release())
    await expect(
      sheetOf(page).locator('.qt-add__content').getByRole('status')
    ).toContainText('Withdrawn.')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw'],
      sent: ['withdraw'],
    })
  })

  test('a deposit that cancels the withdrawal meanwhile ends the review', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await expect(withdrawButton(sheet)).toBeEnabled()
    await page.evaluate(() => window.__chain.cancelWithdrawal())
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toHaveText(
      'No withdrawal is waiting. Money was added to your balance, which cancelled it, so you can tip with your balance again.'
    )
    await expect(withdrawButton(sheet)).toHaveCount(0)
    await expect(root(page).getByText('Ready to tip')).toBeVisible()
    expect((await log(page)).signed).toEqual([])
  })

  test('Withdrawn waits for the balance read back after the network confirms', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    // Confirmed by the network, not yet in the balance the server reads.
    await page.evaluate(() => {
      window.__chain.withhold = true
    })
    await settledPress(withdrawButton(sheet))
    const status = sheet.locator('.qt-add__content').getByRole('status')
    await expect(status).toHaveText(
      'Stellar testnet confirmed it. Your balance shows it as soon as Quilltip reads it back.'
    )
    await page.waitForTimeout(1_500)
    await expect(status).not.toContainText('Withdrawn.')
    await expect(root(page).getByText('Comes back to you')).toBeVisible()
    await page.evaluate(() => window.__chain.release())
    await expect(status).toContainText('Withdrawn.')
  })

  test('with practice money left, a paid withdrawal whose answer was lost says Withdrawn, never that a deposit cancelled it', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected&gift=3')
    const content = sheet.locator('.qt-add__content')
    // The network's answer never arrives; the index applies the withdrawal
    // anyway, leaving the practice money in an open balance.
    await page.evaluate(() => {
      window.__chain.pollUnanswered = true
    })
    await settledPress(sheet.getByRole('button', { name: 'Withdraw 17 XLM' }))
    // The network is asked what became of this request: it paid.
    await expect(content.getByRole('status')).toContainText(
      'Withdrawn. The money is in your wallet.'
    )
    await expect(root(page).getByText('Ready to tip')).toBeVisible()
    await expect(sheet).not.toContainText('Money was added')
    await expect(sheet).toContainText(
      'The practice money left in your balance stays there and can still be tipped.'
    )
    expect(await log(page)).toMatchObject({
      signed: ['withdraw'],
      sent: ['withdraw'],
    })
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem('quilltip-balance-withdraw-sent')
      )
    ).toBeNull()
  })

  test('practice money that stays is named in the dollars the balance states, beside its XLM', async ({
    page,
  }) => {
    // The page reads the balance the sheet reads (`start`): 17 XLM of the
    // reader's own and 3 XLM of practice money. The page's button passes
    // the dollars it states to the sheet.
    await page.goto(`${READY}&connected&gift=3&start`)
    const line = root(page).getByText(/Includes \$\d+\.\d\d of practice money/)
    await expect(line).toBeVisible()
    const stated = (await line.innerText()).match(/\$\d+\.\d\d/)![0]
    await press(root(page).getByRole('button', { name: LABEL }))
    await expect(sheetOf(page)).toContainText(
      `${stated} of practice money (3 XLM) stays in your balance. It can only be tipped.`
    )
    // A page that states no practice money: the sheet says the XLM alone,
    // never dollars of its own.
    const sheet = await openSheet(page, '&connected&gift=3')
    await expect(sheet).toContainText(
      '3 XLM of practice money stays in your balance. It can only be tipped.'
    )
    await expect(sheet).not.toContainText(/\$\d+\.\d\d of practice money/)
  })

  test('“Withdraw first” in Add money names practice money that stays in the same dollars', async ({
    page,
  }) => {
    await page.goto(`${READY}&connected&gift=3&start`)
    const line = root(page).getByText(/Includes \$\d+\.\d\d of practice money/)
    await expect(line).toBeVisible()
    const stated = (await line.innerText()).match(/\$\d+\.\d\d/)![0]
    await press(root(page).getByRole('link', { name: 'Add testnet money' }))
    const add = page.getByRole('dialog', { name: 'Add money' })
    await settledPress(add.getByRole('button', { name: 'Review $10' }))
    await settledPress(add.getByRole('button', { name: 'Withdraw first' }))
    await expect(sheetOf(page)).toContainText(
      `${stated} of practice money (3 XLM) stays in your balance. It can only be tipped.`
    )
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
  })

  for (const [font, wideFont] of FONTS)
    test(`at 320 in ${font} the line for practice money that stays keeps whole words with its dollars`, async ({
      page,
    }) => {
      test.skip(
        !test.info().project.name.endsWith('-390'),
        'one project per browser'
      )
      await page.setViewportSize({ width: 320, height: 844 })
      await page.goto(`${READY}&connected&gift=3&start`)
      if (wideFont) await setInAWideFont(page)
      await press(root(page).getByRole('button', { name: LABEL }))
      const sheet = sheetOf(page)
      await expect(sheet).toContainText(
        /\$\d+\.\d\d of practice money \(3 XLM\) stays in your balance\./
      )
      await settled(page)
      expect(await brokenOrWide(sheet.locator('.qt-add'))).toEqual([])
      expect(await pastTheEdge(page)).toEqual([])
    })

  test('a withdrawal on its way is followed after a reload, never signed again', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected&gift=3')
    await page.evaluate(() => {
      window.__chain.holdPoll = true
      window.__chain.withhold = true
    })
    await settledPress(sheet.getByRole('button', { name: 'Withdraw 17 XLM' }))
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Withdrawing 17 XLM.')
    // What this tab keeps: the kind, the address, the hash, the time bound
    // and whether it sends nothing.
    const note = JSON.parse(
      (await page.evaluate(() =>
        sessionStorage.getItem('quilltip-balance-withdraw-sent')
      ))!
    )
    expect(Object.keys(note).sort()).toEqual([
      'address',
      'hash',
      'kind',
      'maxTime',
      'nothingSent',
    ])
    expect(note).toMatchObject({
      kind: 'withdraw',
      hash: 'tx-withdraw',
      nothingSent: false,
    })
    await page.clock.install()
    await page.reload()
    await page.evaluate(() => {
      window.__chain.holdPoll = true
    })
    // Still closing in the new page: the sheet follows the one sent.
    await press(root(page).getByRole('button', { name: LABEL }))
    const again = sheetOf(page)
    await expect(
      again.locator('.qt-add__content').getByRole('status')
    ).toContainText('Withdrawing the money you added.')
    // A slow answer: the reader is told nothing is needed of them.
    await page.clock.fastForward(21_000)
    await expect(
      again.locator('.qt-add__content').getByRole('status')
    ).toContainText(
      'Still checking. Stellar testnet is slow right now. You need not do anything: if it went through, your balance shows it, and if it did not, this says so and you can try again.'
    )
    await expect(again.getByRole('button', { name: /^Withdraw / })).toHaveCount(
      0
    )
    // The network answers and the index applies it: Withdrawn, with
    // nothing signed in this page.
    await page.evaluate(() => {
      window.__chain.withdrawnElsewhere()
      window.__chain.answerPoll()
    })
    await expect(
      again.locator('.qt-add__content').getByRole('status')
    ).toContainText('Withdrawn.')
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem('quilltip-balance-withdraw-sent')
      )
    ).toBeNull()
  })

  test('an open balance holding only practice money never says a deposit cancelled the withdrawal', async ({
    page,
  }) => {
    await page.goto(
      '/pocket?scenario=closing-ready&balance=3&gift=3&connected&open=balance-withdraw'
    )
    const sheet = sheetOf(page)
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toHaveText(
      'No withdrawal is waiting on your balance. If you withdrew it, the money is in your wallet. The practice money left in your balance stays there and can still be tipped.'
    )
    await expect(sheet).not.toContainText('Money was added')
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
  })

  test('an open balance that is empty never says practice money is left', async ({
    page,
  }) => {
    await page.goto(
      '/pocket?scenario=closing-ready&balance=3&connected&open=balance-withdraw'
    )
    const sheet = sheetOf(page)
    const status = sheet.locator('.qt-add__content').getByRole('status')
    await expect(status).toContainText('Money was added to your balance')
    // Everything in it is spent: nothing at all is left, practice or own.
    await page.evaluate(() => window.__chain.move(-30_000_000))
    await expect(status).toHaveText(
      'No withdrawal is waiting on your balance. If you withdrew it, the money is in your wallet.'
    )
    await expect(sheet).not.toContainText('practice money')
    await expect(sheet).not.toContainText('Money was added')
  })

  test('with only practice money left, the control ends the withdrawal and nothing is sent', async ({
    page,
  }) => {
    await page.goto(
      '/pocket?scenario=closing-ready-practice&closing&balance=3&gift=3&connected'
    )
    await drawn(page)
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
    await press(root(page).getByRole('button', { name: 'End the withdrawal' }))
    const sheet = sheetOf(page)
    await expect(sheet).toContainText('Nothing of yours to withdraw.')
    await expect(sheet).toContainText(
      'Nothing of your own is left in your balance to withdraw. Ending the withdrawal sends nothing to your wallet, and the practice money left in your balance can be tipped again.'
    )
    // Before the wallet opens: who pays the fee, and that nothing comes.
    await expect(sheet).toContainText(
      'Your wallet pays a Stellar testnet network fee for this and receives nothing.'
    )
    const facts = sheet.locator('.qt-add__facts')
    await expect(facts).toContainText('Sent to your wallet')
    await expect(facts).toContainText('Nothing')
    await expect(facts).toContainText('paid by your wallet')
    // Never "Withdraw 0 XLM", and no practice money in tokens (only the
    // fee is in XLM).
    await expect(sheet.getByRole('button', { name: /^Withdraw/ })).toHaveCount(
      0
    )
    await expect(sheet).not.toContainText(/\b0 XLM|\b3 XLM/)
    await settledPress(
      sheet.getByRole('button', { name: 'End the withdrawal' })
    )
    const status = sheet.locator('.qt-add__content').getByRole('status')
    await expect(status).toContainText(
      'The withdrawal has ended. Nothing was sent to your wallet.'
    )
    await expect(sheet).toContainText(
      'The practice money left in your balance stays there and can still be tipped.'
    )
    await expect(sheet).not.toContainText('The money is in your wallet')
    await expect(sheet).not.toContainText('It went to your wallet')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw'],
      sent: ['withdraw'],
    })
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem('quilltip-balance-withdraw-sent')
      )
    ).toBeNull()
  })

  test('with nothing left, the control ends the withdrawal, nothing is sent, and the balance is empty', async ({
    page,
  }) => {
    await page.goto(
      '/pocket?scenario=closing-ready-practice-spent&closing&balance=0&connected'
    )
    await drawn(page)
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
    await press(root(page).getByRole('button', { name: 'End the withdrawal' }))
    const sheet = sheetOf(page)
    await expect(sheet).toContainText('Nothing left to withdraw.')
    await expect(sheet).toContainText(
      'Nothing is left in your balance to withdraw. Ending the withdrawal sends nothing to your wallet, and your balance is no longer held for it.'
    )
    await expect(sheet).toContainText(
      'Your wallet pays a Stellar testnet network fee for this and receives nothing.'
    )
    await expect(sheet).not.toContainText(/practice money|Adding money/)
    await settledPress(
      sheet.getByRole('button', { name: 'End the withdrawal' })
    )
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText(
      'The withdrawal has ended. Nothing was sent to your wallet.'
    )
    await expect(sheet).toContainText('Your Quilltip balance is empty now.')
    await expect(sheet).not.toContainText('The money is in your wallet')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw'],
      sent: ['withdraw'],
    })
    // Behind the sheet the balance is no longer being withdrawn.
    await settledPress(sheet.getByRole('button', { name: 'Done' }))
    await expect(root(page).locator('.qt-pocket__closing')).toHaveCount(0)
  })

  test('a web wallet that connects for an End names the End control', async ({
    page,
  }) => {
    await page.goto(
      '/pocket?scenario=closing-ready-practice&closing&balance=3&gift=3'
    )
    await press(root(page).getByRole('button', { name: 'End the withdrawal' }))
    const sheet = sheetOf(page)
    await settledPress(
      sheet.getByRole('button', { name: 'End the withdrawal' })
    )
    await settledPress(sheet.getByRole('button', { name: /Albedo/ }))
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toHaveText(
      'Albedo is connected. Tap End the withdrawal to approve it there.'
    )
    expect((await log(page)).signed).toEqual([])
  })

  test('an End followed after a reload still says nothing was sent, even when what it paid cannot be read', async ({
    page,
  }) => {
    await page.goto(
      '/pocket?scenario=closing-ready-practice&closing&balance=3&gift=3&connected'
    )
    await press(root(page).getByRole('button', { name: 'End the withdrawal' }))
    const sheet = sheetOf(page)
    await page.evaluate(() => {
      window.__chain.holdPoll = true
      window.__chain.withhold = true
    })
    await settledPress(
      sheet.getByRole('button', { name: 'End the withdrawal' })
    )
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Ending the withdrawal.')
    expect(
      JSON.parse(
        (await page.evaluate(() =>
          sessionStorage.getItem('quilltip-balance-withdraw-sent')
        ))!
      )
    ).toMatchObject({ hash: 'tx-withdraw', nothingSent: true })
    await page.reload()
    await page.evaluate(() => {
      window.__chain.holdPoll = true
      window.__chain.paidUnread = true
    })
    await press(root(page).getByRole('button', { name: 'End the withdrawal' }))
    const again = sheetOf(page)
    // The note says it sends nothing: never "Withdrawing the money you added".
    await expect(
      again.locator('.qt-add__content').getByRole('status')
    ).toContainText('Ending the withdrawal.')
    await page.evaluate(() => {
      window.__chain.withdrawnElsewhere()
      window.__chain.answerPoll()
    })
    await expect(
      again.locator('.qt-add__content').getByRole('status')
    ).toContainText(
      'The withdrawal has ended. Nothing was sent to your wallet.'
    )
    await expect(again).not.toContainText('The money is in your wallet')
    await expect(again).not.toContainText('Your wallet shows what was sent')
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
  })

  test('the done step follows what the contract paid, not the review', async ({
    page,
  }) => {
    // A tip accepted earlier settles between the review and the signature
    // and spends the own money: the contract pays nothing.
    const sheet = await openSheet(page, '&connected&gift=3')
    await page.evaluate(() => {
      window.__chain.spendAtSend = true
    })
    await settledPress(sheet.getByRole('button', { name: 'Withdraw 17 XLM' }))
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText(
      'The withdrawal has ended. Nothing was sent to your wallet.'
    )
    await expect(sheet).not.toContainText('The money is in your wallet')
    await expect(sheet).toContainText(
      'The practice money left in your balance stays there and can still be tipped.'
    )
  })

  test('when what it paid cannot be read, the done step claims no money', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.paidUnread = true
    })
    await settledPress(withdrawButton(sheet))
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText(
      'The withdrawal has ended. Your wallet shows what was sent to it.'
    )
    await expect(sheet).toContainText(
      'Anything sent went to your wallet GABC…WXYZ on Stellar testnet.'
    )
    await expect(sheet).not.toContainText('The money is in your wallet')
  })

  for (const [next, words, action] of [
    [
      'paused',
      'Withdrawing is paused on Quilltip right now. Your balance is safe and stays where it is. Try again later. No money was sent.',
      'Try again',
    ],
    [
      'poll-fail',
      'This did not go through. Stellar testnet shows the withdrawal still waiting, so nothing has been withdrawn yet. You can try again.',
      'Try again',
    ],
    // The send itself throws.
    [
      'fail',
      'This did not go through. Stellar testnet shows the withdrawal still waiting, so nothing has been withdrawn yet. You can try again.',
      'Try again',
    ],
    [
      'wrong-network',
      'Your wallet signed for another network. Switch it to Testnet, then try again. Nothing was sent.',
      'Try again',
    ],
    [
      'blocked',
      'Your browser blocked the Albedo window. Allow pop-ups for this site, then tap Try again. Nothing was sent.',
      'Try again',
    ],
  ] as const)
    test(`${next}: plain words, nothing withdrawn, and a way on`, async ({
      page,
    }) => {
      // The server's refusal comes at the prepare, before the review.
      if (next === 'paused') {
        await page.goto(`${READY}&connected`)
        await answer(page, next)
        await press(root(page).getByRole('button', { name: LABEL }))
      } else {
        const sheet = await openSheet(page, '&connected')
        await answer(page, next)
        await settledPress(withdrawButton(sheet))
      }
      const sheet = sheetOf(page)
      await expect(
        sheet.locator('.qt-add__content').getByRole('alert')
      ).toHaveText(words)
      // Nothing is left noted as sent: a reload would not follow it.
      expect(
        await page.evaluate(() =>
          sessionStorage.getItem('quilltip-balance-withdraw-sent')
        )
      ).toBeNull()
      await expect(root(page).getByText('Comes back to you')).toBeVisible()
      await pressAfterCheck(sheet.getByRole('button', { name: action }))
      await expect(withdrawButton(sheet)).toBeEnabled()
      await settledPress(withdrawButton(sheet))
      await expect(
        sheet.locator('.qt-add__content').getByRole('status')
      ).toContainText('Withdrawn.')
      expect((await log(page)).sent.at(-1)).toBe('withdraw')
    })

  test('a double press asks the wallet once', async ({ page }) => {
    const sheet = await openSheet(page, '&connected')
    await settledDoublePress(withdrawButton(sheet))
    // The counts first: a failure then says how often the wallet was asked.
    await expect
      .poll(() => log(page))
      .toMatchObject({ signed: ['withdraw'], sent: ['withdraw'] })
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Withdrawn.')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw'],
      sent: ['withdraw'],
    })
  })

  test('works with the keyboard alone, and focus follows each state', async ({
    page,
    browserName,
  }) => {
    test.skip(hasTouch(), 'keyboard projects')
    await page.goto(`${READY}&connected`)
    const opener = root(page).getByRole('button', { name: LABEL })
    await opener.focus()
    await page.keyboard.press('Enter')
    const sheet = sheetOf(page)
    await expect(withdrawButton(sheet)).toBeEnabled()
    // Escape gives focus back to the control that opened it.
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(opener).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(withdrawButton(sheet)).toBeEnabled()
    for (let i = 0; i < 20; i++) {
      if ((await focused(page)).text === 'Withdraw 20 XLM') break
      await page.keyboard.press(tabKey(browserName))
    }
    expect((await focused(page)).text).toBe('Withdraw 20 XLM')
    await enterOnceDrawn(page)
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Withdrawn.')
    // Focus moved to the new state, inside the sheet.
    expect(
      await sheet.evaluate((el) => el.contains(document.activeElement))
    ).toBe(true)
    for (let i = 0; i < 20; i++) {
      if ((await focused(page)).text === 'Done') break
      await page.keyboard.press(tabKey(browserName))
    }
    await page.keyboard.press('Enter')
    await expect(sheet).toHaveCount(0)
  })

  for (const scale of [100, 200])
    for (const [font, wideFont] of FONTS)
      test(`at ${scale}% text in ${font} the sheet stays whole at 320, 375 and 1440`, async ({
        page,
      }) => {
        test.skip(
          !test.info().project.name.endsWith('-390'),
          'one project per browser'
        )
        await page.addInitScript((scale) => {
          document.addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = `${scale}%`
          })
        }, scale)
        // Own money; ending with practice money left; ending with nothing
        // left; and own money whose payment cannot be read back.
        const cases = [
          {
            name: 'withdraw',
            url: `${READY}&connected&gift=3&open=balance-withdraw`,
            press: 'Withdraw 17 XLM',
            done: 'Withdrawn.',
            unread: false,
          },
          {
            name: 'end with practice money',
            url: '/pocket?scenario=closing-ready-practice&closing&balance=3&gift=3&connected&open=balance-withdraw',
            press: 'End the withdrawal',
            done: 'The withdrawal has ended.',
            unread: false,
          },
          {
            name: 'end with nothing',
            url: '/pocket?scenario=closing-ready-practice-spent&closing&balance=0&connected&open=balance-withdraw',
            press: 'End the withdrawal',
            done: 'The withdrawal has ended.',
            unread: false,
          },
          {
            name: 'paid not read',
            url: `${READY}&connected&open=balance-withdraw`,
            press: 'Withdraw 20 XLM',
            done: 'Your wallet shows what was sent to it.',
            unread: true,
          },
        ]
        for (const c of cases)
          for (const width of [320, 375, 1440]) {
            const at = `${c.name} review at ${width}`
            await page.setViewportSize({ width, height: 844 })
            await page.goto(c.url)
            if (wideFont) await setInAWideFont(page)
            const sheet = sheetOf(page)
            const button = sheet.getByRole('button', { name: c.press })
            await expect(button, at).toBeVisible()
            await settled(page)
            expect(await brokenOrWide(sheet.locator('.qt-add')), at).toEqual([])
            expect(await pastTheEdge(page), at).toEqual([])
            if (c.unread)
              await page.evaluate(() => {
                window.__chain.paidUnread = true
              })
            const done = `${c.name} done at ${width}`
            await settledPress(button)
            await expect(
              sheet.locator('.qt-add__content').getByRole('status'),
              done
            ).toContainText(c.done)
            await settled(page)
            expect(await brokenOrWide(sheet.locator('.qt-add')), done).toEqual(
              []
            )
            expect(await pastTheEdge(page), done).toEqual([])
          }
      })
})

for (const { sheet: which, url, label, confirm, signs, ends } of [
  {
    sheet: 'the withdrawal',
    url: '/pocket?scenario=closing-ready&closing&balance=20&connected',
    label: 'Withdraw to your wallet',
    confirm: 'Withdraw 20 XLM',
    signs: 'withdraw',
    ends: 'Withdrawn.',
  },
  {
    sheet: 'the start of a withdrawal',
    url: '/pocket?start&role=reader&balance=20&connected',
    label: 'Start a withdrawal',
    confirm: 'Start the withdrawal',
    signs: 'withdraw_start',
    ends: 'Withdrawal started.',
  },
])
  test.describe(`${which}, while its request has no answer`, () => {
    const WAITS = 'Getting the withdrawal ready.'
    const LONG =
      'This is taking longer than usual. Nothing is sent yet. You can wait, or close this.'
    const content = (page: Page) =>
      page
        .getByRole('dialog', { name: 'Withdraw your balance' })
        .locator('.qt-add__content')
    const hold = (page: Page) =>
      page.evaluate(() => {
        window.__chain.holdRequest = true
      })
    const openIt = (page: Page) =>
      press(
        page.locator('.qt-pocket:visible').getByRole('button', { name: label })
      )

    const asksOf = (page: Page) =>
      content(page).getByRole('button', { name: confirm })

    /** Until the request is with the node that holds it: before that, the
     * clock would move under a wait the sheet has not begun to time. */
    const held = (page: Page) =>
      expect
        .poll(() => page.evaluate(() => window.__chain.holdRequest))
        .toBe(false)

    /** The sheet, 21 seconds into a request with no answer. */
    async function waitLong(page: Page) {
      await page.goto(url)
      await hold(page)
      await openIt(page)
      await expect(content(page).getByRole('status')).toHaveText(WAITS)
      await expect(content(page).getByRole('button')).toHaveText([
        confirm,
        'Not now',
      ])
      await expect(asksOf(page)).toBeDisabled()
      await held(page)
      await page.clock.fastForward(21_000)
      await expect(content(page).getByRole('status')).toHaveText(LONG)
    }

    test('it says so after a while with a way out, and a late answer makes the review ready in its place', async ({
      page,
    }) => {
      await page.clock.install()
      await waitLong(page)
      const places = async () => [
        await content(page)
          .getByRole('button', { name: 'Not now' })
          .boundingBox(),
        await asksOf(page).boundingBox(),
      ]
      await settled(page)
      const was = await places()
      await page.evaluate(() => window.__chain.answerRequest())
      await expect(asksOf(page)).toBeEnabled()
      await expect(content(page)).not.toContainText(LONG)
      await settled(page)
      expect(await places()).toEqual(was)
      expect(await page.evaluate(() => window.__wallet.log)).toMatchObject({
        signed: [],
        sent: [],
      })
    })

    // The end of a long wait holds the button that asks for a second. The way
    // out stands where it stood, so a press on its way to it leaves.
    test('a press on its way as the review is ready after a long wait asks no wallet, and one on the way out leaves', async ({
      page,
    }) => {
      test.skip(
        !['chromium-390', 'webkit-390'].includes(test.info().project.name),
        'sizes set here'
      )
      test.slow()
      await page.clock.install()
      const asks = asksOf(page)
      for (const [width, height, text] of [
        [390, 844, 100],
        [360, 640, 100],
        [320, 568, 100],
        [320, 568, 200],
      ] as const)
        for (const aim of ['Not now', confirm]) {
          const where = `${aim}, ${width} by ${height} at ${text}% text`
          await page.setViewportSize({ width: 390, height: 844 })
          await waitLong(page)
          await page.setViewportSize({ width, height })
          await page.evaluate((text) => {
            document.documentElement.style.fontSize = `${text}%`
          }, text)
          await settled(page)
          await pressAsItChanges(
            page,
            content(page).getByRole('button', { name: aim }),
            () => page.evaluate(() => window.__chain.answerRequest()),
            asks.and(page.locator(':not([aria-busy="true"])'))
          )
          if (aim === confirm) await expect(asks, where).toBeEnabled()
          else await expect(content(page), where).toHaveCount(0)
          expect(
            await page.evaluate(() => window.__wallet.log),
            where
          ).toMatchObject({ signed: [], sent: [] })
        }
      // The review works as any other after that.
      await settledPress(asks)
      await expect(asks).toHaveCount(0)
    })

    // The other side of "a double press asks the wallet once". The review
    // comes on the heels of the press that opened the sheet, so it takes no
    // press for a moment. The page's clock stands still for the presses, so
    // how fast the machine is decides nothing.
    test('a double press as the review arrives, or before its hold ends, asks no wallet; one after it asks once', async ({
      page,
    }) => {
      const asks = content(page).getByRole('button', { name: confirm })
      const log = () => page.evaluate(() => window.__wallet.log)
      await page.clock.install()
      await page.goto(url)
      await drawn(page)
      await hold(page)
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500)
      await openIt(page)
      await expect(content(page).getByRole('status')).toHaveText(WAITS)
      await page.clock.runFor(250)
      await held(page)
      await expect(asks).toBeDisabled()
      await page.evaluate(() => window.__chain.answerRequest())
      await expect(asks).toBeEnabled()
      await settled(page)
      const unasked = () =>
        expect
          .poll(async () => ({ review: await asks.count(), ...(await log()) }))
          .toMatchObject({ review: 1, signed: [], sent: [] })
      await pressTwice(asks)
      // In this time a wallet that was asked has signed. In two steps, so
      // that a request on its way reaches the wallet in the first.
      await page.clock.runFor(20)
      await page.clock.runFor(SETTLE_MS - 40)
      await unasked()
      await pressTwice(asks)
      await unasked()
      // The hold is over: one press asks the wallet at once, and the presses
      // before it add nothing.
      await page.clock.runFor(70)
      await press(asks)
      await expect(asks).toHaveCount(0)
      await page.clock.resume()
      await expect.poll(log).toMatchObject({ signed: [signs], sent: [signs] })
      await expect(content(page).getByRole('status')).toContainText(ends)
      expect(await log()).toMatchObject({ signed: [signs], sent: [signs] })
    })

    /** A wait so long that the sheet says so. */
    const LONG_MS = 21_000

    /** The review, `wait` ms after the press that opened the sheet. The
     * page's clock stands still from that press on. `before` looks at the
     * waiting sheet. */
    async function reviewAfter(
      page: Page,
      wait: number,
      before?: () => Promise<void>
    ) {
      await page.clock.resume()
      await page.goto(url)
      await drawn(page)
      await hold(page)
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500)
      await openIt(page)
      await expect(content(page).getByRole('status')).toHaveText(WAITS)
      await page.clock.runFor(wait)
      await held(page)
      const asks = content(page).getByRole('button', { name: confirm })
      await expect(asks).toHaveAttribute('aria-busy', 'true')
      if (wait === LONG_MS)
        await expect(content(page).getByRole('status')).toHaveText(LONG)
      if (before) await settled(page)
      await before?.()
      await page.evaluate(() => window.__chain.answerRequest())
      await expect(asks).toBeEnabled()
      await settled(page)
      return asks
    }

    test('however long the request took, a double press in the first moment of the review asks no wallet, and one press after it asks once', async ({
      page,
    }) => {
      test.slow()
      const log = () => page.evaluate(() => window.__wallet.log)
      await page.clock.install()
      // The sheet holds a change only within a second of a press: a review on
      // each side of that second, and far from it. The end of a long wait
      // holds this button for longer.
      for (const wait of [200, 700, 950, 1_050, 3_000, LONG_MS]) {
        const asks = await reviewAfter(page, wait)
        const long = wait === LONG_MS
        let at = 0
        for (const after of [
          ...[0, 100, 200, 300, 350, 380],
          ...(long ? [500, 700, 950] : []),
        ]) {
          await page.clock.runFor(after - at)
          at = after
          await pressTwice(asks)
          await expect(asks, `${after} ms after, wait ${wait}`).toBeVisible()
        }
        expect(await log(), `wait ${wait}`).toMatchObject({
          signed: [],
          sent: [],
        })
        await page.clock.runFor(
          (long ? SELF_CLOSE_HOLD_MS : SETTLE_MS) + 50 - at
        )
        await press(asks)
        await expect(asks, `wait ${wait}`).toHaveCount(0)
        await page.clock.resume()
        await expect
          .poll(log, `wait ${wait}`)
          .toMatchObject({ signed: [signs], sent: [signs] })
        await expect(content(page).getByRole('status')).toContainText(ends)
        expect(await log(), `wait ${wait}`).toMatchObject({
          signed: [signs],
          sent: [signs],
        })
      }
    })

    test('a press that began before the review came, and ends after its hold, asks no wallet', async ({
      page,
      browserName,
    }) => {
      test.skip(
        hasTouch() && browserName !== 'chromium',
        'no finger can be held down in this engine'
      )
      const finger = hasTouch()
        ? await page.context().newCDPSession(page)
        : null
      await page.clock.install()
      // On the money button itself, which stands there and is still busy.
      await reviewAfter(page, 3_000, async () => {
        const box = (await content(page)
          .getByRole('button', { name: confirm })
          .boundingBox())!
        const aim = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        if (finger)
          await finger.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [aim],
          })
        else {
          await page.mouse.move(aim.x, aim.y)
          await page.mouse.down()
        }
      })
      await page.clock.runFor(SETTLE_MS + 50)
      if (finger)
        await finger.send('Input.dispatchTouchEvent', {
          type: 'touchEnd',
          touchPoints: [],
        })
      else await page.mouse.up()
      // In this time a wallet that was asked has signed and sent.
      await page.clock.runFor(20)
      await page.clock.runFor(1_000)
      expect(await page.evaluate(() => window.__wallet.log)).toMatchObject({
        signed: [],
        sent: [],
      })
    })

    // Three seconds, not one: within a second of the press that opened it the
    // sheet holds every press, its way out too, so that the second tap of a
    // double tap does not close what the first one opened.
    test('a review that comes by itself leaves the way out free at once, and a key or assistive technology asks at once', async ({
      page,
    }) => {
      test.slow()
      const log = () => page.evaluate(() => window.__wallet.log)
      const sheet = page.getByRole('dialog', { name: 'Withdraw your balance' })
      await page.clock.install()
      for (const [wait, way, after] of [
        [3_000, 'Not now', 50],
        [3_000, 'Close', 50],
        [3_000, 'beside the sheet', 50],
        [LONG_MS, 'Not now', 200],
        [LONG_MS, 'Close', 200],
        [LONG_MS, 'beside the sheet', 200],
      ] as const) {
        const where = `${way}, wait ${wait}`
        await reviewAfter(page, wait)
        await page.clock.runFor(after)
        if (way === 'beside the sheet') {
          const [x, y] = wide() ? [12, 300] : [100, 8]
          expect(
            await page.evaluate(
              ([x, y]) => {
                const there = document.elementFromPoint(x!, y!)
                return (
                  !!there?.closest('dialog') &&
                  !there.closest('.qt-modal__panel')
                )
              },
              [x, y]
            )
          ).toBe(true)
          if (hasTouch()) await page.touchscreen.tap(x!, y!)
          else await page.mouse.click(x!, y!)
        } else
          await press(sheet.getByRole('button', { name: way, exact: true }))
        await page.clock.runFor(1_000)
        await expect(sheet, where).toHaveCount(0)
        expect(await log(), where).toMatchObject({ signed: [], sent: [] })
      }
      for (const [wait, by] of [
        [3_000, 'a key'],
        [3_000, 'assistive technology'],
        [LONG_MS, 'a key'],
        [LONG_MS, 'assistive technology'],
      ] as const) {
        const asks = await reviewAfter(page, wait)
        // One frame: a key counts from the one that draws the review.
        await page.clock.runFor(20)
        if (by === 'a key') await asks.press('Enter')
        else await asks.evaluate((button: HTMLButtonElement) => button.click())
        await expect(asks, by).toHaveCount(0)
        await page.clock.resume()
        await expect
          .poll(log, by)
          .toMatchObject({ signed: [signs], sent: [signs] })
        // The next one opens a sheet that follows no sent request.
        await expect(content(page).getByRole('status')).toContainText(ends)
      }
    })

    test('closed and opened again it asks again, and the first answer changes nothing', async ({
      page,
    }) => {
      await page.clock.install()
      await waitLong(page)
      const first = await page.evaluateHandle(
        () => window.__chain.answerRequest
      )
      await settledPress(content(page).getByRole('button', { name: 'Not now' }))
      await expect(content(page)).toHaveCount(0)
      await page.clock.fastForward(1_000)
      await hold(page)
      await openIt(page)
      await expect(content(page).getByRole('status')).toHaveText(WAITS)
      await held(page)
      // The request of the closed sheet is answered: it is not this one.
      await first.evaluate((answered) => answered())
      await page.clock.fastForward(1_000)
      await expect(content(page).getByRole('status')).toHaveText(WAITS)
      await expect(asksOf(page)).toBeDisabled()
      await page.evaluate(() => window.__chain.answerRequest())
      await expect(asksOf(page)).toBeEnabled()
      expect(await page.evaluate(() => window.__wallet.log)).toMatchObject({
        signed: [],
        sent: [],
      })
    })
  })

// The review stands from the first moment, its button busy until the request
// is built: a finger on its way to the sheet's Close, or to the way out,
// finds it there.
for (const { name, url, opens, title, confirm } of [
  {
    name: 'a withdrawal',
    // In large text on a small phone the button's words have one row less
    // to spare than with a short amount.
    url: '/pocket?scenario=closing-ready&closing&balance=123.4567&connected',
    opens: 'Withdraw to your wallet',
    title: 'Withdraw your balance',
    confirm: 'Withdraw 123.4567 XLM',
  },
  {
    name: 'a start',
    url: '/pocket?start&role=reader&balance=20&connected',
    opens: 'Start a withdrawal',
    title: 'Withdraw your balance',
    confirm: 'Start the withdrawal',
  },
  {
    name: 'a withdrawal of earnings',
    url: '/pocket?scenario=ready&role=writer&claim-connected',
    opens: EARNINGS_WITHDRAW_LABEL,
    title: 'Withdraw',
    confirm: 'Withdraw',
  },
])
  for (const [font, wideFont] of FONTS)
    test(`in ${font}, nothing moves in the sheet of ${name} as its request is built, and its button takes no press before`, async ({
      page,
    }) => {
      test.slow()
      // The two of the balance can wait for long, and then say so.
      const waits = opens !== EARNINGS_WITHDRAW_LABEL
      const sheet = page.getByRole('dialog', { name: title, exact: true })
      const asks = sheet.getByRole('button', { name: confirm, exact: true })
      /** The sheet and its buttons, from the top of the screen. */
      const places = () =>
        sheet.evaluate((dialog) =>
          [
            dialog.querySelector('.qt-modal__panel')!,
            ...dialog.querySelectorAll('button'),
          ].map((el) => {
            const { x, y, width, height } = el.getBoundingClientRect()
            return [
              el.localName === 'button'
                ? el.textContent || el.getAttribute('aria-label')
                : 'the sheet',
              ...[x, y, width, height].map((n) => Math.round(n)),
            ].join(' ')
          })
        )
      /** Requests the wallet signed, and those that were sent. */
      const asked = () =>
        page.evaluate((earnings) => {
          const { signed, sent } = earnings
            ? (
                window as unknown as {
                  __claim: { log: Record<string, number> }
                }
              ).__claim.log
            : window.__wallet.log
          return [signed, sent].map((n) => (Array.isArray(n) ? n.length : n))
        }, opens === EARNINGS_WITHDRAW_LABEL)
      const own = page.viewportSize()!
      await page.clock.install()
      for (const [width, height, text] of own.width < 640
        ? ([
            [390, 844, 100],
            [360, 640, 100],
            [320, 568, 100],
            [320, 568, 200],
          ] as const)
        : ([
            [own.width, own.height, 100],
            [own.width, own.height, 200],
          ] as const)) {
        const where = `${width} by ${height} at ${text}% text`
        await page.setViewportSize({ width, height })
        await page.clock.resume()
        await page.goto(url)
        await drawn(page)
        await page.evaluate((text) => {
          document.documentElement.style.fontSize = `${text}%`
        }, text)
        if (wideFont) await setInAWideFont(page)
        if (waits)
          await page.evaluate(() => {
            window.__chain.holdRequest = true
          })
        await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500)
        await press(
          page
            .locator('.qt-pocket:visible')
            .getByRole('button', { name: opens })
        )
        await page.clock.runFor(20)
        await expect(asks, where).toBeDisabled()
        await settled(page)
        // The focus brings a button below the fold into the finger's reach.
        await asks.focus()
        await settled(page)
        const was = await places()
        // By finger or mouse, by Enter and by Space.
        const box = (await asks.boundingBox())!
        const at = [box.x + box.width / 2, box.y + box.height / 2] as const
        if (hasTouch()) await page.touchscreen.tap(...at)
        else await page.mouse.click(...at)
        // Safari on a Mac takes the focus from a button that is pressed so.
        await asks.focus()
        await page.keyboard.press('Enter')
        await page.keyboard.press('Space')
        await expect(asks, where).toBeDisabled()
        await page.clock.runFor(2_000)
        if (waits) {
          expect(await places(), where).toEqual(was)
          await page.clock.runFor(19_000)
          await expect(sheet, where).toContainText('longer than usual')
          await expect(asks, where).toBeDisabled()
          await settled(page)
          expect(await places(), `${where}, a long wait`).toEqual(was)
          await page.evaluate(() => window.__chain.answerRequest())
        }
        await expect(asks, where).toBeEnabled()
        await settled(page)
        expect(await places(), where).toEqual(was)
        await expect(asks, where).toBeFocused()
        expect(await asked(), where).toEqual([0, 0])
        // The review it became takes one press.
        await page.clock.resume()
        await (waits ? pressAfterCheck : settledPress)(asks)
        await expect.poll(asked, where).toEqual([1, 1])
        await page.evaluate(() => {
          localStorage.clear()
          sessionStorage.clear()
        })
      }
    })

// Checking ends by itself, and its Close gives way to Try again.
for (const { name, url, opens, confirm } of [
  {
    name: 'a withdrawal',
    url: '/pocket?scenario=closing-ready&closing&balance=20&connected',
    opens: 'Withdraw to your wallet',
    confirm: 'Withdraw 20 XLM',
  },
  {
    name: 'a start',
    url: '/pocket?start&role=reader&balance=20&connected',
    opens: 'Start a withdrawal',
    confirm: 'Start the withdrawal',
  },
  {
    name: 'a withdrawal of earnings',
    url: '/pocket?scenario=ready&role=writer&claim-connected',
    opens: EARNINGS_WITHDRAW_LABEL,
    confirm: 'Withdraw',
  },
])
  test(`${name} that is being checked: a press meant for Close as the answer arrives tries nothing again`, async ({
    page,
  }) => {
    test.skip(
      !['chromium-390', 'webkit-390'].includes(test.info().project.name),
      'sizes set here'
    )
    test.setTimeout(90_000)
    await page.clock.install()
    const content = page.getByRole('dialog').last().locator('.qt-add__content')
    const again = content.getByRole('button', { name: 'Try again' })
    const asks = content.getByRole('button', { name: confirm })
    /** The network's next word on it, held back or given. */
    const unread = (page: Page, yes: boolean, fail = false) =>
      page.evaluate(
        ([earnings, yes, fail]) => {
          const claim = earnings
            ? (window as unknown as { __claim: Record<string, unknown> })
                .__claim
            : null
          if (claim) claim.leftUnread = yes
          else window.__chain.waitsUnanswered = yes
          if (fail)
            (claim ?? (window.__wallet as { next: string })).next = 'fail'
        },
        [opens === EARNINGS_WITHDRAW_LABEL, yes, fail] as const
      )
    for (const [width, height, text] of [
      [390, 844, 100],
      [360, 640, 100],
      [320, 568, 100],
      [320, 568, 200],
    ] as const) {
      const where = `${width} by ${height} at ${text}% text`
      await page.setViewportSize({ width, height })
      await page.goto(url)
      await page.evaluate((text) => {
        document.documentElement.style.fontSize = `${text}%`
      }, text)
      await press(
        page.locator('.qt-pocket:visible').getByRole('button', { name: opens })
      )
      await expect(asks, where).toBeVisible()
      await unread(page, true, true)
      await settledPress(asks)
      await expect(content.getByRole('status'), where).toHaveText(
        /^\s*Checking your/
      )
      await settled(page)
      await pressAsItChanges(
        page,
        content.getByRole('button', { name: 'Close' }),
        () => unread(page, false),
        again
      )
      await expect(again, where).toBeVisible()
    }
    // It works as any other after that.
    await pressAfterCheck(again)
    await expect(asks).toBeVisible()
  })

// The long sentences of a withdrawal that stopped or waits, where they are
// longest on the screen: a small phone, text at 200%, and Safari's Page Zoom
// at 200% on an iPhone SE. Each word can be read whole, and the button under
// them shows, or comes into view when the reader scrolls the sheet.
for (const { name, url, opens, confirm, stop, words, out } of [
  {
    name: 'a withdrawal that ended elsewhere',
    url: '/pocket?scenario=closing-ready&closing&balance=20&connected',
    opens: 'Withdraw to your wallet',
    confirm: null,
    stop: 'ended',
    words:
      'No withdrawal is waiting on Stellar testnet any more. If you withdrew it, the money is in your wallet. If you added money, that cancelled it. Your balance here can take a while to show it. This new request sent no money.',
    out: 'Close',
  },
  {
    name: 'a withdrawal signed by another account',
    url: '/pocket?scenario=closing-ready&closing&balance=20&connected',
    opens: 'Withdraw to your wallet',
    confirm: 'Withdraw 20 XLM',
    stop: 'signed',
    words:
      'Your wallet signed with another account. Switch it to GABC…WXYZ, the one linked to your Quilltip account, then connect again. Nothing was sent.',
    out: 'Connect again',
  },
  {
    name: 'the start of a withdrawal signed by another account',
    url: '/pocket?start&role=reader&balance=20&connected',
    opens: 'Start a withdrawal',
    confirm: 'Start the withdrawal',
    stop: 'signed',
    words:
      'Your wallet signed with another account. Switch it to GABC…WXYZ, the one linked to your Quilltip account, then connect again. Nothing was sent.',
    out: 'Connect again',
  },
  {
    name: 'a withdrawal with no answer',
    url: '/pocket?scenario=closing-ready&closing&balance=20&connected',
    opens: 'Withdraw to your wallet',
    confirm: null,
    stop: 'slow',
    words:
      'This is taking longer than usual. Nothing is sent yet. You can wait, or close this.',
    out: 'Not now',
  },
  {
    name: 'the start of a withdrawal with no answer',
    url: '/pocket?start&role=reader&balance=20&connected',
    opens: 'Start a withdrawal',
    confirm: null,
    stop: 'slow',
    words:
      'This is taking longer than usual. Nothing is sent yet. You can wait, or close this.',
    out: 'Not now',
  },
  {
    name: 'a withdrawal that is being checked',
    url: '/pocket?scenario=closing-ready&closing&balance=20&connected',
    opens: 'Withdraw to your wallet',
    confirm: 'Withdraw 20 XLM',
    stop: 'checking',
    words: 'Checking your withdrawal on Stellar testnet.',
    out: 'Close',
  },
  {
    name: 'a withdrawal that is checked for long',
    url: '/pocket?scenario=closing-ready&closing&balance=20&connected',
    opens: 'Withdraw to your wallet',
    confirm: 'Withdraw 20 XLM',
    stop: 'checking-long',
    words:
      'Still checking your withdrawal on Stellar testnet. It is taking longer than usual, so this page cannot say yet whether it was paid. You can wait, or close this. If it was paid, the money is in your wallet.',
    out: 'Close',
  },
  {
    name: 'a refused request whose withdrawal still waits',
    url: '/pocket?scenario=closing-ready&closing&balance=20&connected',
    opens: 'Withdraw to your wallet',
    confirm: 'Withdraw 20 XLM',
    stop: 'refused',
    words:
      'This did not go through. Stellar testnet shows the withdrawal still waiting, so nothing has been withdrawn yet. You can try again.',
    out: 'Try again',
  },
  {
    name: 'a timed-out request whose withdrawal still waits',
    url: '/pocket?scenario=closing-ready&closing&balance=20&connected',
    opens: 'Withdraw to your wallet',
    confirm: 'Withdraw 20 XLM',
    stop: 'timed-out',
    words:
      'This timed out. Stellar testnet shows the withdrawal still waiting, so nothing has been withdrawn yet. You can try again.',
    out: 'Try again',
  },
  {
    name: 'a declined request whose withdrawal still waits',
    url: '/pocket?scenario=closing-ready&closing&balance=20&connected',
    opens: 'Withdraw to your wallet',
    confirm: 'Withdraw 20 XLM',
    stop: 'declined',
    words:
      'This request was cancelled, so it was not sent. Stellar testnet shows the withdrawal still waiting, so nothing has been withdrawn yet.',
    out: 'Withdraw 20 XLM',
  },
  {
    name: 'a declined request whose withdrawal another tab finished',
    url: '/pocket?scenario=closing-ready&closing&balance=20&connected',
    opens: 'Withdraw to your wallet',
    confirm: 'Withdraw 20 XLM',
    stop: 'declined-done',
    words:
      'This request was cancelled, so it was not sent. No withdrawal is waiting on Stellar testnet any more. If you withdrew it, the money is in your wallet. If you added money, that cancelled it. Your balance here can take a while to show it.',
    out: 'Close',
  },
  {
    name: 'a start that is checked for long',
    url: '/pocket?start&role=reader&balance=20&connected',
    opens: 'Start a withdrawal',
    confirm: 'Start the withdrawal',
    stop: 'checking-long',
    words:
      'Still checking your withdrawal on Stellar testnet. It is taking longer than usual, so this page cannot say yet whether it started. You can wait, or close this. If it started, your balance will show it.',
    out: 'Close',
  },
  {
    name: 'a refused start with none under way',
    url: '/pocket?start&role=reader&balance=20&connected',
    opens: 'Start a withdrawal',
    confirm: 'Start the withdrawal',
    stop: 'refused',
    words:
      'This did not go through. Stellar testnet shows no withdrawal under way. You can try again.',
    out: 'Try again',
  },
  {
    name: 'a timed-out start with none under way',
    url: '/pocket?start&role=reader&balance=20&connected',
    opens: 'Start a withdrawal',
    confirm: 'Start the withdrawal',
    stop: 'timed-out',
    words:
      'This timed out. Stellar testnet shows no withdrawal under way. You can try again.',
    out: 'Try again',
  },
  {
    name: 'a refused start that another tab made first',
    url: '/pocket?start&role=reader&balance=20&connected',
    opens: 'Start a withdrawal',
    confirm: 'Start the withdrawal',
    stop: 'refused-done',
    words:
      'A withdrawal of your balance has already started. The money you added can be withdrawn once it unlocks.',
    out: 'Close',
  },
  {
    name: 'a declined start with none under way',
    url: '/pocket?start&role=reader&balance=20&connected',
    opens: 'Start a withdrawal',
    confirm: 'Start the withdrawal',
    stop: 'declined',
    words:
      'This request was cancelled, so it was not sent. Stellar testnet shows no withdrawal under way.',
    out: 'Start the withdrawal',
  },
  {
    name: 'a declined start that another tab made first',
    url: '/pocket?start&role=reader&balance=20&connected',
    opens: 'Start a withdrawal',
    confirm: 'Start the withdrawal',
    stop: 'declined-done',
    words:
      'This request was cancelled, so it was not sent. A withdrawal of your balance has already started. The money you added can be withdrawn once it unlocks.',
    out: 'Close',
  },
  {
    name: 'earnings that are being checked',
    url: '/pocket?scenario=ready&role=writer&claim-connected',
    opens: EARNINGS_WITHDRAW_LABEL,
    confirm: 'Withdraw',
    stop: 'checking',
    words: 'Checking your earnings on Stellar testnet.',
    out: 'Close',
  },
  {
    name: 'earnings that are checked for long',
    url: '/pocket?scenario=ready&role=writer&claim-connected',
    opens: EARNINGS_WITHDRAW_LABEL,
    confirm: 'Withdraw',
    stop: 'checking-long',
    words:
      'Still checking your earnings on Stellar testnet. It is taking longer than usual, so this page cannot say yet whether they were paid. You can wait, or close this. If they were paid, the money went to your wallet.',
    out: 'Close',
  },
  {
    name: 'a refused claim of earnings that are still there',
    url: '/pocket?scenario=ready&role=writer&claim-connected',
    opens: EARNINGS_WITHDRAW_LABEL,
    confirm: 'Withdraw',
    stop: 'refused',
    words:
      'This did not go through. Stellar testnet shows 5.3601721 XLM ready for you to withdraw. You can try again.',
    out: 'Try again',
  },
  {
    name: 'a timed-out claim of earnings that are still there',
    url: '/pocket?scenario=ready&role=writer&claim-connected',
    opens: EARNINGS_WITHDRAW_LABEL,
    confirm: 'Withdraw',
    stop: 'timed-out',
    words:
      'This timed out. Stellar testnet shows 5.3601721 XLM ready for you to withdraw. You can try again.',
    out: 'Try again',
  },
  {
    name: 'a refused claim of earnings that another tab collected',
    url: '/pocket?scenario=ready&role=writer&claim-connected',
    opens: EARNINGS_WITHDRAW_LABEL,
    confirm: 'Withdraw',
    stop: 'refused-done',
    words:
      'These earnings were already paid to your wallet. Stellar testnet shows nothing left to withdraw. This new request sent no money.',
    out: 'Close',
  },
  {
    name: 'a declined claim of earnings that are still there',
    url: '/pocket?scenario=ready&role=writer&claim-connected',
    opens: EARNINGS_WITHDRAW_LABEL,
    confirm: 'Withdraw',
    stop: 'declined',
    words:
      'This request was cancelled, so it was not sent. Stellar testnet shows 5.3601721 XLM ready for you to withdraw.',
    out: 'Withdraw',
  },
  {
    name: 'a declined claim of earnings that another tab collected',
    url: '/pocket?scenario=ready&role=writer&claim-connected',
    opens: EARNINGS_WITHDRAW_LABEL,
    confirm: 'Withdraw',
    stop: 'declined-done',
    words:
      'This request was cancelled, so it was not sent. These earnings were already paid to your wallet. Stellar testnet shows nothing left to withdraw.',
    out: 'Close',
  },
] as const)
  for (const [font, wideFont] of FONTS)
    test(`in ${font}, the words of ${name} are whole and its button is in reach at 320, at 200% text and at 200% Page Zoom`, async ({
      page,
    }) => {
      test.skip(
        !test.info().project.name.endsWith('-390'),
        'one project per browser'
      )
      test.setTimeout(90_000)
      const long = stop === 'slow' || stop === 'checking-long'
      if (long) await page.clock.install()
      for (const { width, height, text } of [
        { width: 320, height: 568, text: 100 },
        { width: 320, height: 568, text: 200 },
        { width: 320, height: 844, text: 200 },
        { width: 390, height: 844, text: 200 },
        { width: 1440, height: 900, text: 200 },
        { width: 188, height: 277, text: 100 },
      ]) {
        const where = `${width} by ${height} at ${text}% text`
        await page.setViewportSize({ width, height })
        await page.goto(url)
        await page.evaluate((text) => {
          document.documentElement.style.fontSize = `${text}%`
        }, text)
        if (wideFont) await setInAWideFont(page)
        await page.evaluate((stop) => {
          if (stop === 'ended') window.__chain.finishedUnseen = true
          if (stop === 'slow') window.__chain.holdRequest = true
          if (stop === 'signed')
            (window.__wallet as { next: string }).next = 'signs-other'
        }, stop)
        await press(
          page
            .locator('.qt-pocket:visible')
            .getByRole('button', { name: opens })
        )
        const sheet = page.getByRole('dialog', {
          name:
            opens === EARNINGS_WITHDRAW_LABEL
              ? 'Withdraw'
              : 'Withdraw your balance',
        })
        const content = sheet.locator('.qt-add__content')
        if (confirm) {
          const asks = content.getByRole('button', { name: confirm })
          await expect(asks).toBeEnabled()
          await page.evaluate(
            ([stop, earnings]) => {
              // The earnings have a wallet and a contract of their own.
              const claim = earnings
                ? (window as unknown as { __claim: Record<string, unknown> })
                    .__claim
                : null
              const wallet = claim ?? (window.__wallet as { next: string })
              const chain = window.__chain
              if (stop.startsWith('checking')) {
                wallet.next = 'fail'
                if (claim) claim.leftUnread = true
                else chain.waitsUnanswered = true
              }
              if (stop.startsWith('refused')) wallet.next = 'fail'
              if (stop.startsWith('declined')) wallet.next = 'decline'
              if (stop === 'timed-out') {
                if (claim) wallet.next = 'expire'
                else chain.expireNext = true
              }
              if (stop.endsWith('-done')) {
                if (claim) claim.left = '0'
                else chain.finishedUnseen = chain.startedUnseen = true
              }
            },
            [stop, opens === EARNINGS_WITHDRAW_LABEL] as const
          )
          await settledPress(asks)
        }
        if (stop === 'slow')
          await expect
            .poll(() => page.evaluate(() => window.__chain.holdRequest))
            .toBe(false)
        if (stop === 'checking-long')
          await expect(content, where).toHaveText(/^\s*Checking your/)
        if (long) await page.clock.fastForward(21_000)
        const waits = long || stop === 'checking' || stop === 'declined'
        const said = content.getByRole(waits ? 'status' : 'alert')
        await expect(said, where).toHaveText(words)
        await settled(page)
        expect(await unreadableWords(sheet.locator('.qt-add')), where).toEqual(
          []
        )
        expect(await pastTheEdge(page), where).toEqual([])
        expect(await outOfReach(page, out), where).toEqual([])
        const button = content.getByRole('button', { name: out })
        expect(await wholeInView(button), `${out}, ${where}`).toBe(true)
        await pressAfterCheck(button)
        if (out === 'Close' || out === 'Not now')
          await expect(content, where).toHaveCount(0)
        else if (out === 'Try again')
          await expect(
            content.getByRole('button', { name: confirm! }),
            where
          ).toBeVisible()
        else if (out === confirm) {
          await expect(content, where).toContainText(
            /Withdrawn\.|Withdrawal started\./
          )
          // The fixture keeps a paid claim here, as the network would: the
          // next size starts with the earnings still there.
          await page.evaluate(() => localStorage.clear())
        } else
          await expect(
            sheet.getByRole('button', { name: /Albedo/ }),
            where
          ).toBeVisible()
      }
    })

test.describe('starting the withdrawal of an open balance', () => {
  // The balance is the emulated chain's own (`?start`, ./fixtures/pocket
  // `chainView`): 20 XLM of the reader's own by default, `gift=` of it
  // practice money. A start in the sheet applies as the index would, so
  // the closing state and its day show without a reload.
  const OPEN = '/pocket?start&role=reader'
  /** 20 XLM of the reader's own, unless the query names the balance. */
  const at = (query = '') =>
    query.includes('balance=')
      ? `${OPEN}${query}`
      : `${OPEN}&balance=20${query}`
  const LABEL = 'Start a withdrawal'
  const CONFIRM = 'Start the withdrawal'
  const TITLE = 'Withdraw your balance'
  const NOTE = 'quilltip-balance-withdraw-sent'

  const log = (page: Page) =>
    page.evaluate(() => window.__wallet.log) as Promise<{
      signed: string[]
      sent: string[]
      woken: number
    }>
  const answer = (page: Page, next: string) =>
    page.evaluate((n) => {
      ;(window.__wallet as { next: string }).next = n
    }, next)
  const root = (page: Page) => page.locator('.qt-pocket:visible')
  const spend = (page: Page) => root(page).locator('.qt-pocket__spend')
  const sheetOf = (page: Page) => page.getByRole('dialog', { name: TITLE })
  const status = (sheet: Locator) =>
    sheet.locator('.qt-add__content').getByRole('status')
  const startButton = (sheet: Locator) =>
    sheet.getByRole('button', { name: CONFIRM })
  const note = (page: Page) =>
    page.evaluate((key) => sessionStorage.getItem(key), NOTE)

  async function openSheet(page: Page, query = '') {
    await page.goto(at(query))
    await press(root(page).getByRole('button', { name: LABEL }))
    const sheet = sheetOf(page)
    await expect(startButton(sheet)).toBeEnabled()
    return sheet
  }

  for (const open of [false, true])
    test(`another reader ${open ? 'while the wallet is open' : 'before the press'}: a new review, and nothing of the first is sent`, async ({
      page,
    }) => {
      const sheet = await openSheet(page, '&connected')
      if (open) {
        await answer(page, 'slow')
        await settledPress(startButton(sheet))
      }
      // Another account, with its own wallet and 5 XLM less.
      await page.evaluate(() => window.__chain.move(-50_000_000, 'other'))
      await expect(startButton(sheet)).toBeEnabled()
      await expect(sheet).not.toContainText('20 XLM')
      await expect(sheet.locator('.qt-add__facts')).toContainText('15 XLM')
      await expect(sheet.locator('.qt-add__facts')).toContainText('GDEF')
      if (open) await page.waitForTimeout(3500)
      // What the first reader’s wallet approved is dropped, never sent.
      expect((await log(page)).signed).toHaveLength(open ? 1 : 0)
      expect((await log(page)).sent).toEqual([])
      // The wallet connected here is not this reader’s: it is not asked.
      await settledPress(startButton(sheet))
      await expect(sheet.getByRole('button', { name: /Albedo/ })).toBeVisible()
      expect((await log(page)).signed).toHaveLength(open ? 1 : 0)
    })

  test('signed out before the press, and once it is sent: it says what is known, with a way to sign in', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await expect(startButton(sheet)).toBeEnabled()
    await signedOut(page, true)
    await saysSignedOut(
      sheet,
      'You are signed out. Sign in to see your balance.'
    )
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
    // The same reader again: a new review, and it is sent this time.
    await signedOut(page, false)
    await expect(startButton(sheet)).toBeEnabled()
    await page.evaluate(() => {
      window.__chain.holdPoll = true
    })
    await settledPress(startButton(sheet))
    await expect.poll(async () => (await log(page)).sent).toHaveLength(1)
    await signedOut(page, true)
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toHaveText('Waiting for Stellar testnet to confirm.')
    // Past the pause before the held answer.
    await page.waitForTimeout(600)
    await page.evaluate(() => window.__chain.answerPoll())
    await saysSignedOut(
      sheet,
      'Stellar testnet confirmed it. Sign in to see your balance.'
    )
    expect((await log(page)).sent).toHaveLength(1)
  })

  test('the review says what starting does, the reader’s wallet signs it, and the closing state shows with its day', async ({
    page,
  }) => {
    await page.goto(at())
    // A quiet control, never the primary one.
    const opener = root(page).getByRole('button', { name: LABEL })
    await expect(opener).toHaveAttribute('data-variant', 'quiet')
    await press(opener)
    const sheet = sheetOf(page)
    await expect(startButton(sheet)).toBeEnabled()
    await expect(sheet).toContainText('Withdraw in about 3 days.')
    await expect(sheet).toContainText(
      'Starting a withdrawal locks your balance for about 3 days. Once it unlocks, the money you added can be withdrawn to your wallet from here.'
    )
    await expect(sheet).toContainText(
      'Until the withdrawal ends, tipping from your balance is paused, quick tips included. It ends when you withdraw after the unlock, or when you add money, which cancels it.'
    )
    const facts = sheet.locator('.qt-add__facts')
    await expect(facts).toContainText('Your money in it')
    await expect(facts).toContainText('20 XLM')
    await expect(facts).toContainText('In about 3 days')
    await expect(facts).toContainText('GABC')
    await expect(facts).toContainText('paid by your wallet')
    await expect(sheet).toContainText(
      'Nothing leaves your balance now. Your wallet asks you to approve the start on Stellar testnet and pays a network fee for it. Quilltip never holds your wallet’s keys.'
    )
    await expect(sheet).toContainText(
      'Quilltip runs on Stellar testnet. Tips have no cash value.'
    )
    // No practice money and no tips owed: neither line.
    await expect(sheet).not.toContainText('practice money')
    await expect(sheet).not.toContainText('already sent')
    // No wallet connected yet: the press connects one first.
    await settledPress(startButton(sheet))
    await settledPress(sheet.getByRole('button', { name: /Albedo/ }))
    await expect(status(sheet)).toHaveText(
      'Albedo is connected. Tap Start the withdrawal to approve it there.'
    )
    expect((await log(page)).signed).toEqual([])
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toContainText('Withdrawal started.')
    // The day comes from the balance read back, as the Pocket says it.
    const day = sheet.locator('.qt-add__body', { hasText: /^Unlocks around / })
    await expect(day).toBeVisible()
    const said = (await day.textContent())!.replace(/\.$/, '')
    await expect(sheet).toContainText(
      'Tipping from your balance stays paused until the withdrawal ends. Once it unlocks, the money you added can be withdrawn to your wallet. Adding money cancels the withdrawal.'
    )
    expect(await log(page)).toMatchObject({
      signed: ['withdraw_start'],
      sent: ['withdraw_start'],
    })
    expect(await note(page)).toBeNull()
    await settledPress(sheet.getByRole('button', { name: 'Done' }))
    await expect(sheet).toHaveCount(0)
    // Behind it, S2's closing state with the same day, and no start.
    await expect(root(page).getByText('Comes back to you')).toBeVisible()
    await expect(root(page).locator('.qt-pocket__closing-title')).toHaveText(
      said
    )
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
  })

  test('with practice money too, the review says it stays, and the closing balance says so without “It can only be tipped.”', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&balance=23&gift=3&connected')
    await expect(sheet.locator('.qt-add__facts')).toContainText('20 XLM')
    await expect(sheet).toContainText(
      'Your practice money stays in your balance. It cannot be tipped until the withdrawal ends.'
    )
    // Before the start, the open balance says what practice money does.
    await expect(root(page)).toContainText('It can only be tipped.')
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toContainText('Withdrawal started.')
    await settledPress(sheet.getByRole('button', { name: 'Done' }))
    // Not all of the figure comes back, so the label never says it does.
    await expect(
      root(page).getByText('In your balance', { exact: true })
    ).toBeVisible()
    await expect(root(page).getByText('Comes back to you')).toHaveCount(0)
    await expect(root(page)).toContainText(
      /Includes \$\d+\.\d\d of practice money\. It stays in your balance\./
    )
    await expect(root(page)).not.toContainText('It can only be tipped.')
    await expect(root(page)).toContainText(
      'Tipping is paused until the withdrawal ends.'
    )
  })

  for (const [name, query, words] of [
    [
      'only practice money',
      '&balance=3&gift=3',
      'Nothing of your own is in your balance to withdraw. Practice money can only be tipped.',
    ],
    [
      'nothing',
      '&balance=0',
      'Your balance is empty, so there is nothing to withdraw.',
    ],
  ] as const)
    test(`with ${name}, no start is offered, and the sheet refuses before the wallet`, async ({
      page,
    }) => {
      await page.goto(at(query))
      await drawn(page)
      await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(
        0
      )
      await expect(spend(page)).not.toContainText('withdrawal')
      // Opened anyway, as a later caller might.
      await page.goto(at(`${query}&open=balance-withdraw&open-start`))
      const sheet = sheetOf(page)
      await expect(status(sheet)).toHaveText(words)
      await expect(startButton(sheet)).toHaveCount(0)
      expect(await log(page)).toMatchObject({ signed: [], sent: [] })
    })

  test('a passkey account is offered no start, and nothing promises one', async ({
    page,
  }) => {
    await page.goto(at('&passkey'))
    await drawn(page)
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
    await expect(spend(page)).not.toContainText(/withdraw/i)
    // Opened anyway: a passkey account has no linked wallet, and a start
    // sends nothing, so the words say only that it cannot start here.
    await page.goto(at('&passkey&linked=no&open=balance-withdraw&open-start'))
    const sheet = sheetOf(page)
    await expect(sheet.locator('.qt-add__content')).toContainText(
      'No wallet is linked to your Quilltip account on Stellar testnet, so a withdrawal cannot start here. Your balance stays as it is.'
    )
    await expect(sheet).not.toContainText('send')
    await expect(startButton(sheet)).toHaveCount(0)
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
  })

  test('declining in the wallet starts nothing and returns to the review', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await answer(page, 'decline')
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toHaveText(
      'This request was cancelled, so it was not sent. Stellar testnet shows no withdrawal under way.'
    )
    expect((await log(page)).sent).toEqual([])
    expect(await note(page)).toBeNull()
    await expect(root(page).getByText('Comes back to you')).toHaveCount(0)
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toContainText('Withdrawal started.')
    expect((await log(page)).sent).toEqual(['withdraw_start'])
  })

  // Two tabs hold the same review, and the first one started the
  // withdrawal. The balance here is still open: the index has not read it.
  for (const next of ['poll-fail', 'fail', 'decline'] as const)
    test(`the first tab started a withdrawal, and this one ${next === 'decline' ? 'is declined' : next === 'fail' ? 'is refused as it is sent' : 'fails on the network'}: it never says that none started`, async ({
      page,
    }) => {
      const sheet = await openSheet(page, '&connected')
      const content = sheet.locator('.qt-add__content')
      await page.evaluate(() => {
        window.__chain.startedUnseen = true
        window.__chain.waitsUnanswered = true
      })
      await answer(page, next)
      const seen = await everySentence(content)
      await settledPress(startButton(sheet))
      const started =
        'A withdrawal of your balance has already started. The money you added can be withdrawn once it unlocks.'
      const answered = () =>
        page.evaluate(() => {
          window.__chain.waitsUnanswered = false
        })
      if (next === 'decline') {
        // No answer in time: the review again, with the request's own end.
        await expect(status(sheet)).toHaveText(
          'This request was cancelled, so it was not sent.'
        )
        await answered()
        await answer(page, next)
        await settledPress(startButton(sheet))
        await expect(content.getByRole('alert')).toHaveText(
          `This request was cancelled, so it was not sent. ${started}`
        )
      } else {
        await expect(status(sheet)).toHaveText(
          'Checking your withdrawal on Stellar testnet.'
        )
        await expect(content.getByRole('button')).toHaveText(['Close'])
        await answered()
        await expect(content.getByRole('alert')).toHaveText(started)
      }
      await expect(content.getByRole('button')).toHaveText(['Close'])
      expect(
        (await seen()).filter((one) =>
          /no withdrawal|can still be tipped/i.test(one)
        )
      ).toEqual([])
    })

  for (const after of ['waits', 'closes the sheet'] as const)
    test(`the first tab started a withdrawal, the network gives no answer here, and the reader ${after}: the balance shows it, with no reload`, async ({
      page,
    }) => {
      await page.clock.install()
      const sheet = await openSheet(page, '&connected')
      const close = sheet
        .locator('.qt-add__content')
        .getByRole('button', { name: 'Close' })
      await page.evaluate(() => {
        window.__chain.startedUnseen = true
        window.__chain.waitsUnanswered = true
      })
      await answer(page, 'fail')
      await settledPress(startButton(sheet))
      await expect(status(sheet)).toHaveText(
        'Checking your withdrawal on Stellar testnet.'
      )
      await page.clock.fastForward(21_000)
      await expect(status(sheet)).toHaveText(
        'Still checking your withdrawal on Stellar testnet. It is taking longer than usual, so this page cannot say yet whether it started. You can wait, or close this. If it started, your balance will show it.'
      )
      if (after === 'closes the sheet') {
        await settledPress(close)
        await expect(sheetOf(page)).toHaveCount(0)
      }
      const shown = root(page).getByText('Comes back to you')
      await expect(shown).toHaveCount(0)
      // Quilltip reads the first tab's start.
      await page.evaluate(() => window.__chain.startedElsewhere())
      if (after === 'waits') {
        await expect(status(sheet)).toHaveText(
          'A withdrawal of your balance has already started. The money you added can be withdrawn once it unlocks.'
        )
        await settledPress(close)
      }
      await expect(shown).toBeVisible()
    })

  test('the first tab sent the very same start: refused here, and it ends as started', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.inAlready = true
    })
    await answer(page, 'fail')
    const seen = await everySentence(sheet.locator('.qt-add__content'))
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toContainText('Withdrawal started.')
    expect(
      (await seen()).filter((one) => /did not go through|try again/i.test(one))
    ).toEqual([])
    expect((await log(page)).signed).toEqual(['withdraw_start'])
  })

  test('timed out here, and the start lands late: checking until then, and never a second request', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    // The network shows none under way, and can still take the request: no
    // answer yet (`withdrawalAfterStart`).
    await page.evaluate(() => {
      window.__chain.expireNext = true
      window.__chain.waitsUnanswered = true
    })
    await settledPress(startButton(sheet))
    const checking = 'Checking your withdrawal on Stellar testnet.'
    await expect(status(sheet)).toHaveText(checking)
    // Past the first question, and the next one three seconds later.
    await page.waitForTimeout(3_500)
    await expect(status(sheet)).toHaveText(checking)
    await expect(
      sheet.locator('.qt-add__content').getByRole('button')
    ).toHaveText(['Close'])
    await page.evaluate(() => {
      window.__chain.inAlready = true
      window.__chain.startedElsewhere()
      window.__chain.waitsUnanswered = false
    })
    await expect(status(sheet)).toContainText('Withdrawal started.')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw_start'],
      sent: ['withdraw_start'],
    })
    expect(await note(page)).toBeNull()
  })

  test('timed out on the network too: none is under way, and Try again asks for a new review', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.expireNext = true
    })
    await settledPress(startButton(sheet))
    await expect(
      sheet.locator('.qt-add__content').getByRole('alert')
    ).toHaveText(
      'This timed out. Stellar testnet shows no withdrawal under way. You can try again.'
    )
    expect(await note(page)).toBeNull()
    await pressAfterCheck(sheet.getByRole('button', { name: 'Try again' }))
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toContainText('Withdrawal started.')
  })

  test('another account in the wallet is refused before anything is signed', async ({
    page,
  }) => {
    const sheet = await openSheet(page)
    await settledPress(startButton(sheet))
    await answer(page, 'wrong-account')
    await settledPress(sheet.getByRole('button', { name: /Albedo/ }))
    await expect(
      sheet.locator('.qt-add__content').getByRole('alert')
    ).toContainText('Switch your wallet to GABC…WXYZ.')
    await expect(
      sheet.locator('.qt-add__content').getByRole('alert')
    ).toContainText('Nothing was signed.')
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
    await expect(
      sheet.getByRole('button', { name: 'Connect again' })
    ).toBeVisible()
  })

  test('with no wallet on this phone, it says where to start it, and nothing changes', async ({
    page,
  }) => {
    test.skip(!hasTouch(), 'phone projects')
    const sheet = await openSheet(page)
    await settledPress(startButton(sheet))
    await settledPress(
      sheet.getByRole('button', { name: 'No wallet on this phone?' })
    )
    await expect(sheet).toContainText(
      'Start the withdrawal on the device where your wallet is: sign in to Quilltip there and open your balance. Nothing has changed here, and your balance can still be tipped.'
    )
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
  })

  for (const [next, words] of [
    [
      'paused',
      'Withdrawing is paused on Quilltip right now. Your balance is safe and stays where it is. Try again later. No money was sent.',
    ],
    [
      'poll-fail',
      'This did not go through. Stellar testnet shows no withdrawal under way. You can try again.',
    ],
    // The send itself throws.
    [
      'fail',
      'This did not go through. Stellar testnet shows no withdrawal under way. You can try again.',
    ],
    [
      'wrong-network',
      'Your wallet signed for another network. Switch it to Testnet, then try again. Nothing was sent.',
    ],
    [
      'blocked',
      'Your browser blocked the Albedo window. Allow pop-ups for this site, then tap Try again. Nothing was sent.',
    ],
  ] as const)
    test(`${next}: plain words, nothing started, and a way on`, async ({
      page,
    }) => {
      if (next === 'paused') {
        // The server's refusal comes at the prepare, before the review.
        await page.goto(at('&connected'))
        await answer(page, next)
        await press(root(page).getByRole('button', { name: LABEL }))
      } else {
        const sheet = await openSheet(page, '&connected')
        await answer(page, next)
        await settledPress(startButton(sheet))
      }
      const sheet = sheetOf(page)
      await expect(
        sheet.locator('.qt-add__content').getByRole('alert')
      ).toHaveText(words)
      expect(await note(page)).toBeNull()
      await expect(root(page).getByText('Comes back to you')).toHaveCount(0)
      await pressAfterCheck(sheet.getByRole('button', { name: 'Try again' }))
      await expect(startButton(sheet)).toBeEnabled()
      await settledPress(startButton(sheet))
      await expect(status(sheet)).toContainText('Withdrawal started.')
      expect((await log(page)).sent.at(-1)).toBe('withdraw_start')
    })

  test('no answer after the send: it checks the same request, and never signs twice', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.pollUnanswered = true
      window.__chain.waitsUnanswered = true
    })
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toHaveText(
      'Checking your withdrawal on Stellar testnet.'
    )
    // Not known yet: the note stays for the request already sent.
    expect(JSON.parse((await note(page))!)).toMatchObject({
      kind: 'start',
      hash: 'tx-withdraw_start',
    })
    await page.evaluate(() => {
      window.__chain.waitsUnanswered = false
    })
    await expect(status(sheet)).toContainText('Withdrawal started.')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw_start'],
      sent: ['withdraw_start'],
    })
    expect(await note(page)).toBeNull()
  })

  test('another account in the wallet signs the start: nothing is sent, and it never says nothing was signed', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await answer(page, 'signs-other')
    await settledPress(startButton(sheet))
    await expect(
      sheet.locator('.qt-add__content').getByRole('alert')
    ).toHaveText(
      'Your wallet signed with another account. Switch it to GABC…WXYZ, the one linked to your Quilltip account, then connect again. Nothing was sent.'
    )
    expect(await log(page)).toMatchObject({
      signed: ['withdraw_start'],
      sent: [],
    })
    expect(await note(page)).toBeNull()
  })

  test('started elsewhere and not in the balance yet: the sheet says a withdrawal already started, signs nothing and offers no second try', async ({
    page,
  }) => {
    await page.goto(at('&connected'))
    // The balance still reads open; the contract refuses as the start is
    // built, before the review.
    await page.evaluate(() => {
      window.__chain.startedUnseen = true
    })
    await press(root(page).getByRole('button', { name: LABEL }))
    const sheet = sheetOf(page)
    await expect(
      sheet.locator('.qt-add__content').getByRole('alert')
    ).toHaveText(
      'A withdrawal of your balance has already started. The money you added can be withdrawn once it unlocks. No money was sent.'
    )
    await expect(startButton(sheet)).toHaveCount(0)
    await expect(sheet.getByRole('button', { name: 'Try again' })).toHaveCount(
      0
    )
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
    expect(await note(page)).toBeNull()
    await settledPress(
      sheet.locator('.qt-add__content').getByRole('button', { name: 'Close' })
    )
    await expect(sheetOf(page)).toHaveCount(0)
  })

  test('started from another device meanwhile: the review ends, and the balance follows', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => window.__chain.startedElsewhere())
    await expect(status(sheet)).toHaveText(
      'A withdrawal of your balance has already started. The money you added can be withdrawn once it unlocks.'
    )
    await expect(sheet.locator('.qt-add__lead')).toHaveText(/^Unlocks around /)
    await expect(startButton(sheet)).toHaveCount(0)
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
    await settledPress(
      sheet.locator('.qt-add__content').getByRole('button', { name: 'Close' })
    )
    await expect(root(page).getByText('Comes back to you')).toBeVisible()
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
  })

  test('started from another device, with only practice money left: the sheet names no money of the reader’s own', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&balance=23&gift=3&connected')
    await page.evaluate(() => {
      window.__chain.startedElsewhere()
      window.__chain.move(-200_000_000)
    })
    await expect(status(sheet)).toHaveText(
      'A withdrawal of your balance has already started. Nothing of your own is left to withdraw, only practice money.'
    )
    await expect(startButton(sheet)).toHaveCount(0)
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
  })

  test('Started waits for the balance read back after the network confirms', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.withhold = true
    })
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toHaveText(
      'Stellar testnet confirmed it. Your balance shows it as soon as Quilltip reads it back.'
    )
    await page.waitForTimeout(1_500)
    await expect(sheet).not.toContainText('Withdrawal started.')
    await expect(root(page).getByText('Comes back to you')).toHaveCount(0)
    await page.evaluate(() => window.__chain.release())
    await expect(status(sheet)).toContainText('Withdrawal started.')
  })

  // The network answers in seconds; the balance follows once the index has
  // read it, a minute or more later. In between, the balance outside the
  // sheet offers no second start.
  const SENT_NOTE =
    'You asked to start a withdrawal, and this page has no answer from Stellar testnet yet. If it went through, your balance will show it.'
  const STARTED_NOTE =
    'Your withdrawal started on Stellar testnet. Your balance is updating.'
  const SENT_LABEL = 'Check the withdrawal'
  const CONFIRMED =
    'Stellar testnet confirmed it. Your balance shows it as soon as Quilltip reads it back.'
  const closeSheet = (sheet: Locator) =>
    settledPress(
      sheet.locator('.qt-add__content').getByRole('button', { name: 'Close' })
    )

  test('a start confirmed and not read back yet: the closed sheet leaves no second start, and its control follows the same request', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.withhold = true
    })
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toHaveText(CONFIRMED)
    await closeSheet(sheet)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
    const said = spend(page).getByText(STARTED_NOTE)
    await expect(said).toBeVisible()
    await expect(said).toHaveAttribute('role', 'status')
    await expect(root(page).getByText('Comes back to you')).toHaveCount(0)
    const check = spend(page).getByRole('button', { name: SENT_LABEL })
    await expect(check).toHaveAttribute('data-variant', 'quiet')
    await settledPress(check)
    // The same request, followed: the wallet is not asked again.
    await expect(sheetOf(page)).toContainText(CONFIRMED)
    await expect(startButton(sheetOf(page))).toHaveCount(0)
    await page.evaluate(() => window.__chain.release())
    await expect(status(sheetOf(page))).toContainText('Withdrawal started.')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw_start'],
      sent: ['withdraw_start'],
    })
    expect(await note(page)).toBeNull()
    await settledPress(
      sheetOf(page)
        .locator('.qt-add__content')
        .getByRole('button', { name: 'Done' })
    )
    await expect(root(page).getByText('Comes back to you')).toBeVisible()
    await expect(spend(page).getByText(STARTED_NOTE)).toHaveCount(0)
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
  })

  test('read back while the sheet is closed: the balance changes by itself, and the note says nothing more', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.withhold = true
    })
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toHaveText(CONFIRMED)
    await closeSheet(sheet)
    await expect(spend(page).getByText(STARTED_NOTE)).toBeVisible()
    const kept = JSON.parse((await note(page))!)
    expect(kept).toMatchObject({
      kind: 'start',
      hash: 'tx-withdraw_start',
      userId: 'reader',
    })
    expect(typeof kept.confirmedAt).toBe('number')
    await page.evaluate(() => window.__chain.release())
    await expect(root(page).getByText('Comes back to you')).toBeVisible()
    await expect(spend(page).getByText(STARTED_NOTE)).toHaveCount(0)
    await expect(
      spend(page).getByRole('button', { name: SENT_LABEL })
    ).toHaveCount(0)
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
    // Marked as shown, or taken by the flow that followed it: either way
    // it says nothing more outside the sheet, also for a later, open
    // balance.
    await expect
      .poll(async () => {
        const left = await note(page)
        return left === null || JSON.parse(left).shown === true
      })
      .toBe(true)
    await page.evaluate(() => window.__chain.cancelWithdrawal())
    await expect(root(page).getByRole('button', { name: LABEL })).toBeVisible()
    await expect(spend(page).getByText(STARTED_NOTE)).toHaveCount(0)
  })

  test('a reload while a sent start is not read back: still no second start', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.withhold = true
    })
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toHaveText(CONFIRMED)
    await closeSheet(sheet)
    // The emulated chain starts again with the page: an open balance, as a
    // balance the index has not caught up on reads. The tab's note stays.
    await page.reload()
    await expect(spend(page).getByText(STARTED_NOTE)).toBeVisible()
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
    await expect(
      spend(page).getByRole('button', { name: SENT_LABEL })
    ).toBeVisible()
  })

  test('a start sent and not yet answered by the network says it was asked for, never that it started', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.holdPoll = true
      window.__chain.withhold = true
    })
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toContainText('Starting the withdrawal.')
    await closeSheet(sheet)
    await expect(spend(page).getByText(SENT_NOTE)).toBeVisible()
    await expect(spend(page).getByText(STARTED_NOTE)).toHaveCount(0)
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
    // The network's answer comes with the sheet closed: the words follow.
    await page.evaluate(() => window.__chain.answerPoll())
    await expect(spend(page).getByText(STARTED_NOTE)).toBeVisible()
    await expect(spend(page).getByText(SENT_NOTE)).toHaveCount(0)
  })

  test('a confirmed start the balance still does not show: the note outlasts the request’s own six minutes and ends 15 minutes after the confirmation', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto(at('&connected'))
    await page.evaluate((key) => {
      sessionStorage.setItem(
        key,
        JSON.stringify({
          kind: 'start',
          address: 'GREADER',
          userId: 'reader',
          hash: 'tx-withdraw_start',
          maxTime: Math.floor(Date.now() / 1000) + 300,
          nothingSent: true,
          confirmedAt: Date.now(),
        })
      )
    }, NOTE)
    await page.reload()
    await expect(spend(page).getByText(STARTED_NOTE)).toBeVisible()
    // Past the request's time bound and its minute: still said.
    await page.clock.fastForward(7 * 60_000)
    await expect(spend(page).getByText(STARTED_NOTE)).toBeVisible()
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
    // At the bound, with the balance still read as open: the page goes by
    // the balance read alone again, and both actions are back.
    await page.clock.fastForward(8 * 60_000 + 1_000)
    await expect(spend(page).getByText(STARTED_NOTE)).toHaveCount(0)
    await expect(root(page).getByRole('button', { name: LABEL })).toBeVisible()
    await expect(
      root(page).getByRole('link', { name: 'Add testnet money' })
    ).toBeVisible()
  })

  test('the note is this tab’s alone: a second tab on the same open balance still offers the start and adding money', async ({
    page,
    context,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.withhold = true
    })
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toHaveText(CONFIRMED)
    await closeSheet(sheet)
    await expect(spend(page).getByText(STARTED_NOTE)).toBeVisible()
    const second = await context.newPage()
    await second.goto(at('&connected'))
    await expect(
      root(second).getByRole('button', { name: LABEL })
    ).toBeVisible()
    await expect(
      root(second).getByRole('link', { name: 'Add testnet money' })
    ).toBeVisible()
    await expect(spend(second).getByText(STARTED_NOTE)).toHaveCount(0)
    await second.close()
  })

  // A deposit the network confirmed while the balance read is behind: the
  // sheet says Added, and the figure outside it is still the earlier one.
  const ADDED_NOTE = 'quilltip-balance-deposit-added'
  const ADDED_LINE =
    '$10.00 added on Stellar testnet. Your balance is updating.'
  const addedLine = (page: Page) =>
    root(page).getByRole('status').filter({ hasText: ADDED_LINE })
  const addedNote = (page: Page) =>
    page.evaluate((key) => sessionStorage.getItem(key), ADDED_NOTE)
  const figure = (page: Page) =>
    spend(page).locator('.qt-money__digits').first()
  /** A note as the sheet writes it, then the page loaded again to read it. */
  async function seedAdded(
    page: Page,
    over: { userId?: string; agoMs?: number } = {}
  ) {
    await page.evaluate(
      ([key, userId, agoMs]) => {
        sessionStorage.setItem(
          key,
          JSON.stringify({
            userId,
            address: 'GREADER',
            hash: 'tx-deposit',
            amount: '785373993',
            cents: 1000,
            confirmedAt: Date.now() - agoMs,
          })
        )
      },
      [ADDED_NOTE, over.userId ?? 'reader', over.agoMs ?? 0] as const
    )
    await page.reload()
  }

  test('a deposit Stellar testnet confirmed that the balance does not show yet: the page says it is added once the sheet is closed, and the line goes when the balance shows it', async ({
    page,
  }) => {
    await page.goto(at('&connected'))
    const before = (await figure(page).textContent())!
    await expect(addedLine(page)).toHaveCount(0)
    await page.evaluate(() => {
      window.__chain.withhold = true
    })
    await press(root(page).getByRole('link', { name: 'Add testnet money' }))
    const sheet = page.getByRole('dialog', { name: 'Add money' })
    await settledPress(sheet.getByRole('button', { name: 'Review $10' }))
    await settledPress(
      sheet.getByRole('button', { name: 'Add $10', exact: true })
    )
    await expect(sheet).toContainText('Added $10.00.')
    await settledPress(sheet.getByRole('button', { name: 'Done' }))
    await expect(sheet).toHaveCount(0)
    // Not applied by the index yet: the earlier figure, and the line.
    await expect(figure(page)).toHaveText(before)
    await expect(addedLine(page)).toBeVisible()
    // What this tab keeps: the account, the wallet, the transaction, the
    // two amounts and the time. No key.
    const kept = JSON.parse((await addedNote(page))!)
    expect(Object.keys(kept).sort()).toEqual([
      'address',
      'amount',
      'cents',
      'confirmedAt',
      'hash',
      'userId',
    ])
    expect(kept).toMatchObject({
      userId: 'reader',
      hash: 'tx-deposit',
      cents: 1000,
    })
    // The index applies the deposit: the figure holds it, the line goes,
    // and the note with it.
    await page.evaluate(() => window.__chain.release())
    await expect(addedLine(page)).toHaveCount(0)
    await expect(figure(page)).not.toHaveText(before)
    await expect.poll(() => addedNote(page)).toBeNull()
    expect(await log(page)).toMatchObject({
      signed: ['deposit'],
      sent: ['deposit'],
      woken: 1,
    })
  })

  test('a first deposit, with no balance yet: the page says it is added until the balance shows it', async ({
    page,
  }) => {
    await page.goto(at('&balance=0&connected'))
    await expect(figure(page)).toHaveText('$0.00')
    await expect(addedLine(page)).toHaveCount(0)
    await page.evaluate(() => {
      window.__chain.withhold = true
    })
    await press(root(page).getByRole('link', { name: 'Add testnet money' }))
    const sheet = page.getByRole('dialog', { name: 'Add money' })
    await settledPress(sheet.getByRole('button', { name: 'Review $10' }))
    await settledPress(
      sheet.getByRole('button', { name: 'Add $10', exact: true })
    )
    await expect(sheet).toContainText('Added $10.00.')
    await settledPress(sheet.getByRole('button', { name: 'Done' }))
    await expect(sheet).toHaveCount(0)
    await expect(figure(page)).toHaveText('$0.00')
    await expect(addedLine(page)).toBeVisible()
    await page.evaluate(() => window.__chain.release())
    await expect(addedLine(page)).toHaveCount(0)
    await expect(figure(page)).not.toHaveText('$0.00')
  })

  test('a deposit that the balance shows at once leaves no line behind', async ({
    page,
  }) => {
    await page.goto(at('&connected'))
    const before = (await figure(page).textContent())!
    await press(root(page).getByRole('link', { name: 'Add testnet money' }))
    const sheet = page.getByRole('dialog', { name: 'Add money' })
    await settledPress(sheet.getByRole('button', { name: 'Review $10' }))
    await settledPress(
      sheet.getByRole('button', { name: 'Add $10', exact: true })
    )
    await expect(sheet).toContainText('Added $10.00.')
    await settledPress(sheet.getByRole('button', { name: 'Done' }))
    await expect(figure(page)).not.toHaveText(before)
    await expect(addedLine(page)).toHaveCount(0)
    await expect.poll(() => addedNote(page)).toBeNull()
  })

  test('a reload while a confirmed deposit is not in the balance: the line is still there', async ({
    page,
  }) => {
    await page.goto(at('&connected'))
    // The emulated chain starts again with each load: the earlier figure,
    // as a balance the index has not caught up on reads.
    await seedAdded(page)
    await expect(addedLine(page)).toBeVisible()
    await expect(
      root(page).getByRole('link', { name: 'Add testnet money' })
    ).toBeVisible()
  })

  test('another account’s confirmed deposit, and one confirmed more than 15 minutes ago, say nothing', async ({
    page,
  }) => {
    for (const over of [{ userId: 'another-reader' }, { agoMs: 16 * 60_000 }]) {
      await page.goto(at('&connected'))
      await seedAdded(page, over)
      await expect(
        root(page).getByRole('button', { name: LABEL })
      ).toBeVisible()
      await expect(addedLine(page)).toHaveCount(0)
    }
  })

  test('a confirmed deposit the balance still does not show: the line outlasts six minutes and goes 15 minutes after the confirmation', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto(at('&connected'))
    await seedAdded(page)
    await expect(addedLine(page)).toBeVisible()
    await page.clock.fastForward(7 * 60_000)
    await expect(addedLine(page)).toBeVisible()
    await page.clock.fastForward(8 * 60_000 + 1_000)
    await expect(addedLine(page)).toHaveCount(0)
    // The page is the balance read's alone again.
    await expect(root(page).getByRole('button', { name: LABEL })).toBeVisible()
    await expect(
      root(page).getByRole('link', { name: 'Add testnet money' })
    ).toBeVisible()
  })

  // Adding money cancels a withdrawal's wait. The sheet reads the wait
  // from the network as it builds the request, so a start the balance does
  // not show yet is on the review, and only the button that names the
  // withdrawal cancels it.
  const openAddMoney = async (page: Page) => {
    await press(root(page).getByRole('link', { name: 'Add testnet money' }))
    return page.getByRole('dialog', { name: 'Add money' })
  }
  const KEEP = 'Keep the withdrawal'
  const ADD_AND_CANCEL = 'Add $10 and cancel the withdrawal'

  test('a withdrawal started elsewhere that the balance does not show: the review of Add money names it, and Keep the withdrawal signs nothing', async ({
    page,
  }) => {
    await page.goto(at('&connected'))
    await page.evaluate(() => {
      window.__chain.startedUnseen = true
    })
    const sheet = await openAddMoney(page)
    // The balance still reads open: nothing is said before the amount.
    await expect(
      sheet.getByRole('button', { name: 'Review $10' })
    ).toBeVisible()
    await expect(sheet).not.toContainText('A withdrawal of your balance')
    await settledPress(sheet.getByRole('button', { name: 'Review $10' }))
    const keep = sheet.getByRole('button', { name: KEEP })
    await expect(keep).toHaveAttribute('data-variant', 'primary')
    await expect(
      sheet.getByRole('button', { name: ADD_AND_CANCEL })
    ).toHaveAttribute('data-variant', 'secondary')
    await expect(sheet).toContainText(
      'A withdrawal of your balance is under way. Adding money cancels it, and your balance stays here.'
    )
    await expect(
      sheet.getByRole('button', { name: 'Add $10', exact: true })
    ).toHaveCount(0)
    await expect(sheet).not.toContainText('quick tips')
    await settledPress(keep)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await log(page)).toMatchObject({ signed: [], sent: [], woken: 0 })
  })

  test('the button that names the withdrawal adds the money: one signature, one send, and Quilltip is asked once to read the network', async ({
    page,
  }) => {
    await page.goto(at('&connected'))
    await page.evaluate(() => {
      window.__chain.startedUnseen = true
    })
    const sheet = await openAddMoney(page)
    await settledPress(sheet.getByRole('button', { name: 'Review $10' }))
    await settledPress(sheet.getByRole('button', { name: ADD_AND_CANCEL }))
    await expect(sheet).toContainText('Added $10.00.')
    expect(await log(page)).toMatchObject({
      signed: ['deposit'],
      sent: ['deposit'],
      woken: 1,
    })
  })

  test('a withdrawal that starts between the review and the press: nothing is sent, and the next review names the withdrawal', async ({
    page,
  }) => {
    await page.goto(at('&connected'))
    const sheet = await openAddMoney(page)
    await settledPress(sheet.getByRole('button', { name: 'Review $10' }))
    const add = sheet.getByRole('button', { name: 'Add $10', exact: true })
    await expect(add).toBeVisible()
    await page.evaluate(() => {
      window.__chain.startAtPress = true
    })
    await settledPress(add)
    // The wallet approved: the sheet says what became of that.
    await expect(sheet).toContainText(
      'You approved this in your wallet, but Quilltip did not send it. A withdrawal of your balance just started, changed or ended. Check your balance before you try again.'
    )
    expect(await log(page)).toMatchObject({
      signed: ['deposit'],
      sent: [],
      woken: 0,
    })
    await expect(addedLine(page)).toHaveCount(0)
    await settledPress(sheet.getByRole('button', { name: 'Try again' }))
    await expect(sheet.getByRole('button', { name: KEEP })).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: ADD_AND_CANCEL })
    ).toBeVisible()
    expect((await log(page)).sent).toEqual([])
  })

  test('the withdrawal cannot be checked: no review, nothing signed, and Try again reads it again', async ({
    page,
  }) => {
    await page.goto(at('&connected'))
    await page.evaluate(() => {
      window.__chain.waitUnread = true
    })
    const sheet = await openAddMoney(page)
    await settledPress(sheet.getByRole('button', { name: 'Review $10' }))
    await expect(sheet).toContainText(
      'Quilltip couldn’t check for a withdrawal. Check your balance and try again. Nothing was sent.'
    )
    await expect(
      sheet.getByRole('button', { name: 'Add $10', exact: true })
    ).toHaveCount(0)
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
    await settledPress(sheet.getByRole('button', { name: 'Try again' }))
    await expect(
      sheet.getByRole('button', { name: 'Add $10', exact: true })
    ).toBeVisible()
  })

  test('the check has no answer after the wallet approved: the sheet says the approval was not sent, and Try again builds a new request', async ({
    page,
  }) => {
    await page.goto(at('&connected'))
    const sheet = await openAddMoney(page)
    await settledPress(sheet.getByRole('button', { name: 'Review $10' }))
    await page.evaluate(() => {
      window.__chain.pressUnanswered = true
    })
    await settledPress(
      sheet.getByRole('button', { name: 'Add $10', exact: true })
    )
    await expect(sheet).toContainText(
      'You approved this in your wallet, but Quilltip did not send it. Quilltip couldn’t check for a withdrawal. Check your balance and try again.'
    )
    expect(await log(page)).toMatchObject({
      signed: ['deposit'],
      sent: [],
      woken: 0,
    })
    await expect(addedLine(page)).toHaveCount(0)
    // A new request: reviewed again, and signed again.
    await settledPress(sheet.getByRole('button', { name: 'Try again' }))
    await settledPress(
      sheet.getByRole('button', { name: 'Add $10', exact: true })
    )
    await expect(sheet).toContainText('Added $10.00.')
    expect(await log(page)).toMatchObject({
      signed: ['deposit', 'deposit'],
      sent: ['deposit'],
      woken: 1,
    })
  })

  test('the reader leaves while an approved request waits for the check: the check then passes, and nothing is sent', async ({
    page,
  }) => {
    await page.goto(at('&connected'))
    const sheet = await openAddMoney(page)
    await settledPress(sheet.getByRole('button', { name: 'Review $10' }))
    await page.evaluate(() => {
      window.__chain.holdPressCheck = true
    })
    await settledPress(
      sheet.getByRole('button', { name: 'Add $10', exact: true })
    )
    // The wallet has approved; the check has not answered.
    await expect.poll(async () => (await log(page)).signed).toEqual(['deposit'])
    await settledPress(sheet.getByRole('button', { name: 'Cancel' }))
    await expect(sheet).toContainText(
      'This request was cancelled, so it added no money.'
    )
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.evaluate(() => window.__chain.releasePressCheck())
    await page.waitForTimeout(1500)
    expect(await log(page)).toMatchObject({ sent: [], woken: 0 })
    await expect(addedLine(page)).toHaveCount(0)
  })

  test('Quilltip is asked to read the network once after a confirmed start, and not after one that failed', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toContainText('Withdrawal started.')
    expect((await log(page)).woken).toBe(1)
    // A new page, and a start the network does not confirm.
    const again = await openSheet(page, '&connected')
    await answer(page, 'poll-fail')
    await settledPress(startButton(again))
    await expect(
      again.locator('.qt-add__content').getByRole('alert')
    ).toContainText('This did not go through.')
    expect((await log(page)).woken).toBe(0)
  })

  test('a start that was never sent leaves the button as it was', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await answer(page, 'decline')
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toHaveText(
      'This request was cancelled, so it was not sent. Stellar testnet shows no withdrawal under way.'
    )
    expect(await note(page)).toBeNull()
    await settledPress(sheet.getByRole('button', { name: 'Not now' }))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(root(page).getByRole('button', { name: LABEL })).toBeVisible()
    await expect(spend(page).getByText(SENT_NOTE)).toHaveCount(0)
  })

  test('a read back that stays behind says the reader need not do anything, and Started still waits for it', async ({
    page,
  }) => {
    await page.clock.install()
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.withhold = true
    })
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toHaveText(
      'Stellar testnet confirmed it. Your balance shows it as soon as Quilltip reads it back.'
    )
    await page.clock.fastForward(21_000)
    await expect(status(sheet)).toHaveText(
      'Stellar testnet confirmed it. Your balance is updating. You need not do anything, and you can close this.'
    )
    await expect(sheet).not.toContainText('Withdrawal started.')
    await expect(
      sheet.locator('.qt-add__content').getByRole('button', { name: 'Close' })
    ).toBeVisible()
    await page.evaluate(() => window.__chain.release())
    await expect(status(sheet)).toContainText('Withdrawal started.')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw_start'],
      sent: ['withdraw_start'],
    })
  })

  test('a start on its way is followed after the sheet is reopened, never signed twice', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.holdPoll = true
      window.__chain.withhold = true
    })
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toContainText('Starting the withdrawal.')
    await settledPress(
      sheet.locator('.qt-add__content').getByRole('button', { name: 'Close' })
    )
    await expect(sheet).toHaveCount(0)
    // Still open in the index: no second start is offered, and the control
    // in its place follows the one sent.
    await expect(root(page).getByRole('button', { name: LABEL })).toHaveCount(0)
    await settledPress(root(page).getByRole('button', { name: SENT_LABEL }))
    await expect(status(sheetOf(page))).toContainText(
      'Starting the withdrawal.'
    )
    await expect(startButton(sheetOf(page))).toHaveCount(0)
    await page.evaluate(() => window.__chain.release())
    await expect(status(sheetOf(page))).toContainText('Withdrawal started.')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw_start'],
      sent: ['withdraw_start'],
    })
  })

  test('a start on its way is followed after a reload, never signed again', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected')
    await page.evaluate(() => {
      window.__chain.holdPoll = true
      window.__chain.withhold = true
    })
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toContainText('Starting the withdrawal.')
    // What this tab keeps: the kind, the address, the account, the hash and
    // the time bound. No key and no amount.
    const kept = JSON.parse((await note(page))!)
    expect(Object.keys(kept).sort()).toEqual([
      'address',
      'hash',
      'kind',
      'maxTime',
      'nothingSent',
      'userId',
    ])
    expect(kept).toMatchObject({
      kind: 'start',
      hash: 'tx-withdraw_start',
      nothingSent: true,
    })
    await page.reload()
    await page.evaluate(() => {
      window.__chain.holdPoll = true
    })
    await press(root(page).getByRole('button', { name: SENT_LABEL }))
    const again = sheetOf(page)
    await expect(status(again)).toContainText('Starting the withdrawal.')
    await expect(startButton(again)).toHaveCount(0)
    // The network answers and the index applies it: Started, with nothing
    // signed in this page.
    await page.evaluate(() => {
      window.__chain.startedElsewhere()
      window.__chain.answerPoll()
    })
    await expect(status(again)).toContainText('Withdrawal started.')
    expect(await log(page)).toMatchObject({ signed: [], sent: [] })
    expect(await note(page)).toBeNull()
  })

  test('quick tips on this device are off once the withdrawal has started', async ({
    page,
  }) => {
    const sheet = await openSheet(page, '&connected&device=ready')
    await expect(
      root(page).getByRole('region', { name: 'Quick tips' })
    ).toBeVisible()
    await settledPress(startButton(sheet))
    await expect(status(sheet)).toContainText('Withdrawal started.')
    await settledPress(sheet.getByRole('button', { name: 'Done' }))
    await expect(root(page).getByText('Comes back to you')).toBeVisible()
    await expect(
      root(page).getByRole('region', { name: 'Quick tips' })
    ).toHaveCount(0)
  })

  test('a double press asks the wallet once', async ({ page }) => {
    const sheet = await openSheet(page, '&connected')
    await settledDoublePress(startButton(sheet))
    // The counts first: a failure then says how often the wallet was asked.
    await expect
      .poll(() => log(page))
      .toMatchObject({ signed: ['withdraw_start'], sent: ['withdraw_start'] })
    await expect(status(sheet)).toContainText('Withdrawal started.')
    expect(await log(page)).toMatchObject({
      signed: ['withdraw_start'],
      sent: ['withdraw_start'],
    })
  })

  test('works with the keyboard alone, and focus follows each state', async ({
    page,
    browserName,
  }) => {
    test.skip(hasTouch(), 'keyboard projects')
    await page.goto(at('&connected'))
    const opener = root(page).getByRole('button', { name: LABEL })
    await opener.focus()
    await page.keyboard.press('Enter')
    const sheet = sheetOf(page)
    await expect(startButton(sheet)).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(opener).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(startButton(sheet)).toBeEnabled()
    for (let i = 0; i < 20; i++) {
      if ((await focused(page)).text === CONFIRM) break
      await page.keyboard.press(tabKey(browserName))
    }
    expect((await focused(page)).text).toBe(CONFIRM)
    await enterOnceDrawn(page)
    await expect(status(sheet)).toContainText('Withdrawal started.')
    expect(
      await sheet.evaluate((el) => el.contains(document.activeElement))
    ).toBe(true)
    for (let i = 0; i < 20; i++) {
      if ((await focused(page)).text === 'Done') break
      await page.keyboard.press(tabKey(browserName))
    }
    await page.keyboard.press('Enter')
    await expect(sheet).toHaveCount(0)
  })

  for (const scale of [100, 200])
    for (const [font, wideFont] of FONTS)
      test(`at ${scale}% text in ${font} the start stays whole at 320, 375 and 1440`, async ({
        page,
      }) => {
        test.skip(
          !test.info().project.name.endsWith('-390'),
          'one project per browser'
        )
        await page.addInitScript((scale) => {
          document.addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = `${scale}%`
          })
        }, scale)
        for (const width of [320, 375, 1440]) {
          const where = `review at ${width}`
          await page.setViewportSize({ width, height: 844 })
          // Own and practice money, so every line of the review shows.
          await page.goto(
            at('&balance=23&gift=3&connected&open=balance-withdraw&open-start')
          )
          if (wideFont) await setInAWideFont(page)
          const sheet = sheetOf(page)
          const button = startButton(sheet)
          await expect(button, where).toBeVisible()
          await settled(page)
          expect(await brokenOrWide(sheet.locator('.qt-add')), where).toEqual(
            []
          )
          expect(await pastTheEdge(page), where).toEqual([])
          const done = `done at ${width}`
          await settledPress(button)
          await expect(status(sheet), done).toContainText('Withdrawal started.')
          await settled(page)
          expect(await brokenOrWide(sheet.locator('.qt-add')), done).toEqual([])
          expect(await pastTheEdge(page), done).toEqual([])
        }
      })

  for (const scale of [100, 200])
    for (const [font, setFonts] of FONTS_WITH_AMOUNTS)
      test(`at ${scale}% text in ${font} the words for a balance that is behind stay whole at 320 and 375`, async ({
        page,
      }) => {
        test.skip(
          !test.info().project.name.endsWith('-390'),
          'one project per browser'
        )
        await page.addInitScript((scale) => {
          document.addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = `${scale}%`
          })
        }, scale)
        const whole = async (part: Locator, what: string) => {
          await settled(page)
          expect(await unreadableWords(part), what).toEqual([])
        }
        for (const width of [320, 375]) {
          await page.setViewportSize({ width, height: 844 })
          await page.goto(at('&connected'))
          // Each width a fresh balance: this tab forgets the last one's note.
          await page.evaluate(() => sessionStorage.clear())
          // A start with no answer and a balance that does not show it yet:
          // it checks, then the note outside.
          const sheet = await openSheet(page, '&connected')
          await setFonts(page)
          await page.evaluate(() => {
            window.__chain.pollUnanswered = true
            window.__chain.waitsUnanswered = true
            window.__chain.withhold = true
          })
          await settledPress(startButton(sheet))
          await expect(status(sheet)).toHaveText(
            'Checking your withdrawal on Stellar testnet.'
          )
          await whole(sheet.locator('.qt-add'), `checking at ${width}`)
          await settledPress(
            sheet
              .locator('.qt-add__content')
              .getByRole('button', { name: 'Close' })
          )
          await expect(spend(page).getByText(SENT_NOTE)).toBeVisible()
          await whole(spend(page), `no answer at ${width}`)
          // A deposit that Stellar testnet confirmed.
          await page.evaluate(() => sessionStorage.clear())
          await seedAdded(page)
          await setFonts(page)
          await expect(addedLine(page)).toBeVisible()
          await whole(spend(page), `added at ${width}`)
        }
      })
})

test.describe('receipts and money sheets', () => {
  test('a row opens its receipt as a sheet; the split is stated once', async ({
    page,
  }) => {
    await page.goto('/?scenario=ready')
    await openFromBar(page)
    const link = pocket(page).getByRole('button', { name: 'Wen Hsu' }).first()
    await link.focus()
    await press(link)
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toBeVisible()
    expect(new URL(page.url()).pathname).toBe('/')
    await expect.poll(async () => (await focused(page)).text).toBe('Receipt')
    await expect(receipt.locator('.qt-money__digits').first()).toHaveText(
      '$0.10'
    )
    await expect(
      receipt.getByText('$0.0975, after Quilltip’s $0.0025')
    ).toHaveCount(1)
    await expect(receipt.getByRole('link', { name: /^View/ })).toHaveAttribute(
      'href',
      /stellar\.expert\/explorer\/testnet\/tx\//
    )
    // Dollars on the receipt: the testnet line with them, once.
    await expect(
      receipt.getByText(
        'Quilltip runs on Stellar testnet. Tips have no cash value.'
      )
    ).toBeVisible()
    await expect(receipt.locator('.qt-testnet')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(receipt).toBeHidden()
    await expect(pocket(page)).toBeVisible()
    await expect.poll(async () => (await focused(page)).text).toBe('Wen Hsu')
  })

  test('the receipt of a tip sent says the reader’s supporter number', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&supporter=12')
    await press(page.getByRole('button', { name: 'Wen Hsu' }).first())
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(
      receipt.getByText('You’re supporter 12 of this article.', {
        exact: true,
      })
    ).toBeVisible()
    // A tip received has no such line: the number is the reader's own.
    await page.goto('/pocket?scenario=ready&supporter=12')
    await press(page.getByRole('button', { name: 'A reader' }).first())
    await expect(receipt).toContainText('Your share')
    await expect(receipt.getByText(/supporter/)).toHaveCount(0)
  })

  test('the first supporter reads so; with no number there is no line', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&supporter=1')
    const row = page.getByRole('button', { name: 'Wen Hsu' }).first()
    await press(row)
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(
      receipt.getByText('You’re the first supporter of this article.')
    ).toBeVisible()
    await page.goto('/pocket?scenario=ready')
    await press(row)
    await expect(receipt).toContainText('Writer’s share')
    await expect(receipt.getByText(/supporter/)).toHaveCount(0)
  })

  test('a tip that arrived with no public record keeps its amount and its words', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=reader&no-record')
    const open = page.getByRole('button', {
      name: 'Wen Hsu, minus 50 cents, open receipt',
      exact: true,
    })
    // The button holds the name alone; the amount stands beside it in the row.
    await expect(page.locator('.qt-activity', { has: open })).toContainText(
      '$0.50'
    )
    await press(open)
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt.locator('.qt-money__digits').first()).toHaveText(
      '$0.50'
    )
    const fact = (label: string) =>
      receipt.locator('.qt-pocket__facts > div').filter({
        has: page.locator('dt', { hasText: label }),
      })
    await expect(fact('Status').locator('dd')).toHaveText('Arrived')
    await expect(receipt.getByText('It reached the writer.')).toBeVisible()
    await expect(fact('Writer’s share').locator('dd')).toHaveText(
      '$0.4875, after Quilltip’s $0.0125'
    )
    await expect(fact('Exact amount').locator('dd')).not.toBeEmpty()
    // No transaction is known, so no record and no link: nothing else goes.
    await expect(receipt).not.toContainText('Public record')
    await expect(receipt.getByRole('link', { name: /^View/ })).toHaveCount(0)
    await expect(receipt.getByRole('button', { name: /^Send/ })).toHaveCount(0)
    const facts = await receipt
      .locator('.qt-pocket__facts dd')
      .evaluateAll((all) => all.map((dd) => dd.textContent?.trim() ?? ''))
    expect(facts.length).toBeGreaterThanOrEqual(5)
    expect(facts.filter((text) => text === '')).toEqual([])
  })

  test('a tip that goes from arrived back to on its way and arrives again stays one row', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=empty&role=reader&live-tip')
    const rows = page.getByRole('button', { name: /^Wen Hsu, / })
    // The status stands beside the button, which holds the name alone.
    const drawn = page.locator('.qt-activity', { has: rows })
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    const move = (status: 'sent' | 'on-chain') =>
      page.evaluate(
        (status) =>
          (
            window as unknown as {
              moveLiveTip(status: 'sent' | 'on-chain'): void
            }
          ).moveLiveTip(status),
        status
      )
    // Opens the receipt of the one row, checks it, and puts it away.
    const check = async (arrived: boolean) => {
      await expect(rows).toHaveCount(1)
      await press(rows)
      await expect(receipt).toBeVisible()
      await expect(receipt.locator('.qt-money__digits').first()).toHaveText(
        '$0.10'
      )
      if (arrived) {
        await expect(receipt.getByText('Arrived', { exact: true })).toHaveCount(
          1
        )
        await expect(receipt.getByText('It reached the writer.')).toHaveCount(1)
        await expect(receipt).toContainText('Public record')
      } else {
        await expect(
          receipt.getByText('On its way', { exact: true })
        ).toHaveCount(1)
        await expect(receipt).not.toContainText('Arrived')
        await expect(receipt).not.toContainText('Public record')
      }
      await expect(receipt.getByRole('button', { name: /^Send/ })).toHaveCount(
        0
      )
      await page.keyboard.press('Escape')
      await expect(receipt).toBeHidden()
      // A pointer press right after a sheet closes does nothing
      // (system/pressGuard.ts): the reader's next press comes later.
      await page.waitForTimeout(PRESS_HOLD_MS + 100)
    }
    await expect(rows).toHaveAccessibleName(
      'Wen Hsu, minus 10 cents, open receipt'
    )
    await check(true)
    await move('sent')
    // The row's status and its name both say the change.
    await expect(drawn).toContainText('On its way')
    await expect(rows).toHaveAccessibleName(
      'Wen Hsu, On its way, minus 10 cents, open receipt'
    )
    await check(false)
    await move('on-chain')
    await expect(drawn).not.toContainText('On its way')
    await expect(rows).toHaveAccessibleName(
      'Wen Hsu, minus 10 cents, open receipt'
    )
    await check(true)
  })

  test('a partly paid tip says what arrived and what waits', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=partly-paid&role=reader')
    await press(page.getByRole('button', { name: 'Wen Hsu' }).first())
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toContainText(
      '$0.10 reached the writer; $0.15 is waiting'
    )
    await expect(receipt).not.toContainText('not charged')
  })

  test('Add money from a tip opens the add money sheet over the article, and gives focus back', async ({
    page,
  }) => {
    await page.goto('/article?scenario=ready')
    const sheet = await openAddMoney(page)
    expect(new URL(page.url()).pathname).toBe('/article')
    await expect
      .poll(async () => (await focused(page)).text)
      .toBe('Add money to tip $1.00')
    await expect(sheet).toContainText(
      'Nothing is sent until you tap Tip again.'
    )
    // Amounts first; nothing is asked of a wallet before the review.
    await expect(
      sheet.getByRole('button', { name: /^Review \$/ })
    ).toBeVisible()
    await expect(sheet.getByRole('button', { name: /^Add \$/ })).toHaveCount(0)
    // The one testnet line, at the foot of the sheet where money comes in.
    const text = await sheet.innerText()
    expect(text).not.toMatch(/practice money/i)
    await expect(
      sheet.getByText(
        'Quilltip runs on Stellar testnet. Tips have no cash value.',
        { exact: true }
      )
    ).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect
      .poll(
        async () =>
          await page.evaluate(() =>
            document.activeElement?.getAttribute('data-fixture')
          )
      )
      .toBe('needs-funds')
  })

  test('withdrawal moves focus from Withdraw to status and then to Done', async ({
    page,
  }) => {
    await page.goto('/?scenario=ready&role=writer&withdraw=ready')
    await openFromBar(page)
    const open = pocket(page).getByRole('button', { name: 'Withdraw $0.6825' })
    await open.focus()
    await press(open)
    const sheet = page.getByRole('dialog', { name: 'Withdraw' })
    const withdraw = sheet.getByRole('button', {
      name: 'Withdraw',
      exact: true,
    })
    await expect(withdraw).toBeFocused()
    await press(withdraw)
    const status = sheet.getByRole('status', { name: 'Withdrawal update' })
    await expect(status).toHaveCount(1)
    await expect(status).toHaveAttribute('aria-live', 'polite')
    await expect(status).toHaveText('Sending…')
    await expect(
      sheet.locator('[aria-label="Withdrawal status"]')
    ).toBeFocused()
    await expect(sheet.locator('button[data-variant="primary"]')).toHaveCount(0)
    await expect(status).toHaveText('Checking…')
    await expect(
      sheet.locator('[aria-label="Withdrawal status"]')
    ).toBeFocused()
    await expect(sheet.locator('button[data-variant="primary"]')).toHaveCount(0)
    await expect(
      sheet.getByText('Received. $0.6825 is in your wallet.', { exact: true })
    ).toBeVisible()
    const done = sheet.getByRole('button', { name: 'Done' })
    await expect(done).toBeFocused()
    await press(done)
    await expect(sheet).toBeHidden()
    await expect(
      pocket(page).getByRole('button', { name: 'View withdrawal' })
    ).toBeFocused()
  })

  test('a tip waiting for balance states no amount or time; its receipt offers to add money', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=failed&role=reader')
    const row = page.locator('.qt-pocket:visible').locator('.qt-activity', {
      has: page.getByRole('button', { name: /waiting for balance/ }),
    })
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Waiting for balance')
    await expect(row.locator('.qt-money')).toHaveCount(0)
    await expect(row.locator('.qt-activity__time')).toHaveCount(0)
    await press(row.getByRole('button', { name: /waiting for balance/ }))
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toContainText('Add money and it goes through.')
    const add = receipt.getByRole('link', { name: 'Add testnet money' })
    await expect(add).toHaveAttribute('href', '/pocket')
    // The receipt says the testnet line itself, once.
    await expect(
      receipt.getByText(
        'Quilltip runs on Stellar testnet. Tips have no cash value.'
      )
    ).toHaveCount(1)
    // A press opens Add money over the receipt, on the same page.
    const stay = await stayingPut(page)
    await press(add)
    await expect(page.getByRole('dialog', { name: 'Add money' })).toBeVisible()
    await stay()
  })

  test('a tip kept unsent offers Send with the amount as a tip button says it', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=sending&role=reader&waiting-tip')
    const row = page.locator('.qt-pocket:visible').locator('.qt-activity', {
      hasText: 'Waiting for you',
    })
    await expect(row).toHaveCount(1)
    await press(row.getByRole('button').first())
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt.getByText(WAITING_TIP.send.long)).toHaveCount(1)
    // "$1", as the tip button names a dollar tip: never "$1.00" on a button.
    await expect(
      receipt.getByRole('button', { name: 'Send $1', exact: true })
    ).toBeVisible()
  })

  // "Send" sends on the press, with no later question. A reader who asked
  // for less motion has the receipt and its Send at their place at once, so
  // a second tap of the tap that opened it can land there. The receipt holds
  // it; one press after the hold is the reader's own.
  for (const gap of [120, 300])
    test(`a second tap ${gap} ms after the tap that opens a waiting tip's receipt, at the place of Send, sends nothing`, async ({
      page,
    }, info) => {
      test.skip(!/-390$/.test(info.project.name), 'A finger on a phone')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const address = '/pocket?scenario=sending&role=reader&waiting-tip'
      const opener = () =>
        page
          .locator('.qt-pocket:visible')
          .locator('.qt-activity', { hasText: 'Waiting for you' })
          .getByRole('button')
          .first()
      const receipt = page.getByRole('dialog', { name: 'Receipt' })
      const send = receipt.getByRole('button', { name: 'Send $1', exact: true })
      const middle = async (target: Locator) => {
        await expect(target).toBeVisible()
        const box = (await target.boundingBox())!
        return [box.x + box.width / 2, box.y + box.height / 2] as const
      }
      const sends = () => page.evaluate(() => window.__sends())
      // What each tap clicks and when, heard from the page's start, before
      // anything of the page can hold it: the click is what would send.
      await page.addInitScript(() => {
        const heard: { on: string; at: number }[] = []
        Object.assign(window, { __taps: heard })
        window.addEventListener(
          'click',
          (event) =>
            heard.push({
              on:
                (event.target as Element)
                  .closest('button')
                  ?.textContent?.trim() ?? '',
              at: performance.now(),
            }),
          true
        )
      })
      // Where Send stands once the receipt rests: read on a page load of its
      // own. A receipt just drawn still stands below the screen for a frame.
      await page.goto(address)
      await page.touchscreen.tap(...(await middle(opener())))
      await expect(send).toBeVisible()
      await settled(page)
      const [x, y] = await middle(send)
      expect(y).toBeLessThan(page.viewportSize()!.height)

      type Tap = { on: string; at: number }
      let taps: Tap[] = []
      // A machine so slow that the second tap comes after the hold is asked
      // again, on a new page load.
      for (let go = 0; go < 4; go++) {
        // A new page load: its first receipt.
        await page.goto(address)
        const [openX, openY] = await middle(opener())
        const first = Date.now()
        await page.touchscreen.tap(openX, openY)
        // No sooner than the gap, and not before Send is drawn.
        await expect(send).toBeAttached()
        await page.waitForTimeout(Math.max(0, gap - (Date.now() - first)))
        await page.touchscreen.tap(x, y)
        taps = await page.evaluate(
          () => (window as unknown as { __taps: Tap[] }).__taps
        )
        if (taps.length === 2 && taps[1]!.at - taps[0]!.at < SETTLE_MS - 50)
          break
      }
      expect(taps).toHaveLength(2)
      expect(taps[1]!.on).toBe('Send $1')
      expect(taps[1]!.at - taps[0]!.at).toBeLessThan(SETTLE_MS)
      await page.waitForTimeout(300)
      expect(await sends()).toEqual([])
      await expect(send).toBeVisible()
      // A press after the hold sends that tip, once, and the receipt closes.
      await page.waitForTimeout(SETTLE_MS)
      await page.touchscreen.tap(x, y)
      await expect.poll(sends).toHaveLength(1)
      await expect(receipt).toHaveCount(0)
      expect(await sends()).toHaveLength(1)
    })

  // Opened with a key, there is no press on the page for the sheet to count
  // from, and the first thing the receipt draws is the button that sends.
  test('a receipt that opens with Send takes no finger or mouse at first sight, also when a key opened it', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.clock.install()
    await page.goto('/pocket?scenario=sending&role=reader&waiting-tip')
    await drawn(page)
    const opener = page
      .locator('.qt-pocket:visible')
      .locator('.qt-activity', { hasText: 'Waiting for you' })
      .getByRole('button')
      .first()
    const send = page
      .getByRole('dialog', { name: 'Receipt' })
      .getByRole('button', { name: 'Send $1', exact: true })
    const sends = () => page.evaluate(() => window.__sends())
    await expect(opener).toBeVisible()
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500)
    await opener.press('Enter')
    await expect(send).toBeVisible()
    await settled(page)
    await pressTwice(send)
    await page.clock.runFor(SETTLE_MS - 20)
    await pressTwice(send)
    await page.clock.runFor(20)
    expect(await sends()).toEqual([])
    await expect(send).toBeVisible()
    // One press after the hold sends that tip, once.
    await page.clock.runFor(50)
    await press(send)
    await expect.poll(sends).toHaveLength(1)
    await page.clock.resume()
    await expect(send).toHaveCount(0)
    expect(await sends()).toHaveLength(1)
  })

  // A tip kept unsent goes only on a press, and only while a tip can go out.
  const WAITS = '/pocket?scenario=sending&role=reader&waiting-tip'
  const waitingRow = (page: Page) =>
    page.locator('.qt-pocket:visible').locator('.qt-activity', {
      hasText: /Waiting for you|Checking your tip|Not sent/,
    })
  /** What stands in the receipt in the place of Send. */
  const says = async (page: Page, words: { short: string; long: string }) => {
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt.getByText(words.long, { exact: true })).toBeVisible()
    await expect(
      receipt.locator('dt', { hasText: 'Status' }).locator('+ dd')
    ).toHaveText(words.short)
  }
  const sendOf = (page: Page) =>
    page
      .getByRole('dialog', { name: 'Receipt' })
      .getByRole('button', { name: 'Send $1', exact: true })
  const sends = (page: Page) => page.evaluate(() => window.__sends())
  const openWaiting = async (page: Page, query = '') => {
    await page.goto(`${WAITS}${query}`)
    await press(waitingRow(page).getByRole('button').first())
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toBeVisible()
    await settled(page)
    return receipt
  }

  for (const [stop, words] of [
    ['closing', WAITING_TIP.closing],
    ['none', WAITING_TIP.none],
    ['short', WAITING_TIP.low],
    ['off', WAITING_TIP.over],
  ] as const) {
    test(`a waiting tip that cannot go out (${stop}) says why, and offers no Send`, async ({
      page,
    }) => {
      const receipt = await openWaiting(page, `&stop=${stop}`)
      await expect(receipt.getByText('Not sent', { exact: true })).toBeVisible()
      await expect(receipt.getByText(words.long)).toHaveCount(1)
      await expect(receipt.getByText(words.long)).toBeVisible()
      // Nothing was taken from anywhere, and nothing here sends.
      await expect(receipt.locator('dt')).toHaveText(['Status', 'When'])
      await expect(
        receipt.getByRole('button', { name: /send|tip/i })
      ).toHaveCount(0)
      expect(
        await unreadableWords(page.locator('.qt-pocket__receipt'))
      ).toEqual([])
      expect(await pastTheEdge(page)).toEqual([])
      await page.keyboard.press('Escape')
      await expect(receipt).toHaveCount(0)
      // Its row says the same as its receipt.
      await expect(waitingRow(page)).toHaveCount(1)
      await expect(waitingRow(page)).toContainText('Not sent')
      expect(await sends(page)).toEqual([])
    })

    for (const [font, setFonts] of FONTS_WITH_AMOUNTS)
      test(`at 200% text in ${font} a waiting tip that cannot go out (${stop}) stays whole at 320`, async ({
        page,
      }) => {
        test.skip(
          !test.info().project.name.endsWith('-390'),
          'one project per browser'
        )
        await page.addInitScript(() => {
          document.addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = '200%'
          })
        })
        await page.setViewportSize({ width: 320, height: 844 })
        await openWaiting(page, `&stop=${stop}`)
        await setFonts(page)
        await settled(page)
        const receipt = page.locator('.qt-pocket__receipt')
        expect.soft(await unreadableWords(receipt)).toEqual([])
        expect.soft(await pastTheEdge(page)).toEqual([])
        await receipt.getByText(words.long).scrollIntoViewIfNeeded()
        await expect(receipt.getByText(words.long)).toBeInViewport()
      })
  }

  // The withdrawal is read while the receipt is open: Send goes, and what
  // says why stands in its place.
  test('a press aimed at Send as a withdrawal is read sends nothing and presses nothing', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.clock.install()
    const receipt = await openWaiting(page)
    await page.waitForTimeout(SETTLE_MS + 50)
    await pressAsItChanges(
      page,
      sendOf(page),
      () => page.evaluate(() => window.setStop('closing')),
      receipt.getByText(WAITING_TIP.closing.long)
    )
    await expect(receipt).toBeVisible()
    await expect(receipt.getByText(WAITING_TIP.closing.long)).toBeVisible()
    await expect(sendOf(page)).toHaveCount(0)
    expect(await sends(page)).toEqual([])
  })

  test('a finger or a key held on Send while a withdrawal is read sends nothing, and the reason has the focus', async ({
    page,
  }) => {
    const receipt = await openWaiting(page)
    await page.waitForTimeout(SETTLE_MS + 50)
    const send = sendOf(page)
    // Down on Send, up when it is gone.
    const box = (await send.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.evaluate(() => window.setStop('closing'))
    await expect(send).toHaveCount(0)
    await page.mouse.up()
    expect(await sends(page)).toEqual([])
    // It can go out again: Send comes by itself, and holds first.
    await page.evaluate(() => window.setStop(null))
    await expect(send).toBeVisible()
    await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 50)
    await send.focus()
    await page.keyboard.down('Space')
    await page.evaluate(() => window.setStop('closing'))
    const why = receipt.getByText(WAITING_TIP.closing.long)
    await expect(why).toBeFocused()
    await page.keyboard.up('Space')
    await expect(receipt).toBeVisible()
    expect(await sends(page)).toEqual([])
  })

  test('another tab spends the balance while Send has the keyboard: the reason has the focus, and a key there sends nothing', async ({
    page,
  }) => {
    const receipt = await openWaiting(page)
    await sendOf(page).focus()
    await page.evaluate(() => window.setStop('short'))
    await expect(receipt.getByText(WAITING_TIP.low.long)).toBeFocused()
    await expect(sendOf(page)).toHaveCount(0)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Space')
    await says(page, WAITING_TIP.low)
    expect(await sends(page)).toEqual([])
    // The balance covers it again: one press by key sends it, once.
    await page.evaluate(() => window.setStop(null))
    await expect(sendOf(page)).toBeVisible()
    await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 50)
    await sendOf(page).press('Enter')
    await expect(receipt).toHaveCount(0)
    expect(await sends(page)).toHaveLength(1)
  })

  // The list then holds the end as a row of its own, and the receipt goes on
  // with it.
  test('the server closes a waiting tip under its open receipt: the sentence says so, and has the focus', async ({
    page,
  }) => {
    const receipt = await openWaiting(page)
    await page.waitForTimeout(SETTLE_MS + 50)
    await sendOf(page).focus()
    await page.evaluate(() => window.moveWaiting('refused'))
    await expect(sendOf(page)).toHaveCount(0)
    await expect(
      receipt.getByText('Your earlier tip was not sent. You were not charged.')
    ).toBeFocused()
    await expect(
      receipt.locator('dt', { hasText: 'Status' }).locator('+ dd')
    ).toHaveText('Not sent, not charged')
    // It took nothing from anywhere, and nothing sends it from here.
    await expect(receipt.locator('dt', { hasText: 'From' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(receipt).toHaveCount(0)
    await expect(waitingRow(page)).toContainText('Not sent, not charged')
    expect(await sends(page)).toEqual([])
  })

  test('Send that comes back by itself takes no press for a second', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.clock.install()
    const receipt = await openWaiting(page, '&stop=closing')
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500)
    await page.evaluate(() => window.setStop(null))
    const send = sendOf(page)
    await expect(send).toBeVisible()
    await drawnFrame(page)
    await press(send)
    await page.clock.runFor(SELF_CLOSE_HOLD_MS - 50)
    await press(send)
    expect(await sends(page)).toEqual([])
    await page.clock.runFor(100)
    await press(send)
    await expect.poll(() => sends(page)).toHaveLength(1)
    await page.clock.runFor(200)
    await page.clock.resume()
    await expect(receipt).toHaveCount(0)
    expect(await sends(page)).toHaveLength(1)
  })

  // The receipt is taller with Send in it, so Close can leave its place under
  // a finger that is on its way to it. Nothing else may stand there then.
  test('a tap on its way to Close as Send comes by itself sends nothing and opens nothing', async ({
    page,
  }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const receipt = await openWaiting(page, '&stop=closing&linked')
    const close = receipt.getByRole('button', { name: 'Close', exact: true })
    const more = receipt.getByRole('link', { name: 'Read more' })
    const places = async () => ({
      close: (await close.boundingBox())!,
      more: (await more.boundingBox())!,
    })
    const before = await places()
    const x = before.close.x + before.close.width / 2
    const y = before.close.y + before.close.height / 2
    const address = page.url()
    await page.waitForTimeout(SETTLE_MS + 50)
    await page.evaluate(() => window.setStop(null))
    await expect(sendOf(page)).toBeVisible()
    await settled(page)
    const after = await places()
    const under = await page.evaluate(
      ([left, top]) => {
        const control = document
          .elementFromPoint(left!, top!)
          ?.closest('a, button, [role="button"]')
        return control
          ? (control.getAttribute('aria-label') ?? control.textContent)
          : null
      },
      [x, y]
    )
    // The figures, for whoever reads the run.
    info.annotations.push({
      type: 'Close, before and after Send comes',
      description: JSON.stringify({ before, after, under }),
    })
    expect([null, 'Close']).toContain(under)
    if (hasTouch()) await page.touchscreen.tap(x, y)
    else await page.mouse.click(x, y)
    await expect(receipt).toHaveCount(under === 'Close' ? 0 : 1)
    expect(page.url()).toBe(address)
    expect(await sends(page)).toEqual([])
  })

  // The receipt leaves the page while the sign-in is checked, and comes back
  // with Send at a moment that the reader did not choose. In the app, with a
  // reader who has no balance: e2e/auth-open-sheets.spec.ts.
  test('Send in a receipt that was covered while the sign-in was checked takes no press for a second', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.clock.install()
    const receipt = await openWaiting(page)
    // The receipt's own hold, as it opens, is over.
    await page.waitForTimeout(SETTLE_MS + 50)
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500)
    expect(await signInBecomes(page, 'checking')).toMatchObject({
      text: '',
      checked: true,
    })
    await page.clock.runFor(SETTLE_MS + 50)
    expect(await signInBecomes(page, 'current')).toMatchObject({
      checked: false,
    })
    const send = sendOf(page)
    await expect(send).toBeVisible()
    await drawnFrame(page)
    await press(send)
    expect(await sends(page)).toEqual([])
    await page.clock.runFor(SELF_CLOSE_HOLD_MS - 50)
    await press(send)
    expect(await sends(page)).toEqual([])
    await says(page, WAITING_TIP.send)
    await page.clock.runFor(100)
    await press(send)
    await expect.poll(() => sends(page)).toHaveLength(1)
    await page.clock.runFor(200)
    await page.clock.resume()
    await expect(receipt).toHaveCount(0)
    expect(await sends(page)).toHaveLength(1)
  })

  test('a press on Send that nobody took says so, and the next one sends once', async ({
    page,
  }) => {
    const receipt = await openWaiting(page, '=held')
    const send = sendOf(page)
    await settledDoublePress(send)
    // Open until it is known, with no other press on offer.
    await says(page, WAITING_TIP.asked)
    await expect(send).toHaveCount(0)
    expect(await sends(page)).toHaveLength(1)
    await page.evaluate(() => window.answerSend('missed'))
    await says(page, WAITING_TIP.again)
    await pressAfterCheck(send)
    await says(page, WAITING_TIP.asked)
    expect(await sends(page)).toHaveLength(2)
    await expect(receipt).toBeVisible()
    await page.evaluate(() => window.answerSend('taken'))
    await expect(receipt).toHaveCount(0)
    expect(await sends(page)).toHaveLength(2)
  })

  test('a withdrawal read between the press on Send and its answer: “not sent” only once it is known', async ({
    page,
  }) => {
    const receipt = await openWaiting(page, '=held')
    await settledPress(sendOf(page))
    await says(page, WAITING_TIP.asked)
    await page.evaluate(() => window.setStop('closing'))
    await settled(page)
    await expect(receipt.getByText('Not sent', { exact: true })).toHaveCount(0)
    await says(page, WAITING_TIP.asked)
    await page.evaluate(() => window.answerSend('missed'))
    await says(page, WAITING_TIP.closing)
    await expect(sendOf(page)).toHaveCount(0)
    expect(await sends(page)).toHaveLength(1)
  })

  test('a receipt closed and opened again while its press has no answer sends nothing twice', async ({
    page,
  }) => {
    const receipt = await openWaiting(page, '=held')
    await settledPress(sendOf(page))
    await says(page, WAITING_TIP.asked)
    await page.keyboard.press('Escape')
    await expect(receipt).toHaveCount(0)
    // A close holds the next pointer press on the page (system/pressGuard.ts).
    await page.waitForTimeout(PRESS_HOLD_MS + 50)
    await press(waitingRow(page).getByRole('button').first())
    await says(page, WAITING_TIP.asked)
    await expect(sendOf(page)).toHaveCount(0)
    // Taken: this receipt had no press of its own, so it stays and says so.
    await page.evaluate(() => window.answerSend('taken'))
    await expect(receipt.getByText('Sending', { exact: true })).toBeVisible()
    await expect(sendOf(page)).toHaveCount(0)
    expect(await sends(page)).toHaveLength(1)
  })

  // The row stays drawn under the receipt: both have one answer, whatever
  // becomes of the press.
  test('a waiting tip’s row and its receipt say the same at every step of a press on Send', async ({
    page,
  }) => {
    await openWaiting(page, '=held')
    const row = page.locator('.qt-pocket:visible').locator('.qt-activity')
    const receipt = page.locator('.qt-pocket__receipt')
    const same = async (short: string, sign: string) => {
      await expect(
        receipt.locator('dt', { hasText: 'Status' }).locator('+ dd')
      ).toHaveText(short)
      await expect(row.locator('.qt-activity__status')).toHaveText(short)
      await expect(row.locator('.qt-money__figure')).toContainText(`${sign}$1`)
      await expect(receipt.locator('.qt-pocket__slip')).toContainText('$1.00')
      // One that was not sent took nothing from anywhere.
      await expect(receipt.locator('dt', { hasText: 'From' })).toHaveCount(
        sign ? 1 : 0
      )
    }
    await same('Waiting for you', '−')
    await settledPress(sendOf(page))
    await same('Checking your tip', '−')
    await page.evaluate(() => window.setStop('closing'))
    await same('Checking your tip', '−')
    await page.evaluate(() => window.answerSend('missed'))
    await same('Not sent', '')
    await page.evaluate(() => window.setStop(null))
    await same('Waiting for you', '−')
    await pressAfterCheck(sendOf(page))
    await same('Checking your tip', '−')
    await page.evaluate(() => window.answerSend('taken'))
    await expect(receipt).toHaveCount(0)
    await expect(row.locator('.qt-activity__status')).toHaveText('Sending')
    expect(await sends(page)).toHaveLength(2)
  })

  // A reload, or another tab: this page did not make the tip, so it can only
  // ask what came of it.
  test('a waiting tip of another page load is asked about, with no Send', async ({
    page,
  }) => {
    const receipt = await openWaiting(page, '&place=asked')
    await expect(
      receipt.getByText('Checking your tip', { exact: true })
    ).toBeVisible()
    await expect(
      receipt.getByText('Checking your tip. Nothing new is sent for it.')
    ).toBeVisible()
    await expect(
      receipt.getByRole('button', { name: /send|tip/i })
    ).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(receipt).toHaveCount(0)
    await expect(waitingRow(page)).toContainText('Checking your tip')
    expect(await sends(page)).toEqual([])
  })

  for (const [font, setFonts] of FONTS_WITH_AMOUNTS)
    test(`at 200% text in ${font} a press on Send and its answers stay whole at 320`, async ({
      page,
    }) => {
      test.skip(
        !test.info().project.name.endsWith('-390'),
        'one project per browser'
      )
      await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = '200%'
        })
      })
      await page.setViewportSize({ width: 320, height: 844 })
      await openWaiting(page, '=held')
      await setFonts(page)
      const whole = async (words: { short: string; long: string }) => {
        await says(page, words)
        await settled(page)
        const receipt = page.locator('.qt-pocket__receipt')
        expect.soft(await unreadableWords(receipt)).toEqual([])
        expect.soft(await pastTheEdge(page)).toEqual([])
        await receipt.getByText(words.long).scrollIntoViewIfNeeded()
        await expect(receipt.getByText(words.long)).toBeInViewport()
      }
      await whole(WAITING_TIP.send)
      await sendOf(page).scrollIntoViewIfNeeded()
      await settledPress(sendOf(page))
      await whole(WAITING_TIP.asked)
      await page.evaluate(() => window.answerSend('missed'))
      await whole(WAITING_TIP.again)
      await sendOf(page).scrollIntoViewIfNeeded()
      await expect(sendOf(page)).toBeInViewport()
    })

  test('a tip that was not sent says so in its row and its receipt, and shows nothing a tip that was taken has', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=reader&supporter=7&not-sent')
    const row = page.locator('.qt-pocket:visible').locator('.qt-activity', {
      hasText: 'Not sent, not charged',
    })
    await expect(row).toHaveCount(1)
    const open = row.locator('.qt-activity__link')
    await expect(open).toHaveAccessibleName(
      'Wen Hsu, Not sent, not charged, 1 dollar, open receipt'
    )
    // The amount as it was pressed, with no minus: nothing was taken.
    await expect(row.locator('.qt-money__digits')).toHaveText('$1.00')
    // The words stand whole inside the row, clear of the amount.
    expect(await unreadableWords(row)).toEqual([])
    expect(await notWhole(row.locator('.qt-activity__status'))).toEqual([])
    expect(await pastTheEdge(page)).toEqual([])
    await press(open)
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toBeVisible()
    await settled(page)
    await expect(receipt.locator('.qt-money__digits').first()).toHaveText(
      '$1.00'
    )
    await expect(receipt.locator('dt')).toHaveText(['Status', 'When'])
    await expect(
      receipt.getByText('Not sent, not charged', { exact: true })
    ).toBeVisible()
    await expect(
      receipt.getByText('Your earlier tip was not sent. You were not charged.')
    ).toBeVisible()
    await expect(receipt).toContainText(
      'She wrote the price of flour beside the price of rain.'
    )
    await expect(receipt).not.toContainText(
      /balance|share|XLM|record|supporter/i
    )
    // The way back to the article, and nothing that sends.
    await expect(receipt.getByRole('link', { name: 'Read more' })).toBeVisible()
    await expect(
      receipt.getByRole('button', { name: /send|tip/i })
    ).toHaveCount(0)
    expect(await unreadableWords(page.locator('.qt-pocket__receipt'))).toEqual(
      []
    )
    expect(await pastTheEdge(page)).toEqual([])
  })

  for (const [font, setFonts] of FONTS_WITH_AMOUNTS)
    test(`at 200% text in ${font} a tip that was not sent stays whole at 320, in its row and its receipt`, async ({
      page,
    }) => {
      test.skip(
        !test.info().project.name.endsWith('-390'),
        'one project per browser'
      )
      await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = '200%'
        })
      })
      await page.setViewportSize({ width: 320, height: 844 })
      await page.goto('/pocket?scenario=ready&role=reader&not-sent')
      await setFonts(page)
      expect(
        await page.evaluate(
          () => getComputedStyle(document.documentElement).fontSize
        )
      ).toBe('32px')
      const row = page.locator('.qt-pocket:visible').locator('.qt-activity', {
        hasText: 'Not sent, not charged',
      })
      await expect(row).toHaveCount(1)
      await settled(page)
      expect.soft(await unreadableWords(row), 'the row').toEqual([])
      expect.soft(await pastTheEdge(page), 'the row').toEqual([])
      await press(row.locator('.qt-activity__link'))
      const receipt = page.locator('.qt-pocket__receipt')
      await expect(receipt).toBeVisible()
      await setFonts(page)
      await settled(page)
      expect.soft(await unreadableWords(receipt), 'the receipt').toEqual([])
      expect.soft(await pastTheEdge(page), 'the receipt').toEqual([])
    })

  test('a passkey account: its receipt for a tip waiting for balance offers no wallet', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=failed&role=reader&passkey')
    const row = page.locator('.qt-pocket:visible').locator('.qt-activity', {
      has: page.getByRole('button', { name: /waiting for balance/ }),
    })
    await press(row.getByRole('button', { name: /waiting for balance/ }))
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toContainText(
      'Your balance was short when this was paid out. Adding your own money comes later.'
    )
    await expect(receipt).not.toContainText('Add money and it goes through.')
    await expect(receipt.getByRole('link', { name: /Add/ })).toHaveCount(0)
  })

  test('a second press on a sheet that closed does nothing when a busy page handles it after the hold', async ({
    page,
    browserName,
  }) => {
    // Every click, when it was made and when the page came to it, and
    // whether the page under the sheet got it.
    await page.addInitScript(() => {
      type Click = { made: number; handled: number; under: boolean }
      const clicks: Click[] = []
      Object.assign(window, { __clicks: clicks })
      addEventListener(
        'click',
        (event) =>
          clicks.push({
            made: event.timeStamp,
            handled: performance.now(),
            under: false,
          }),
        true
      )
      document.addEventListener('click', () => (clicks.at(-1)!.under = true), {
        capture: true,
      })
    })
    /** The receipt's Close, then the same place again after `wait` ms, with
     * the page busy for `busy` ms from the moment the receipt closes. */
    const twice = async (busy: number, wait: number) => {
      await page.goto('/pocket?scenario=ready&role=both&withdraw=ready')
      await press(page.getByRole('button', { name: /Wen Hsu/ }).first())
      const receipt = page.getByRole('dialog', { name: 'Receipt' })
      await expect(receipt).toBeVisible()
      await receipt.evaluate((el) =>
        Promise.all(
          (el.querySelector('.qt-modal__panel')?.getAnimations() ?? []).map(
            (animation) => animation.finished.catch(() => undefined)
          )
        )
      )
      const box = (await receipt
        .getByRole('button', { name: /^Close/ })
        .boundingBox())!
      const at = () => {
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
        // Playwright's tap in WebKit is made only when the page comes to it.
        return hasTouch() && browserName === 'chromium'
          ? page.touchscreen.tap(x, y)
          : page.mouse.click(x, y)
      }
      await page.evaluate((busy) => {
        const w = window as unknown as { __clicks: object[]; __closed: number }
        w.__clicks.length = 0
        new MutationObserver((_, own) => {
          if (document.querySelector('dialog[open]:not([data-closing])')) return
          own.disconnect()
          w.__closed = performance.now()
          if (busy)
            setTimeout(() => {
              while (performance.now() < w.__closed + busy);
            }, 20)
        }).observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
        })
      }, busy)
      await at()
      await page.waitForTimeout(wait)
      await at()
      return page.evaluate(() => {
        const w = window as unknown as {
          __clicks: { made: number; handled: number; under: boolean }[]
          __closed: number
        }
        return { closed: w.__closed, ...w.__clicks.at(-1)! }
      })
    }

    // A machine so slow that the press comes after the hold is asked again.
    let second = await twice(PRESS_HOLD_MS + 300, 60)
    for (let go = 0; go < 4; go++) {
      if (second.made < second.closed + PRESS_HOLD_MS - 50) break
      second = await twice(PRESS_HOLD_MS + 300, 60)
    }
    expect(second.made).toBeLessThan(second.closed + PRESS_HOLD_MS)
    expect(second.handled).toBeGreaterThan(second.closed + PRESS_HOLD_MS)
    expect(second.under).toBe(false)

    // On a page that is not busy, a press made after the hold works.
    expect((await twice(0, PRESS_HOLD_MS + 100)).under).toBe(true)
  })

  test('a double press that closes a sheet never presses the page under it; a press 500 ms later works', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=both&withdraw=ready')
    // Presses that reach the page outside any sheet (the shell's guard
    // swallows held presses before they get here).
    await page.evaluate(() => {
      const w = window as unknown as { __under: number }
      w.__under = 0
      document.addEventListener(
        'click',
        (event) => {
          if (!(event.target as Element).closest('dialog')) w.__under += 1
        },
        true
      )
    })
    const under = () =>
      page.evaluate(() => (window as unknown as { __under: number }).__under)
    // The press that closes the sheet, then a second press at the same spot
    // as soon as the sheet has gone (inside the 400 ms hold).
    // Measured where the sheet rests: below 40rem it slides in, and a
    // place read mid-slide is not where the press lands.
    // The sheet's own slide only: a placeholder's shimmer or a spinner
    // inside never finishes, and a removed one is cancelled.
    const settled = (sheet: Locator) =>
      sheet.evaluate((el) =>
        Promise.all(
          (el.querySelector('.qt-modal__panel')?.getAnimations() ?? []).map(
            (animation) => animation.finished.catch(() => undefined)
          )
        )
      )
    const twice = async (target: Locator, sheet: Locator) => {
      await settled(sheet)
      const box = (await target.boundingBox())!
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      const at = () =>
        hasTouch() ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
      await at()
      await sheet.waitFor({ state: 'hidden' })
      await at()
    }

    // A receipt's Close, pressed twice.
    const rows = page.getByRole('button', { name: /Wen Hsu/ })
    await press(rows.first())
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toBeVisible()
    const before = await under()
    await twice(receipt.getByRole('button', { name: /^Close/ }), receipt)
    expect(await under()).toBe(before)

    // Withdraw's Done, pressed twice after the act (once the hold after
    // the receipt has passed).
    await page.waitForTimeout(500)
    const add = page.getByRole('button', { name: 'Withdraw $0.6825' })
    await press(add)
    const sheet = page.getByRole('dialog', { name: 'Withdraw' })
    await expect(sheet).toBeVisible()
    await settled(sheet)
    // The act changes the sheet in place (its button becomes the status,
    // then the result and Done below it): a double press on it starts it
    // once, and the second press never reaches Done.
    await sheet
      .getByRole('button', { name: 'Withdraw', exact: true })
      .evaluate((button: HTMLButtonElement) => {
        button.click()
        button.click()
      })
    const done = sheet.getByRole('button', { name: 'Done' })
    await expect(done).toBeVisible()
    await expect(sheet).toBeVisible()
    await expect(
      sheet.getByText('Received. $0.6825 is in your wallet.', { exact: true })
    ).toHaveCount(1)
    await expect(page.locator('html')).toHaveAttribute(
      'data-withdraw-requests',
      '1'
    )
    const beforeDone = await under()
    await press(done)
    await expect(sheet).toBeHidden()
    await rows.first().dispatchEvent('click', { detail: 1 })
    expect(await under()).toBe(beforeDone)

    // Half a second after the sheet has gone, a press works.
    await page.waitForTimeout(500)
    await press(rows.first())
    await expect(receipt).toBeVisible()
  })

  test('a failed withdrawal offers another request only when allowed', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=writer&withdraw=request-fails')
    await press(page.getByRole('button', { name: 'Withdraw $0.6825' }))
    const sheet = page.getByRole('dialog', { name: 'Withdraw' })
    await press(sheet.getByRole('button', { name: 'Withdraw', exact: true }))
    await expect(
      sheet.getByRole('status', { name: 'Withdrawal update' })
    ).toHaveText('Not sent. Your earnings are still here.')
    const retry = sheet.getByRole('button', { name: 'Try again' })
    await expect(retry).toBeFocused()
    await press(retry)
    await expect(
      sheet.getByRole('status', { name: 'Withdrawal update' })
    ).toHaveText('Sending…')
    await expect(page.locator('html')).toHaveAttribute(
      'data-withdraw-requests',
      '2'
    )

    await page.goto(
      '/pocket?scenario=ready&role=writer&withdraw=failed-no-retry'
    )
    await press(page.getByRole('button', { name: 'Withdraw $0.6825' }))
    await press(sheet.getByRole('button', { name: 'Withdraw', exact: true }))
    await expect(
      sheet.getByRole('status', { name: 'Withdrawal update' })
    ).toHaveText('Not sent. Your earnings are still here.')
    await expect(sheet.getByRole('button', { name: 'Try again' })).toHaveCount(
      0
    )
    await expect(sheet.getByRole('button', { name: 'Done' })).toBeVisible()
  })

  test('a received withdrawal keeps its receipt when the job read drops out', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto(
      '/pocket?scenario=ready&role=writer&withdraw=received&read-gap'
    )
    await press(page.getByRole('button', { name: 'Withdraw $0.6825' }))
    const sheet = page.getByRole('dialog', { name: 'Withdraw' })
    await press(sheet.getByRole('button', { name: 'Withdraw', exact: true }))
    const receipt = sheet.getByText('Received. $0.6825 is in your wallet.', {
      exact: true,
    })
    await expect(receipt).toBeVisible()
    await page.clock.runFor(4000)
    await expect(receipt).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Done' })).toBeVisible()
  })

  for (const [mode, amountChanges] of [
    ['received', true],
    ['claimed-elsewhere', true],
    ['claimed-earnings-stay', false],
  ] as const) {
    test(`earnings wait for an updated figure after ${mode}`, async ({
      page,
    }) => {
      await page.clock.install()
      await page.goto(`/pocket?scenario=ready&role=writer&withdraw=${mode}`)
      const earnings = page.getByRole('region', { name: 'Your earnings' })
      await press(earnings.getByRole('button', { name: 'Withdraw $0.6825' }))
      const sheet = page.getByRole('dialog', { name: 'Withdraw' })
      await press(sheet.getByRole('button', { name: 'Withdraw', exact: true }))
      await page.clock.runFor(1600)
      await expect(sheet.getByRole('button', { name: 'Done' })).toBeVisible()
      await press(sheet.getByRole('button', { name: 'Done' }))
      await expect(sheet).toBeHidden()
      const updating = earnings.getByText('Updating…', { exact: true })
      await expect(updating).toBeVisible()
      await expect(
        earnings.locator('[data-size="xl"] .qt-money__digits')
      ).toHaveCount(0)
      await expect(
        earnings.getByRole('button', { name: /^Withdraw / })
      ).toHaveCount(0)
      await earnings
        .getByRole('button', { name: 'View withdrawal' })
        .press('Enter')
      await expect(sheet.getByRole('button', { name: 'Done' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      await page.clock.runFor(5000)
      if (amountChanges) {
        await expect(updating).toHaveCount(0)
        await expect(digits(earnings, 'Arrived')).toHaveText('$0.00')
        await expect(
          earnings.getByText('Not available right now', { exact: true })
        ).toHaveCount(0)
        await expect(digits(earnings, 'Paid to your wallet')).toHaveText(
          '$0.6825'
        )
      } else {
        await expect(updating).toBeVisible()
        await expect(
          earnings.getByRole('button', { name: /^Withdraw / })
        ).toHaveCount(0)
      }
      await expect(page.locator('html')).toHaveAttribute(
        'data-withdraw-requests',
        '1'
      )
    })
  }

  test('the sheet drops an earlier wallet receipt after a relink during a read gap', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto(
      '/pocket?scenario=ready&role=writer&withdraw=wallet-changes'
    )
    await press(page.getByRole('button', { name: 'Withdraw $0.6825' }))
    const sheet = page.getByRole('dialog', { name: 'Withdraw' })
    const icons = await page.request.get('/icons.svg')
    expect(icons.ok()).toBe(true)
    const sprite = await icons.text()
    expect(sprite).toContain('id="qt-i-close"')
    expect(sprite).toContain('id="qt-i-pending"')
    await press(sheet.getByRole('button', { name: 'Withdraw', exact: true }))
    const receipt = sheet.getByText('Received. $0.6825 is in your wallet.', {
      exact: true,
    })
    await expect(receipt).toBeVisible()
    await page.clock.runFor(2700)
    await expect(receipt).toBeVisible()
    await page.clock.runFor(2500)
    await expect(receipt).toHaveCount(0)
    await expect(
      sheet.getByText('Nothing is ready to withdraw yet.')
    ).toBeVisible()
  })

  for (const [mode, message, ownWallet] of [
    [
      'off',
      'Withdraw what has arrived with your own wallet. Your wallet pays a Stellar testnet network fee.',
      true,
    ],
    [
      'off-no-wallet',
      'No Stellar testnet wallet is linked to your account, so your earnings stay here.',
      false,
    ],
    ['wallet-loading', 'Loading withdrawal…', false],
    ['nothing-ready', 'Nothing is ready to withdraw yet.', false],
    [
      'allowance',
      'Withdraw what has arrived with your own wallet. Your wallet pays a Stellar testnet network fee.',
      true,
    ],
    [
      'ineligible',
      'Withdrawing is not available right now. Your earnings stay here.',
      false,
    ],
    [
      'passkey&passkey',
      'Withdrawing to a passkey account comes later. Your earnings stay yours here.',
      false,
    ],
  ] as const) {
    test(`the ${mode} withdrawal guidance appears in earnings`, async ({
      page,
    }) => {
      await page.goto(`/pocket?scenario=ready&role=writer&withdraw=${mode}`)
      const earnings = page.getByRole('region', { name: 'Your earnings' })
      await expect(earnings.getByText(message, { exact: true })).toBeVisible()
      // No way out through another page: the earnings page link is gone.
      await expect(earnings.getByRole('link')).toHaveCount(0)
      await expect(page.locator('a[href="/dashboard/stats"]')).toHaveCount(0)
      await expect(digits(earnings, 'Arrived')).toHaveText('$0.6825')
      await expect(
        earnings.getByRole('button', { name: /withdraw/i })
      ).toHaveCount(ownWallet ? 1 : 0)
      if (ownWallet)
        await expect(
          earnings.getByRole('button', { name: EARNINGS_WITHDRAW_LABEL })
        ).toBeVisible()
      await expect(earnings.getByText('Paid to your wallet')).toHaveCount(0)
    })
  }

  test('a released withdrawal stays Checking until the sheet is reopened', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto(
      '/pocket?scenario=ready&role=writer&withdraw=released-checking'
    )
    const entry = page.getByRole('button', { name: 'Withdraw $0.6825' })
    await press(entry)
    const sheet = page.getByRole('dialog', { name: 'Withdraw' })
    const confirm = sheet.getByRole('button', { name: 'Withdraw', exact: true })
    await press(confirm)
    await page.clock.runFor(1_600)
    await expect(
      sheet.getByRole('status', { name: 'Withdrawal update' })
    ).toHaveText('Checking…')
    await expect(confirm).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await entry.press('Enter')
    await expect(confirm).toBeVisible()
    await expect(
      sheet.getByText('Withdraws everything that has arrived.')
    ).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute(
      'data-withdraw-requests',
      '1'
    )
  })

  test('an allowance that closes on tap shows the off reply without another send action', async ({
    page,
  }) => {
    await page.goto(
      '/pocket?scenario=ready&role=writer&withdraw=allowance-closes'
    )
    await press(page.getByRole('button', { name: 'Withdraw $0.6825' }))
    const sheet = page.getByRole('dialog', { name: 'Withdraw' })
    await press(sheet.getByRole('button', { name: 'Withdraw', exact: true }))
    await expect(
      sheet.getByRole('status', { name: 'Withdrawal update' })
    ).toHaveText(
      'Withdrawing is not available right now. Your earnings stay here.'
    )
    await expect(sheet.locator('button[data-variant="primary"]')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    const earnings = page.getByRole('region', { name: 'Your earnings' })
    // Quilltip's withdrawal is off now: only the wallet's own is offered.
    await expect(
      earnings.getByRole('button', { name: /withdraw/i })
    ).toHaveText([EARNINGS_WITHDRAW_LABEL])
    await expect(page.locator('html')).toHaveAttribute(
      'data-withdraw-requests',
      '1'
    )
  })

  for (const [mode, message] of [
    [
      'claimed-elsewhere',
      'These earnings were already collected to your wallet.',
    ],
    [
      'unconfirmed',
      'This withdrawal could not be confirmed. Your balance shows what is still here.',
    ],
  ] as const) {
    test(`the ${mode} job has a status and a Done action`, async ({ page }) => {
      await page.goto(`/pocket?scenario=ready&role=writer&withdraw=${mode}`)
      await press(page.getByRole('button', { name: 'Withdraw $0.6825' }))
      const sheet = page.getByRole('dialog', { name: 'Withdraw' })
      await press(sheet.getByRole('button', { name: 'Withdraw', exact: true }))
      await expect(
        sheet.getByRole('status', { name: 'Withdrawal update' })
      ).toHaveText(message)
      await expect(sheet.getByRole('button', { name: 'Done' })).toBeVisible()
      await expect(
        sheet.getByRole('button', { name: /^(Withdraw|Try again)$/ })
      ).toHaveCount(0)
      await expect(sheet.getByText(/Tips have no cash value/)).toHaveCount(0)
    })
  }

  for (const [mode, message] of [
    ['reopen', 'Sending…'],
    ['slow-reply', 'Still checking.'],
  ] as const) {
    test(`a ${mode} request can be followed after closing the sheet`, async ({
      page,
    }) => {
      await page.clock.install()
      await page.goto(`/pocket?scenario=ready&role=writer&withdraw=${mode}`)
      await press(page.getByRole('button', { name: 'Withdraw $0.6825' }))
      const sheet = page.getByRole('dialog', { name: 'Withdraw' })
      await press(sheet.getByRole('button', { name: 'Withdraw', exact: true }))
      if (mode === 'slow-reply') await page.clock.runFor(10_000)
      await expect(
        sheet.getByRole('status', { name: 'Withdrawal update' })
      ).toHaveText(message)
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      const view = page.getByRole('button', { name: 'View withdrawal' })
      await view.press('Enter')
      await expect(
        sheet.getByRole('status', { name: 'Withdrawal update' })
      ).toHaveText(message)
      await expect(sheet.locator('button[data-variant="primary"]')).toHaveCount(
        0
      )
      await expect(sheet.getByText(/Tips have no cash value/)).toHaveCount(0)
      await page.clock.fastForward(mode === 'slow-reply' ? 32_000 : 13_000)
      await expect(
        sheet.getByText('Received. $0.6825 is in your wallet.', { exact: true })
      ).toBeVisible()
      await expect(sheet.getByText(/Tips have no cash value/)).toHaveCount(1)
      await expect(page.locator('html')).toHaveAttribute(
        'data-withdraw-requests',
        '1'
      )
    })
  }

  test('the receipt uses the job amount when it differs from the confirmation', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=writer&withdraw=mismatch')
    await press(page.getByRole('button', { name: 'Withdraw $0.6825' }))
    const sheet = page.getByRole('dialog', { name: 'Withdraw' })
    await expect(sheet.locator('.qt-money__digits')).toHaveText('$0.6825')
    // Dollars, as the page states them: nothing to explain yet.
    await expect(sheet).not.toContainText(EARNINGS_PAID_IN_XLM)
    await press(sheet.getByRole('button', { name: 'Withdraw', exact: true }))
    await expect(
      sheet.getByText('Received. 1 XLM is in your wallet.', { exact: true })
    ).toBeVisible()
    // An XLM figure where the page stated dollars: one sentence says why.
    await expect(sheet).toContainText(EARNINGS_PAID_IN_XLM)
    await expect(sheet.getByText(/Received.*\$0.6825/)).toHaveCount(0)
  })

  test('the 360 pixel balance button wraps a long amount and still opens', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await page.goto('/pocket?scenario=ready&role=writer&withdraw=long')
    const amount = '1234567890123456789012345678901.2345678 XLM'
    const button = page.getByRole('button', { name: `Withdraw ${amount}` })
    const label = button.getByText(`Withdraw ${amount}`, { exact: true })
    await expect(label).toHaveCSS('white-space', 'normal')
    await expect(label).toHaveCSS('overflow-wrap', 'anywhere')
    await expect(label).toHaveCSS('text-overflow', 'clip')
    await press(button)
    const sheet = page.getByRole('dialog', { name: 'Withdraw' })
    await expect(sheet.getByText(amount, { exact: true })).toBeVisible()
    // An XLM amount where "Your earnings" states dollars: the sheet says
    // why, before the press as after it.
    await expect(sheet).toContainText(EARNINGS_PAID_IN_XLM)
  })

  test('a long check keeps the same status and offers no second send', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto('/pocket?scenario=ready&role=writer&withdraw=checking')
    await press(page.getByRole('button', { name: 'View withdrawal' }))
    const sheet = page.getByRole('dialog', { name: 'Withdraw' })
    await expect(
      sheet.getByRole('status', { name: 'Withdrawal update' })
    ).toHaveText('Checking…')
    await page.clock.fastForward(61_000)
    await expect(
      sheet.getByRole('status', { name: 'Withdrawal update' })
    ).toHaveText('Still checking.')
    await expect(
      sheet.getByRole('status', { name: 'Withdrawal update' })
    ).toHaveCount(1)
    await expect(sheet.locator('button[data-variant="primary"]')).toHaveCount(0)
    await expect(
      sheet.locator('[aria-label="Withdrawal status"]')
    ).toBeFocused()
  })

  test('the 360 pixel confirmation follows its own withdrawal after new earnings arrive', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await page.goto('/pocket?scenario=ready&role=writer&withdraw=refill')
    const earnings = page.getByRole('region', { name: 'Your earnings' })
    await expect(digits(earnings, 'Ready to withdraw')).toHaveText('$0.6825')
    await press(earnings.getByRole('button', { name: 'Withdraw $0.6825' }))
    const sheet = page.getByRole('dialog', { name: 'Withdraw' })
    await expect(sheet.locator('.qt-money__digits')).toHaveText('$0.6825')
    await expect(
      sheet.getByText(
        'To your wallet GABC…WXYZ on Stellar testnet. Quilltip pays the network fee.'
      )
    ).toBeVisible()
    await expect(
      sheet.getByText('Withdraws everything that has arrived.')
    ).toBeVisible()
    await expect(
      sheet.getByText(
        'Quilltip runs on Stellar testnet. Tips have no cash value.'
      )
    ).toHaveCount(1)
    const withdraw = sheet.getByRole('button', {
      name: 'Withdraw',
      exact: true,
    })
    await expect(sheet.locator('button[data-variant="primary"]')).toHaveCount(1)
    await withdraw.evaluate((button: HTMLButtonElement) => {
      button.click()
      button.click()
    })
    await expect(
      sheet.getByText('Received. $0.6825 is in your wallet.', { exact: true })
    ).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute(
      'data-withdraw-requests',
      '1'
    )
    await press(sheet.getByRole('button', { name: 'Done' }))
    await expect(sheet).toBeHidden()
    await expect(
      earnings.getByRole('button', { name: 'Withdraw 1 XLM' })
    ).toBeVisible()
  })
})

test.describe('withdrawing earnings with the writer’s own wallet', () => {
  // The fixture's earnings, as the contract counts them, and its fee.
  const AMOUNT = '5.3601721 XLM'
  // With the dollars "Your earnings" states for that same amount.
  const PAID = `${AMOUNT} ($0.6825)`
  const FEE = '0.0105354 XLM'
  const NOTE_KEY = 'quilltip-earnings-claim-sent'
  type Next =
    | 'approve'
    | 'decline'
    | 'wrong-network'
    | 'wrong-account'
    | 'fail'
    | 'poll-fail'
    | 'expire'
    | 'hold'
    | 'slow'
  type ClaimWindow = {
    __claim: {
      next: Next
      log: { signed: number; sent: number; prepared: number }
      release: () => void
      serverOn: () => void
      linkOther: () => void
      signIn: (auth: 'signed-in' | 'loading' | 'signed-out') => void
      walletUnread: (yes: boolean) => void
      statusUnread: (yes: boolean) => void
      leftUnread: boolean
      left: string | null
      wentThrough: () => void
    }
  }

  /** A press once the sheet holds presses no more (it holds them for a
   * moment after its content changes, useSettlingPresses). */
  async function press(target: Locator) {
    await expect(target).toBeVisible()
    await expect(target).toBeEnabled()
    await drawnFrame(target.page())
    await target.page().waitForTimeout(450)
    if (hasTouch()) await target.tap()
    else await target.click()
  }
  const earningsOf = (page: Page) =>
    page.getByRole('region', { name: 'Your earnings' })
  const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'Withdraw' })
  const log = (page: Page) =>
    page.evaluate(() => (window as unknown as ClaimWindow).__claim.log)
  const next = (page: Page, value: Next) =>
    page.evaluate((value) => {
      ;(window as unknown as ClaimWindow).__claim.next = value
    }, value)
  const note = (page: Page) =>
    page.evaluate((key) => sessionStorage.getItem(key), NOTE_KEY)
  /** One live message at a time in the sheet. */
  const said = (page: Page) =>
    flowOf(page).locator('[role="status"], [role="alert"]')
  /** The flow inside the sheet: its own words and buttons, not the
   * sheet's Close or the page's toasts. */
  const flowOf = (page: Page) =>
    page.locator('[data-sheet="earnings-withdraw"]')
  const alertOf = (page: Page) => flowOf(page).getByRole('alert')
  /** Words broken over two lines, or running out of their own line's box
   * sideways. Each word against the element that holds it, so a sheet
   * that scrolls is not counted. */
  const brokenWords = (root: Locator) =>
    root.evaluate((el) => {
      const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const bad: string[] = []
      while (texts.nextNode()) {
        const node = texts.currentNode
        const box = node.parentElement!.getBoundingClientRect()
        for (const word of node.textContent!.matchAll(/\S+/g)) {
          const range = document.createRange()
          range.setStart(node, word.index)
          range.setEnd(node, word.index + word[0].length)
          const lines = [...range.getClientRects()]
          const inside = lines.every(
            ({ left, right }) =>
              left >= box.left - 0.5 && right <= box.right + 0.5
          )
          if (lines.length !== 1 || !inside) bad.push(word[0])
        }
      }
      return bad
    })

  async function review(page: Page, query = '') {
    await page.goto(`/pocket?scenario=ready&role=writer${query}`)
    const stated = digits(page.locator('.qt-pocket:visible'), 'Arrived')
    await expect(stated).toHaveText('$0.6825')
    await press(
      earningsOf(page).getByRole('button', {
        name: EARNINGS_WITHDRAW_LABEL,
      })
    )
    const sheet = sheetOf(page)
    await expect(
      sheet.getByRole('button', { name: 'Withdraw', exact: true })
    ).toBeEnabled()
    // The amount as the contract counts it, before any wallet step, with
    // the page's own dollars for it: one figure for one amount.
    await expect(flowOf(page).locator('dd').first()).toHaveText(PAID)
    return sheet
  }

  /** Pressed from the review, with the writer's wallet connected already. */
  async function withdraw(page: Page) {
    await press(
      sheetOf(page).getByRole('button', { name: 'Withdraw', exact: true })
    )
  }

  test('reviews, approves once, and says Withdrawn only once the earnings read it back', async ({
    page,
  }) => {
    const sheet = await review(page)
    await expect(sheet).toContainText(EARNINGS_WITHDRAW_LEAD)
    await expect(sheet).toContainText(EARNINGS_PAID_IN_XLM)
    await expect(sheet).toContainText('Your Quilltip earnings')
    // A word joiner holds the short address on one line.
    await expect(sheet).toContainText(/GABC…\u2060?WXYZ/)
    await expect(sheet).toContainText(`${FEE}, paid by your wallet`)
    await expect(sheet).toContainText('Stellar testnet')
    await expect(sheet).not.toContainText('97.5')
    expect(await log(page)).toMatchObject({ signed: 0, sent: 0 })
    await withdraw(page)
    // No wallet connected yet: choose one. An installed one signs at once.
    await press(sheet.getByRole('button', { name: /Freighter/ }))
    await expect(
      sheet.getByText(`Withdrawn. ${PAID} is in your wallet.`)
    ).toBeVisible()
    await expect(sheet).toContainText(
      'It went to your wallet GABC…WXYZ on Stellar testnet.'
    )
    expect(await log(page)).toMatchObject({ signed: 1, sent: 1 })
    expect(await note(page)).toBeNull()
    await press(sheet.getByRole('button', { name: 'Done' }))
    await expect(sheet).toBeHidden()
    const earnings = earningsOf(page)
    await expect(digits(earnings, 'Arrived')).toHaveText('$0.00')
    await expect(digits(earnings, 'Paid to your wallet')).toHaveText('$0.6825')
    await expect(
      earnings.getByText(
        'Once tips arrive, you can withdraw them with your own wallet.',
        { exact: true }
      )
    ).toBeVisible()
    await expect(
      earnings.getByRole('button', { name: /withdraw/i })
    ).toHaveCount(0)
  })

  test('the network’s answer alone is not Withdrawn', async ({ page }) => {
    const sheet = await review(page, '&claim=index-late&claim-connected')
    await withdraw(page)
    await expect(
      sheet.getByText(
        'Stellar testnet confirmed it. Your earnings show it as soon as Quilltip reads it back.'
      )
    ).toBeVisible()
    await page.waitForTimeout(1500)
    await expect(sheet.getByText(/Withdrawn\./)).toHaveCount(0)
    // Confirmed: nothing is left to follow, so the note is gone.
    expect(await note(page)).toBeNull()
  })

  test('a contract with nothing for the writer never opens the wallet', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=writer&claim=zero')
    await press(
      earningsOf(page).getByRole('button', {
        name: EARNINGS_WITHDRAW_LABEL,
      })
    )
    const sheet = sheetOf(page)
    await expect(
      sheet.getByText(
        'Nothing is ready to withdraw to this wallet on Stellar testnet right now. Your earnings may have been withdrawn already, or they may be held for a wallet you linked before.'
      )
    ).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: /Freighter|Albedo/ })
    ).toHaveCount(0)
    expect(await log(page)).toMatchObject({ signed: 0, sent: 0 })
  })

  test('a decline in the wallet returns to the review and sends nothing', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim-connected')
    await next(page, 'decline')
    await withdraw(page)
    await expect(
      sheet.getByText(
        `This request was cancelled, so it was not sent. Stellar testnet shows ${AMOUNT} ready for you to withdraw.`
      )
    ).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: 'Withdraw', exact: true })
    ).toBeEnabled()
    expect(await log(page)).toMatchObject({ signed: 0, sent: 0 })
    expect(await note(page)).toBeNull()
  })

  const steer = (page: Page, now: { left?: string; leftUnread?: boolean }) =>
    page.evaluate((now) => {
      Object.assign((window as unknown as ClaimWindow).__claim, now)
    }, now)
  const CHECKING = 'Checking your earnings on Stellar testnet.'
  const PAID_ALREADY =
    'These earnings were already paid to your wallet. Stellar testnet shows nothing left to withdraw.'

  // Two tabs hold the same review, and the first one was paid. The earnings
  // here still show the money: the index has not read the payment yet.
  for (const kind of ['poll-fail', 'fail', 'decline'] as const)
    test(`the first tab was paid, and this one ${kind === 'decline' ? 'is declined' : kind === 'fail' ? 'is refused as it is sent' : 'fails on the network'}: it never says that nothing was withdrawn`, async ({
      page,
    }) => {
      await review(page, '&claim-connected')
      await steer(page, { left: '0', leftUnread: true })
      await next(page, kind)
      const seen = await everySentence(flowOf(page))
      await withdraw(page)
      if (kind === 'decline') {
        // No answer in time: the review again, with the request's own end.
        await expect(said(page)).toHaveText(
          'This request was cancelled, so it was not sent.'
        )
        await steer(page, { leftUnread: false })
        await next(page, kind)
        await withdraw(page)
        await expect(alertOf(page)).toHaveText(
          `This request was cancelled, so it was not sent. ${PAID_ALREADY}`
        )
      } else {
        await expect(said(page)).toHaveText(CHECKING)
        await expect(flowOf(page).getByRole('button')).toHaveText(['Close'])
        await steer(page, { leftUnread: false })
        await expect(alertOf(page)).toHaveText(
          `${PAID_ALREADY} This new request sent no money.`
        )
      }
      await expect(said(page)).toHaveCount(1)
      await expect(flowOf(page).getByRole('button')).toHaveText(['Close'])
      expect(
        (await seen()).filter((one) => /nothing (has been|was)/i.test(one))
      ).toEqual([])
      expect(await note(page)).toBeNull()
    })

  for (const kind of ['fail', 'expire'] as const)
    test(`${kind === 'fail' ? 'the first tab sent the very same claim, and it is refused here' : 'timed out here, and the claim lands late'}: checking until the network shows it, then Withdrawn`, async ({
      page,
    }) => {
      const sheet = await review(page, '&claim-connected')
      await steer(page, { leftUnread: true })
      await next(page, kind)
      const seen = await everySentence(flowOf(page))
      await withdraw(page)
      await expect(said(page)).toHaveText(CHECKING)
      // Past the first question, and the next one three seconds later.
      await page.waitForTimeout(3_500)
      await expect(said(page)).toHaveText(CHECKING)
      await page.evaluate(() =>
        (window as unknown as ClaimWindow).__claim.wentThrough()
      )
      await steer(page, { leftUnread: false })
      await expect(
        sheet.getByText(`Withdrawn. ${PAID} is in your wallet.`)
      ).toBeVisible()
      expect(
        (await seen()).filter((one) =>
          /did not go through|timed out|try again|already paid/i.test(one)
        )
      ).toEqual([])
      expect((await log(page)).signed).toBe(1)
      expect(await note(page)).toBeNull()
    })

  test('another account in the wallet is refused before anything is signed', async ({
    page,
  }) => {
    const sheet = await review(page)
    await next(page, 'wrong-account')
    await withdraw(page)
    await press(sheet.getByRole('button', { name: /Freighter/ }))
    await expect(alertOf(page)).toContainText(
      'Switch your wallet to GABC…WXYZ.'
    )
    await expect(alertOf(page)).toContainText('Nothing was signed.')
    // The way on is a new review and a new press, then the wallets.
    await press(sheet.getByRole('button', { name: 'Connect again' }))
    await expect(
      sheet.getByRole('button', { name: 'Withdraw', exact: true })
    ).toBeEnabled()
    await expect(
      sheet.getByRole('button', { name: /Freighter|Albedo/ })
    ).toHaveCount(0)
    expect(await log(page)).toMatchObject({ prepared: 2, signed: 0, sent: 0 })
    await withdraw(page)
    await expect(sheet.getByRole('button', { name: /Freighter/ })).toBeVisible()
    expect(await log(page)).toMatchObject({ signed: 0, sent: 0 })
  })

  for (const [kind, words, sent] of [
    [
      'wrong-network',
      'Your wallet signed for another network. Switch it to Testnet, then try again. Nothing was sent.',
      0,
    ],
    [
      'fail',
      `This did not go through. Stellar testnet shows ${AMOUNT} ready for you to withdraw. You can try again.`,
      0,
    ],
    [
      'poll-fail',
      `This did not go through. Stellar testnet shows ${AMOUNT} ready for you to withdraw. You can try again.`,
      1,
    ],
    [
      'expire',
      `This timed out. Stellar testnet shows ${AMOUNT} ready for you to withdraw. You can try again.`,
      1,
    ],
  ] as const)
    test(`a ${kind} answer says so plainly, never Withdrawn, and offers a way on`, async ({
      page,
    }) => {
      const sheet = await review(page, '&claim-connected')
      await next(page, kind)
      await withdraw(page)
      await expect(alertOf(page)).toHaveText(words)
      await expect(said(page)).toHaveCount(1)
      await expect(sheet.getByText(/Withdrawn\./)).toHaveCount(0)
      expect((await log(page)).sent).toBe(sent)
      expect(await note(page)).toBeNull()
      await pressAfterCheck(sheet.getByRole('button', { name: 'Try again' }))
      await expect(
        sheet.getByRole('button', { name: 'Withdraw', exact: true })
      ).toBeEnabled()
    })

  test('Quilltip’s own withdrawal coming on stops the press before the wallet', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim-connected')
    await page.evaluate(() =>
      (window as unknown as ClaimWindow).__claim.serverOn()
    )
    await withdraw(page)
    await expect(alertOf(page)).toHaveText(
      'Quilltip can withdraw your earnings for you now. Close this and withdraw from your earnings. No money was sent.'
    )
    expect(await log(page)).toMatchObject({ signed: 0, sent: 0 })
    await press(flowOf(page).getByRole('button', { name: 'Close' }))
    await expect(sheet).toBeHidden()
    await expect(
      earningsOf(page).getByRole('button', { name: 'Withdraw $0.6825' })
    ).toBeVisible()
  })

  for (const open of [false, true])
    test(`another writer’s wallet linked ${open ? 'while the wallet is open' : 'before the press'}: the first review is gone, and nothing is sent`, async ({
      page,
    }) => {
      const sheet = await review(page, '&claim-connected')
      if (open) {
        await next(page, 'slow')
        await withdraw(page)
      }
      await page.evaluate(() =>
        (window as unknown as ClaimWindow).__claim.linkOther()
      )
      // Read again, for the wallet linked now: it holds nothing.
      await expect(sheet).toContainText(
        'Nothing is ready to withdraw to this wallet'
      )
      await expect(sheet).not.toContainText(AMOUNT)
      await expect(sheet).not.toContainText('GABC')
      await expect(
        sheet.getByRole('button', { name: 'Withdraw', exact: true })
      ).toHaveCount(0)
      if (open) await page.waitForTimeout(3500)
      expect(await log(page)).toMatchObject({ signed: open ? 1 : 0, sent: 0 })
      expect(await note(page)).toBeNull()
      await expect(sheet).toContainText(
        'Nothing is ready to withdraw to this wallet'
      )
    })

  const signIn = (page: Page, auth: 'signed-in' | 'loading' | 'signed-out') =>
    page.evaluate(
      (auth) => (window as unknown as ClaimWindow).__claim.signIn(auth),
      auth
    )
  const SIGNED_OUT = 'You are signed out. Sign in to see your earnings.'
  /** No amount and no wallet of the writer who was here, one live message,
   * no word broken. */
  async function namesNothing(page: Page) {
    await expect(flowOf(page)).not.toContainText(/XLM|\$|GABC|WXYZ/)
    await expect(said(page)).toHaveCount(1)
    expect(await brokenWords(flowOf(page))).toEqual([])
  }

  test('signed out at the review: no amount and no wallet, a way to sign in, and a new review after it', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim-connected')
    await signIn(page, 'signed-out')
    await expect(said(page)).toHaveText(SIGNED_OUT)
    await namesNothing(page)
    await expect(
      flowOf(page).getByRole('link', { name: 'Sign in' })
    ).toHaveAttribute('href', /signin|sign-in|login/)
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await namesNothing(page)
    await page.evaluate(() => {
      document.documentElement.style.fontSize = ''
    })
    await signIn(page, 'signed-in')
    await expect(
      sheet.getByRole('button', { name: 'Withdraw', exact: true })
    ).toBeEnabled()
    await expect(flowOf(page).locator('dd').first()).toHaveText(PAID)
    expect(await log(page)).toMatchObject({ signed: 0, sent: 0, prepared: 2 })
  })

  test('the sign-in is checked while the wallet is open: what it approves is not sent, and no sign-out is said', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim-connected')
    await next(page, 'slow')
    await withdraw(page)
    await expect(flowOf(page)).toContainText('Open your wallet.')
    await signIn(page, 'loading')
    await expect(said(page)).toHaveText('Checking your sign-in.')
    await namesNothing(page)
    await expect
      .poll(async () => (await log(page)).signed, { timeout: 8000 })
      .toBe(1)
    await page.waitForTimeout(500)
    await expect(said(page)).toHaveText('Checking your sign-in.')
    await namesNothing(page)
    await signIn(page, 'signed-in')
    await expect(
      sheet.getByRole('button', { name: 'Withdraw', exact: true })
    ).toBeEnabled()
    expect(await log(page)).toMatchObject({ signed: 1, sent: 0 })
    expect(await note(page)).toBeNull()
  })

  test('signed in again before the linked wallet is read: still checking and no Withdraw, then the same review', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim-connected')
    const button = sheet.getByRole('button', { name: 'Withdraw', exact: true })
    const unread = (yes: boolean) =>
      page.evaluate(
        (yes) => (window as unknown as ClaimWindow).__claim.walletUnread(yes),
        yes
      )
    await signIn(page, 'loading')
    await unread(true)
    await signIn(page, 'signed-in')
    await expect(said(page)).toHaveText('Checking your sign-in.')
    await namesNothing(page)
    await expect(button).toHaveCount(0)
    await unread(false)
    await expect(button).toBeEnabled()
    await expect(flowOf(page).locator('dd').first()).toHaveText(PAID)
    expect(await log(page)).toMatchObject({ signed: 0, sent: 0, prepared: 1 })
  })

  test('signed in again, and the wallet approves before the page has read again: dropped unsent, then a new review', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim-connected')
    const button = sheet.getByRole('button', { name: 'Withdraw', exact: true })
    const unread = (what: 'walletUnread' | 'statusUnread', yes: boolean) =>
      page.evaluate(
        ([what, yes]) => (window as unknown as ClaimWindow).__claim[what](yes),
        [what, yes] as const
      )
    await next(page, 'slow')
    await withdraw(page)
    await expect(flowOf(page)).toContainText('Open your wallet.')
    await signIn(page, 'loading')
    await unread('walletUnread', true)
    await unread('statusUnread', true)
    await signIn(page, 'signed-in')
    await expect(said(page)).toHaveText('Checking your sign-in.')
    await expect
      .poll(async () => (await log(page)).signed, { timeout: 8000 })
      .toBe(1)
    await page.waitForTimeout(500)
    // Not read is no change: no refusal, and nothing of the review.
    await expect(said(page)).toHaveText('Checking your sign-in.')
    await namesNothing(page)
    await unread('walletUnread', false)
    await page.waitForTimeout(500)
    await expect(said(page)).toHaveText('Checking your sign-in.')
    await expect(button).toHaveCount(0)
    await unread('statusUnread', false)
    await expect(button).toBeEnabled()
    await expect(flowOf(page).locator('dd').first()).toHaveText(PAID)
    expect(await log(page)).toMatchObject({ signed: 1, sent: 0, prepared: 2 })
    expect(await note(page)).toBeNull()
  })

  test('confirmed with nothing paid, then signed out: no word of what was sent', async ({
    page,
  }) => {
    await review(page, '&claim-connected&claim=paid-zero')
    await withdraw(page)
    await expect(flowOf(page)).toContainText(
      'These earnings were already collected to your wallet.'
    )
    expect(await note(page)).toBeNull()
    await signIn(page, 'signed-out')
    await expect(said(page)).toHaveText(SIGNED_OUT)
    await namesNothing(page)
  })

  test('signed out after the send: nothing of it is said, and the writer who comes back finds it withdrawn', async ({
    page,
  }) => {
    await review(page, '&claim-connected')
    await next(page, 'hold')
    await withdraw(page)
    await expect.poll(async () => (await log(page)).sent).toBe(1)
    await signIn(page, 'signed-out')
    await expect(said(page)).toHaveText(SIGNED_OUT)
    await namesNothing(page)
    await page.evaluate(() =>
      (window as unknown as ClaimWindow).__claim.release()
    )
    await page.waitForTimeout(1500)
    await expect(said(page)).toHaveText(SIGNED_OUT)
    await namesNothing(page)
    await signIn(page, 'signed-in')
    await expect(flowOf(page).getByRole('status')).toContainText('Withdrawn.')
    expect(await log(page)).toMatchObject({ signed: 1, sent: 1 })
  })

  test('Quilltip’s own withdrawal coming on while the wallet is open drops the signed claim', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim-connected')
    // The wallet takes its time: Quilltip's withdrawal comes on meanwhile.
    await next(page, 'slow')
    await withdraw(page)
    await expect(
      sheet.getByText('Approve the withdrawal in your wallet.', {
        exact: false,
      })
    ).toBeVisible()
    await page.evaluate(() =>
      (window as unknown as ClaimWindow).__claim.serverOn()
    )
    await expect(alertOf(page)).toHaveText(
      'Quilltip can withdraw your earnings for you now. Close this and withdraw from your earnings. No money was sent.'
    )
    // Signed, then dropped: never sent, and nothing left to follow.
    expect(await log(page)).toMatchObject({ signed: 1, sent: 0 })
    expect(await note(page)).toBeNull()
  })

  test('a press with another account connected asks for the writer’s wallet, and signs nothing', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim-connected=other')
    await withdraw(page)
    await expect(
      sheet.getByText('Connect the wallet your earnings go to', {
        exact: false,
      })
    ).toBeVisible()
    await expect(sheet.getByRole('button', { name: /Freighter/ })).toBeVisible()
    await expect(alertOf(page)).toHaveCount(0)
    expect(await log(page)).toMatchObject({ signed: 0, sent: 0 })
  })

  test('with what the claim paid not readable, Withdrawn states no figure', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim=read-gap&claim-connected')
    await withdraw(page)
    // The paid read waits out its time bound before the read back counts.
    await expect(
      sheet.getByText(
        'Withdrawn. Stellar testnet confirmed it, and your earnings are in your wallet.'
      )
    ).toBeVisible({ timeout: 15_000 })
    await expect(sheet.getByText(/XLM is in your wallet/)).toHaveCount(0)
    expect(await log(page)).toMatchObject({ signed: 1, sent: 1 })
  })

  test('Quilltip’s own withdrawal after a wallet claim finds it collected elsewhere', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim-connected')
    await withdraw(page)
    await expect(
      sheet.getByText(`Withdrawn. ${PAID} is in your wallet.`)
    ).toBeVisible()
    await press(sheet.getByRole('button', { name: 'Done' }))
    await expect(sheet).toBeHidden()
    // Quilltip's withdrawal comes on with the figure it read before the
    // claim, so it offers that figure once more.
    await page.evaluate(() =>
      (window as unknown as ClaimWindow).__claim.serverOn()
    )
    await press(
      earningsOf(page).getByRole('button', { name: NOT_EARNINGS_WITHDRAW })
    )
    await press(sheet.getByRole('button', { name: 'Withdraw', exact: true }))
    await expect(
      sheet.getByRole('status', { name: 'Withdrawal update' })
    ).toHaveText('These earnings were already collected to your wallet.')
    await expect(sheet.getByRole('button', { name: 'Done' })).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: /^(Withdraw|Try again)$/ })
    ).toHaveCount(0)
    await expect(sheet.getByText(/Received\./)).toHaveCount(0)
    // One wallet claim; the server's request moved nothing.
    expect(await log(page)).toMatchObject({ signed: 1, sent: 1 })
    await expect(page.locator('html')).toHaveAttribute(
      'data-withdraw-requests',
      '1'
    )
  })

  test('a passkey account with a classic wallet linked is offered no wallet withdrawal', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=writer&passkey=linked')
    const earnings = earningsOf(page)
    await expect(
      earnings.getByText(
        'Withdrawing to a passkey account comes later. Your earnings stay yours here.',
        { exact: true }
      )
    ).toBeVisible()
    await expect(
      earnings.getByRole('button', { name: EARNINGS_WITHDRAW_LABEL })
    ).toHaveCount(0)
  })

  test('a claim that pays nothing says the earnings were collected already', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim=paid-zero&claim-connected')
    await withdraw(page)
    await expect(
      sheet.getByText(
        'These earnings were already collected to your wallet. Nothing more was sent, and your wallet paid the network fee.'
      )
    ).toBeVisible()
    await expect(sheet.getByText(/Withdrawn\./)).toHaveCount(0)
  })

  test('a reload during the send follows the same claim and never asks the wallet again', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim=index-late&claim-connected')
    await next(page, 'hold')
    await withdraw(page)
    // The send has no answer yet: the sheet does not say that it waits for
    // the network to confirm it.
    await expect(
      sheet.getByText(`Withdrawing ${PAID}.`, { exact: true })
    ).toBeVisible()
    const noted = JSON.parse((await note(page))!)
    expect(Object.keys(noted).sort()).toEqual([
      'address',
      'hash',
      'kind',
      'maxTime',
    ])
    await page.reload()
    await press(
      earningsOf(page).getByRole('button', {
        name: EARNINGS_WITHDRAW_LABEL,
      })
    )
    await expect(
      sheetOf(page).getByText(
        'Stellar testnet confirmed your withdrawal. Your earnings show it as soon as Quilltip reads it back.'
      )
    ).toBeVisible()
    expect(await log(page)).toMatchObject({ signed: 0, sent: 0, prepared: 0 })
    expect(await note(page)).toBeNull()
  })

  test('a sheet reopened during the send follows the claim to Withdrawn', async ({
    page,
  }) => {
    const sheet = await review(page, '&claim-connected')
    await next(page, 'hold')
    await withdraw(page)
    await expect(
      sheet.getByText(`Withdrawing ${PAID}.`, { exact: true })
    ).toBeVisible()
    await press(flowOf(page).getByRole('button', { name: 'Close' }))
    await expect(sheet).toBeHidden()
    await press(
      earningsOf(page).getByRole('button', {
        name: EARNINGS_WITHDRAW_LABEL,
      })
    )
    await expect(sheet.getByText(/Stellar testnet confirmed it/)).toBeVisible()
    await page.evaluate(() =>
      (window as unknown as ClaimWindow).__claim.release()
    )
    // The reopened sheet did not show the review, and the earnings read
    // back as paid: the XLM alone, never dollars it cannot tie to it.
    await expect(
      sheet.getByText(`Withdrawn. ${AMOUNT} is in your wallet.`)
    ).toBeVisible()
    expect(await log(page)).toMatchObject({ signed: 1, sent: 1, prepared: 1 })
  })

  test('the step message is focusable only while it holds the focus, even past a blur of the window', async ({
    page,
    browserName,
  }) => {
    // Safari focuses the nearest focusable ancestor of a pressed button,
    // not the button: a message that stayed focusable took that focus,
    // scrolled into view, and the press was lost.
    const sheet = await review(page, '&claim-connected')
    const message = flowOf(page).locator('.qt-add__content')
    await expect(message).not.toHaveAttribute('tabindex')
    await press(sheet.getByRole('button', { name: 'Withdraw', exact: true }))
    await expect(
      sheet.getByText(`Withdrawn. ${PAID} is in your wallet.`)
    ).toBeVisible()
    // The done step's message is read once: it holds the focus, and is
    // focusable for as long as it does.
    await expect(message).toBeFocused()
    await expect(message).toHaveAttribute('tabindex', '-1')
    // A blur of the whole window (a wallet's window, another app) leaves the
    // message the active element: it stays focusable for the return.
    await message.evaluate((el) => el.dispatchEvent(new FocusEvent('blur')))
    await expect(message).toBeFocused()
    await expect(message).toHaveAttribute('tabindex', '-1')
    await page.keyboard.press(tabKey(browserName))
    await expect(sheet.getByRole('button', { name: 'Done' })).toBeFocused()
    await expect(message).not.toHaveAttribute('tabindex')
  })

  test('a double press signs once', async ({ page }) => {
    const sheet = await review(page, '&claim-connected')
    await sheet
      .getByRole('button', { name: 'Withdraw', exact: true })
      .evaluate((button: HTMLElement) => {
        button.click()
        button.click()
      })
    await expect(
      sheet.getByText(`Withdrawn. ${PAID} is in your wallet.`)
    ).toBeVisible()
    expect(await log(page)).toMatchObject({ signed: 1, sent: 1 })
  })

  test('works by keyboard alone, with focus on each new step', async ({
    page,
    browserName,
  }) => {
    test.skip(hasTouch(), 'keyboard')
    await page.goto('/pocket?scenario=ready&role=writer')
    const entry = earningsOf(page).getByRole('button', {
      name: EARNINGS_WITHDRAW_LABEL,
    })
    await entry.focus()
    await page.keyboard.press('Enter')
    const sheet = sheetOf(page)
    const go = sheet.getByRole('button', { name: 'Withdraw', exact: true })
    await expect(go).toBeEnabled()
    for (
      let i = 0;
      i < 12 && !(await go.evaluate((b) => b === document.activeElement));
      i++
    )
      await page.keyboard.press(tabKey(browserName))
    await expect(go).toBeFocused()
    await enterOnceDrawn(page)
    const freighter = sheet.getByRole('button', { name: /Freighter/ })
    await expect(freighter).toBeVisible()
    await freighter.focus()
    await enterOnceDrawn(page)
    await expect(
      sheet.getByText(`Withdrawn. ${PAID} is in your wallet.`)
    ).toBeVisible()
    await expect(said(page)).toHaveCount(1)
    expect(
      await sheet.evaluate((el) => el.contains(document.activeElement))
    ).toBe(true)
    await page.keyboard.press(tabKey(browserName))
    await expect(sheet.getByRole('button', { name: 'Done' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(sheet).toBeHidden()
  })

  for (const scale of [100, 200])
    for (const [font, wideFont] of FONTS)
      test(`at ${scale}% text in ${font} the review and the done step fit 320, 375 and 1440 wide`, async ({
        page,
      }) => {
        test.skip(hasTouch(), 'the widths are set here')
        await page.addInitScript((scale) => {
          document.addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = `${scale}%`
          })
        }, scale)
        for (const width of [320, 375, 1440]) {
          const at = `at ${width}`
          await page.setViewportSize({ width, height: 844 })
          // Each width a fresh claim: the fixture network forgets the last.
          await page.goto('/pocket?scenario=ready&role=writer&claim-connected')
          await page.evaluate(() => {
            localStorage.clear()
            sessionStorage.clear()
          })
          await page.reload()
          if (wideFont) await setInAWideFont(page)
          await press(
            earningsOf(page).getByRole('button', {
              name: EARNINGS_WITHDRAW_LABEL,
            })
          )
          const sheet = sheetOf(page)
          const go = sheet.getByRole('button', {
            name: 'Withdraw',
            exact: true,
          })
          await expect(go).toBeEnabled()
          await settled(page)
          for (const step of ['review', 'done']) {
            expect(await pastTheEdge(page), `${at} ${step}`).toEqual([])
            expect(await brokenWords(flowOf(page)), `${at} ${step}`).toEqual([])
            if (step === 'review') {
              await go.scrollIntoViewIfNeeded()
              await press(go)
              await expect(
                sheet.getByText(`Withdrawn. ${PAID} is in your wallet.`)
              ).toBeVisible()
              await sheet
                .getByRole('button', { name: 'Done' })
                .scrollIntoViewIfNeeded()
              await expect(
                sheet.getByRole('button', { name: 'Done' })
              ).toBeInViewport()
            }
          }
        }
      })
})

test.describe('opened at the tips to you', () => {
  const row = (page: Page) =>
    page.getByRole('link', { name: 'A reader tipped “A field of rye”' })
  const heading = (root: Page | Locator) =>
    root.getByRole('heading', { name: 'Tips to you', exact: true })

  /** The heading has focus and shows, with the first thanks under it. */
  const atTips = async (root: Page | Locator) => {
    await expect(heading(root)).toBeFocused()
    await expect(heading(root)).toBeInViewport({ ratio: 1 })
    await expect(
      root.getByRole('button', { name: /^Say thanks/ }).first()
    ).toBeInViewport({ ratio: 1 })
  }

  for (const size of [null, { width: 320, height: 568 }])
    test(`Today's tips row opens the balance there${size ? ' on a short phone' : ''}, and focus comes back`, async ({
      page,
    }) => {
      if (size) await page.setViewportSize(size)
      await page.goto('/?scenario=ready&tips')
      await press(row(page))
      const balance = page
        .getByRole('dialog', { name: 'Balance' })
        .or(page.getByRole('complementary', { name: 'Balance' }))
      await atTips(balance)
      await settled(page)
      await atTips(balance)
      // Only the balance scrolled: its title and Close stay in their place.
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
      const close = balance.getByRole('button', { name: /^Close/ })
      if (!wide() || size) await expect(close).toBeInViewport({ ratio: 1 })
      await page.keyboard.press('Escape')
      await expect(heading(page)).toHaveCount(0)
      await expect(row(page)).toBeFocused()
      // The balance item opens it at the top, as ever (once the hold after
      // the close is over).
      await page.waitForTimeout(450)
      await press(balanceItem(page))
      await expect(balance.getByText('Ready to tip')).toBeInViewport()
      await expect(heading(page)).not.toBeFocused()
    })

  test('a line that comes late above the tips does not push the new tip out of view', async ({
    page,
  }) => {
    // Tall enough that the balance fits, so there is nothing to scroll yet.
    await page.setViewportSize({ width: 390, height: 1100 })
    await page.goto('/?scenario=ready&role=writer&cents=100&tips')
    await press(row(page))
    await expect(heading(page)).toBeFocused()
    const tip = page.locator('[data-role="writer"] > li').first()
    await expect(tip).toBeInViewport({ ratio: 1 })
    const grow = () =>
      page.evaluate(() => {
        const line = document.createElement('p')
        line.style.height = '300px'
        document.querySelector('.qt-pocket')!.prepend(line)
      })
    await grow()
    await expect(tip).toBeInViewport({ ratio: 1 })
    // Not once the person has moved: they read what they went to.
    await page.keyboard.press('Home')
    await tip
      .locator('xpath=ancestor::*[contains(@class, "qt-modal__body")]')
      .evaluate((body) => body.scrollTo(0, 0))
    await grow()
    await page.waitForTimeout(300)
    await expect(tip).not.toBeInViewport()
  })

  test('a balance already open beside Today goes there', async ({ page }) => {
    test.skip(!wide(), 'The panel beside the page')
    await page.goto('/?scenario=ready&tips')
    await press(balanceItem(page))
    await expect(heading(pocket(page))).toBeVisible()
    await expect(heading(pocket(page))).not.toBeFocused()
    await press(row(page))
    await atTips(pocket(page))
  })

  test('with no tips to this person it opens as ever', async ({ page }) => {
    await page.goto('/?scenario=ready&role=reader&tips')
    await press(row(page))
    await expect(pocket(page).getByText('Your tips')).toBeVisible()
    await page.waitForTimeout(300)
    await expect(
      pocket(page).getByRole('heading', { name: 'Balance', exact: true })
    ).toBeFocused()
    await expect(pocket(page).getByText('Ready to tip')).toBeInViewport()
  })

  test('its page opens there from the same link', async ({ page }) => {
    await page.goto('/?scenario=ready&tips')
    const href = await row(page).getAttribute('href')
    expect(href).toBe('/pocket#pocket-activity-writer')
    await page.goto(href!.replace('#', '?scenario=ready#'))
    await atTips(page)
  })
})

test.describe('thanks', () => {
  const row = (page: Page, role: 'reader' | 'writer', n: number) =>
    page.locator(`[data-role="${role}"] > li`).nth(n - 1)
  const said = (page: Page) =>
    page.evaluate(
      () => (window as unknown as { thanksSaid: string[] }).thanksSaid
    )
  const heights = (page: Page, role: 'reader' | 'writer') =>
    page
      .locator(`[data-role="${role}"] > li`)
      .evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height))

  test('one tap says thanks for a tip; it stays, once, and moves nothing', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=writer')
    const first = row(page, 'writer', 1)
    const say = first.getByRole('button', { name: /^Say thanks/ })
    await expect(say).toHaveAccessibleName('Say thanks for the tip of 10 cents')
    const box = (await say.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
    const before = await heights(page, 'writer')
    await say.scrollIntoViewIfNeeded()
    await say.focus()
    // Two presses: one thanks. (By touch at the place itself, since the
    // button is unavailable after the first; else by key.)
    if (hasTouch()) {
      const at = (await say.boundingBox())!
      const x = at.x + at.width / 2
      const y = at.y + at.height / 2
      await page.touchscreen.tap(x, y)
      await page.touchscreen.tap(x, y)
    } else {
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
    }
    const thanked = first.getByRole('button', {
      name: 'Thanked for the tip of 10 cents',
    })
    await expect(thanked).toHaveText('Thanked')
    await expect(thanked).toHaveAttribute('aria-disabled', 'true')
    // (Safari takes focus off a button that is touched, so by key only.)
    if (!hasTouch()) await expect(thanked).toBeFocused()
    await expect.poll(() => said(page)).toEqual(['writer-1'])
    // Told, and then on the button only: nobody reads it twice.
    await expect(first.locator('[aria-live="polite"]')).toHaveText('')
    await expect(first.getByText('Thanked', { exact: true })).toHaveCount(1)
    expect(await heights(page, 'writer')).toEqual(before)
    // The tap did not open the row's receipt, and no other tip is thanked.
    await expect(page.getByRole('dialog', { name: 'Receipt' })).toHaveCount(0)
    await expect(
      row(page, 'writer', 2).getByRole('button', { name: /^Say thanks/ })
    ).toBeVisible()
    await settled(page)
    expect(await auditTextContrast(page)).toEqual([])
    // The same tip's receipt says it too.
    await press(first.getByRole('button', { name: /^A reader/ }))
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt.getByText('Thanked', { exact: true })).toBeVisible()
    await expect(receipt.getByRole('button', { name: /thank/i })).toHaveCount(0)
  })

  test('the receipt of a tip received says thanks too', async ({ page }) => {
    await page.goto('/pocket?scenario=ready&role=writer')
    await press(
      row(page, 'writer', 2).getByRole('button', { name: /^A reader/ })
    )
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await settled(page)
    await press(receipt.getByRole('button', { name: /^Say thanks/ }))
    await expect(receipt.getByRole('button', { name: /^Thanked/ })).toHaveText(
      'Thanked'
    )
    await expect.poll(() => said(page)).toEqual(['writer-2'])
    await page.keyboard.press('Escape')
    await expect(receipt).toBeHidden()
    await expect(
      row(page, 'writer', 2).getByText('Thanked', { exact: true })
    ).toBeVisible()
    await expect(
      row(page, 'writer', 1).getByRole('button', { name: /^Say thanks/ })
    ).toBeVisible()
  })

  for (const [mode, words] of [
    ['fail', 'Your thanks did not go. Try again.'],
    [
      'THANKS_NOT_COUNTED',
      'This tip did not go through, so it cannot be thanked.',
    ],
    [
      'THANKS_NOT_CURRENT',
      'This tip is from an earlier test period and cannot be thanked.',
    ],
  ] as const) {
    test(`a thanks that is refused goes back and says so (${mode})`, async ({
      page,
    }) => {
      await page.goto(`/pocket?scenario=ready&role=writer&thanks=${mode}`)
      const first = row(page, 'writer', 1)
      const say = first.getByRole('button', { name: /^Say thanks/ })
      await press(say)
      await expect(page.getByText(words, { exact: true })).toBeVisible()
      await expect(say).toHaveText('Say thanks')
      await expect(say).not.toHaveAttribute('aria-disabled', 'true')
      await expect(first.getByText('Thanked')).toHaveCount(0)
    })
  }

  test('offline, a thanks is not sent and says so', async ({
    page,
    context,
  }) => {
    await page.goto('/pocket?scenario=ready&role=writer')
    const say = row(page, 'writer', 1).getByRole('button', {
      name: /^Say thanks/,
    })
    await expect(say).toBeVisible()
    await context.setOffline(true)
    await press(say)
    await expect(
      page.getByText('Your thanks did not go. Try again.', { exact: true })
    ).toBeVisible()
    await expect(say).toBeVisible()
    expect(await said(page)).toEqual([])
    await context.setOffline(false)
  })

  test('the tap reads Thanked at once, before the server answers', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=writer&thanks=slow')
    const first = row(page, 'writer', 1)
    await press(first.getByRole('button', { name: /^Say thanks/ }))
    await expect(first.getByRole('button', { name: /^Thanked/ })).toBeVisible()
    expect(await said(page)).toEqual(['writer-1'])
    await page.evaluate(() =>
      (window as unknown as { answerThanks: () => void }).answerThanks()
    )
    await expect(first.getByRole('button', { name: /^Thanked/ })).toBeVisible()
  })

  test('a tip that does not count offers no thanks; one paid in part does', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=failed&role=writer')
    await expect(row(page, 'writer', 2)).toBeVisible()
    await expect(page.getByText(/thank/i)).toHaveCount(0)
    await press(
      row(page, 'writer', 1).getByRole('button', { name: /^A reader/ })
    )
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toContainText('This tip did not complete')
    await expect(receipt.getByText(/thank/i)).toHaveCount(0)
    await page.goto('/pocket?scenario=partly-paid&role=writer')
    await expect(page.getByRole('button', { name: /^Say thanks/ })).toHaveCount(
      2
    )
  })

  test('the reader’s tips and their receipt say who thanked them', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&thanks=said&supporter=12')
    await expect(row(page, 'reader', 1)).toContainText('Wen thanked you')
    // Nothing for the reader to press, and the writer still sees "A reader".
    await expect(page.getByRole('button', { name: /thank/i })).toHaveCount(0)
    const received = row(page, 'writer', 1)
    await expect(received.getByText('Thanked', { exact: true })).toBeVisible()
    await expect(received).toContainText('A reader')
    await expect(received).not.toContainText('Wen')
    await press(row(page, 'reader', 1).getByRole('button', { name: /^Wen/ }))
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt.getByText('Wen thanked you.')).toBeVisible()
    await expect(
      receipt.getByText('You’re supporter 12 of this article.')
    ).toBeVisible()
  })

  for (const [writer, words] of [
    ['Wolfgangalexandrovic Reyes', 'Wolfgangalexandrovic thanked you'],
    ['Wolfgangalexandrovichius Reyes', 'The writer thanked you'],
    ['', 'The writer thanked you'],
    ['ليلى أحمد منصور', 'ليلى thanked you'],
  ] as const) {
    test(`a thanks fits a 320 wide row (${writer || 'the writer’s account is gone'})`, async ({
      page,
    }) => {
      test.skip(wide(), 'phone widths')
      await page.setViewportSize({ width: 320, height: 568 })
      await page.goto(
        `/pocket?scenario=ready&thanks=said&writer=${encodeURIComponent(writer)}`
      )
      await expect(row(page, 'reader', 1)).toContainText(words)
      expect(await pastTheEdge(page)).toEqual([])
      const main = row(page, 'reader', 1).locator('.qt-activity__detail')
      expect(
        await main.evaluate((el) => el.scrollWidth - el.clientWidth)
      ).toBeLessThanOrEqual(0)
    })
  }

  for (const mode of ['loading', 'error']) {
    test(`while thanks are not known the rows are as they were (${mode})`, async ({
      page,
    }) => {
      await page.goto('/pocket?scenario=ready')
      await expect(
        page.getByRole('button', { name: /^Say thanks/ }).first()
      ).toBeVisible()
      const known = await heights(page, 'writer')
      await page.goto(`/pocket?scenario=ready&thanks=${mode}`)
      if (mode === 'loading') {
        // The tips wait for their thanks, and for a second at most.
        await expect(
          page.getByRole('group', { name: 'Loading your activity' })
        ).toBeVisible()
      }
      await expect(row(page, 'writer', 1)).toBeVisible()
      await expect(page.getByText(/thank/i)).toHaveCount(0)
      expect(await heights(page, 'writer')).toEqual(known)
    })
  }
})

test.describe('thanks that come late', () => {
  type Server = {
    answerThanksRead: () => void
    answerThanks: () => void
    answerReader: () => void
    thankNow: (id: string) => void
    leaveOut: (id: string) => void
    thanksSaid: string[]
  }
  const server = (
    page: Page,
    act: Exclude<keyof Server, 'thanksSaid'>,
    id = ''
  ) =>
    page.evaluate(
      ([act, id]) =>
        (window as unknown as Record<string, (id: string) => void>)[act]!(id),
      [act, id] as const
    )
  const said = (page: Page) =>
    page.evaluate(() => (window as unknown as Server).thanksSaid)
  const sent = (page: Page, n = 1) =>
    page.locator('[data-role="reader"] > li').nth(n - 1)
  const received = (page: Page, n = 1) =>
    page.locator('[data-role="writer"] > li').nth(n - 1)
  const NEWS = 'Wen thanked you.'
  /** Where everything in the receipt is, not rounded. */
  const places = (receipt: Locator) =>
    receipt.evaluate((el) =>
      [...el.querySelectorAll('a, button, dl, dl > div, h2')].map((each) => {
        const { x, y, width, height } = each.getBoundingClientRect()
        return [x, y, width, height]
      })
    )

  test('tips wait a second for their thanks, then show; a late one adds its line and is said', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&thanks=held')
    const news = page.locator('.qt-pocket__activity > [role="status"]')
    // There and empty from the first frame.
    await expect(news).toHaveText('')
    await expect(
      page.getByRole('group', { name: 'Loading your activity' })
    ).toBeVisible()
    await expect(sent(page)).toBeVisible()
    await expect(sent(page)).not.toContainText('thanked you')
    await server(page, 'answerThanksRead')
    await expect(sent(page)).toContainText('Wen thanked you')
    await expect(news).toHaveText(NEWS)
    await expect(news).toHaveCount(1)
  })

  test('what was known at the first render is not said', async ({ page }) => {
    await page.goto('/pocket?scenario=ready&thanks=said')
    await expect(sent(page)).toContainText('Wen thanked you')
    await page.waitForTimeout(300)
    await expect(
      page.locator('.qt-pocket__activity > [role="status"]')
    ).toHaveText('')
  })

  test('a thanks said while the balance is open is said once, on its tip', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready')
    await expect(sent(page)).toBeVisible()
    await server(page, 'thankNow', 'reader-1')
    await expect(sent(page)).toContainText('Wen thanked you')
    await expect(sent(page, 2)).not.toContainText('thanked you')
    await expect(
      page.locator('.qt-pocket__activity > [role="status"]')
    ).toHaveText(NEWS)
  })

  test('a thanks the server no longer answers for goes, and does not come back', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&thanks=said')
    await expect(sent(page)).toContainText('Wen thanked you')
    await server(page, 'leaveOut', 'reader-1')
    await expect(sent(page)).not.toContainText('thanked you')
    await press(sent(page).getByRole('button', { name: /^Wen/ }))
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toContainText('Writer’s share')
    await expect(receipt.getByText(/thanked you/)).toHaveCount(0)
  })

  test('the receipt takes the thanks the list has, with no line held', async ({
    page,
  }) => {
    // The list has its answer; the receipt's own read has none yet.
    await page.goto('/pocket?scenario=ready&receipt=held')
    await press(sent(page).getByRole('button', { name: /^Wen/ }))
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toContainText('Writer’s share')
    await expect(receipt.locator('.qt-pocket__thanker')).toHaveCount(0)
    await page.goto('/pocket?scenario=ready&thanks=said&receipt=held')
    await press(sent(page).getByRole('button', { name: /^Wen/ }))
    await expect(receipt.getByText(NEWS)).toBeVisible()
    await settled(page)
    const before = await places(receipt)
    await server(page, 'answerThanksRead')
    await page.waitForTimeout(300)
    expect(await places(receipt)).toEqual(before)
    await expect(
      receipt.locator('[role="status"]').filter({ hasText: 'thanked' })
    ).toHaveCount(0)
  })

  test('a receipt the server left out of the list’s answer holds no line', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&thanks=said&receipt=held')
    await expect(sent(page)).toContainText('Wen thanked you')
    await server(page, 'leaveOut', 'reader-1')
    await expect(sent(page)).not.toContainText('thanked you')
    await press(sent(page).getByRole('button', { name: /^Wen/ }))
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toContainText('Writer’s share')
    await expect(receipt.locator('.qt-pocket__thanker')).toHaveCount(0)
  })

  test('a receipt opened before the answer holds its line: the thanks moves nothing and is said', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&thanks=held')
    await press(sent(page).getByRole('button', { name: /^Wen/ }))
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toContainText('Writer’s share')
    await settled(page)
    const line = receipt.locator('.qt-pocket__thanker')
    await expect(line).toHaveText('')
    const before = await places(receipt)
    await server(page, 'answerThanksRead')
    await expect(line).toHaveText(NEWS)
    await expect(
      receipt.getByRole('status').filter({ hasText: NEWS })
    ).toHaveCount(1)
    expect(await places(receipt)).toEqual(before)
  })

  for (const width of [320, 340, 390])
    test(`a late first-supporter line moves nothing at ${width}`, async ({
      page,
    }) => {
      test.skip(wide(), 'phone widths')
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/pocket?scenario=ready&supporter=slow')
      await press(sent(page).getByRole('button', { name: /^Wen/ }))
      const receipt = page.getByRole('dialog', { name: 'Receipt' })
      await expect(receipt).toContainText('Writer’s share')
      await settled(page)
      const line = receipt.locator('.qt-supporter [role="status"]')
      await expect(line).toHaveText('')
      const before = await places(receipt)
      await page.evaluate(() =>
        (
          window as unknown as { answerSupporter: (n: number) => void }
        ).answerSupporter(1)
      )
      await expect(line).toHaveText(
        'You’re the first supporter of this article.'
      )
      expect(await places(receipt)).toEqual(before)
    })

  /** The root text size, before the page draws. */
  const textAt = (page: Page, scale: number) =>
    page.addInitScript((scale) => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${scale}%`
      })
    }, scale)

  for (const scale of [100, 200])
    for (const [font, wideFont] of FONTS)
      for (const [number, words] of [
        [1, 'You’re the first supporter of this article.'],
        [2000, 'You’re supporter 2,000 of this article.'],
      ] as const)
        test(`at ${scale}% text in ${font} supporter ${number} moves nothing, from 320 to 340 wide`, async ({
          page,
        }) => {
          test.skip(wide(), 'phone widths')
          await textAt(page, scale)
          for (const width of [320, 327, 334, 340]) {
            await page.setViewportSize({ width, height: 844 })
            await page.goto('/pocket?scenario=ready&supporter=slow')
            if (wideFont) await setInAWideFont(page)
            await press(sent(page).getByRole('button', { name: /^Wen/ }))
            const receipt = page.getByRole('dialog', { name: 'Receipt' })
            await expect(receipt).toContainText('Writer’s share')
            await settled(page)
            const before = await places(receipt)
            await page.evaluate(
              (number) =>
                (
                  window as unknown as { answerSupporter: (n: number) => void }
                ).answerSupporter(number),
              number
            )
            await expect(receipt.getByText(words)).toBeVisible()
            expect(await places(receipt), `at ${width}`).toEqual(before)
          }
        })

  for (const scale of [100, 200])
    for (const [font, wideFont] of FONTS)
      for (const [role, list] of [
        ['reader', sent],
        ['writer', received],
      ] as const)
        test(`at ${scale}% text in ${font} a ${role}’s row keeps its name in reach and its amount whole`, async ({
          page,
        }) => {
          test.skip(wide(), 'phone widths')
          await textAt(page, scale)
          await page.goto(`/pocket?scenario=ready&role=${role}&thanks=said`)
          if (wideFont) await setInAWideFont(page)
          const item = list(page)
          await expect(item).toContainText(
            role === 'reader' ? 'Wen thanked you' : 'Thanked'
          )
          for (const width of [320, 327, 334, 340, 390]) {
            await page.setViewportSize({ width, height: 844 })
            const at = `at ${width}`
            const button = item.locator('.qt-activity__link')
            expect((await button.boundingBox())!.width, at).toBeGreaterThan(44)
            // The name itself opens the receipt, not something over it.
            await button.click({ trial: true })
            expect(
              await notWhole(item.locator('.qt-activity__detail')),
              at
            ).toEqual([])
            const row = (await item.boundingBox())!
            const amount = (await item.locator('.qt-money').boundingBox())!
            expect(amount.x, at).toBeGreaterThanOrEqual(row.x)
            expect(amount.x + amount.width, at).toBeLessThanOrEqual(
              row.x + row.width
            )
            expect(
              await item.evaluate((el) => el.scrollWidth - el.clientWidth),
              at
            ).toBe(0)
          }
        })

  for (const [font, wideFont] of FONTS)
    test(`at 200% text in ${font} the words Say thanks end where the row does`, async ({
      page,
    }) => {
      test.skip(wide(), 'phone widths')
      await textAt(page, 200)
      await page.goto('/pocket?scenario=ready&role=writer&thanks=slow')
      if (wideFont) await setInAWideFont(page)
      const item = received(page)
      const label = item
        .getByRole('button', { name: /^Say thanks/ })
        .locator('.qt-button__label')
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 })
        const row = (await item.boundingBox())!
        const words = await label.evaluate((el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          const { left, right } = range.getBoundingClientRect()
          return { left, right }
        })
        const at = `at ${width}`
        expect(words.left, at).toBeGreaterThanOrEqual(row.x)
        expect(
          Math.abs(words.right - (row.x + row.width)),
          at
        ).toBeLessThanOrEqual(0.5)
      }
    })

  for (const [width, height, scale] of [
    [320, 568, 100],
    [390, 844, 100],
    [390, 844, 200],
    [900, 600, 100],
  ] as const)
    test(`at ${width} by ${height} and ${scale}% text a thanks said in the receipt keeps the sheet in place and its button in sight`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      await page.addInitScript((scale) => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = `${scale}%`
        })
      }, scale)
      await page.goto('/pocket?scenario=ready&role=writer&thanks=slow-fail')
      await press(received(page).getByRole('button', { name: /^A reader/ }))
      const receipt = page.getByRole('dialog', { name: 'Receipt' })
      await settled(page)
      const button = receipt.locator('.qt-pocket__thank')
      await button.press('Enter')
      await expect(button).toHaveText('Thanked')
      // Nothing past the sheet's edge: it could scroll off the screen.
      expect(
        await receipt.evaluate((el) => [
          el.scrollTop,
          el.scrollHeight - el.clientHeight,
        ])
      ).toEqual([0, 0])
      // It fails only now, so that a slow machine still sees "Thanked".
      await server(page, 'answerThanks')
      const toast = receipt.locator('.qt-toast')
      await expect(toast).toBeVisible()
      await settled(page)
      // The button ends the receipt: scrolled to its end, it is in sight.
      await receipt.evaluate((el) => {
        for (const box of el.querySelectorAll(
          '.qt-modal__panel, .qt-modal__body'
        ))
          box.scrollTop = box.scrollHeight
      })
      const shown = (await button.boundingBox())!
      const card = (await toast.boundingBox())!
      expect(
        card.y >= shown.y + shown.height || card.y + card.height <= shown.y
      ).toBe(true)
      expect(card.y).toBeGreaterThanOrEqual(0)
    })

  test('a press in the list shows in its receipt while it is on its way, and is sent once', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=writer&thanks=slow')
    await press(received(page).getByRole('button', { name: /^Say thanks/ }))
    await press(received(page).getByRole('button', { name: /^A reader/ }))
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    const thanked = receipt.getByRole('button', { name: /^Thanked/ })
    await expect(thanked).toHaveAttribute('aria-disabled', 'true')
    await settled(page)
    await thanked.focus()
    await page.keyboard.press('Enter')
    expect(await said(page)).toEqual(['writer-1'])
    // Eight seconds with no answer: it stays, and one toast says so.
    const late = page.getByText('Still saving. Quilltip keeps trying.')
    await expect(late).toBeVisible({ timeout: 10_000 })
    await expect(late).toHaveCount(1)
    await expect(thanked).toHaveText('Thanked')
    // At the answer it never reads "Say thanks" again, in either place.
    await page.evaluate(() => {
      const read: string[] = []
      Object.assign(window, { readAgain: read })
      new MutationObserver(() => {
        for (const button of document.querySelectorAll(
          '[data-role="writer"] > li:first-child .qt-pocket__thank, .qt-pocket__receipt .qt-pocket__thank'
        ))
          if (button.textContent !== 'Thanked') read.push(button.textContent!)
      }).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    })
    await server(page, 'answerThanks')
    await expect(receipt.getByText('Thanked', { exact: true })).toBeVisible()
    await expect(late).toHaveCount(0)
    await expect(page.locator('.qt-toast')).toHaveCount(0)
    expect(
      await page.evaluate(
        () => (window as unknown as { readAgain: string[] }).readAgain
      )
    ).toEqual([])
    expect(await said(page)).toEqual(['writer-1'])
  })

  test('tips to you count as seen when they show, not when they loaded', async ({
    page,
  }) => {
    const seen = () =>
      page.evaluate(() => localStorage.getItem('quilltip:tips-seen:v1'))
    await page.goto('/?scenario=ready&tips&hold=reader')
    await press(page.getByRole('link', { name: /^A reader tipped/ }))
    await expect(
      pocket(page).getByRole('group', { name: 'Loading your activity' })
    ).toBeVisible()
    await page.waitForTimeout(1500)
    expect(await seen()).toBeNull()
    await server(page, 'answerReader')
    await expect(received(page)).toBeInViewport()
    await expect.poll(seen).toMatch(/^\{"person1":\d+\}$/)
  })

  test('a tip to you is seen by at least 99% of the first line of its row, however tall the row', async ({
    page,
  }) => {
    await page.setViewportSize({
      width: page.viewportSize()!.width,
      height: 400,
    })
    await page.addInitScript(() =>
      document.addEventListener('DOMContentLoaded', () => {
        const css = document.createElement('style')
        css.textContent =
          '[data-role="writer"] > li:first-child { height: 250vh }'
        document.head.append(css)
      })
    )
    const seen = () =>
      page.evaluate(() => localStorage.getItem('quilltip:tips-seen:v1'))
    await page.goto('/pocket?scenario=ready')
    const line = received(page).locator('.qt-activity__name')
    await expect(line).toBeVisible()
    /** Puts the line's bottom this far above the screen's bottom edge, and
     * says how much of the line and of the row is on the screen. */
    const scrollTo = async (above: number) => {
      const shown = await line.evaluate((el, above) => {
        scrollBy({
          top: el.getBoundingClientRect().bottom - (innerHeight - above),
          behavior: 'instant',
        })
        const part = (of: Element) => {
          const { top, bottom, height } = of.getBoundingClientRect()
          return (Math.min(bottom, innerHeight) - Math.max(top, 0)) / height
        }
        return { line: part(el), row: part(el.closest('li')!) }
      }, above)
      await page.waitForTimeout(300)
      return shown
    }
    // Cut by the edge: the row shows, its line does not show whole.
    const cut = await scrollTo(-6)
    expect(cut.line).toBeGreaterThan(0.3)
    expect(cut.line).toBeLessThan(0.9)
    expect(await seen()).toBeNull()
    const whole = await scrollTo(6)
    expect(whole.line).toBe(1)
    // Far less than half of the row.
    expect(whole.row).toBeLessThan(0.2)
    await expect.poll(seen).toMatch(/^\{"person1":\d+\}$/)
  })
})

test.describe('review cases', () => {
  test('Show more stays while the next page loads, then says the list ended', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&paged')
    const list = page.locator('section.qt-pocket__list', {
      has: page.getByRole('heading', { name: 'Your tips' }),
    })
    await expect(list.locator('li')).toHaveCount(2)
    const more = list.getByRole('button', { name: 'Show more' })
    await more.focus()
    await page.keyboard.press('Enter')
    // Still there, busy, while the page loads; focus stays on it.
    await expect(more).toHaveAttribute('aria-busy', 'true')
    await expect(more).toBeFocused()
    await expect(list.locator('li')).toHaveCount(3)
    await expect(more).toHaveCount(0)
    const end = list.getByText('That is all of them.')
    await expect(end).toBeVisible()
    await expect(end).toBeFocused()
  })

  for (const { kind, words, heading, shows } of [
    {
      kind: 'tips',
      words: 'New tips to you',
      heading: 'Tips to you',
      shows: 'A reader',
    },
    {
      kind: 'thanks',
      words: 'A writer thanked you',
      heading: 'Your tips',
      shows: 'Wen thanked you',
    },
  ])
    test(`a dot on the balance says that ${kind} wait, moves nothing, opens at them and is over once they were seen`, async ({
      page,
    }) => {
      await page.goto('/?scenario=ready&thanks=said')
      await drawn(page)
      const item = balanceItem(page)
      await expect(item).toHaveAccessibleName(/^Balance, .*Open balance$/)
      const dot = item.locator('.qt-balance-news')
      await expect(dot).toHaveCount(0)
      /** Where every place of the bar or the rail is, not rounded. */
      const places = () =>
        page.evaluate(() =>
          [
            ...document.querySelectorAll(
              '.qt-navbar__item, .qt-rail__item, .qt-balance-slot, .qt-balance-icon'
            ),
          ].map((el) => {
            const { x, y, width, height } = el.getBoundingClientRect()
            return [x, y, width, height]
          })
        )
      await settled(page)
      const before = await places()
      // As Today's answers leave it, in this visit.
      await page.evaluate((kind) => {
        localStorage.setItem(
          'quilltip:today-rows:v1',
          JSON.stringify({ account: 'person1', [kind]: true })
        )
        window.dispatchEvent(new Event('storage'))
      }, kind)
      await expect(dot).toBeVisible()
      await expect(item).toHaveAccessibleName(
        new RegExp(`^Balance, .*\\. ${words}\\. Open balance$`)
      )
      expect(await places()).toEqual(before)
      // Whole, and beside the amount, not on it.
      const [mark, amount, shell] = await Promise.all([
        dot.boundingBox(),
        item.locator('.qt-balance-slot').boundingBox(),
        item.boundingBox(),
      ])
      expect(mark!.width).toBeGreaterThanOrEqual(9)
      expect(mark!.x + mark!.width).toBeLessThanOrEqual(shell!.x + shell!.width)
      expect(mark!.y).toBeGreaterThanOrEqual(shell!.y)
      expect(
        mark!.y + mark!.height <= amount!.y ||
          mark!.x + mark!.width <= amount!.x
      ).toBe(true)
      await openFromBar(page)
      const title = pocket(page).getByRole('heading', { name: heading })
      await expect(title).toBeFocused()
      await expect(title).toBeInViewport()
      await expect(
        pocket(page).getByText(shows, { exact: true }).first()
      ).toBeInViewport()
      await expect(dot).toHaveCount(0)
      expect(
        await page.evaluate(() =>
          localStorage.getItem('quilltip:today-rows:v1')
        )
      ).toBeNull()
    })

  test.describe('a dot for one thanked tip', () => {
    type Fixture = {
      thankedAt: Record<string, number>
      tipAsks: string[]
      answerTip: () => void
    }
    const LINE = 'Wen thanked you.'
    const receipt = (page: Page) =>
      page.getByRole('dialog', { name: 'Receipt' })
    const dot = (page: Page) => balanceItem(page).locator('.qt-balance-news')
    const yourTips = (page: Page) =>
      pocket(page).getByRole('heading', { name: 'Your tips', exact: true })
    const asks = (page: Page) =>
      page.evaluate(() => (window as unknown as Fixture).tipAsks)
    const answerTip = (page: Page) =>
      page.evaluate(() => (window as unknown as Fixture).answerTip())
    /** Whether the last thanks this browser showed is the one on `tip`. */
    const lastSeenIs = (page: Page, tip: string) =>
      page.evaluate((tip) => {
        const seen = JSON.parse(
          localStorage.getItem('quilltip:thanks-seen:v1') ?? '{}'
        )
        return seen.person1 === (window as unknown as Fixture).thankedAt[tip]
      }, tip)

    /** Today, with a dot for the thanks on `tip`, as its answers leave it. */
    const withDot = async (page: Page, query: string, tip: string) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(String(error)))
      await page.goto(`/?scenario=ready&${query}`)
      await drawn(page)
      await page.evaluate((tip) => {
        const at = (window as unknown as Fixture).thankedAt[tip]
        localStorage.setItem(
          'quilltip:today-rows:v1',
          JSON.stringify({ account: 'person1', thanks: { at, tip } })
        )
        window.dispatchEvent(new Event('storage'))
      }, tip)
      await expect(dot(page)).toBeVisible()
      return errors
    }
    /** At the tips, with nothing over them, and it stays so. */
    const atYourTips = async (page: Page) => {
      await expect(receipt(page)).toHaveCount(0)
      await expect(yourTips(page)).toBeFocused()
      await expect(yourTips(page)).toBeInViewport({ ratio: 1 })
      await page.waitForTimeout(600)
      await expect(receipt(page)).toHaveCount(0)
      await expect(yourTips(page)).toBeFocused()
    }
    const closeBalance = async (page: Page) => {
      await page.keyboard.press('Escape')
      await expect(yourTips(page)).toHaveCount(0)
      // Past the hold after a close.
      await page.waitForTimeout(450)
    }

    for (const by of ['Close', 'Escape', 'Back'])
      test(`opens the receipt of a tip the list does not hold; ${by} leaves the balance at Your tips, and it opens once`, async ({
        page,
      }) => {
        const errors = await withDot(page, 'sent=21&thanked=21', 'sent-21')
        await openFromBar(page)
        await expect(
          receipt(page).getByText(LINE, { exact: true })
        ).toBeInViewport({ ratio: 1 })
        expect(await asks(page)).toEqual(['sent-21'])
        await expect.poll(() => lastSeenIs(page, 'sent-21')).toBe(true)
        await expect(dot(page)).toHaveCount(0)
        await settled(page)
        if (by === 'Escape') await page.keyboard.press('Escape')
        else if (by === 'Back') await page.goBack()
        else await press(receipt(page).getByRole('button', { name: 'Close' }))
        await atYourTips(page)
        await closeBalance(page)
        await openFromBar(page)
        await page.waitForTimeout(600)
        await expect(receipt(page)).toHaveCount(0)
        expect(await asks(page)).toEqual(['sent-21'])
        expect(errors).toEqual([])
      })

    test('closed before its line was in view, it does not come back in this visit, and the dot stays', async ({
      page,
    }) => {
      // The read of who thanked them has no answer yet: no line to see.
      await withDot(page, 'thanks=held&sent=21&thanked=21', 'sent-21')
      await openFromBar(page)
      await expect(receipt(page)).toBeVisible()
      await expect(receipt(page).getByText(LINE)).toHaveCount(0)
      await page.keyboard.press('Escape')
      await atYourTips(page)
      await expect(dot(page)).toHaveCount(1)
      await closeBalance(page)
      await openFromBar(page)
      await atYourTips(page)
      expect(await lastSeenIs(page, 'sent-21')).toBe(false)
      await expect(dot(page)).toHaveCount(1)
    })

    test('opens the receipt of a listed tip that is below the screen, with nothing asked', async ({
      page,
    }) => {
      await withDot(page, 'sent=20&thanked=20', 'sent-20')
      await openFromBar(page)
      await expect(
        receipt(page).getByText(LINE, { exact: true })
      ).toBeInViewport({ ratio: 1 })
      expect(await asks(page)).toEqual([])
      await page.keyboard.press('Escape')
      await atYourTips(page)
      await expect(dot(page)).toHaveCount(0)
    })

    test('opens no receipt for a tip on the screen the balance opens at', async ({
      page,
    }) => {
      await withDot(page, 'sent=21&thanked=2', 'sent-2')
      await openFromBar(page)
      await expect(
        pocket(page).getByText('Wen thanked you', { exact: true })
      ).toBeInViewport({ ratio: 1 })
      await atYourTips(page)
      expect(await asks(page)).toEqual([])
      await expect.poll(() => lastSeenIs(page, 'sent-2')).toBe(true)
      await expect(dot(page)).toHaveCount(0)
    })

    test('a tip that cannot be read opens the balance as ever; an older thanks there leaves the dot', async ({
      page,
    }) => {
      const errors = await withDot(
        page,
        'ask=fails&sent=21&thanked=21,1',
        'sent-21'
      )
      await openFromBar(page)
      await atYourTips(page)
      expect(await asks(page)).toEqual(['sent-21'])
      await expect(
        pocket(page).getByText('Wen thanked you', { exact: true })
      ).toBeInViewport({ ratio: 1 })
      expect(await lastSeenIs(page, 'sent-1')).toBe(true)
      await expect(dot(page)).toHaveCount(1)
      expect(errors).toEqual([])
    })

    test('a slow answer: the balance is at Your tips at once, and the receipt follows', async ({
      page,
    }) => {
      await withDot(page, 'ask=slow&sent=21&thanked=21', 'sent-21')
      await openFromBar(page)
      await atYourTips(page)
      await answerTip(page)
      await expect(
        receipt(page).getByText(LINE, { exact: true })
      ).toBeInViewport({ ratio: 1 })
    })

    for (const after of ['the person acted', 'four seconds'])
      test(`a slow answer after ${after} opens nothing`, async ({ page }) => {
        await withDot(page, 'ask=slow&sent=21&thanked=21', 'sent-21')
        await openFromBar(page)
        await atYourTips(page)
        if (after === 'four seconds') await page.waitForTimeout(4_000)
        else await page.keyboard.press('Shift')
        await answerTip(page)
        await atYourTips(page)
        await expect(dot(page)).toHaveCount(1)
      })

    test('fits a 320 wide phone at 200% text, and gives the balance back', async ({
      page,
    }) => {
      test.skip(wide() || !hasTouch(), 'A phone')
      await page.setViewportSize({ width: 320, height: 568 })
      await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = '200%'
        })
      })
      await withDot(page, 'sent=21&thanked=21', 'sent-21')
      await openFromBar(page)
      const line = receipt(page).getByText(LINE, { exact: true })
      await expect(line).toBeVisible()
      await line.scrollIntoViewIfNeeded()
      await expect.poll(() => lastSeenIs(page, 'sent-21')).toBe(true)
      expect(
        await receipt(page).evaluate((el) => el.scrollWidth - el.clientWidth)
      ).toBeLessThanOrEqual(0)
      await page.keyboard.press('Escape')
      await expect(receipt(page)).toHaveCount(0)
      await expect(yourTips(page)).toBeFocused()
      await expect(yourTips(page)).toBeInViewport({ ratio: 1 })
    })
  })

  test('money in and out besides tips has its own list, exact, with its public record and no second receipt', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&moves=few')
    const list = page.locator('section.qt-pocket__list', {
      has: page.getByRole('heading', { name: 'Money in and out' }),
    })
    await expect(list.locator('li')).toHaveCount(3)
    const [paid, given, old] = [0, 1, 2].map((n) => list.locator('li').nth(n))
    await expect(paid!).toContainText('Earnings withdrawn')
    await expect(paid!).toContainText('25.2992664 XLM to your wallet')
    await expect(paid!).toContainText('2 h ago')
    // Withdrawn in XLM, never stated in dollars: no figure is made up.
    await expect(paid!.locator('.qt-money__digits')).toHaveCount(0)
    await expect(given!).toContainText('Practice money')
    await expect(given!).toContainText('39.27 XLM')
    await expect(given!.locator('.qt-money__digits')).toHaveText('+$5.00')
    await expect(old!).toContainText('0.0000001 XLM to your wallet')
    await expect(old!.locator('.qt-activity__time')).toHaveCount(0)
    // The tips stay in their own two lists, above.
    await expect(
      page.locator('.qt-pocket__activity h3, .qt-pocket__activity h4')
    ).toHaveText(['Tips to you', 'Your tips', 'Money in and out'])
    // One control in a line: its record, on another site.
    await expect(list.getByRole('button')).toHaveCount(0)
    await expect(
      list.getByRole('link', {
        name: 'Public record of practice money, 39.27 XLM',
      })
    ).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/tx/${'2'.padStart(64, '0')}`
    )
  })

  for (const [kind, switches, paid, moved, went] of [
    [
      'a wallet account',
      '',
      'Paid to your wallet',
      'Earnings withdrawn',
      'to your wallet',
    ],
    [
      'a passkey account',
      '&passkey',
      'Paid to your passkey account',
      'Earnings paid',
      'to your passkey account',
    ],
    // Neither the kind nor an address has answered: no kind is named.
    [
      'an account of a kind not known yet',
      '&passkey=loading&withdraw=off-no-wallet',
      'Paid to you',
      'Earnings paid',
      'to you',
    ],
    // Paid to a wallet before, and to the passkey account of now since: each
    // payment says its own way, and their sum names neither.
    [
      'a passkey account whose writer had a wallet before',
      '&passkey&went=both',
      'Paid to you',
      'Earnings paid',
      'to your passkey account',
    ],
  ] as const)
    test(`${kind} reads where its earnings were paid, whole at 200% text on a narrow phone`, async ({
      page,
    }) => {
      await page.goto(
        `/pocket?scenario=ready&role=writer&paid=300&moves=few${switches}`
      )
      const earnings = page.getByRole('region', { name: 'Your earnings' })
      await expect(digits(earnings, paid)).toHaveText('$3.00')
      const label = earnings.getByText(paid, { exact: true })
      await expect(label).toBeVisible()
      // Nothing leaves a passkey account yet, and only its writer is told.
      const stays = earnings.getByText(
        'What was paid to your passkey account is yours. You cannot send it on from there yet.',
        { exact: true }
      )
      const inPasskey = went === 'to your passkey account'
      await expect(stays).toHaveCount(inPasskey ? 1 : 0)
      const out = page
        .locator('section.qt-pocket__list', {
          has: page.getByRole('heading', { name: 'Money in and out' }),
        })
        .locator('li', { hasText: moved })
      await expect(
        out.getByText(`25.2992664 XLM ${went}`, { exact: true })
      ).toBeVisible()
      if (switches === '&passkey&went=both') {
        await expect(out).toHaveCount(1)
        const before = page.locator('li', { hasText: 'Earnings withdrawn' })
        await expect(
          before.getByText('0.0000001 XLM to your wallet', { exact: true })
        ).toBeVisible()
      }
      if (switches === '&passkey') {
        await expect(earnings).not.toContainText(/wallet/i)
        await expect(out).not.toContainText([/wallet/i, /wallet/i])
        // Nothing was paid: nothing is said about it.
        await page.goto('/pocket?scenario=ready&role=writer&passkey')
        await expect(digits(earnings, 'Arrived')).toHaveText('$0.6825')
        await expect(earnings.getByText('passkey account')).toHaveCount(1)
        await page.goBack()
        await expect(label).toBeVisible()
      }
      if (wide()) return
      await page.setViewportSize({ width: 320, height: 568 })
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%'
      })
      for (const words of [
        label,
        ...(inPasskey ? [stays] : []),
        out.first().getByText(`XLM ${went}`, { exact: false }),
      ]) {
        await words.scrollIntoViewIfNeeded()
        // Every line of the words lies on the page and inside its own box.
        const over = await words.evaluate((el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          const box = el.getBoundingClientRect()
          return Math.max(
            ...[...range.getClientRects()].flatMap((line) => [
              line.right - Math.min(innerWidth, box.right),
              box.left - line.left,
              -line.left,
            ])
          )
        })
        expect(over).toBeLessThanOrEqual(1)
      }
    })

  test('a person with no money in or out besides tips, and an older server, see no such list', async ({
    page,
  }) => {
    for (const moves of ['', '&moves=none']) {
      await page.goto(`/pocket?scenario=ready${moves}`)
      await expect(page.locator('[data-role="writer"] > li')).not.toHaveCount(0)
      await expect(
        page.getByRole('heading', { name: 'Money in and out' })
      ).toHaveCount(0)
      await expect(page.getByText(/not listed here/)).toHaveCount(0)
    }
  })

  const UNLISTED = 'Some money that came into your balance is not listed here.'
  for (const [address, title] of [
    ['scenario=ready&moves=unlisted', 1],
    ['scenario=ready&moves=only-unlisted', 0],
    ['scenario=none&role=reader&moves=only-unlisted', 0],
  ] as const)
    test(`money that came in and has no record is said in one plain line, whole at 320 and 200% text (${address})`, async ({
      page,
    }) => {
      await page.goto(`/pocket?${address}`)
      const line = page.getByText(UNLISTED, { exact: true })
      await expect(line).toHaveCount(1)
      await expect(
        page.getByRole('heading', { name: 'Money in and out' })
      ).toHaveCount(title)
      const measured = () =>
        line.evaluate((el) => {
          const wide = document.documentElement
          const box = el.getBoundingClientRect()
          const above = el.previousElementSibling!.getBoundingClientRect()
          const range = document.createRange()
          range.selectNodeContents(el)
          const words = range.getBoundingClientRect()
          // What stands after it and is drawn: more than a hidden pixel.
          let after = 0
          for (let to = el.nextElementSibling; to; to = to.nextElementSibling) {
            const { width, height } = to.getBoundingClientRect()
            if (width * height > 1) after += 1
          }
          return {
            // Less than none where the scrollbar has room of its own.
            sideways: Math.max(0, wide.scrollWidth - wide.clientWidth),
            cut: Math.max(
              el.scrollWidth - el.clientWidth,
              el.scrollHeight - el.clientHeight
            ),
            out: Math.max(box.left - words.left, words.right - box.right, 0),
            over: above.bottom - box.top,
            inside: el.children.length,
            after,
          }
        })
      const width = page.viewportSize()!.width
      for (const [to, px] of [
        [width, 16],
        [320, 32],
      ] as const) {
        await page.setViewportSize({ width: to, height: 800 })
        await page.evaluate((px) => {
          document.documentElement.style.fontSize = `${px}px`
        }, px)
        const drawnAt = await measured()
        // Text alone: no icon, no link, no button. Under all the rows.
        expect(drawnAt).toMatchObject({ sideways: 0, inside: 0, after: 0 })
        expect(drawnAt.cut).toBeLessThanOrEqual(0)
        expect(drawnAt.out).toBeLessThan(1)
        expect(drawnAt.over).toBeLessThanOrEqual(0)
        await line.scrollIntoViewIfNeeded()
        await expect(line).toBeInViewport({ ratio: 1 })
      }
    })

  test('a balance filled from a wallet and withdrawn to zero shows both moves, each with its record', async ({
    page,
  }) => {
    for (const address of [
      'scenario=ready&moves=own',
      'scenario=none&role=reader&moves=own',
    ]) {
      await page.goto(`/pocket?${address}`)
      const list = page.locator('section.qt-pocket__list', {
        has: page.getByRole('heading', { name: 'Money in and out' }),
      })
      await expect(list.locator('li')).toHaveCount(2)
      const [out, into] = [0, 1].map((n) => list.locator('li').nth(n))
      await expect(out!).toContainText('Balance withdrawn')
      await expect(out!).toContainText('99.9999993 XLM to your wallet')
      await expect(out!).toContainText('1 h ago')
      await expect(into!).toContainText('Money added')
      await expect(into!).toContainText('100 XLM from your wallet')
      // Never stated in dollars: no figure is made up.
      await expect(list.locator('.qt-money__digits')).toHaveCount(0)
      await expect(
        list.getByRole('link', {
          name: 'Public record of money added, 100 XLM',
        })
      ).toHaveAttribute(
        'href',
        `https://stellar.expert/explorer/testnet/tx/${'1'.padStart(64, '0')}`
      )
      await expect(page.getByText(/not listed here/)).toHaveCount(0)
    }
  })

  test('the longest money in and out keeps every amount whole, says older ones are left out, and each record takes a finger', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&moves=many')
    const list = page.locator('[data-role="moves"]')
    await expect(list.locator('li')).toHaveCount(20)
    await expect(page.getByText('Older ones are not listed here.')).toHaveCount(
      1
    )
    for (const px of [16, 32]) {
      await page.evaluate((px) => {
        document.documentElement.style.fontSize = `${px}px`
      }, px)
      const drawnAt = await list.evaluate((ul) => {
        const wide = document.documentElement
        return {
          sideways: wide.scrollWidth - wide.clientWidth,
          rows: [...ul.querySelectorAll('li')].map((li) => {
            const link = li.querySelector('a')!.getBoundingClientRect()
            const row = li.getBoundingClientRect()
            const text = li.querySelector('.qt-activity__detail')!
            const words = text.getBoundingClientRect()
            const end = li
              .querySelector('.qt-activity__end')!
              .getBoundingClientRect()
            return {
              link: link.height,
              out: Math.max(0, link.right - row.right, row.left - link.left),
              cut: text.scrollWidth - text.clientWidth,
              // Beside each other, or with large text one under the other.
              over: Math.min(
                words.right - end.left,
                words.bottom - end.top,
                end.bottom - words.top
              ),
            }
          }),
        }
      })
      // Below 0 where a classic scrollbar's room is kept beside the page.
      expect(drawnAt.sideways).toBeLessThanOrEqual(0)
      for (const row of drawnAt.rows) {
        expect(row.link).toBeGreaterThanOrEqual(43.9)
        expect(row.out).toBeLessThan(1)
        expect(row.cut).toBeLessThanOrEqual(0)
        expect(row.over).toBeLessThanOrEqual(0)
      }
    }
  })

  test('a tip on a library text says who is paid apart from who wrote it', async ({
    page,
  }) => {
    await page.goto(
      '/pocket?scenario=ready&credit=library&thanks=said&supporter=12'
    )
    const sent = page.locator('[data-role="reader"]')
    await expect(sent).toContainText('Quilltip thanked you')
    await expect(sent).not.toContainText('Conrad')
    // The tip that arrived: it has a public record.
    for (const each of await sent.getByRole('button').all()) {
      await press(each)
      const receipt = page.getByRole('dialog', { name: 'Receipt' })
      await expect(receipt).toBeVisible()
      if ((await receipt.getByText('Public record').count()) > 0) break
      await page.keyboard.press('Escape')
      await expect(receipt).toBeHidden()
    }
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toContainText(
      /to Quilltip for (a line|the article) by Joseph Conrad/
    )
    await expect(receipt).toContainText('Quilltip thanked you.')
    await expect(receipt).toContainText('It reached Quilltip.')
    await expect(receipt).toContainText(
      'This text is in the public domain. Tips go to Quilltip, not to the author.'
    )
    // Its amount and its record stay; no share of it is a writer's.
    await expect(receipt.getByText('Exact amount')).toBeVisible()
    await expect(receipt.getByRole('link', { name: 'View' })).toHaveAttribute(
      'href',
      /stellar\.expert\/explorer\/testnet\/tx\//
    )
    await expect(receipt).not.toContainText(/writer|supporter/i)
  })

  for (const text of [16, 32])
    test(`a library text by a long name fits a 320 wide receipt (text ${text}px)`, async ({
      page,
    }) => {
      test.skip(wide(), 'phone widths')
      await page.setViewportSize({ width: 320, height: 568 })
      const author =
        'Wolfgangalexandrovichius Maximilianopolis-Featherstonehaugh the Younger'
      await page.goto(
        `/pocket?scenario=ready&credit=library&author=${encodeURIComponent(author)}`
      )
      await page.evaluate((px) => {
        document.documentElement.style.fontSize = `${px}px`
      }, text)
      await press(page.getByRole('button', { name: 'Quilltip' }).last())
      const receipt = page.getByRole('dialog', { name: 'Receipt' })
      const label = receipt.getByText(author)
      await expect(label).toBeVisible()
      expect(await pastTheEdge(page)).toEqual([])
      expect(
        await receipt.evaluate((sheet) =>
          [...sheet.querySelectorAll('p, bdi, dt, dd')]
            .filter((el) => {
              const style = getComputedStyle(el)
              return (
                style.overflow !== 'visible' &&
                (el.scrollWidth > el.clientWidth + 1 ||
                  el.scrollHeight > el.clientHeight + 1)
              )
            })
            .map((el) => el.textContent)
        )
      ).toEqual([])
    })

  test('money of a kind or in an asset this page does not know is not called something else', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&moves=newer')
    const list = page.locator('[data-role="moves"]')
    await expect(list.locator('li')).toHaveCount(2)
    await expect(list.locator('li').first()).toContainText(
      'Quilltip does not know this asset.'
    )
    await expect(list.locator('li').first()).not.toContainText('XLM')
    await expect(list.locator('li').last()).toContainText('Practice money')
  })

  test('a tip to you shows the words it was for, over as many as three lines', async ({
    page,
  }) => {
    const words = 'He counted the coins twice before he let us go across.'
    await page.goto(`/pocket?scenario=ready&words=${encodeURIComponent(words)}`)
    const about = page
      .locator('[data-role="writer"] .qt-activity__about')
      .first()
    await expect(about).toHaveText(words)
    const cut = () =>
      about.evaluate((el) => ({
        lines: Math.round(
          el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)
        ),
        left: el.scrollHeight - el.clientHeight,
      }))
    const shown = await cut()
    expect(shown.lines).toBeLessThanOrEqual(3)
    // All of a sentence this long is there to read, at every width.
    expect(shown.left).toBeLessThanOrEqual(1)
    // Never more than three lines, however long: its receipt has all of it.
    await about.evaluate((el) => {
      el.textContent = `${el.textContent} `.repeat(12)
    })
    const long = await cut()
    expect(long.lines).toBe(3)
    expect(long.left).toBeGreaterThan(0)
    // The tips a person sent keep one line: they know what they tipped.
    const own = page.locator('[data-role="reader"] .qt-activity__about')
    expect(
      await own
        .first()
        .evaluate((el) => getComputedStyle(el).whiteSpace === 'nowrap')
    ).toBe(true)
  })

  test('a long passage is short in its row, and its receipt quotes all of it, with the thanks in reach', async ({
    page,
  }) => {
    const words = `${'He counted the coins twice before he let us go across. '.repeat(12)}The last words are here.`
    await page.goto(`/pocket?scenario=ready&words=${encodeURIComponent(words)}`)
    const row = page.locator('[data-role="writer"] > li').first()
    await expect(row).not.toContainText('The last words are here.')
    await press(row.getByRole('button', { name: /open receipt$/ }))
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    const quote = receipt.locator('blockquote')
    await expect(quote).toHaveText(words)
    for (const px of [16, 32]) {
      await page.evaluate((px) => {
        document.documentElement.style.fontSize = `${px}px`
      }, px)
      expect(
        await quote.evaluate((el) => [
          el.scrollWidth - el.clientWidth,
          el.scrollHeight - el.clientHeight,
        ])
      ).toEqual([0, 0])
      for (const part of [
        receipt.locator('dt', { hasText: /^Your share/ }),
        receipt.getByRole('button', { name: /^Say thanks/ }),
      ]) {
        await part.scrollIntoViewIfNeeded()
        await expect(part).toBeInViewport({ ratio: 1 })
      }
    }
  })

  test('a sending tip’s receipt states no share or fee yet', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=sending')
    await press(page.getByRole('button', { name: 'Wen Hsu' }))
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toContainText('Sending')
    await expect(receipt).not.toContainText('share')
    await expect(receipt).not.toContainText('Quilltip’s')
  })

  test('each row is named by the person, the amount and what it opens', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready')
    await expect(
      page.getByRole('button', {
        name: 'A reader, plus 9.75 cents, open receipt',
        exact: true,
      })
    ).toHaveCount(2)
    await expect(
      page.getByRole('button', {
        name: 'Wen Hsu, minus 10 cents, open receipt',
        exact: true,
      })
    ).toHaveCount(2)
    await expect(
      page.getByRole('button', {
        name: 'Wen Hsu, minus 50 cents, open receipt',
        exact: true,
      })
    ).toHaveCount(1)
  })

  test('a writer’s receipt shows the share and its own token amount', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&role=writer')
    await press(page.getByRole('button', { name: 'A reader' }).first())
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt.locator('.qt-money__digits').first()).toHaveText(
      '$0.0975'
    )
    await expect(receipt).toContainText('$0.0975, after Quilltip’s $0.0025')
    await expect(receipt).toContainText('0.7657388 XLM')
    await expect(receipt).not.toContainText('0.7853732 XLM')
    // Arrived, so it has a transaction: the reader's own, which names their
    // account. A writer's receipt never links it.
    await expect(receipt).toContainText('Arrived')
    await expect(receipt).not.toContainText('Public record')
    await expect(receipt.getByRole('link', { name: /^View/ })).toHaveCount(0)
  })

  test('a tip paid in part shows what was paid on both sides', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=partly-paid')
    await expect(
      page.locator('[data-role="reader"] .qt-money__digits').first()
    ).toHaveText('−$0.10')
    await expect(
      page.locator('[data-role="writer"] .qt-money__digits').first()
    ).toHaveText('+$0.0975')
  })

  test('while earnings load, space is held with no heading or figure', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&earnings=loading')
    await expect(page.locator('.qt-pocket__earn-placeholder')).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Your earnings' })
    ).toHaveCount(0)
  })

  test('a known writer keeps the earnings section through an outage', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=ready&earnings-later=unavailable')
    const earn = page.locator('.qt-pocket__earn')
    await expect(
      earn.getByRole('heading', { name: 'Your earnings' })
    ).toBeVisible()
    await expect(earn).toContainText('Your earnings cannot be shown right now.')
    await expect(earn).not.toContainText(/safe|lost/)
    await expect(
      earn.getByRole('heading', { name: 'Your earnings' })
    ).toBeVisible()
    expect(await earn.textContent()).not.toMatch(/\$\s?\d/)
  })

  test('awkward values lay out as the money layer writes them', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=awkward')
    const root = page.locator('.qt-pocket:visible')
    await expect(digits(root, 'Ready to tip')).toHaveText('≈$1,234.56')
    const tipToYou = page.locator('[data-role="writer"] li').first()
    await expect(tipToYou.locator('.qt-money__digits')).toHaveText('+$0.04875')
    await expect(tipToYou).toContainText('from a $0.05 tip')
    expect(await root.textContent()).not.toContain('<$0.01')
  })

  test('a dust balance reads $0.00 with the exact amount one tap away', async ({
    page,
  }) => {
    await page.goto('/pocket?scenario=dust')
    const root = page.locator('.qt-pocket:visible')
    await expect(digits(root, 'Ready to tip')).toHaveText('≈$0.00')
    expect(await root.textContent()).not.toContain('<$0.01')
    await press(page.getByRole('button', { name: /Show the exact amount/ }))
    await expect(
      page
        .getByRole('dialog', { name: 'Exact amount' })
        .locator('.qt-pocket__token-figure')
    ).toHaveText('0.0000003 XLM')
  })

  test('before the money layer is connected, it says so and links nowhere else', async ({
    page,
  }) => {
    await page.goto('/pocket?unwired')
    const root = page.locator('.qt-pocket:visible')
    // The shell's own reading of what can be tipped, and no tips or
    // earnings of its own.
    await expect(digits(root, 'Ready to tip')).toHaveText('≈$2.54')
    await expect(root).toContainText('Your tips and earnings are not here yet')
    await expect(root.locator('.qt-pocket__rows')).toHaveCount(0)
    await expect(
      root.getByRole('heading', { name: 'Your earnings' })
    ).toHaveCount(0)
    await expect(root).toContainText('This build does not show them yet.')
    await expect(root).not.toContainText(/safe/)
    await expect(root.locator('a[href^="/dashboard"]')).toHaveCount(0)
  })
})

test.describe('focus, contrast and fit', () => {
  test('the sheet opens on its title; Tab wraps both ways', async ({
    page,
    browserName,
  }) => {
    test.skip(wide(), 'the phone sheet is modal; the desktop panel is not')
    await page.goto('/?scenario=ready')
    await openFromBar(page)
    await expect.poll(async () => (await focused(page)).text).toBe('Balance')
    const sheet = pocket(page)
    const count = await sheet.evaluate(
      (el) =>
        [
          ...el.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)'),
        ].filter((c) => c.getClientRects().length > 0).length
    )
    const shift = browserName === 'webkit' ? 'Shift+Alt+Tab' : 'Shift+Tab'
    await page.keyboard.press(shift)
    await expect.poll(async () => (await focused(page)).label).toBe('Close')
    await page.keyboard.press(tabKey(browserName))
    const first = await focused(page)
    for (let i = 0; i < count; i += 1) {
      await page.keyboard.press(tabKey(browserName))
      expect(
        await sheet.evaluate((el) => el.contains(document.activeElement))
      ).toBe(true)
    }
    expect(await focused(page)).toEqual(first)
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await focused(page)).balance).toBe(true)
  })

  for (const scheme of ['light', 'dark'] as const) {
    test(`every text and control pair meets contrast (${scheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme })
      for (const name of ['ready', 'failed', 'partly-paid', 'unavailable']) {
        await page.goto(`/?scenario=${name}`)
        await openFromBar(page)
        expect(await auditTextContrast(page), name).toEqual([])
        expect(await auditControlContrast(page), name).toEqual([])
      }
      await page.goto('/pocket?scenario=ready')
      await press(page.getByRole('button', { name: 'Wen Hsu' }).first())
      await expect(page.getByRole('dialog', { name: 'Receipt' })).toBeVisible()
      await settled(page)
      expect(await auditTextContrast(page), 'receipt').toEqual([])
      await page.goto('/article?scenario=ready')
      await openAddMoney(page)
      expect(await auditTextContrast(page), 'add money').toEqual([])
      expect(await auditControlContrast(page), 'add money').toEqual([])
    })
  }

  test('every control offers at least 44 by 44 px', async ({ page }) => {
    await page.goto('/?scenario=ready')
    await openFromBar(page)
    expect(await auditHitAreas(page)).toEqual([])
  })

  test('no horizontal scroll at 360, 375, 390 and 412', async ({ page }) => {
    test.skip(wide(), 'phone widths')
    for (const width of [360, 375, 390, 412]) {
      await page.setViewportSize({ width, height: 800 })
      for (const path of [
        '/pocket?scenario=ready',
        '/pocket?scenario=failed',
        '/pocket?scenario=awkward',
        '/pocket?scenario=no-price',
        '/pocket?scenario=ready&role=writer',
      ]) {
        await page.goto(path)
        await drawn(page)
        expect(await pastTheEdge(page), `${path} at ${width}`).toEqual([])
      }
      await page.goto('/?scenario=partly-paid')
      await openFromBar(page)
      const sheet = await pocket(page).evaluate((el) => ({
        scroll: el.querySelector('.qt-modal__body')?.scrollWidth ?? 0,
        width: el.querySelector('.qt-modal__body')?.clientWidth ?? 0,
      }))
      expect(sheet.scroll, `sheet at ${width}`).toBeLessThanOrEqual(sheet.width)
    }
  })
})

test.describe('the earnings wallet', () => {
  // A writer confirms, or changes, the wallet their earnings go to. The
  // sheet's wallet steps are the emulated wallet's
  // (e2e/fixtures/add-money/emulated.ts): `?linked=no` starts with none.
  const NONE =
    '/pocket?scenario=ready&role=writer&withdraw=off-no-wallet&linked=no'
  const CONFIRMED = '/pocket?scenario=ready&role=writer&withdraw=off'
  const TITLE = 'Your earnings wallet'

  const log = (page: Page) =>
    page.evaluate(() => window.__wallet.log) as Promise<{ signed: string[] }>
  const answer = (page: Page, next: string) =>
    page.evaluate((n) => {
      ;(window.__wallet as { next: string }).next = n
    }, next)
  const earnings = (page: Page) =>
    page.getByRole('region', { name: 'Your earnings' })
  const sheetOf = (page: Page) => page.getByRole('dialog', { name: TITLE })

  test('a writer with no wallet confirms one: what it does first, one signed message, then where earnings go', async ({
    page,
  }) => {
    await page.goto(NONE)
    await expect(
      earnings(page).getByText(
        'Tips need a wallet for your earnings. Confirm one here. No money moves when you confirm.',
        { exact: true }
      )
    ).toBeVisible()
    const opener = earnings(page).getByRole('button', {
      name: 'Confirm your earnings wallet',
    })
    await press(opener)
    const sheet = sheetOf(page)
    await expect(sheet).toContainText(
      'Your earnings go to a Stellar testnet wallet you confirm. Confirming signs a short message in your wallet. No money moves and there is no fee.'
    )
    await expect(sheet).toContainText(
      'Quilltip runs on Stellar testnet. Tips have no cash value.'
    )
    await settledPress(sheet.getByRole('button', { name: 'Choose a wallet' }))
    await settledPress(sheet.getByRole('button', { name: /Albedo/ }))
    // Connected, nothing signed yet: the press that signs is the writer's.
    await expect(sheet).toContainText('GABC…WXYZ')
    expect((await log(page)).signed).toEqual([])
    await expect(
      sheet.getByRole('button', { name: 'Confirm wallet' })
    ).toBeVisible()
    await settledPress(sheet.getByRole('button', { name: 'Confirm wallet' }))
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Your earnings now go to GABC…WXYZ on Stellar testnet.')
    await expect(sheet).toContainText(
      'To get tips on an article, open it on your write desk and turn its tips on.'
    )
    expect((await log(page)).signed).toEqual(['link'])
    await settledPress(sheet.getByRole('button', { name: 'Done' }))
    await expect(sheet).toHaveCount(0)
    // Focus returns to what opened the sheet.
    expect((await focused(page)).text).toBe('Confirm your earnings wallet')
  })

  test('declining in the wallet links nothing and says so', async ({
    page,
  }) => {
    await page.goto(NONE)
    await press(
      earnings(page).getByRole('button', {
        name: 'Confirm your earnings wallet',
      })
    )
    const sheet = sheetOf(page)
    await settledPress(sheet.getByRole('button', { name: 'Choose a wallet' }))
    await settledPress(sheet.getByRole('button', { name: /Albedo/ }))
    await expect(
      sheet.getByRole('button', { name: 'Confirm wallet' })
    ).toBeVisible()
    // Only now: connecting reads the wallet's next answer too.
    await answer(page, 'decline')
    await settledPress(sheet.getByRole('button', { name: 'Confirm wallet' }))
    await expect(
      sheet.getByText('Nothing was linked. Your earnings wallet is as it was.')
    ).toBeVisible()
    expect((await log(page)).signed).toEqual([])
    await expect(
      sheet.getByRole('button', { name: 'Choose a wallet' })
    ).toBeVisible()
  })

  test('a double press on Confirm wallet asks the wallet once', async ({
    page,
  }) => {
    await page.goto(NONE)
    await press(
      earnings(page).getByRole('button', {
        name: 'Confirm your earnings wallet',
      })
    )
    const sheet = sheetOf(page)
    await settledPress(sheet.getByRole('button', { name: 'Choose a wallet' }))
    await settledPress(sheet.getByRole('button', { name: /Albedo/ }))
    const confirm = sheet.getByRole('button', { name: 'Confirm wallet' })
    await expect(confirm).toBeVisible()
    await drawnFrame(page)
    await page.waitForTimeout(450)
    // Two presses in one task, before React can re-render the busy state:
    // only the flow's own guard stops the second from signing again.
    await confirm.evaluate((button: HTMLElement) => {
      button.click()
      button.click()
    })
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Your earnings now go to GABC…WXYZ on Stellar testnet.')
    expect((await log(page)).signed).toEqual(['link'])
  })

  test('a change says what pauses and what stays held before any wallet is asked, and confirms the new wallet', async ({
    page,
  }) => {
    await page.goto(CONFIRMED)
    await expect(
      earnings(page).getByText('Your earnings go to GABC…WXYZ.', {
        exact: true,
      })
    ).toBeVisible()
    await press(earnings(page).getByRole('button', { name: 'Change wallet' }))
    const sheet = sheetOf(page)
    await expect(sheet).toContainText(
      'Your earnings go to GABC…WXYZ. You can confirm another Stellar testnet wallet instead.'
    )
    await expect(sheet).toContainText(
      'Articles that already take tips for GABC…WXYZ pause. Each one moves to your new wallet from its tips step, which GABC…WXYZ confirms first. Or confirm GABC…WXYZ again here.'
    )
    // Said before any wallet is asked, for a writer who lost that wallet.
    await expect(sheet).toContainText(
      'If you no longer have GABC…WXYZ, those articles cannot take tips again for now.'
    )
    await expect(sheet.getByRole('link', { name: 'Get help' })).toHaveAttribute(
      'href',
      '/support'
    )
    await expect(sheet).toContainText(
      'Earnings already held for GABC…WXYZ, and tips on their way to it, stay held for it.'
    )
    // The account has one wallet: its balance stays with the old one.
    await expect(sheet).toContainText(
      'Your balance stays with GABC…WXYZ, and shows none until you confirm GABC…WXYZ again.'
    )
    expect((await log(page)).signed).toEqual([])
    await settledPress(
      sheet.getByRole('button', { name: 'Choose another wallet' })
    )
    await answer(page, 'wrong-account')
    await settledPress(sheet.getByRole('button', { name: /Albedo/ }))
    await expect(
      sheet.getByRole('button', { name: 'Confirm wallet' })
    ).toBeVisible()
    await settledPress(sheet.getByRole('button', { name: 'Confirm wallet' }))
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Your earnings now go to GDEF…STUV on Stellar testnet.')
    await expect(sheet).toContainText(
      'Articles you turn tips on for from now pay this wallet. Articles set up for GABC…WXYZ stay paused until you move each one from its tips step, or confirm GABC…WXYZ again.'
    )
    expect((await log(page)).signed).toEqual(['link'])
  })

  test('Done waits for the account to name the new wallet, and Cancel is off while the wallet is asked', async ({
    page,
  }) => {
    await page.goto(NONE)
    await press(
      earnings(page).getByRole('button', {
        name: 'Confirm your earnings wallet',
      })
    )
    const sheet = sheetOf(page)
    await settledPress(sheet.getByRole('button', { name: 'Choose a wallet' }))
    await settledPress(sheet.getByRole('button', { name: /Albedo/ }))
    const confirm = sheet.getByRole('button', { name: 'Confirm wallet' })
    await expect(confirm).toBeVisible()
    await answer(page, 'late-read')
    await settledPress(confirm)
    // While the wallet is asked, Cancel cannot claim nothing was linked.
    await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Your wallet is confirmed. Updating your account.')
    await expect(sheet.getByRole('button', { name: 'Done' })).toHaveCount(0)
    await expect(
      sheet.locator('.qt-add__content').getByRole('status')
    ).toContainText('Your earnings now go to GABC…WXYZ on Stellar testnet.')
    expect((await log(page)).signed).toEqual(['link'])
  })

  test('a change waits while the balance is being withdrawn', async ({
    page,
  }) => {
    await page.goto(`${CONFIRMED}&closing`)
    await press(earnings(page).getByRole('button', { name: 'Change wallet' }))
    const sheet = sheetOf(page)
    await expect(sheet).toContainText(
      'A withdrawal of your balance to GABC…WXYZ is under way. You can change your wallet once it ends.'
    )
    await expect(sheet.getByRole('button', { name: /Choose/ })).toHaveCount(0)
    expect((await log(page)).signed).toEqual([])
  })

  test('choosing the wallet already confirmed signs nothing', async ({
    page,
  }) => {
    await page.goto(CONFIRMED)
    await press(earnings(page).getByRole('button', { name: 'Change wallet' }))
    const sheet = sheetOf(page)
    await settledPress(
      sheet.getByRole('button', { name: 'Choose another wallet' })
    )
    await settledPress(sheet.getByRole('button', { name: /Albedo/ }))
    await expect(sheet).toContainText(
      'GABC…WXYZ is already your earnings wallet. Nothing changed.'
    )
    expect((await log(page)).signed).toEqual([])
  })

  test('a passkey account is offered no wallet', async ({ page }) => {
    await page.goto('/pocket?scenario=ready&role=writer&passkey')
    await expect(earnings(page)).toBeVisible()
    await expect(
      earnings(page).getByRole('button', {
        name: /Confirm your earnings wallet|Change wallet/,
      })
    ).toHaveCount(0)
  })

  test('opened by id on a passkey account, the sheet says why and offers nothing', async ({
    page,
  }) => {
    await page.goto(
      '/pocket?scenario=ready&role=writer&passkey&open=pocket-wallet'
    )
    const sheet = sheetOf(page)
    await expect(sheet).toContainText(
      'Your earnings go to your passkey account.'
    )
    await expect(sheet.getByRole('button', { name: /Choose/ })).toHaveCount(0)
  })
  test.describe('after a change, money held for the earlier wallet', () => {
    const WRITER = '/pocket?scenario=ready&role=writer'
    const OLD = 'GOLD…WXYZ'
    const withdrawButton = (page: Page) =>
      earnings(page).getByRole('button', { name: EARNINGS_WITHDRAW_LABEL })
    const earlierLine = (page: Page) =>
      earnings(page).locator('[data-earlier-wallet]')

    test('every article pays the earlier wallet: Pocket names it, says how to reach it, and offers no withdrawal this wallet cannot make', async ({
      page,
    }) => {
      await page.goto(`${WRITER}&earlier=old`)
      await expect(earlierLine(page)).toHaveText(
        `Articles still set up for ${OLD}, a wallet you used before, keep their tips held for that wallet, as does any balance you added from it. Change your wallet back to ${OLD} to withdraw them. To resume tips on an article you still publish, move it to your current wallet from its tips step, or change your wallet back to ${OLD}.`
      )
      await expect(withdrawButton(page)).toHaveCount(0)
    })

    const takes =
      'Withdraw takes only what your wallet now can collect, and shows that amount before you sign.'
    const sharedWords = (withdraw: boolean) =>
      `Articles still set up for ${OLD}, a wallet you used before, keep their tips held for that wallet.${withdraw ? ` ${takes}` : ''} Change your wallet back to ${OLD} to withdraw those tips. To resume tips on an article you still publish, move it to your current wallet from its tips step, or change your wallet back to ${OLD}.`
    const sharedLine = sharedWords(true)

    test('some articles pay this wallet too: the figure counts both wallets, and the withdrawal says it takes only this wallet’s part', async ({
      page,
    }) => {
      await page.goto(`${WRITER}&earlier=mixed`)
      await expect(earlierLine(page)).toHaveText(sharedLine)
      await expect(
        earnings(page).getByText('Arrived, all your wallets', { exact: true })
      ).toBeVisible()
      await expect(earnings(page)).not.toContainText(
        'Withdraw what has arrived'
      )
      await expect(
        earnings(page).getByText(
          'Your wallet pays a Stellar testnet network fee to withdraw.',
          { exact: true }
        )
      ).toBeVisible()
      await expect(withdrawButton(page)).toBeVisible()
    })

    test('with more articles than were checked and none of those on an earlier wallet, it says not all were checked and names none', async ({
      page,
    }) => {
      await page.goto(`${WRITER}&earlier=partial`)
      await expect(earlierLine(page)).toHaveText(
        `Pocket did not check all of your articles for a wallet you used before. If one is still set up for an earlier wallet, its tips stay held for that wallet. ${takes}`
      )
      await expect(
        earnings(page).getByText('Arrived', { exact: true })
      ).toBeVisible()
      await expect(withdrawButton(page)).toBeVisible()
    })

    test('with more articles than were read and one on an earlier wallet, it is named and the withdrawal says it takes only this wallet’s part', async ({
      page,
    }) => {
      await page.goto(`${WRITER}&earlier=partial-old`)
      await expect(earlierLine(page)).toHaveText(sharedLine)
      await expect(withdrawButton(page)).toBeVisible()
    })

    test('with nothing arrived, it names the earlier wallet and says nothing of what Withdraw takes', async ({
      page,
    }) => {
      await page.goto('/pocket?scenario=none&role=writer&earlier=mixed')
      await expect(earlierLine(page)).toHaveText(sharedWords(false))
      await expect(earnings(page)).toContainText('No earnings yet.')
      await expect(earnings(page)).not.toContainText(takes)
      await expect(withdrawButton(page)).toHaveCount(0)
    })

    test('a passkey account is told withdrawing comes later, and nothing of what Withdraw takes', async ({
      page,
    }) => {
      await page.goto(`${WRITER}&earlier=partial-old&passkey`)
      await expect(earlierLine(page)).toHaveText(sharedWords(false))
      await expect(
        earnings(page).getByText(
          'Withdrawing to a passkey account comes later. Your earnings stay yours here.',
          { exact: true }
        )
      ).toBeVisible()
      await expect(earnings(page)).not.toContainText(takes)
      await expect(withdrawButton(page)).toHaveCount(0)
    })

    test('a writer with no earlier wallet sees today’s screen', async ({
      page,
    }) => {
      await page.goto(WRITER)
      await expect(withdrawButton(page)).toBeVisible()
      await expect(earlierLine(page)).toHaveCount(0)
      await expect(earnings(page)).not.toContainText('a wallet you used before')
    })
  })
})

test.describe('taking money out when the network fee is far above normal', () => {
  // Each withdrawal, opened at its review with the wallet connected.
  const far = (part: string, wait: string) =>
    `The Stellar testnet fee ${part} is 7.52 XLM right now, far above normal. ${wait}`
  const FAR_ABOVE = '75123456'
  const SHEETS = [
    {
      name: 'the writer’s earnings',
      url: '/pocket?scenario=ready&role=writer&claim-connected&open=withdraw',
      button: 'Withdraw',
      words: far(
        'for this withdrawal',
        'If you wait, your earnings stay here.'
      ),
      short: 'for this withdrawal',
    },
    {
      name: 'the reader’s balance',
      url: '/pocket?scenario=closing-ready&closing&balance=20&connected&open=balance-withdraw',
      button: 'Withdraw 20 XLM',
      words: far(
        'for this withdrawal',
        'If you wait, your money stays in your balance, and tipping from it stays paused.'
      ),
      short: 'for this withdrawal',
    },
    {
      name: 'the start of a withdrawal',
      url: '/pocket?start&role=reader&balance=20&connected&open=balance-withdraw&open-start',
      button: 'Start the withdrawal',
      words: far(
        'to start this withdrawal',
        'Your wallet pays a network fee again when you withdraw. If you wait, your balance stays as it is.'
      ),
      short: 'to start this withdrawal',
    },
    {
      name: 'the end of an empty withdrawal',
      url: '/pocket?scenario=closing-ready-practice&closing&balance=3&gift=3&connected&open=balance-withdraw',
      button: 'End the withdrawal',
      words: far(
        'to end this withdrawal',
        'If you wait, the withdrawal stays open.'
      ),
      short: 'to end this withdrawal',
    },
  ]
  const flowOf = (page: Page) => page.locator('.qt-add:visible')
  const buttonOf = (page: Page, name: string) =>
    flowOf(page).getByRole('button', { name, exact: true })
  /** How often a wallet was asked to sign, in either kind of sheet. */
  const asked = (page: Page) =>
    page.evaluate(() => {
      const claim = (window as { __claim?: { log: { signed: number } } })
        .__claim
      return window.__wallet.log.signed.length + (claim?.log.signed ?? 0)
    })

  for (const c of SHEETS) {
    test(`${c.name}: the review says the fee, and the reader decides`, async ({
      page,
    }) => {
      await page.goto(`${c.url}&fee=${FAR_ABOVE}`)
      const button = buttonOf(page, c.button)
      await expect(button).toBeVisible()
      await expect(button).toHaveAttribute('data-variant', 'primary')
      // Right under the rows, so next to the row "Network fee".
      const facts = flowOf(page).locator('.qt-add__facts')
      await expect(facts).toContainText('7.5123456 XLM')
      await expect(facts.locator('+ .qt-add__body')).toHaveText(c.words)
      await expect(flowOf(page)).not.toContainText('small')
      expect(await asked(page)).toBe(0)
      await settledPress(button)
      await expect.poll(() => asked(page)).toBe(1)
    })

    test(`${c.name}: at 1 XLM exactly the fee has no sentence of its own`, async ({
      page,
    }) => {
      await page.goto(`${c.url}&fee=10000000`)
      await expect(buttonOf(page, c.button)).toBeVisible()
      await expect(flowOf(page).locator('.qt-add__facts')).toContainText(
        '1 XLM'
      )
      await expect(flowOf(page)).not.toContainText('far above normal')
    })

    test(`${c.name}: a fee that rose before the press is shown before the wallet opens`, async ({
      page,
    }) => {
      await page.clock.install()
      await page.goto(c.url)
      const button = buttonOf(page, c.button)
      await expect(button).toBeEnabled()
      await expect(flowOf(page)).not.toContainText('far above normal')
      await page.evaluate((fee) => {
        window.__wallet.fee = fee
      }, FAR_ABOVE)
      // The review is too old to sign: it is made again, with today's fee.
      await page.clock.fastForward(121_000)
      await settledPress(button)
      await expect(flowOf(page)).toContainText(c.words)
      expect(await asked(page)).toBe(0)
      await settledPress(button)
      await expect.poll(() => asked(page)).toBe(1)
    })

    test(`${c.name}: a wallet that cannot pay the fee is told so, and is not asked`, async ({
      page,
    }) => {
      await page.goto(`${c.url}&fee=${FAR_ABOVE}&spendable=3.2`)
      await expect(flowOf(page)).toContainText(
        `The Stellar testnet fee ${c.short} is 7.52 XLM right now, far above normal. Your wallet can spend 3.2 XLM after Stellar’s reserve. Nothing was sent. Add test XLM to your wallet, or try again later.`
      )
      await expect(buttonOf(page, c.button)).toHaveCount(0)
      expect(await asked(page)).toBe(0)
      // The wallet has enough now.
      await page.evaluate(() => {
        window.__wallet.spendable = '75123456'
      })
      await settledPress(buttonOf(page, 'Try again'))
      await expect(buttonOf(page, c.button)).toBeVisible()
      await expect(flowOf(page)).toContainText(c.words)
    })
  }

  for (const scale of [100, 200])
    for (const [font, wideFont] of FONTS)
      test(`at ${scale}% text in ${font} the four sheets stay whole on small phones, with both buttons in reach`, async ({
        page,
      }) => {
        test.skip(
          !test.info().project.name.endsWith('-390'),
          'one project per browser'
        )
        await page.addInitScript((scale) => {
          document.addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.fontSize = `${scale}%`
          })
        }, scale)
        for (const c of SHEETS)
          for (const [width, height] of [
            [320, 568],
            [375, 667],
          ] as const) {
            const at = `${c.name} at ${width}`
            await page.setViewportSize({ width, height })
            await page.goto(`${c.url}&fee=${FAR_ABOVE}`)
            if (wideFont) await setInAWideFont(page)
            await expect(buttonOf(page, c.button), at).toBeVisible()
            await expect(flowOf(page), at).toContainText(c.words)
            await settled(page)
            expect(await brokenOrWide(flowOf(page)), at).toEqual([])
            expect(await pastTheEdge(page), at).toEqual([])
            for (const name of [c.button, 'Not now']) {
              const button = buttonOf(page, name)
              await button.scrollIntoViewIfNeeded()
              expect(
                await wholeInView(button),
                `${at}: ${name} is on the screen`
              ).toBe(true)
              // And nothing lies over it.
              expect(
                await button.evaluate((el) => {
                  const box = el.getBoundingClientRect()
                  return el.contains(
                    document.elementFromPoint(
                      box.left + box.width / 2,
                      box.top + box.height / 2
                    )
                  )
                }),
                `${at}: ${name} takes the press`
              ).toBe(true)
            }
          }
      })
})

// A passkey of the account is being removed, or one changed outside
// Quilltip: tips and new practice money are refused until that ends. The
// emulated passkeys are the You sheet's (e2e/fixtures/you/passkeys.ts).
test.describe('while a passkey of the account is being removed', () => {
  const passkeysSheet = (page: Page) =>
    page.getByRole('dialog', { name: 'Passkeys' })
  const notice = (page: Page) =>
    page
      .getByRole('region', { name: 'Tipping is on hold' })
      .filter({ visible: true })
  const url = (scenario: string, state: string) =>
    `/pocket?scenario=${scenario}&role=reader&passkey&passkeys=${state}`
  /** Tipping, money to come and money to add: all are refused now. */
  const OFFERS =
    /ready to tip|can only be tipped|tomorrow|used up|again on|quick tips|add money|safe/i

  test('the balance says so, and offers nothing that is refused', async ({
    page,
  }) => {
    for (const scenario of ['ready', 'practice', 'practice-spent', 'empty']) {
      // Without the removal the same balance does offer something.
      await page.goto(url(scenario, 'two'))
      await drawn(page)
      const live = page.locator('.qt-pocket-page__live')
      await expect(live, scenario).toContainText(OFFERS)
      await expect(notice(page), scenario).toHaveCount(0)

      await page.goto(url(scenario, 'act'))
      await expect(notice(page), scenario).toContainText(
        'Finish removing the passkey to tip again.'
      )
      await expect(live, scenario).not.toContainText(OFFERS)
      await expect(live, scenario).toContainText('Stellar testnet')
    }
    await page.goto(url('ready', 'act'))
    await expect(
      digits(page.locator('.qt-pocket'), 'In your balance')
    ).toHaveText('≈$2.54')
  })

  test('where Quilltip finishes by itself there is nothing to press', async ({
    page,
  }) => {
    for (const [state, words] of [
      ['wait', 'A passkey is being removed. Quilltip finishes this by itself.'],
      [
        'outside-wait',
        'Quilltip is checking the passkeys of this account. This finishes by itself.',
      ],
    ] as const) {
      await page.goto(url('ready', state))
      await expect(notice(page)).toContainText(words)
      await expect(notice(page).getByRole('button')).toHaveCount(0)
    }
    await page.goto(url('ready', 'outside'))
    await expect(
      notice(page).getByRole('button', { name: 'Check your passkeys' })
    ).toBeVisible()
  })

  for (const from of ['the page', 'the bar'] as const)
    test(`from ${from}, its press opens the passkeys; once the removal is done the balance is ready again`, async ({
      page,
    }) => {
      if (from === 'the page') await page.goto(url('ready', 'act'))
      else {
        await page.goto('/?scenario=ready&passkey&passkeys=act')
        await openFromBar(page)
      }
      await settledPress(
        notice(page).getByRole('button', { name: 'Finish removing it' })
      )
      await expect(passkeysSheet(page)).toContainText(
        'A passkey you asked to remove can still move money from this account on Stellar testnet, outside Quilltip.'
      )
      await page.evaluate(() =>
        window.__passkeys.set({
          now: { kind: 'done', action: 'remove', onlyStayKeyVerified: true },
        })
      )
      await expect(passkeysSheet(page)).toContainText(
        'Only your passkey can move money from this account on Stellar testnet now.'
      )
      await page.keyboard.press('Escape')
      await expect(passkeysSheet(page)).toHaveCount(0)
      const balance =
        from === 'the page'
          ? page.locator('.qt-pocket-page__live')
          : pocket(page)
      await expect(balance).toContainText('Ready to tip')
      await expect(notice(page)).toHaveCount(0)
    })

  for (const [font, wideFont] of FONTS)
    test(`in ${font} the notice reads whole at every width, and at 200% text`, async ({
      page,
    }) => {
      test.skip(
        !test.info().project.name.endsWith('-768'),
        'widths set here: one project per browser'
      )
      for (const state of ['act', 'wait', 'outside', 'outside-wait'])
        for (const [width, height] of [
          [320, 568],
          [390, 844],
          [768, 1024],
          [1440, 900],
        ] as const) {
          await page.setViewportSize({ width, height })
          await page.goto(url('ready', state))
          await expect(notice(page)).toBeVisible()
          if (wideFont) await setInAWideFont(page)
          for (const scale of [100, 200]) {
            const at = `${state} at ${width}, ${scale}%`
            await page.evaluate((scale) => {
              document.documentElement.style.fontSize = `${scale}%`
            }, scale)
            expect(await unreadableWords(notice(page)), at).toEqual([])
            expect(await pastTheEdge(page), at).toEqual([])
          }
        }
    })
})

// Another tab signs out, or the page asks again whether the sign-in still
// stands, while a sheet of the balance is open. In the app with two real tabs:
// e2e/auth-open-sheets.spec.ts.
test.describe('an open sheet of the balance goes with its reader', () => {
  const row = (page: Page) =>
    page.locator('.qt-pocket:visible').locator('.qt-activity')
  const SHEETS: [
    name: string,
    query: string,
    /** What opens it; none: the address does. */
    opener: ((page: Page) => Locator) | null,
    title: string,
  ][] = [
    [
      'the receipt of a tip that waits',
      'scenario=sending&role=reader&waiting-tip',
      (page) =>
        row(page)
          .filter({ hasText: 'Waiting for you' })
          .getByRole('button')
          .first(),
      'Receipt',
    ],
    [
      'the receipt of a tip that arrived',
      'scenario=ready&role=reader',
      (page) => row(page).first().getByRole('button').first(),
      'Receipt',
    ],
    [
      'the exact amount',
      'scenario=ready',
      (page) => page.getByRole('button', { name: /Show the exact amount/ }),
      'Exact amount',
    ],
    [
      'the saved tip',
      'scenario=none&role=reader&passkey&saved-tip',
      (page) => page.getByRole('button', { name: 'See your saved tip' }),
      'Saved, not sent',
    ],
    [
      'the words readers tipped',
      'role=writer&open=tipped-words',
      null,
      'Words readers tipped',
    ],
    [
      'the withdrawal of earnings',
      'scenario=ready&role=writer&open=withdraw',
      null,
      'Withdraw',
    ],
    [
      'the withdrawal of a balance',
      'scenario=closing-ready&balance=3&gift=3&connected&open=balance-withdraw',
      null,
      'Withdraw your balance',
    ],
    [
      'the wallet for earnings',
      'scenario=ready&role=writer&open=pocket-wallet',
      null,
      'Your earnings wallet',
    ],
    ['quick tips', 'scenario=ready&open=quick-tips', null, 'Quick tips'],
    ['adding money', 'scenario=ready&open=add-money', null, 'Add money'],
  ]
  for (const [name, query, opener, title] of SHEETS)
    test(`${name}: out of the page while the sign-in is checked, back as it was, closed when it ended`, async ({
      page,
    }) => {
      await page.goto(`/pocket?${query}`)
      if (opener) {
        await opener(page).focus()
        await press(opener(page))
      }
      const sheet = page.getByRole('dialog', { name: title, exact: true })
      await expect(sheet).toBeVisible()
      await expect(sheet.locator('[aria-busy="true"]')).toHaveCount(0)
      await settled(page)
      await goesWithItsReader(page, title)
    })
})
