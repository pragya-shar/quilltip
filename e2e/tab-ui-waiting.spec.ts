import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Page } from '@playwright/test'
import path from 'node:path'

import { COLLECT } from '../lib/copy/tab'
import { formatXlm } from '../lib/payments/format'
import { expectFixtureReady } from './fixtures/tab-ui/ready'
import { forwardKeygenLines } from './fixtures/keygen-console'

// Counts the fixtures' retried Ed25519 support checks (#658).
test.beforeEach(({ context }) => forwardKeygenLines(context))

/**
 * The writer's tab tips waiting to settle (#740) on the collect panel, in
 * Chromium, Firefox and WebKit: the disclosure on "Waiting for settlement",
 * the rows with "not paid yet" and the testnet label, paging, a tip that
 * settles or arrives while the list is open, and the list that empties while
 * open. Same fixture as e2e/tab-ui.spec.ts (port 4183).
 */

const SHOTS = process.env.TAB_UI_SCREENSHOTS

/**
 * Saves the open list. Its names end in `-open`: the state loop in
 * tab-ui.spec.ts saves each closed state under the state id.
 */
async function shot(page: Page, id: string, width: number) {
  if (!SHOTS || page.context().browser()?.browserType().name() !== 'chromium')
    return
  await page.screenshot({
    path: path.join(SHOTS, `${id}-${width}.png`),
    fullPage: true,
    animations: 'disabled',
  })
}

async function open(page: Page, id: string, width: number) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width, height: 900 })
  await page.goto(`/?state=${id}`)
  await expectFixtureReady(page)
  return errors
}

type Waiting = {
  receiptId: string
  share: string
  state: string
  acceptedAt: number
  creationTime: number
  inactive?: boolean
}
type State = {
  waiting: Waiting[]
  earnings: Record<string, unknown> & { pendingNet: string }
}

/**
 * The stand-in backend's state for this page's session. The scenario goes
 * with the session, as the page's own reads send it: the page can show
 * `fixture-state` before its first read, and a session first met without its
 * scenario would start as the default one.
 */
async function backend(page: Page): Promise<State> {
  const query = new URL(page.url()).searchParams
  const res = await page.request.get(
    `/api/state?${new URLSearchParams({
      session: query.get('session') ?? '',
      state: query.get('state') ?? '',
    })}`
  )
  return res.json()
}

/**
 * Puts these tips on the stand-in backend, with the figures that agree with
 * them, as `getMyTabEarnings` would: the pending net is their sum, the
 * shortfall line their short part. The rows and the figures change together.
 */
async function setWaiting(page: Page, state: State, waiting: Waiting[]) {
  const sum = (tips: Waiting[]) =>
    tips
      .filter((t) => !t.inactive)
      .reduce((total, t) => total + BigInt(t.share), BigInt(0))
      .toString()
  const short = waiting.filter((t) => t.state === 'short' && !t.inactive)
  await page.evaluate(
    (patch) =>
      (
        window as unknown as {
          tabFixture: { control(p: unknown): Promise<unknown> }
        }
      ).tabFixture.control(patch),
    {
      waiting,
      earnings: {
        ...state.earnings,
        pendingNet: sum(waiting),
        shortfallPairs: short.length > 0 ? 1 : 0,
        shortfallNet: sum(short),
      },
    }
  )
}

/** Settles tips: those `keep` rejects leave the stand-in backend. */
async function settle(page: Page, keep: (tip: Waiting) => boolean) {
  const state = await backend(page)
  await setWaiting(page, state, state.waiting.filter(keep))
}

/** New tips arrive at the top. */
async function arrive(page: Page, tips: Waiting[]) {
  const state = await backend(page)
  await setWaiting(page, state, [...tips, ...state.waiting])
}

const panel = (page: Page) => page.locator('.tab-ui')
const toggle = (page: Page) =>
  panel(page).getByRole('button', { name: COLLECT.waitingList })
const region = (page: Page) =>
  panel(page).getByRole('region', { name: COLLECT.waitingList })
const rows = (page: Page) => region(page).locator('li[data-receipt]')
const more = (page: Page) =>
  region(page).getByRole('button', { name: COLLECT.more })
