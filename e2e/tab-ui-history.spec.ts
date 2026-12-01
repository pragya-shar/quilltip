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
const SLOW =
  'Tip history is taking longer than usual. Your wallet settings are still available.'
const FAILED =
  'Tip history couldn’t load. Your wallet settings are still available.'
const DEADLINE_MS = 15_000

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
    const section = document.querySelector('.account-tip-history')
    return {
      page:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      section: section ? section.scrollWidth - section.clientWidth : 0,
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

for (const width of WIDTHS) {
  test(`tip history: tips on an article no longer published stay, as plain text with no link (#707, ${width} px)`, async ({
    page,
  }, testInfo) => {
    const errors = await open(page, 'unpublished', width)
    // 26 rows of `full` plus a received article, a received passage and a
    // sent tip on articles that are no longer published.
    await expect(footer(page)).toContainText('20 of 29 tips')
    const gone = (title: string) =>
      rows(page).filter({ has: page.getByText(title, { exact: true }) })
    await expect(gone('A withdrawn essay')).toHaveCount(2)
    await expect(gone('A removed piece')).toHaveCount(1)
    for (const row of [
      ...(await gone('A withdrawn essay').all()),
      gone('A removed piece'),
    ]) {
      await expect(
        row.getByText('No longer published', { exact: true })
      ).toBeVisible()
      await expect(row.getByRole('link')).toHaveCount(0)
      await expect(row.getByText('Testnet', { exact: true })).toBeVisible()
    }
    // Each row's one control names the state, in both engines.
    for (const [title, who, count] of [
      ['A withdrawn essay', 'from Lin Reader', 2],
      ['A removed piece', 'to Grace Hopper', 1],
    ] as const)
      await expect(
        history(page).getByRole('button', {
          name: `Receipt for ${title}, ${who}. No longer published`,
          exact: true,
        })
      ).toHaveCount(count)
    await expect(
      history(page).getByRole('button', {
        name: 'Receipt for My first essay, from Lin Reader',
        exact: true,
      })
    ).toHaveCount(1)
    // A published row has no such line.
    await expect(
      rowFor(page, 'My first essay').getByText('No longer published')
    ).toHaveCount(0)

    const tree = await gone('A removed piece').ariaSnapshot()
    console.log(`aria tree, ${testInfo.project.name}, ${width} px:\n${tree}`)
    expect(tree).toContain('No longer published')
    expect(tree).toContain(
      'button "Receipt for A removed piece, to Grace Hopper. No longer published"'
    )

    // The receipt, by keyboard: the same line and no article link.
    const receipt = gone('A removed piece').getByRole('button', {
      name: /^Receipt for /,
    })
    await receipt.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Tip receipt' })
    await expect(dialog).toBeVisible()
    await expect(
      dialog.getByRole('heading', { name: 'A removed piece' })
    ).toBeVisible()
    await expect(
      dialog.getByText('No longer published', { exact: true })
    ).toBeVisible()
    await expect(
      dialog.getByRole('link', { name: 'Read article' })
    ).toHaveCount(0)
    expect(await layout(page)).toMatchObject({ animations: 0 })
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(receipt).toBeFocused()
    expect(await layout(page)).toEqual({ page: 0, section: 0, animations: 0 })
    expect(errors).toEqual([])
  })

  test(`tip history: a received read at its limit says the list is the latest part and links to the earnings (#707, ${width} px)`, async ({
    page,
    browserName,
  }) => {
    const errors = await open(page, 'limit', width)
    const NOTE =
      'This list has your latest 100 received tips on articles. Your earnings count every tip.'
    const note = history(page).getByText(NOTE, { exact: false })
    await expect(note).toBeVisible()
    const link = history(page).getByRole('link', { name: 'See your earnings' })
    await expect(link).toHaveAttribute('href', '/dashboard/stats')
    // The keyboard reaches the link after the last row's controls.
    await history(page).getByRole('button', { name: 'Show more' }).focus()
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
    await expect(link).toBeFocused()

    await filter(page, 'Received').click()
    await expect(note).toBeVisible()
    await filter(page, 'Sent').click()
    await expect(rows(page)).toHaveCount(5)
    await expect(note).toHaveCount(0)
    expect(await layout(page)).toEqual({ page: 0, section: 0, animations: 0 })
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

/**
 * Records, from before the page's own code runs, every alert added and every
 * row text added, so a notice announced twice or a row shown for one frame
 * is caught.
 */
async function record(page: Page) {
  await page.addInitScript(() => {
    const seen = { alerts: [] as string[], rows: [] as string[] }
    ;(window as unknown as { __seen: typeof seen }).__seen = seen
    new MutationObserver((mutations) => {
      for (const m of mutations)
        for (const node of m.addedNodes) {
          if (!(node instanceof Element)) continue
          for (const el of [node, ...node.querySelectorAll('*')]) {
            if (el.getAttribute('role') === 'alert')
              seen.alerts.push(el.textContent ?? '')
            if (el.matches('li.account-tip-row'))
              seen.rows.push(el.textContent ?? '')
          }
        }
    }).observe(document, { childList: true, subtree: true })
  })
}
const seen = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __seen: { alerts: string[]; rows: string[] } })
        .__seen
  )
const control = (
  page: Page,
  action: 'answer' | 'fail' | 'pend' | 'switchAccount'
) =>
  page.evaluate(
    (a) =>
      (window as unknown as { __history: Record<string, () => void> })
        .__history[a]!(),
    action
  )
const subscriptions = (page: Page, name: string) =>
  page.evaluate(
    (n) =>
      (
        window as unknown as {
          __history: {
            subscriptions: Record<
              string,
              { subscribed: number; unsubscribed: number }
            >
          }
        }
      ).__history.subscriptions[n],
    name
  )
/**
 * Records every focus change from now on. React DOM refocuses the element
 * that had focus before a commit if it is still in the document, so the last
 * focused element alone cannot show a focus move inside the commit.
 */
const recordFocus = (page: Page) =>
  page.evaluate(() => {
    const moves: string[] = []
    ;(window as unknown as { __focusMoves: string[] }).__focusMoves = moves
    document.addEventListener(
      'focusin',
      (event) => {
        const el = event.target as HTMLElement
        moves.push(el.id || el.textContent?.trim() || el.tagName)
      },
      true
    )
  })
const focusMoves = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __focusMoves: string[] }).__focusMoves
  )
