import { expect, test, type Locator, type Page } from '@playwright/test'

/**
 * The wallet page's tip history (#706, #707) through its real client path:
 * `WalletActivity` > `useTipActivity` > `normalizeTipActivity`, over stand-in
 * reads (e2e/fixtures/tab-ui/history-runtime.ts). Chromium and WebKit, at
 * 375, 768 and 1440 px, with reduced motion. The tab-ui fixture serves it on
 * port 4183 under /history.
 *
 * The `full` data has 5 sent rows that show (wallet article, batch,
 * passage, tab accepted, tab settled), 2 tab rows never accepted (PREPARED,
 * EXPIRED) that must not, and 21 received rows (wallet article, passage,
 * settled tab tip, and 18 older ones): 26 rows in All.
 */

const WIDTHS = [375, 768, 1440]
const UNSENT = ['Unsent prepared tip', 'Unsent expired tip']

async function open(page: Page, state: string, width: number) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width, height: 900 })
  await page.goto(`/history?state=${state}`)
  await expect(page.getByTestId('fixture-state')).toBeVisible()
  return errors
}

const history = (page: Page) =>
  page.getByRole('region', { name: 'Tip history' })
const rows = (page: Page) => history(page).getByRole('listitem')
const footer = (page: Page) => history(page).getByText(/\d+ of \d+ tips/)
const filter = (page: Page, name: string) =>
  history(page)
    .getByRole('group', { name: 'Tip direction' })
    .getByRole('button', { name })
const rowFor = (page: Page, title: string) =>
  rows(page).filter({ has: page.getByText(title, { exact: true }) })

async function showAll(page: Page) {
  const more = history(page).getByRole('button', { name: 'Show more' })
  while (await more.isVisible()) await more.click()
}

async function times(page: Page): Promise<number[]> {
  return rows(page)
    .locator('time')
    .evaluateAll((els) =>
      els.map((el) => Date.parse(el.getAttribute('datetime') ?? ''))
    )
}

/** Page and section overflow, and animations still running. */
async function layout(page: Page) {
  return page.evaluate(() => {
    const section = document.querySelector('.account-tip-history')!
    return {
      page:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      section: section.scrollWidth - section.clientWidth,
      animations: document
        .getAnimations()
        .filter((a) => a.playState === 'running').length,
    }
  })
}

async function expectRow(
  row: Locator,
  parts: { heading: string; kind: string; status: string }
) {
  await expect(row.getByRole('heading', { level: 3 })).toHaveText(parts.heading)
  await expect(row.getByText(parts.kind, { exact: true })).toBeVisible()
  await expect(row.getByText(parts.status, { exact: true })).toBeVisible()
  await expect(row.getByText('Testnet', { exact: true })).toBeVisible()
}