const ids = (page: Page) =>
  rows(page).evaluateAll((els) =>
    els.map((el) => (el as HTMLElement).dataset.receipt)
  )
const waitingFigure = (page: Page) =>
  panel(page)
    .locator('.tab-figure')
    .filter({ hasText: COLLECT.waiting })
    .locator('.pay-xlm')

async function axe(page: Page) {
  const results = await new AxeBuilder({ page })
    .include('.tab-ui')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  return results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`
  )
}

/** Counts each non-empty text the region's status gets, from now on. */
async function watchStatus(page: Page) {
  await region(page)
    .locator('[role="status"]')
    .evaluate((el) => {
      const w = window as unknown as { said: string[] }
      w.said = []
      new MutationObserver(() => {
        if (el.textContent) w.said.push(el.textContent)
      }).observe(el, { childList: true, characterData: true, subtree: true })
    })
  return () =>
    page.evaluate(() => (window as unknown as { said: string[] }).said)
}

const engine = (page: Page) =>
  page.context().browser()?.browserType().name() ?? 'unknown'

for (const width of [320, 375, 768, 1440]) {
  test(`lists the tips behind "Waiting for settlement": settling and short, not paid yet, testnet, nothing about the reader (#740, ${width} px)`, async ({
    page,
  }) => {
    const errors = await open(page, 'collect-waiting', width)
    const state = await backend(page)
    await expect(waitingFigure(page)).toHaveText(
      formatXlm(state.earnings.pendingNet)
    )
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(region(page)).toHaveCount(0)

    // The keyboard opens and closes it.
    await toggle(page).focus()
    await page.keyboard.press('Enter')
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(region(page)).toBeVisible()
    await page.keyboard.press('Space')
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Enter')
    await expect(toggle(page)).toBeFocused()

    await expect(rows(page)).toHaveCount(6)
    expect(await ids(page)).toEqual(state.waiting.map((t) => t.receiptId))
    for (const row of await rows(page).all()) {
      const amount = row.locator('.tab-waiting-amount')
      await expect(amount).toContainText(COLLECT.notPaidYet)
      await expect(amount).toContainText('Stellar testnet')
      await expect(row.locator('a')).toHaveCount(0)
    }
    await expect(
      region(page).getByText(COLLECT.waitingShort, { exact: true })
    ).toHaveCount(2)
    await expect(
      region(page).getByText(COLLECT.waitingSettling, { exact: true })
    ).toHaveCount(4)
    await expect(region(page).getByText(COLLECT.waitingListNote)).toBeVisible()
    const tree = await panel(page).locator('.tab-waiting').ariaSnapshot()
    console.log(`aria tree, ${test.info().project.name}, ${width} px:\n${tree}`)
    expect(tree).toContain(`- heading "${COLLECT.waitingList}" [level=3]`)
    expect(tree).toContain(`- button "${COLLECT.waitingList}" [expanded]`)
    expect(tree).toContain(`- region "${COLLECT.waitingList}"`)
    expect(tree).toContain('- listitem:')
    expect(tree).not.toMatch(/\bG[A-Z0-9]{55}\b/)
    // No sideways scroll at any width.
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true)
    expect(await axe(page)).toEqual([])
    await shot(page, 'collect-waiting-open', width)
    expect(errors).toEqual([])
  })

  test(`the last waiting tip settles while the list is open: the total and the list change together, said once, focus stays (#740, ${width} px)`, async ({
    page,
  }) => {
    const errors = await open(page, 'collect-waiting', width)
    await toggle(page).click()
    await expect(rows(page)).toHaveCount(6)
    const said = await watchStatus(page)
    // One tip settles: it leaves; nothing is said.
    const first = (await backend(page)).waiting[0]!.receiptId
    await settle(page, (t) => t.receiptId !== first)
    await expect(rows(page)).toHaveCount(5)
    expect(await ids(page)).not.toContain(first)

    // The writer is on the Collect button; the rest settle.
    const collect = panel(page).getByRole('button', { name: /^Collect / })
    await collect.focus()
    await settle(page, () => false)
    await expect(region(page).getByText(COLLECT.waitingEmpty)).toBeVisible()
    await expect(waitingFigure(page)).toHaveText(formatXlm('0'))
    await expect(rows(page)).toHaveCount(0)
    await expect(collect).toBeFocused()
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(toggle(page)).toHaveAccessibleDescription(COLLECT.waitingEmpty)
    // Longer than a few polls of the stand-in backend.
    await page.waitForTimeout(1_200)
    expect(await said()).toEqual([COLLECT.lastSettled])
    const tree = await panel(page).locator('.tab-waiting').ariaSnapshot()
    console.log(
      `aria tree after the last tip settled, ${test.info().project.name}, ${width} px:\n${tree}`
    )
    expect(await axe(page)).toEqual([])
    await shot(page, 'collect-waiting-emptied', width)
    // Closed with nothing waiting, the toggle goes.
    await toggle(page).click()
    await expect(toggle(page)).toHaveCount(0)
    expect(errors).toEqual([])
  })
}