const activeId = (page: Page) =>
  page.evaluate(() => ({
    id: document.activeElement?.id ?? '',
    text: document.activeElement?.textContent?.trim() ?? '',
  }))

/**
 * The notice sits in the "Tip history" region, under its one heading, as an
 * alert with its words and Try again (#830). Returns the region's tree.
 */
async function noticeInSection(page: Page, message: string) {
  const tree = await history(page).ariaSnapshot()
  expect(tree.match(/heading "Tip history"/g)).toHaveLength(1)
  const alert = tree.indexOf('- alert')
  expect(alert).toBeGreaterThan(tree.indexOf('heading "Tip history"'))
  expect(tree.slice(alert)).toContain(`- paragraph: ${message}`)
  expect(tree.slice(alert)).toContain('- button "Try again"')
  return tree
}

/**
 * A paused clock, so page time moves only when the test moves it, and a
 * count of the deadline timers the page has started. The page starts its
 * deadline in an effect, after the paint that shows it, so a test waits for
 * that timer before it moves the clock; and with the clock paused, the time
 * between the start and the first move does not count.
 */
async function startClock(page: Page) {
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 1_000)
  await page.addInitScript((deadline) => {
    const w = window as unknown as { __deadlines: number }
    w.__deadlines = 0
    const start = window.setTimeout
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...rest: []) => {
      if (ms === deadline) w.__deadlines += 1
      return start(fn, ms, ...rest)
    }) as typeof window.setTimeout
  }, DEADLINE_MS)
}

/** Waits until the page has started its `count`-th deadline timer. */
async function deadlineStarted(page: Page, count = 1) {
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __deadlines: number }).__deadlines
      )
    )
    .toBeGreaterThanOrEqual(count)
}

