import { test, expect, type Locator, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { expectFixtureReady } from './fixtures/tab-ui/ready'
import { SCENARIOS } from './fixtures/tab-ui/scenarios'
import { contrastScan, surfaceColours } from './helpers/lightSurface'
import { installVarialEmulator } from './helpers/varialEmulator'
import { forwardKeygenLines } from './fixtures/keygen-console'

// Counts the fixtures' retried Ed25519 support checks (#658).
test.beforeEach(({ context }, testInfo) =>
  forwardKeygenLines(context, testInfo)
)

/**
 * Quick-tip keys are protected only (#764): the tab screens of a browser that
 * cannot make or keep a protected key, and of one that still holds an in-page
 * key made before. Against the tab-ui fixture (port 4183), whose scenarios
 * set this browser's answer (`protectedKeys`) and its in-page key.
 *
 *   bun e2e/fixtures/tab-ui/server.mjs
 *   bunx playwright test --config e2e/fixtures/tab-ui/playwright.config.ts e2e/tab-ui-protected-keys.spec.ts
 *
 * Set TAB_UI_SCREENSHOTS=<dir> to save each screen at 320, 375, 768 and
 * 1440 px, in light and dark appearance, with its accessibility tree.
 */

const SHOTS = process.env.TAB_UI_SCREENSHOTS
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
const WIDTHS = [320, 375, 768, 1440] as const
const UNUSED = 'GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI'

// The approved words, exactly.
const OFF_TITLE = 'Quick tips are off in this browser'
const OFF_DETAIL =
  'This browser can’t keep a quick-tip key safe, so quick tips are off here. You can still tip from your wallet.'
const CAN_LOCK =
  /^This key was made before Quilltip locked keys away in this browser, so it is stored readable\. It stops on \S.*\. Replace it to use a locked key\.$/
const CANNOT_LOCK =
  /^This browser can’t lock keys away\. This key stops on \S.* and can’t be renewed here\.$/
const KEY_NOTE =
  'Opening also sets up quick tips on this device for 7 days, in the same wallet approval.'

async function open(page: Page, id: string, query = '') {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.goto(`/?state=${id}${query}`)
  await expectFixtureReady(page)
  return errors
}

const ui = (page: Page) => page.locator('.tab-ui')
const button = (scope: Locator, name: string | RegExp) =>
  scope.getByRole('button', {
    name,
    exact: typeof name === 'string' ? true : undefined,
  })
const visibleText = (scope: Locator, text: string | RegExp) =>
  scope.getByText(text).first()

const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )

async function axe(page: Page, include = '.tab-ui') {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) =>
          a.playState !== 'running' ||
          a.effect?.getTiming().iterations === Infinity
      )
  )
  const results = await new AxeBuilder({ page })
    .include(include)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  return results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`
  )
}

/** Every XLM amount sits in a section, form or notice with its testnet label. */
async function amountsLabelled(page: Page) {
  const unlabelled = await page.evaluate(() =>
    [...document.querySelectorAll('.tab-ui .pay-xlm')]
      .map((amount) =>
        amount.closest('section, form, .pay-progress, .pay-notice')
      )
      .filter((region) => !region?.querySelector('.pay-network'))
      .map((region) => region?.className ?? 'no region')
  )
  return unlabelled
}

/** The stand-in backend's state for this page's session. */
async function backend(page: Page): Promise<{ calls: string[] }> {
  const session = new URL(page.url()).searchParams.get('session')
  const res = await page.request.get(`/api/state?session=${session}`)
  return res.json()
}

/**
 * The buttons and links Tab reaches in the tab screens, in order, from the
 * top of the page: each by its accessible name.
 */
async function keyboardOrder(page: Page): Promise<string[]> {
  const previousTabIndex = await page.evaluate(() => {
    // A blur leaves the browser's Tab starting point on the autofocus field.
    const previous = document.body.getAttribute('tabindex')
    document.body.tabIndex = -1
    document.body.focus()
    window.scrollTo(0, 0)
    return previous
  })
  const names: string[] = []
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab')
    const step = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      if (!el || !el.closest('.tab-ui')) return { name: null, again: false }
      // Focus came round to an element it reached before: the order ends.
      const again = el.dataset.keyboardSeen === '1'
      el.dataset.keyboardSeen = '1'
      const name = (
        el.getAttribute('aria-label') ??
        (el as HTMLInputElement).labels?.[0]?.textContent ??
        el.textContent ??
        ''
      )
        .replace(/\s+/g, ' ')
        .trim()
      return { name, again }
    })
    if (step.again) break
    if (step.name === null) {
      if (names.length > 0) break
      continue
    }
    names.push(step.name)
  }
  await page.evaluate((previous) => {
    document
      .querySelectorAll<HTMLElement>('[data-keyboard-seen]')
      .forEach((el) => delete el.dataset.keyboardSeen)
    if (previous === null) document.body.removeAttribute('tabindex')
    else document.body.setAttribute('tabindex', previous)
  }, previousTabIndex)
  return names
}

/** Writes the screen's accessibility tree to the log, and beside its shots. */
async function logTree(scope: Locator, label: string) {
  const tree = await scope.ariaSnapshot()
  console.log(`aria tree, ${label}:\n${tree}`)
  if (SHOTS)
    writeFileSync(
      path.join(SHOTS, `aria-${label.replace(/[^a-z0-9]+/gi, '-')}.yml`),
      tree
    )
}

async function shot(page: Page, name: string, width: number) {
  if (!SHOTS) return
  await page.screenshot({
    path: path.join(SHOTS, `${name}-${width}.png`),
    fullPage: true,
    animations: 'disabled',
  })
}

type Screen = {
  /** The scenario. */
  state: string
  /** The screen's name, in titles and screenshots. */
  name: string
  /** What the reader does first to reach the screen. */
  reach?: (page: Page) => Promise<void>
  /** Texts the screen shows. */
  shows: (string | RegExp)[]
  /** Texts it must not show. */
  hides?: (string | RegExp)[]
  /** Buttons it offers: balance, withdrawal and revocation stay. */
  offers: (string | RegExp)[]
  /** Buttons it must not offer. */
  withholds: (string | RegExp)[]
  /** Buttons Tab reaches, in this order (others may come between). */
  order: string[]
}

const openTheForm = async (page: Page) => {
  await button(ui(page), 'Open a tab').click()
  await expect(ui(page).getByLabel('Amount in XLM')).toBeVisible()
}
const setUpQuickTips = async (page: Page) => {
  await button(ui(page), 'Set up quick tips').click()
  await expect(visibleText(ui(page), OFF_TITLE)).toBeVisible()
}

const SCREENS: Screen[] = [
  {
    state: 'protect-no-tab',
    name: 'open-form',
    reach: openTheForm,
    shows: [OFF_TITLE, OFF_DETAIL, 'Stellar testnet'],
    hides: [KEY_NOTE],
    offers: ['Cancel'],
    withholds: [/^Open tab with /, /^Open a tab$/],
    order: ['5 XLM', '10 XLM', '20 XLM', 'Amount in XLM', 'Cancel'],
  },
  {
    state: 'protect-key-off',
    name: 'key-off',
    shows: [OFF_TITLE, OFF_DETAIL],
    offers: ['Top up', 'Revoke', 'Close tab'],
    withholds: ['Set up quick tips', 'Renew quick tips', 'Replace key'],
    order: ['Top up', 'Revoke', 'Close tab'],
  },
  {
    state: 'protect-in-page-can-lock',
    name: 'in-page-can-lock',
    shows: [CAN_LOCK],
    hides: [OFF_TITLE, CANNOT_LOCK, /Quick tips here stop around/],
    offers: ['Top up', 'Revoke', 'Replace key', 'Close tab'],
    withholds: ['Set up quick tips', 'Renew quick tips'],
    order: ['Top up', 'Revoke', 'Replace key', 'Close tab'],
  },
  {
    state: 'protect-in-page',
    name: 'in-page-cannot-lock',
    shows: [CANNOT_LOCK],
    hides: [OFF_TITLE, CAN_LOCK],
    offers: ['Top up', 'Revoke', 'Close tab'],
    withholds: ['Set up quick tips', 'Renew quick tips', 'Replace key'],
    order: ['Top up', 'Revoke', 'Close tab'],
  },
  {
    state: 'protect-in-page-expired',
    name: 'in-page-stopped',
    shows: [OFF_TITLE, OFF_DETAIL],
    hides: [CANNOT_LOCK, CAN_LOCK, /stops on/],
    offers: ['Top up', 'Revoke', 'Close tab'],
    withholds: ['Set up quick tips', 'Renew quick tips', 'Replace key'],
    order: ['Top up', 'Revoke', 'Close tab'],
  },
  {
    state: 'protect-withdraw',
    name: 'withdraw-ready',
    shows: ['Your balance is ready to withdraw'],
    offers: [/^Withdraw /],
    withholds: ['Set up quick tips', 'Replace key'],
    order: [],
  },
  {
    state: 'protect-stop',
    name: 'stop-new-key',
    reach: setUpQuickTips,
    shows: [OFF_TITLE, OFF_DETAIL],
    offers: ['Top up', 'Close tab'],
    withholds: ['Try again', 'Set up quick tips', 'Renew quick tips'],
    order: ['Top up', 'Close tab'],
  },
  {
    state: 'protect-stop-open',
    name: 'stop-open',
    reach: async (page) => {
      await openTheForm(page)
      await button(ui(page), /^Open tab with /).click()
      await expect(visibleText(ui(page), OFF_TITLE)).toBeVisible()
    },
    shows: [OFF_TITLE, OFF_DETAIL],
    offers: [],
    withholds: ['Try again', /^Open tab with /],
    order: [],
  },
  {
    state: 'protect-tip',
    name: 'quick-tip',
    shows: [OFF_TITLE, OFF_DETAIL],
    offers: ['Tip from wallet'],
    withholds: [/^Send /],
    order: ['Tip from wallet'],
  },
]

async function checkScreen(page: Page, screen: Screen) {
  const scope = ui(page)
  for (const text of screen.shows)
    await expect(visibleText(scope, text)).toBeVisible()
  // One explanation per screen, never a second copy of it.
  if (screen.shows.includes(OFF_TITLE))
    await expect(scope.getByText(OFF_TITLE, { exact: true })).toHaveCount(1)
  for (const text of screen.hides ?? [])
    await expect(scope.getByText(text)).toHaveCount(0)
  for (const name of screen.offers)
    await expect(button(scope, name).first()).toBeEnabled()
  for (const name of screen.withholds)
    await expect(button(scope, name)).toHaveCount(0)
}

test('every protected-key fixture has a screen expectation', () => {
  const states = [...SCENARIOS.keys()].filter((id) => id.startsWith('protect-'))
  expect(SCREENS.map((screen) => screen.state).sort()).toEqual(states.sort())
})

// --- Each screen at every width ---------------------------------------------

for (const width of WIDTHS) {
  test.describe(`#764 screens at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })
    for (const screen of SCREENS) {
      test(`${screen.name}: the explanation, its actions, keyboard order and axe (#764)`, async ({
        page,
      }) => {
        const errors = await open(page, screen.state)
        await screen.reach?.(page)
        await checkScreen(page, screen)
        expect(await overflow(page)).toBeLessThanOrEqual(0)
        expect(await amountsLabelled(page)).toEqual([])
        expect(await axe(page)).toEqual([])
        const order = await keyboardOrder(page)
        console.log(
          `keyboard order, ${screen.name}, ${width} px: ${order.join(' > ')}`
        )
        const reached = order.filter((n) => screen.order.includes(n))
        expect(reached).toEqual(screen.order)
        await logTree(ui(page), `${screen.name}, ${width} px`)
        await shot(page, `protect-${screen.name}`, width)
        expect(errors).toEqual([])
      })
    }
  })
}