for (const width of [375, 1440]) {
  test(`pages 20 at a time, each tip once, and ends with a note that takes focus (#740, ${width} px)`, async ({
    page,
  }) => {
    const errors = await open(page, 'collect-waiting-long', width)
    await toggle(page).click()
    await expect(rows(page)).toHaveCount(20)
    const said = await watchStatus(page)
    await more(page).focus()
    await page.keyboard.press('Enter')
    await expect(rows(page)).toHaveCount(40)
    await expect(more(page)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(rows(page)).toHaveCount(45)
    await expect(more(page)).toHaveCount(0)
    await expect(region(page).getByText(COLLECT.allShown)).toBeFocused()
    const all = await ids(page)
    expect(new Set(all).size).toBe(45)
    // The two tips accepted in one millisecond at page 1's end: both, once.
    expect(all.slice(19, 21)).toEqual(['waiting-19', 'waiting-20'])
    expect(await said()).toEqual([COLLECT.shown(40), COLLECT.shown(45)])
    expect(await axe(page)).toEqual([])
    await shot(page, 'collect-waiting-long-open', width)
    expect(errors).toEqual([])
  })

  test(`a tip above the visible rows settles: the rows in view stay where they are (#740, ${width} px)`, async ({
    page,
  }) => {
    const errors = await open(page, 'collect-waiting-long', width)
    await toggle(page).click()
    await more(page).click()
    await expect(rows(page)).toHaveCount(40)
    const target = region(page).locator('li[data-receipt="waiting-30"]')
    await target.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    const before = await target.evaluate((el) => el.getBoundingClientRect().top)
    const native = await page.evaluate(() =>
      CSS.supports('overflow-anchor', 'auto')
    )
    console.log(`scroll anchoring in ${engine(page)}: ${native}`)
    await settle(page, (t) => t.receiptId !== 'waiting-3')
    await expect(rows(page)).toHaveCount(39)
    await page.waitForTimeout(300)
    const after = await target.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1)
    expect(errors).toEqual([])
  })

  test(`a new tip arrives while two pages are open: it shows at the top and no tip falls between the pages (#740, ${width} px)`, async ({
    page,
  }) => {
    const errors = await open(page, 'collect-waiting-long', width)
    await toggle(page).click()
    await more(page).click()
    await expect(rows(page)).toHaveCount(40)
    const before = await ids(page)
    const newest = (await backend(page)).waiting[0]!
    await arrive(page, [
      {
        ...newest,
        receiptId: 'waiting-new',
        acceptedAt: newest.acceptedAt + 60_000,
        creationTime: newest.creationTime + 60_000,
      },
    ])
    await expect(rows(page)).toHaveCount(41)
    expect(await ids(page)).toEqual(['waiting-new', ...before])
    expect(errors).toEqual([])
  })

  test(`when the last tips settle while Show more has focus, focus moves to the toggle, which reads the message, and nothing else is said (#740, ${width} px)`, async ({
    page,
  }) => {
    const errors = await open(page, 'collect-waiting-long', width)
    await toggle(page).click()
    await expect(rows(page)).toHaveCount(20)
    const said = await watchStatus(page)
    await more(page).focus()
    await settle(page, () => false)
    await expect(region(page).getByText(COLLECT.waitingEmpty)).toBeVisible()
    await expect(toggle(page)).toBeFocused()
    await expect(toggle(page)).toHaveAccessibleDescription(COLLECT.waitingEmpty)
    await page.waitForTimeout(1_200)
    expect(await said()).toEqual([])
    expect(errors).toEqual([])
  })
}