for (const width of WIDTHS) {
  test(`tip history: unaccepted tab tips never show or count; newest first; Show more (#706, #739, ${width} px)`, async ({
    page,
  }) => {
    const errors = await open(page, 'full', width)
    await expect(rows(page)).toHaveCount(20)
    await expect(footer(page)).toContainText('20 of 26 tips')
    await expect(footer(page)).toContainText('Testnet')
    await showAll(page)
    await expect(rows(page)).toHaveCount(26)
    await expect(footer(page)).toContainText('26 of 26 tips')
    const all = await times(page)
    expect(all).toEqual([...all].sort((a, b) => b - a))
    for (const title of UNSENT)
      await expect(history(page).getByText(title)).toHaveCount(0)

    await filter(page, 'Sent').click()
    await expect(filter(page, 'Sent')).toHaveAttribute('aria-pressed', 'true')
    await expect(rows(page)).toHaveCount(5)
    await expect(footer(page)).toContainText('5 of 5 tips')
    for (const title of UNSENT)
      await expect(history(page).getByText(title)).toHaveCount(0)
    const sent = await times(page)
    expect(sent).toEqual([...sent].sort((a, b) => b - a))
    await expectRow(rowFor(page, 'The quiet economics of attention'), {
      heading: 'To Ada Lovelace',
      kind: 'Article tip, from a wallet',
      status: 'Sent',
    })
    await expectRow(rowFor(page, 'Notes on slow reading'), {
      heading: 'To Grace Hopper',
      kind: 'Article tip, in a batch',
      status: 'Sent',
    })
    await expectRow(rowFor(page, 'Letters to a young editor'), {
      heading: 'To Ada Lovelace',
      kind: 'Passage tip, from a wallet',
      status: 'Sent',
    })
    await expect(
      rowFor(page, 'Why marginalia matter').getByText('Article tip, from a tab')
    ).toBeVisible()
    await expect(
      rowFor(page, 'A field guide to footnotes').getByText(
        'Article tip, from a tab'
      )
    ).toBeVisible()
    expect(await layout(page)).toEqual({ page: 0, section: 0, animations: 0 })
    expect(errors).toEqual([])
  })

  test(`tip history: received rows of every kind read Received with their kind and the testnet label (#707, ${width} px)`, async ({
    page,
  }, testInfo) => {
    const errors = await open(page, 'full', width)
    await filter(page, 'Received').click()
    await expect(rows(page)).toHaveCount(20)
    await expect(footer(page)).toContainText('20 of 21 tips')
    const received = await times(page)
    expect(received).toEqual([...received].sort((a, b) => b - a))
    const kinds = {
      'My first essay': 'Article tip, from a wallet',
      'My second essay': 'Article tip, from a tab',
      'My third essay': 'Passage tip, from a wallet',
    }
    for (const [title, kind] of Object.entries(kinds))
      await expectRow(rowFor(page, title), {
        heading: 'From Lin Reader',
        kind,
        status: 'Received',
      })
    // One row of each kind, as a screen reader gets it.
    for (const title of Object.keys(kinds)) {
      const tree = await rowFor(page, title).ariaSnapshot()
      console.log(
        `aria tree, ${testInfo.project.name}, ${width} px, ${title}:\n${tree}`
      )
      expect(tree).toContain('heading "From Lin Reader" [level=3]')
      expect(tree).toContain(kinds[title as keyof typeof kinds])
      expect(tree).toContain('Testnet')
      expect(tree).toContain(`button "Receipt for ${title}, from Lin Reader"`)
    }
    await showAll(page)
    await expect(rows(page)).toHaveCount(21)
    expect(await layout(page)).toEqual({ page: 0, section: 0, animations: 0 })
    expect(errors).toEqual([])
  })

  test(`tip history: keyboard order, and a receipt closed with Escape gives focus back (${width} px)`, async ({
    page,
    browserName,
  }, testInfo) => {
    const errors = await open(page, 'full', width)
    // WebKit moves to buttons with Option+Tab, as Safari does by default.
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
    await filter(page, 'All').focus()
    const order: string[] = []
    for (let i = 0; i < 5; i++) {
      order.push(
        await page.evaluate(
          () =>
            document.activeElement?.getAttribute('aria-label') ??
            document.activeElement?.textContent?.trim() ??
            ''
        )
      )
      await page.keyboard.press(tab)
    }
    expect(order).toEqual([
      'All',
      'Received',
      'Sent',
      'Receipt for The quiet economics of attention, to Ada Lovelace',
      'Receipt for Letters to a young editor, to Ada Lovelace',
    ])

    // Focus back on the Receipt button after Escape, read at once and then
    // waited for: Radix gives focus back in a timer after the dialog goes.
    const receipt = rows(page)
      .first()
      .getByRole('button', { name: /^Receipt for / })
    const atOnce: boolean[] = []
    for (let i = 0; i < 3; i++) {
      await receipt.focus()
      await page.keyboard.press('Enter')
      const dialog = page.getByRole('dialog', { name: 'Tip receipt' })
      await expect(dialog).toBeVisible()
      expect(await layout(page)).toMatchObject({ animations: 0 })
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      atOnce.push(await receipt.evaluate((el) => el === document.activeElement))
      await expect(receipt).toBeFocused()
    }
    console.log(
      `receipt focus read at once after Escape, ${testInfo.project.name}, ${width} px: ${atOnce.join(', ')}`
    )
    expect(errors).toEqual([])
  })
}

test('tip history: no tips', async ({ page }) => {
  const errors = await open(page, 'empty', 768)
  await expect(history(page).getByText('No tips yet.')).toBeVisible()
  await expect(rows(page)).toHaveCount(0)
  await expect(footer(page)).toHaveCount(0)
  await filter(page, 'Received').click()
  await expect(history(page).getByText('No received tips yet.')).toBeVisible()
  expect(errors).toEqual([])
})

test('tip history: while the reads have not answered, it says it is loading, and stays so', async ({
  page,
}) => {
  const errors = await open(page, 'loading', 768)
  await expect(history(page).getByRole('status')).toHaveText(
    'Loading your tips…'
  )
  // An unreachable backend never answers: nothing else is shown later.
  await page.waitForTimeout(1500)
  await expect(history(page).getByRole('status')).toHaveText(
    'Loading your tips…'
  )
  await expect(rows(page)).toHaveCount(0)
  expect(errors).toEqual([])
})

test('tip history: a failed read shows the history notice with Try again', async ({
  page,
}) => {
  await open(page, 'error', 768)
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('Tip history couldn’t load.')
  await expect(alert.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(history(page)).toHaveCount(0)
})