// --- Dark appearance: the dashboard surface stays light (#539) ---------------

test.describe('#764 screens in dark appearance', () => {
  test.use({ viewport: { width: 768, height: 900 } })
  for (const screen of SCREENS) {
    test(`${screen.name} looks the same in dark appearance (#764)`, async ({
      page,
    }) => {
      await open(page, screen.state)
      await screen.reach?.(page)
      await checkScreen(page, screen)
      const light = await surfaceColours(page, '.account-surface')
      await open(page, screen.state, '&theme=dark')
      await expect(page.locator('html.dark')).toBeAttached()
      await screen.reach?.(page)
      await checkScreen(page, screen)
      expect(await axe(page)).toEqual([])
      expect(await contrastScan(page, '.account-surface')).toEqual([])
      expect(await surfaceColours(page, '.account-surface')).toEqual(light)
      if (SHOTS)
        for (const w of WIDTHS) {
          await page.setViewportSize({ width: w, height: 900 })
          await shot(page, `dark-protect-${screen.name}`, w)
        }
    })
  }
})

// --- What the screens do -------------------------------------------------------

test('the open form offers no submit, and Enter in the amount starts nothing (#764)', async ({
  page,
}) => {
  await open(page, 'protect-no-tab')
  await openTheForm(page)
  const amount = ui(page).getByLabel('Amount in XLM')
  await amount.fill('12')
  await amount.press('Enter')
  await expect(visibleText(ui(page), OFF_TITLE)).toBeVisible()
  expect((await backend(page)).calls).toEqual([])
})