for (const width of [375, 1440]) {
  test(`pages of tips that will not settle do not end the list: it fetches on and shows the tips after them, never the empty state (#740, ${width} px)`, async ({
    page,
  }) => {
    const errors = await open(page, 'collect-waiting-gaps', width)
    await page.evaluate((text) => {
      const w = window as unknown as { sawEmpty: boolean }
      w.sawEmpty = false
      new MutationObserver(() => {
        if (document.querySelector('.tab-ui')?.textContent?.includes(text))
          w.sawEmpty = true
      }).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      })
    }, COLLECT.waitingEmpty)
    await toggle(page).click()
    await expect(rows(page)).toHaveCount(5)
    expect(await ids(page)).toEqual(
      [40, 41, 42, 43, 44].map((i) => `waiting-${i}`)
    )
    await expect(more(page)).toHaveCount(0)
    expect(
      await page.evaluate(
        () => (window as unknown as { sawEmpty: boolean }).sawEmpty
      )
    ).toBe(false)
    expect(await axe(page)).toEqual([])
    expect(errors).toEqual([])
  })
}

for (const width of [320, 375, 768, 1440]) {
  test(`a failed read offers Try again: focus stays on it while the read still fails, and the status says how each try ended (#740, ${width} px)`, async ({
    page,
  }) => {
    const errors = await open(page, 'collect-waiting-error', width)
    await toggle(page).click()
    await expect(region(page).getByText(COLLECT.waitingError)).toBeVisible()
    await expect(rows(page)).toHaveCount(0)
    const again = region(page).getByRole('button', { name: COLLECT.retry })
    const said = await watchStatus(page)
    await again.focus()
    await page.keyboard.press('Enter')
    await expect.poll(said).toEqual([COLLECT.waitingError])
    await expect(again).toBeFocused()
    const tree = await panel(page).locator('.tab-waiting').ariaSnapshot()
    console.log(
      `aria tree, failed read, ${test.info().project.name}, ${width} px:\n${tree}`
    )
    expect(await axe(page)).toEqual([])
    await shot(page, 'collect-waiting-error-open', width)
    // The read works again: the next try shows the tips and says how many.
    await page.evaluate(() =>
      (
        window as unknown as {
          tabFixture: { control(p: unknown): Promise<unknown> }
        }
      ).tabFixture.control({ waitingFails: false })
    )
    await page.waitForTimeout(400)
    await expect(rows(page)).toHaveCount(0)
    await page.keyboard.press('Enter')
    await expect(rows(page)).toHaveCount(6)
    await expect.poll(said).toEqual([COLLECT.waitingError, COLLECT.shown(6)])
    await expect(toggle(page)).toBeFocused()
    expect(errors).toEqual([])
  })

  test(`after the bound of empty pages, a line says more tips are further back, and Show more goes on (#740, ${width} px)`, async ({
    page,
  }) => {
    const errors = await open(page, 'collect-waiting-far', width)
    await toggle(page).click()
    await expect(region(page).getByText(COLLECT.furtherBack)).toBeVisible()
    await expect(more(page)).toBeVisible()
    await expect(rows(page)).toHaveCount(0)
    await expect(region(page).getByText(COLLECT.waitingEmpty)).toHaveCount(0)
    expect(await axe(page)).toEqual([])
    await shot(page, 'collect-waiting-far-open', width)
    await more(page).click()
    await expect(rows(page)).toHaveCount(3)
    await expect(region(page).getByText(COLLECT.furtherBack)).toHaveCount(0)
    expect(errors).toEqual([])
  })
}

test('nothing waiting: no list toggle, and the total is 0 (#740)', async ({
  page,
}) => {
  const errors = await open(page, 'collect-waiting-none', 1440)
  await expect(waitingFigure(page)).toHaveText(formatXlm('0'))
  await expect(panel(page).getByText(COLLECT.ready)).toBeVisible()
  await expect(toggle(page)).toHaveCount(0)
  expect(errors).toEqual([])
})