async function openSlow(page: Page, width: number, query = '') {
  await record(page)
  await startClock(page)
  const errors = await open(page, `slow${query}`, width)
  await deadlineStarted(page)
  return errors
}

for (const width of WIDTHS) {
  test(`tip history: a read with no answer shows the slow notice at 15 s, once, with no rows (#830, ${width} px)`, async ({
    page,
    browserName,
  }, testInfo) => {
    const errors = await openSlow(page, width)
    const status = history(page).getByRole('status')
    await expect(status).toHaveText('Loading your tips…')
    await page.clock.fastForward(DEADLINE_MS - 100)
    await expect(status).toHaveText('Loading your tips…')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.clock.fastForward(200)
    const alert = page.getByRole('alert')
    await expect(alert).toHaveText(`${SLOW}Try again`)
    const tree = await noticeInSection(page, SLOW)
    console.log(
      `aria tree, slow notice, ${testInfo.project.name}, ${width} px:\n${tree}`
    )
    // The keyboard reaches Try again (WebKit: Option+Tab, as Safari does).
    await page.locator('body').focus()
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
    expect(await activeId(page)).toMatchObject({ text: 'Try again' })
    // No notice loop: a read that never answers is not announced again.
    await page.clock.fastForward(4 * DEADLINE_MS)
    expect((await seen(page)).alerts).toEqual([`${SLOW}Try again`])
    expect((await seen(page)).rows).toEqual([])
    expect(await layout(page)).toEqual({ page: 0, section: 0, animations: 0 })
    expect(errors).toEqual([])
  })

  test(`tip history: a late answer replaces the notice and leaves focus and scroll where they were (#830, ${width} px)`, async ({
    page,
  }) => {
    const errors = await openSlow(page, width)
    await page.clock.fastForward(DEADLINE_MS)
    await expect(page.getByRole('alert')).toHaveText(`${SLOW}Try again`)
    // Focus elsewhere, scrolled: the answer moves neither.
    await page.getByTestId('fixture-state').evaluate((el) => {
      el.setAttribute('tabindex', '-1')
      ;(el as HTMLElement).focus()
    })
    await page.evaluate(() => window.scrollTo(0, 40))
    const scrollY = await page.evaluate(() => window.scrollY)
    await recordFocus(page)
    await control(page, 'answer')
    await expect(footer(page)).toContainText('20 of 26 tips')
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY)
    expect(await activeId(page)).toMatchObject({
      text: /^Fixture: tip history/,
    })
    // Not even for a moment: no focus event while the list replaces the notice.
    expect(await focusMoves(page)).toEqual([])
    expect((await seen(page)).alerts).toHaveLength(1)
    expect(errors).toEqual([])
  })

  test(`tip history: focus on Try again when the answer comes goes to the heading (#830, ${width} px)`, async ({
    page,
  }) => {
    const errors = await openSlow(page, width)
    await page.clock.fastForward(DEADLINE_MS)
    await page.getByRole('button', { name: 'Try again' }).focus()
    // The heading out of view above: taking focus must not scroll to it.
    const scrollY = await page.evaluate(() => {
      document.body.style.paddingBottom = '3000px'
      const heading = document.getElementById('tip-history-title')!
      window.scrollTo(
        0,
        heading.getBoundingClientRect().bottom + window.scrollY + 20
      )
      return window.scrollY
    })
    expect(scrollY).toBeGreaterThan(0)
    await recordFocus(page)
    await control(page, 'answer')
    await expect(footer(page)).toContainText('20 of 26 tips')
    expect(await activeId(page)).toEqual({
      id: 'tip-history-title',
      text: 'Tip history',
    })
    expect(await focusMoves(page)).toEqual(['tip-history-title'])
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY)
    expect((await seen(page)).alerts).toHaveLength(1)
    expect(errors).toEqual([])
  })

  test(`tip history: Try again subscribes the reads anew and the new subscription answers (#830, ${width} px)`, async ({
    page,
  }) => {
    const errors = await openSlow(page, width, '&answer=retry')
    await page.clock.fastForward(DEADLINE_MS)
    await expect(page.getByRole('alert')).toHaveText(`${SLOW}Try again`)
    expect(await subscriptions(page, 'tips.getUserReceivedTips')).toEqual({
      subscribed: 1,
      unsubscribed: 0,
    })
    await page.getByRole('button', { name: 'Try again' }).focus()
    await page.keyboard.press('Enter')
    await expect(footer(page)).toContainText('20 of 26 tips')
    // A screen reader meets one heading, then the list: no second status.
    const tree = await history(page).ariaSnapshot()
    expect(tree.match(/heading "Tip history"/g)).toHaveLength(1)
    expect(tree).not.toContain('status')
    for (const name of [
      'tips.getUserSentTips',
      'tips.getUserReceivedTips',
      'highlightTips.getByTipper',
      'highlightTips.getByAuthor',
      'tabs.getMyTab',
    ])
      expect(await subscriptions(page, name)).toEqual({
        subscribed: 2,
        unsubscribed: 1,
      })
    expect(await activeId(page)).toEqual({
      id: 'tip-history-title',
      text: 'Tip history',
    })
    await page.clock.fastForward(2 * DEADLINE_MS)
    expect((await seen(page)).alerts).toHaveLength(1)
    expect(errors).toEqual([])
  })

  test(`tip history: after an account switch no row of the previous account shows, not for one frame (#830, ${width} px)`, async ({
    page,
  }) => {
    await record(page)
    const errors = await open(page, 'full', width)
    await expect(footer(page)).toContainText('20 of 26 tips')
    const before = (await seen(page)).rows.length
    await control(page, 'switchAccount')
    await expect(footer(page)).toContainText('1 of 1 tips')
    await expect(rows(page)).toHaveText([
      /To Grace Hopper.*A second account’s pick/,
    ])
    const after = (await seen(page)).rows.slice(before)
    expect(after).toHaveLength(1)
    expect(after[0]).toContain('A second account’s pick')
    expect(errors).toEqual([])
  })

  test(`tip history: a failed read is announced once and its Try again is reached by keyboard (#830, ${width} px)`, async ({
    page,
    browserName,
  }) => {
    await record(page)
    await open(page, 'error', width)
    const alert = page.getByRole('alert')
    await expect(alert).toHaveText(
      'Tip history couldn’t load. Your wallet settings are still available.Try again'
    )
    await noticeInSection(page, FAILED)
    await page.locator('body').focus()
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
    expect(await activeId(page)).toMatchObject({ text: 'Try again' })
    expect((await seen(page)).alerts).toHaveLength(1)
  })

  test(`tip history: a slow read that then fails turns the slow notice into the failure notice (#830, ${width} px)`, async ({
    page,
  }) => {
    await openSlow(page, width)
    await page.clock.fastForward(DEADLINE_MS)
    await expect(page.getByRole('alert')).toHaveText(`${SLOW}Try again`)
    await control(page, 'fail')
    await expect(page.getByRole('alert')).toContainText(
      'Tip history couldn’t load.'
    )
    await expect(page.getByRole('alert')).toHaveCount(1)
    expect((await seen(page)).alerts).toEqual([
      `${SLOW}Try again`,
      'Tip history couldn’t load. Your wallet settings are still available.Try again',
    ])
  })

  test(`tip history: with no notice the heading never takes focus, on load or when the reads update (#830, ${width} px)`, async ({
    page,
    browserName,
  }) => {
    const errors = await open(page, 'full', width)
    await expect(footer(page)).toContainText('20 of 26 tips')
    expect(await activeId(page)).not.toMatchObject({ id: 'tip-history-title' })
    await filter(page, 'All').focus()
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
    await expect(filter(page, 'Received')).toBeFocused()
    // The reads answer again (a Convex update): every read re-renders.
    await control(page, 'answer')
    await control(page, 'answer')
    await expect(footer(page)).toContainText('20 of 26 tips')
    await expect(filter(page, 'Received')).toBeFocused()
    expect(errors).toEqual([])
  })

  test(`tip history: a tab read alone that never answers shows the slow notice at 15 s (#830, ${width} px)`, async ({
    page,
  }) => {
    await record(page)
    await startClock(page)
    const errors = await open(page, 'full&tab=stalled', width)
    await deadlineStarted(page)
    await expect(history(page).getByRole('status')).toHaveText(
      'Loading your tips…'
    )
    await page.clock.fastForward(DEADLINE_MS - 100)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.clock.fastForward(200)
    await expect(page.getByRole('alert')).toHaveText(`${SLOW}Try again`)
    expect((await seen(page)).rows).toEqual([])
    expect(errors).toEqual([])
  })

  test(`tip history: the failure notice's Try again reads again and shows the list (#830, ${width} px)`, async ({
    page,
  }) => {
    await openSlow(page, width)
    await control(page, 'fail')
    const alert = page.getByRole('alert')
    await expect(alert).toContainText('Tip history couldn’t load.')
    // The backend recovers; only a new attempt reads it.
    await control(page, 'answer')
    await expect(alert).toContainText('Tip history couldn’t load.')
    await alert.getByRole('button', { name: 'Try again' }).focus()
    await page.keyboard.press('Enter')
    await expect(footer(page)).toContainText('20 of 26 tips')
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test(`tip history: a read that waits again within one attempt gets the full 15 s again (#830, ${width} px)`, async ({
    page,
  }) => {
    const errors = await openSlow(page, width)
    // First wait answered at 10 s; the read waits again from 12 s.
    await page.clock.fastForward(10_000)
    await control(page, 'answer')
    await expect(footer(page)).toContainText('20 of 26 tips')
    await page.clock.fastForward(2_000)
    await control(page, 'pend')
    await expect(history(page).getByRole('status')).toHaveText(
      'Loading your tips…'
    )
    await deadlineStarted(page, 2)
    // 15 s after the first wait began: no leftover timer brings the notice.
    await page.clock.fastForward(3_100)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.clock.fastForward(DEADLINE_MS - 3_100 - 200)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.clock.fastForward(400)
    await expect(page.getByRole('alert')).toHaveText(`${SLOW}Try again`)
    expect(errors).toEqual([])
  })

  test(`tip history: after a late answer, a new wait does not bring the notice back at once (#830, ${width} px)`, async ({
    page,
  }) => {
    const errors = await openSlow(page, width)
    await page.clock.fastForward(DEADLINE_MS)
    await expect(page.getByRole('alert')).toHaveText(`${SLOW}Try again`)
    await control(page, 'answer')
    await expect(footer(page)).toContainText('20 of 26 tips')
    await control(page, 'pend')
    await expect(history(page).getByRole('status')).toHaveText(
      'Loading your tips…'
    )
    await deadlineStarted(page, 2)
    await page.clock.fastForward(DEADLINE_MS - 200)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.clock.fastForward(400)
    await expect(page.getByRole('alert')).toHaveText(`${SLOW}Try again`)
    expect(errors).toEqual([])
  })

  test(`tip history: focus on the heading stays through loading, slow, failed and loaded (#830, ${width} px)`, async ({
    page,
  }) => {
    const errors = await openSlow(page, width)
    const heading = history(page).getByRole('heading', { name: 'Tip history' })
    await heading.focus()
    await page.clock.fastForward(DEADLINE_MS)
    await expect(page.getByRole('alert')).toHaveText(`${SLOW}Try again`)
    await expect(heading).toBeFocused()
    await noticeInSection(page, SLOW)
    await control(page, 'fail')
    await expect(page.getByRole('alert')).toContainText(FAILED)
    await expect(heading).toBeFocused()
    await noticeInSection(page, FAILED)
    await control(page, 'answer')
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(footer(page)).toContainText('20 of 26 tips')
    await heading.focus()
    await control(page, 'pend')
    await expect(history(page).getByRole('status')).toHaveText(
      'Loading your tips…'
    )
    await expect(heading).toBeFocused()
    await control(page, 'answer')
    await expect(footer(page)).toContainText('20 of 26 tips')
    await expect(heading).toBeFocused()
    expect(errors).toEqual([])
  })
}