test('the stop during setup asks no wallet and makes no key, and the tab stays usable (#764)', async ({
  page,
}) => {
  await open(page, 'protect-stop')
  await setUpQuickTips(page)
  const fixture = () =>
    page.evaluate(async () => {
      const f = (
        window as unknown as {
          tabFixture: {
            keyStepLog(): { generateCalls: number }
            localKeys(): Promise<string[]>
          }
        }
      ).tabFixture
      return {
        generateCalls: f.keyStepLog().generateCalls,
        localKeys: await f.localKeys(),
      }
    })
  expect(await fixture()).toEqual({ generateCalls: 1, localKeys: [] })
  expect((await backend(page)).calls).toEqual([])
  await expect(button(ui(page), 'Try again')).toHaveCount(0)
  // Close your tab stays reachable, and runs.
  await button(ui(page), 'Close tab').click()
  await expect(visibleText(ui(page), 'Close your tab?')).toBeVisible()
})

test('the stop while opening a tab asks no wallet (#764)', async ({ page }) => {
  await open(page, 'protect-stop-open')
  await openTheForm(page)
  await button(ui(page), /^Open tab with /).click()
  await expect(visibleText(ui(page), OFF_TITLE)).toBeVisible()
  await expect(button(ui(page), 'Try again')).toHaveCount(0)
  expect((await backend(page)).calls).toEqual([])
})

test('Replace key registers a new key with one wallet approval and keeps the old one (#764)', async ({
  page,
}) => {
  await open(page, 'protect-in-page-can-lock')
  const before = await page.evaluate(() =>
    (
      window as unknown as { tabFixture: { localKeys(): Promise<string[]> } }
    ).tabFixture.localKeys()
  )
  expect(before).toHaveLength(1)
  await button(ui(page), 'Replace key').click()
  await expect(
    visibleText(ui(page), 'Quick tips are on for this device')
  ).toBeVisible()
  const calls = (await backend(page)).calls
  expect(calls.filter((c) => c.startsWith('send:'))).toEqual([
    'send:register_key',
  ])
  const after = await page.evaluate(() =>
    (
      window as unknown as { tabFixture: { localKeys(): Promise<string[]> } }
    ).tabFixture.localKeys()
  )
  // The old key is not revoked or forgotten; the new one is a locked key.
  expect(after).toHaveLength(2)
  expect(after).toContain(before[0])
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(ui(page).getByText(CAN_LOCK)).toHaveCount(0)
  await expect(button(ui(page), 'Replace key')).toHaveCount(0)
  await expect(button(ui(page), 'Revoke')).toHaveCount(2)
})

// --- The tip dialog's tab section ----------------------------------------------

for (const width of WIDTHS) {
  test(`tip dialog: the explanation, and Tip from wallet keeps the amount (#764, ${width} px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.addInitScript(installVarialEmulator, {
      mode: 'connected' as const,
      address: UNUSED,
    })
    await page.goto('/dialog?state=protect-tip')
    await expectFixtureReady(page)
    await page.getByRole('button', { name: 'Tip article' }).click()
    const dialog = page.getByRole('dialog', { name: 'Tip this article' })
    await expect(dialog).toBeVisible()
    const section = dialog.getByRole('region', { name: 'From your tab' })
    await expect(section.getByText(OFF_TITLE, { exact: true })).toBeVisible()
    await expect(section.getByText(OFF_DETAIL, { exact: true })).toBeVisible()
    await expect(section.getByRole('button', { name: /^Send / })).toHaveCount(0)
    const field = dialog.getByLabel('Other amount')
    await field.fill('2.50')
    await section.getByRole('button', { name: 'Tip from wallet' }).click()
    // The emulator is available, but the app has not connected to it yet.
    const connect = dialog.getByRole('button', { name: 'Connect wallet' })
    await expect(connect).toBeFocused()
    await expect(field).toHaveValue('2.50')
    expect((await backend(page)).calls).toEqual([])
    await connect.click()
    await page
      .getByRole('dialog', { name: 'Choose a wallet' })
      .getByRole('button', { name: /^Varial/ })
      .click()
    const send = dialog.getByRole('button', { name: 'Send $2.50 tip' })
    await expect(send).toBeFocused()
    await expect(field).toHaveValue('2.50')
    await expect(dialog).toBeVisible()
    expect((await backend(page)).calls).toEqual([])
    expect(await axe(page, '[role="dialog"]')).toEqual([])
    await logTree(section, `tip dialog, ${width} px`)
    await shot(page, 'protect-tip-dialog', width)
    expect(errors).toEqual([])
  })
}
