import { expect, test, type Page } from '@playwright/test'
import { expectWholeLetters } from './helpers/letterTails'
import { pastTheEdge } from './helpers/systemAudit'
import { FONTS, setInAWideFont, unreadableWords } from './helpers/wideFont'

// The Shelf (`/shelf`) on its fixture server: the real components, rendered
// on the server and hydrated in the real shell. The account (auth, tips,
// kept lines) is a fake; reading places are the browser's real storage, in
// the article view's format.

const PLACE_KEY = 'quilltip:reading-position:v2'
const PLACE = {
  articleId: 'placefixture0001',
  href: '/priya/notes-on-a-borrowed-kitchen',
  title: 'Notes on a borrowed kitchen',
  sentence: 'She said a recipe was a rumour about a dish.',
  percent: 0.46,
  updatedAt: Date.now() - 24 * 60 * 60 * 1000,
  finished: false,
}

const noScript = (name: string) => name.endsWith('-no-script')

/** Browser storage as a reader left it, before any page script. */
async function seed(page: Page, places: unknown) {
  await page.addInitScript(
    ({ key, value }) => {
      if (sessionStorage.getItem('seeded')) return
      sessionStorage.setItem('seeded', '1')
      localStorage.setItem(key, value)
    },
    {
      key: PLACE_KEY,
      value: typeof places === 'string' ? places : JSON.stringify(places),
    }
  )
}

async function watchShifts(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __shift: number }
    w.__shift = 0
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as {
          value: number
          hadRecentInput: boolean
        }[])
          if (!entry.hadRecentInput) w.__shift += entry.value
      }).observe({ type: 'layout-shift', buffered: true })
    } catch {
      // WebKit reports no layout shifts.
    }
  })
}

const shift = (page: Page) =>
  page.evaluate(() => (window as unknown as { __shift: number }).__shift)
const reading = (page: Page) => page.getByRole('region', { name: 'Reading' })
const tips = (page: Page) => page.getByRole('region', { name: 'Your tips' })
const kept = (page: Page) =>
  page.getByRole('region', { name: 'Lines you kept' })

test.describe('with no script', () => {
  test.beforeEach(({}, info) => {
    test.skip(!noScript(info.project.name), 'Runs with JavaScript off')
  })

  test('a real page that says what needs a script', async ({ page }) => {
    await page.goto('/shelf')
    await expect(
      page.getByRole('heading', { level: 1, name: 'Shelf' })
    ).toBeVisible()
    await expect(
      page.getByText(/needs JavaScript to show\. Reading does not\./)
    ).toBeVisible()
    await expect(
      page.getByRole('link', { name: 'Go to Today' })
    ).toHaveAttribute('href', '/')
    await expect(page.locator('.qt-shelf__loading')).toHaveCount(0)
  })
})

test.describe('with script', () => {
  test.beforeEach(({}, info) => {
    test.skip(noScript(info.project.name), 'Runs with JavaScript on')
  })

  test('a first visit: the shelf fills itself, and it is saved in this browser', async ({
    page,
  }) => {
    await page.goto('/shelf')
    await expect(page.getByText('Your shelf fills itself.')).toBeVisible()
    await expect(
      page.getByRole('link', { name: 'Find something to read' })
    ).toHaveAttribute('href', '/')
    await expect(
      page.getByText('Your reading places are saved in this browser.')
    ).toBeVisible()
    await expect(
      page.getByRole('link', { name: 'Sign in' }).first()
    ).toBeVisible()
    await expect(page.getByText(/needs JavaScript/)).toBeHidden()
  })

  for (const wide of [false, true])
    test(`a first visit in large text${wide ? ' and a wide font' : ''}: the button says all its words, and nothing leaves the page`, async ({
      page,
    }, info) => {
      await page.goto('/shelf')
      const link = page.getByRole('link', { name: 'Find something to read' })
      const label = link.locator('.qt-button__label')
      await expect(link).toBeVisible()
      if (wide) await setInAWideFont(page)
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%'
      })
      for (const width of [320, 390, 768]) {
        await page.setViewportSize({ width, height: 844 })
        const at = `${width} px`
        expect(await unreadableWords(link), at).toEqual([])
        // WebKit gives the box of the part that shows, so the words are
        // also measured against their room.
        expect(
          await label.evaluate((e) => e.scrollWidth - e.clientWidth),
          at
        ).toBeLessThanOrEqual(1)
        expect(await pastTheEdge(page), at).toEqual([])
        await link.scrollIntoViewIfNeeded()
        await page.screenshot({ path: info.outputPath(`empty-${width}.png`) })
      }
    })

  for (const [font, wideFont] of FONTS)
    test(`in large text and ${font}, every button of a signed-in shelf stays on the page and says all its words`, async ({
      page,
    }) => {
      for (const [query, words] of [
        ['kept=more', 'Show more kept lines'],
        ['kept=more', 'All in Balance'],
        ['tips=unavailable&kept=unavailable', 'Try again'],
      ] as const) {
        await page.goto(`/shelf?auth=signed-in&${query}`)
        const button = page.locator('.qt-button', { hasText: words }).first()
        await expect(button).toBeVisible()
        if (wideFont) await setInAWideFont(page)
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '200%'
        })
        for (const width of [320, 390]) {
          await page.setViewportSize({ width, height: 844 })
          const at = `${words} at ${width}`
          expect(await pastTheEdge(page), at).toEqual([])
          expect(await unreadableWords(button), at).toEqual([])
        }
      }
    })

  for (const [font, wideFont] of FONTS)
    test(`in large text and ${font}, who wrote a kept line and where a reader is read in whole words; at the usual size Read more is beside them`, async ({
      page,
    }) => {
      await seed(page, [PLACE])
      await page.goto('/shelf?auth=signed-in')
      if (wideFont) await setInAWideFont(page)
      const rows = [kept(page), reading(page)].map((section) => {
        const foot = section.locator('.qt-shelf__foot').first()
        return {
          facts: foot.locator('.qt-shelf__meta'),
          more: foot.getByRole('link', { name: /^Read more/ }),
        }
      })
      const show = async (scale: number, width: number) => {
        await page.evaluate((scale) => {
          document.documentElement.style.fontSize = `${scale}%`
        }, scale)
        await page.setViewportSize({ width, height: 844 })
      }
      for (const width of [320, 390]) {
        await show(100, width)
        for (const { facts, more } of rows) {
          const { y, height } = (await facts.boundingBox())!
          const link = (await more.boundingBox())!
          const at = `at ${width}`
          expect(link.y, at).toBeLessThan(y + height)
          expect(link.y + link.height, at).toBeGreaterThan(y)
        }
        await show(200, width)
        for (const { facts } of rows)
          expect(await unreadableWords(facts), `at ${width}`).toEqual([])
      }
    })

  test('no title on the shelf loses the tail of a letter', async ({ page }) => {
    await seed(page, [PLACE])
    await page.goto('/shelf?auth=signed-in')
    await expect(page.locator('.qt-shelf__title')).toHaveText(PLACE.title)
    await expect(kept(page)).toBeVisible()
    await expectWholeLetters(page)
  })

  for (const [what, hold] of [
    ['the focus', false],
    ['a press', true],
  ] as const)
    test(`a first visit: ${what} on the link while the page starts stays on it`, async ({
      page,
    }) => {
      let start!: () => void
      const started = new Promise<void>((resolve) => (start = resolve))
      await page.route(/\.js(\?.*)?$/, async (route) => {
        await started
        await route.continue()
      })
      await page.goto('/shelf', { waitUntil: 'commit' })
      // The server's page is drawn, and none of its script has run.
      const body = page.locator('.qt-shelf__body')
      const link = page.getByRole('link', { name: 'Find something to read' })
      await expect(link).toBeVisible()
      await expect(body).toHaveAttribute('data-first-paint', '')
      const { x, y, width, height } = (await link.boundingBox())!
      if (hold) {
        await page.mouse.move(x + width / 2, y + height / 2)
        await page.mouse.down()
      } else await link.focus()
      start()
      await expect(body).not.toHaveAttribute('data-first-paint')
      if (hold) {
        await page.mouse.up()
        await expect(page).toHaveURL((url) => url.pathname === '/')
      } else await expect(link).toBeFocused()
    })

  test('signed out: the Shelf is this browser’s reading places and one sentence', async ({
    page,
  }) => {
    await seed(page, [PLACE])
    await page.goto('/shelf')
    // One Read more per row, named for its article, covering the row.
    const row = reading(page).getByRole('link', {
      name: 'Read more: Notes on a borrowed kitchen',
    })
    await expect(row).toHaveAttribute('href', PLACE.href)
    await expect(row).toHaveText('Read more')
    const item = reading(page).getByRole('listitem').first()
    await expect(item).toContainText(`“${PLACE.sentence}”`)
    await expect(item).toContainText('46% read')
    // The day the reader left it, as a day: "46% read · Yesterday".
    await expect(item.locator('.qt-shelf__meta')).toHaveText(
      /^46% read · Yesterday$/
    )
    // A tap on the row's text opens the article.
    const rowBox = await row.evaluate((a) => {
      const r = a.closest('li')!.getBoundingClientRect()
      return { x: r.x, y: r.y }
    })
    expect(
      await page.evaluate(
        ({ x, y }) =>
          (document.elementFromPoint(x + 20, y + 20) as HTMLElement | null)
            ?.closest('a')
            ?.getAttribute('href'),
        rowBox
      )
    ).toBe(PLACE.href)
    await expect(
      page.getByText(
        'Your reading places are saved in this browser. Sign in to keep lines and see your tips.'
      )
    ).toBeVisible()
    // Kept lines and tips appear only when signed in.
    await expect(tips(page)).toHaveCount(0)
    await expect(kept(page)).toHaveCount(0)
  })

  test('a reading row comes off the shelf; Undo puts it back exactly, in place, and says so', async ({
    page,
  }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.name))
    const OLDER = {
      ...PLACE,
      articleId: 'placefixture0002',
      href: '/jun/against-the-infinite-scroll',
      title: 'Against the infinite scroll',
      updatedAt: PLACE.updatedAt - 60_000,
    }
    const NEWER = {
      ...PLACE,
      articleId: 'placefixture0003',
      href: '/ama/noon',
      title: 'A city that sleeps at noon',
      updatedAt: PLACE.updatedAt + 60_000,
    }
    await seed(page, [NEWER, PLACE, OLDER])
    await page.goto('/shelf')
    const titles = () =>
      reading(page).locator('.qt-shelf__title').allInnerTexts()
    await expect(reading(page).getByRole('listitem')).toHaveCount(3)
    const before = await titles()
    const stored = await page.evaluate(
      (key) => localStorage.getItem(key),
      PLACE_KEY
    )

    await reading(page)
      .getByRole('button', {
        name: 'Remove Notes on a borrowed kitchen from your Shelf',
      })
      .click()
    await expect(reading(page).getByRole('listitem')).toHaveCount(2)
    // Announced politely, with what was removed and its one action.
    const toast = page
      .locator('[role="status"][aria-live="polite"]')
      .filter({ hasText: 'Removed from Reading' })
    await expect(toast).toContainText('Notes on a borrowed kitchen')
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect(reading(page).getByRole('listitem')).toHaveCount(3)
    expect(await titles()).toEqual(before)
    expect(
      await page.evaluate((key) => localStorage.getItem(key), PLACE_KEY)
    ).toBe(stored)

    // The same by Ctrl or Cmd+Z.
    await reading(page)
      .getByRole('button', {
        name: 'Remove Against the infinite scroll from your Shelf',
      })
      .click()
    await expect(reading(page).getByRole('listitem')).toHaveCount(2)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(reading(page).getByRole('listitem')).toHaveCount(3)
    expect(await titles()).toEqual(before)
    await expect(page.getByText('Removed from Reading')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('Undo lasts 6 seconds; after that the removal stands', async ({
    page,
  }) => {
    await page.clock.install()
    await seed(page, [PLACE])
    await page.goto('/shelf')
    await page.clock.runFor(500)
    await reading(page)
      .getByRole('button', {
        name: 'Remove Notes on a borrowed kitchen from your Shelf',
      })
      .click()
    const toast = page.getByText('Removed from Reading')
    await expect(toast).toBeVisible()
    await page.clock.runFor(5_900)
    await expect(toast).toBeVisible()
    await page.clock.runFor(200)
    await expect(toast).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(reading(page).getByRole('listitem')).toHaveCount(0)
    expect(
      await page.evaluate((key) => localStorage.getItem(key), PLACE_KEY)
    ).toBe('[]')
  })

  test('a malformed or hostile store never breaks the page; text stays text', async ({
    page,
  }) => {
    const markup = '<img src=x onerror="window.__ran=1">Kitchen'
    await seed(page, [
      { ...PLACE, title: markup, sentence: markup },
      { ...PLACE, articleId: 'offsite00000001', href: '//evil.test/x' },
      { ...PLACE, articleId: 'offsite00000002', href: 'https://evil.test/x' },
      'not an entry',
      null,
    ])
    await page.goto('/shelf')
    const rows = reading(page).getByRole('listitem')
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText(markup)
    expect(await page.locator('.qt-shelf img').count()).toBe(0)
    expect(
      await page.evaluate(() => (window as { __ran?: number }).__ran)
    ).toBeUndefined()

    // Corrupt JSON: the shelf is simply empty.
    await page.evaluate(
      (key) => localStorage.setItem(key, '{not json'),
      PLACE_KEY
    )
    await page.reload()
    await expect(page.getByText('Your shelf fills itself.')).toBeVisible()
  })

  test('signed in: your tips open their receipt; amounts are the money layer’s text', async ({
    page,
  }) => {
    await page.goto('/shelf?auth=signed-in')
    const first = tips(page).getByRole('button', {
      name: /She wrote down every coin/,
    })
    await expect(first).toContainText('$3.00')
    await expect(first).toContainText('to Tomás Reyes')
    const whole = tips(page).getByRole('button', {
      name: /The whole article: Against the infinite scroll/,
    })
    // The money layer's own sentence, and the testnet line once.
    await expect(whole).toContainText('This tip did not complete.')
    await expect(
      tips(page).getByText(
        'Quilltip runs on Stellar testnet. Tips have no cash value.',
        { exact: true }
      )
    ).toHaveCount(1)
    await first.click()
    const receipt = page.getByRole('dialog', { name: 'Receipt' })
    await expect(receipt).toBeVisible()
    await expect(receipt.locator('[data-receipt-item]')).toHaveAttribute(
      'data-receipt-item',
      'tipfixture0001'
    )
  })

  test('signed in: a thanks that comes later adds its line and is said', async ({
    page,
  }) => {
    await page.goto('/shelf?auth=signed-in')
    const first = tips(page).locator('li').first()
    await expect(first).toContainText('Tomás Reyes')
    await expect(first).not.toContainText('thanked you')
    const news = tips(page).getByRole('status')
    await expect(news).toHaveText('')
    await page.evaluate(() =>
      (window as unknown as { thankNow: () => void }).thankNow()
    )
    await expect(first).toContainText('Tomás thanked you')
    await expect(news).toHaveText('Tomás thanked you.')
    // Known at the first render, it is shown and not said.
    await page.goto('/shelf?auth=signed-in&thanks=said')
    await expect(first).toContainText('Tomás thanked you')
    await page.waitForTimeout(300)
    await expect(news).toHaveText('')
  })

  test('signed in: a tip says when its writer thanked the reader', async ({
    page,
  }) => {
    const first = tips(page).getByRole('button', {
      name: /She wrote down every coin/,
    })
    await page.goto('/shelf?auth=signed-in&thanks=said')
    await expect(first).toContainText('Tomás thanked you')
    // Once, on that tip only, and nothing to press but the tip itself.
    await expect(tips(page).getByText(/thanked you/)).toHaveCount(1)
    await expect(tips(page).getByText(/Say thanks/)).toHaveCount(0)
    await page.goto('/shelf?auth=signed-in&thanks=unnamed')
    await expect(first).toContainText('The writer thanked you')
    await page.goto('/shelf?auth=signed-in')
    await expect(first).toContainText('to Tomás Reyes')
    await expect(tips(page).getByText(/thanked you/)).toHaveCount(0)
  })

  test('signed in: the three newest tips, then All in Balance', async ({
    page,
  }) => {
    await page.goto('/shelf?auth=signed-in')
    await expect(tips(page).getByRole('listitem')).toHaveCount(3)
    await expect(
      tips(page).getByText('An older tip, which only Balance lists.')
    ).toHaveCount(0)
    await tips(page).getByRole('button', { name: 'All in Balance' }).click()
    await expect(page.getByRole('dialog', { name: 'Balance' })).toBeVisible()
  })

  test('the way to You: the avatar at the heading, named for what it opens', async ({
    page,
  }) => {
    await page.goto('/shelf?auth=signed-in')
    const you = page.getByRole('link', { name: 'You and settings' })
    await expect(you).toHaveAttribute('href', '/you')
    // The picture is 30 px; the target is 44.
    const box = (await you.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
    // On the heading's line, at its right, clear of the heading's text.
    const heading = page.getByRole('heading', { level: 1, name: 'Shelf' })
    const h = (await heading.boundingBox())!
    expect(
      Math.abs(box.y + box.height / 2 - (h.y + h.height / 2))
    ).toBeLessThan(4)
    expect(box.x + box.width).toBeLessThanOrEqual(
      await page.evaluate(() => document.documentElement.clientWidth)
    )
    // No name given (a passkey reader): You's person icon, with no letter,
    // never an empty circle.
    await page.goto('/shelf?auth=signed-in&you=unnamed')
    const neutral = page.getByRole('link', { name: 'You and settings' })
    await expect(neutral).toBeVisible()
    await expect(neutral).toHaveText('')
    await expect(neutral.locator('svg use')).toHaveAttribute(
      'href',
      /#qt-i-you$/
    )
    const mark = (await neutral.locator('svg').boundingBox())!
    expect(mark.width).toBeGreaterThanOrEqual(20)
    // A picture and no name: the picture.
    await page.goto('/shelf?auth=signed-in&you=picture')
    await expect(
      page.getByRole('link', { name: 'You and settings' }).locator('img')
    ).toHaveCount(1)
    // Signed out: no way to You on the Shelf.
    await page.goto('/shelf')
    await expect(
      page.getByRole('link', { name: 'You and settings' })
    ).toHaveCount(0)
  })

  test('signed in: kept lines open at their line, come off with Undo', async ({
    page,
  }) => {
    await page.goto('/shelf?auth=signed-in')
    const line = kept(page).getByRole('link', {
      name: 'Read more: The last keeper of the Ras al-Hadd light, at the line you kept',
    })
    await expect(line).toHaveAttribute(
      'href',
      '/noor/ras-al-hadd?highlight=keptfixture0001'
    )
    await expect(kept(page).getByRole('listitem').first()).toContainText(
      /noor\b.*The last keeper of the Ras al-Hadd light/
    )
    const texts = () => kept(page).locator('.qt-shelf__line').allInnerTexts()
    const before = await texts()
    await kept(page)
      .getByRole('button', { name: 'Remove this line from your Shelf' })
      .first()
      .click()
    await expect(line).toHaveCount(0)
    const toast = page
      .locator('[role="status"][aria-live="polite"]')
      .filter({ hasText: 'Line removed' })
    await expect(toast).toContainText('From your kept lines.')
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect(
      kept(page).getByRole('link', {
        name: /^Read more: The last keeper of the Ras al-Hadd light/,
      })
    ).toBeVisible()
    expect(await texts()).toEqual(before)

    // Ctrl or Cmd+Z restores a kept line too, in place.
    await kept(page)
      .getByRole('button', { name: 'Remove this line from your Shelf' })
      .last()
      .click()
    await expect(kept(page).getByRole('listitem')).toHaveCount(
      before.length - 1
    )
    await page.keyboard.press('ControlOrMeta+z')
    await expect(kept(page).getByRole('listitem')).toHaveCount(before.length)
    expect(await texts()).toEqual(before)
  })

  test('kept lines come a page at a time; Show more adds the next', async ({
    page,
  }) => {
    await page.goto('/shelf?auth=signed-in&kept=more')
    await expect(kept(page).getByRole('listitem')).toHaveCount(2)
    await kept(page)
      .getByRole('button', { name: 'Show more kept lines' })
      .click()
    await expect(kept(page).getByRole('listitem')).toHaveCount(3)
    await expect(kept(page)).toContainText('An older line, on the second page.')
    await expect(
      kept(page).getByRole('button', { name: 'Show more kept lines' })
    ).toHaveCount(0)
  })

  test('honest states: empty, or not loading', async ({ page }) => {
    await seed(page, [PLACE])
    await page.goto('/shelf?auth=signed-in&tips=empty&kept=empty')
    // A section with no rows is not drawn: Reading has one, so the
    // empty Shelf does not show either.
    await expect(reading(page).getByRole('listitem')).toHaveCount(1)
    await expect(tips(page)).toHaveCount(0)
    await expect(kept(page)).toHaveCount(0)
    await expect(page.getByText('Your shelf fills itself.')).toHaveCount(0)

    // Not loaded: said once, with Try again; this browser's rows stay.
    await page.goto('/shelf?auth=signed-in&tips=unavailable&kept=unavailable')
    await expect(page.getByText('Your shelf did not load.')).toBeVisible()
    await expect(
      page.getByText('What is saved in this browser shows below.')
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(
      reading(page).getByRole('link', { name: /Notes on a borrowed kitchen/ })
    ).toBeVisible()
    await expect(tips(page)).toHaveCount(0)
    await expect(kept(page)).toHaveCount(0)

    // One section did not load: the other still shows.
    await page.goto('/shelf?auth=signed-in&tips=ready&kept=unavailable')
    await expect(page.getByText('Your shelf did not load.')).toBeVisible()
    await expect(tips(page).getByRole('listitem').first()).toBeVisible()
    await expect(kept(page)).toHaveCount(0)

    // Nothing anywhere: the whole shelf is empty, and nothing says it is
    // kept only in this browser.
    await page.evaluate((key) => localStorage.removeItem(key), PLACE_KEY)
    await page.goto('/shelf?auth=signed-in&tips=empty&kept=empty')
    await expect(page.getByText('Your shelf fills itself.')).toBeVisible()
    await expect(
      page.getByText('Your reading places are saved in this browser.')
    ).toHaveCount(0)
  })

  test('this browser’s rows show at once; the account’s rows hold skeletons, and nothing moves', async ({
    page,
  }) => {
    await seed(page, [PLACE])
    // A signed-in browser holds its session token while the account loads.
    await page.addInitScript(() =>
      localStorage.setItem('__convexAuthJWT_fixture', 'token')
    )
    await watchShifts(page)
    await page.goto('/shelf?auth=signed-in&delay=800')
    const h1 = page.getByRole('heading', { level: 1, name: 'Shelf' })
    const row = reading(page).getByRole('link', {
      name: /Notes on a borrowed kitchen/,
    })
    // Before the account answers: Reading is there, the account's
    // sections are skeletons under their headings.
    await expect(row).toBeVisible()
    await expect(tips(page)).toHaveAttribute('aria-busy', 'true')
    await expect(kept(page)).toHaveAttribute('aria-busy', 'true')
    await expect(reading(page).locator('.qt-skeleton')).toHaveCount(0)
    const before = {
      h1: (await h1.boundingBox())!.y,
      row: (await row.boundingBox())!.y,
    }
    // Then the rows arrive below, and nothing above them moves.
    await expect(tips(page).getByRole('listitem').first()).toBeVisible()
    await expect(kept(page).getByRole('listitem').first()).toBeVisible()
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
    expect((await h1.boundingBox())!.y).toBe(before.h1)
    expect((await row.boundingBox())!.y).toBe(before.row)
    expect(await shift(page)).toBeLessThanOrEqual(0.05)
  })

  test('while the account loads, a browser with no session token is signed out: no skeletons', async ({
    page,
  }) => {
    await seed(page, [PLACE])
    await page.goto('/shelf?auth=loading')
    await expect(
      reading(page).getByRole('link', { name: /Notes on a borrowed kitchen/ })
    ).toBeVisible()
    await expect(page.locator('.qt-skeleton')).toHaveCount(0)
    await expect(
      page.getByText('Your reading places are saved in this browser.', {
        exact: false,
      })
    ).toBeVisible()
  })
  test('the account failing never hides this browser’s rows, and Try again asks again', async ({
    page,
  }) => {
    await seed(page, [PLACE])
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto('/shelf?auth=signed-in&kept=throw')
    await expect(page.getByText('Your shelf did not load.')).toBeVisible()
    await expect(
      reading(page).getByRole('link', { name: /Notes on a borrowed kitchen/ })
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { level: 1, name: 'Shelf' })
    ).toBeVisible()

    // The account is back: Try again asks again and the rows arrive.
    await page.evaluate(() => {
      ;(window as { __shelfKeptFails?: boolean }).__shelfKeptFails = false
    })
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByText('Your shelf did not load.')).toHaveCount(0)
    await expect(kept(page).getByRole('listitem').first()).toBeVisible()
    await expect(
      reading(page).getByRole('link', { name: /Notes on a borrowed kitchen/ })
    ).toBeVisible()
    // The failure stayed inside the Shelf.
    expect(errors).toEqual([])
  })

  test('landmarks: one main, no banner, one navigation named Main', async ({
    page,
  }) => {
    await page.goto('/shelf')
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(page.getByRole('banner')).toHaveCount(0)
    await expect(page.getByRole('navigation')).toHaveCount(1)
    await expect(
      page.getByRole('navigation', { name: 'Main' }).getByRole('link', {
        name: 'Shelf',
      })
    ).toHaveAttribute('aria-current', 'page')
  })

  test('a long tipped line shows whole words, three lines at most', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/shelf?auth=signed-in&long=1')
    const line = tips(page).locator('.qt-shelf__line').first()
    await expect(line).toBeVisible()
    const at = await line.evaluate((node) => ({
      text: node.textContent ?? '',
      lines:
        node.getBoundingClientRect().height /
        parseFloat(getComputedStyle(node).lineHeight),
    }))
    // The whole line is in the page; the clamp only hides what is past
    // the third line.
    expect(at.text).toContain(
      'on the last page she wrote what it had all been for.'
    )
    expect(at.lines).toBeLessThanOrEqual(3.05)
  })

  test('worst-case text: right to left where it is Arabic, three title lines at most', async ({
    page,
  }) => {
    const LONG_TITLE =
      'Notes from three winters in Szczebrzeszyn: what Aleksandra Wiśniewska-Kowalczyk’s family archive taught me about letters, rivers, the 1997 flood, and the people who kept writing to each other anyway'.slice(
        0,
        200
      )
    await seed(page, [
      {
        ...PLACE,
        articleId: 'placefixture0002',
        href: '/rana/tides',
        title: 'ملاحظات عن المد والجزر في الخليج',
        sentence: 'كتبت هذه الملاحظات في الصيف.',
        updatedAt: PLACE.updatedAt + 2,
      },
      {
        ...PLACE,
        articleId: 'placefixture0003',
        href: '/aleksandra/winters',
        title: LONG_TITLE,
        sentence:
          'The report is at https://web.archive.org/web/20190301000000/northwind-industries-holdings.example.com/press/2019/annual-report-final-v12.pdf and nowhere else.',
        updatedAt: PLACE.updatedAt + 1,
      },
    ])
    await page.setViewportSize({ width: 360, height: 800 })
    await page.goto('/shelf')
    await expect(reading(page).getByRole('listitem')).toHaveCount(2)
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('.qt-shelf__title, .qt-shelf__quote')].map(
        (node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          const text = range.getBoundingClientRect()
          const box = node.getBoundingClientRect()
          const style = getComputedStyle(node)
          return {
            arabic: /[\u0600-\u06FF]/.test(node.textContent ?? ''),
            gap: Math.round(box.right - text.right),
            // Under the last line a title has room for its letters' tails.
            lines:
              (box.height - parseFloat(style.paddingBottom)) /
              parseFloat(style.lineHeight),
          }
        }
      )
    )
    const arabic = rows.filter((row) => row.arabic)
    expect(arabic).toHaveLength(2)
    for (const row of arabic) expect(row.gap).toBeLessThanOrEqual(1)
    for (const row of rows) expect(row.lines).toBeLessThanOrEqual(3.05)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth
      )
    ).toBeLessThanOrEqual(0)
  })

  for (const width of [360, 375, 390]) {
    test(`no horizontal page scroll at ${width} with worst-case text`, async ({
      page,
    }) => {
      await seed(page, [
        {
          ...PLACE,
          title: `${PLACE.title} `.repeat(6),
          sentence: 'Averyveryverylongunbreakablesentencewithnospaces'.repeat(
            3
          ),
        },
      ])
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/shelf?auth=signed-in&long=1')
      await expect(kept(page)).toBeVisible()
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth
        )
      ).toBeLessThanOrEqual(0)
    })
  }
})

test.describe('reading history on this browser', () => {
  test.beforeEach(({}, info) =>
    test.skip(noScript(info.project.name), 'Needs browser storage')
  )
  const open = (page: Page) =>
    page.getByRole('button', { name: 'Clear reading history' })
  const accept = (page: Page) =>
    page.getByRole('button', { name: 'Clear history', exact: true })

  test('the last article was removed. Clear its cookies and pending Undo, including in another tab', async ({
    page,
    context,
  }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.name))
    await seed(page, [PLACE])
    await page.goto('/shelf')
    await page.evaluate(() => {
      document.cookie = 'qt_finished=aaaaaaaaaaaaaaaa; Path=/'
      document.cookie = 'qt_opened=bbbbbbbbbbbbbbbb; Path=/'
      document.cookie = 'preference=dark; Path=/'
      sessionStorage.setItem('quilltip:reading-visits:v1', '[{}]')
      localStorage.setItem('quilltip:reading-progress:v1', '[{}]')
    })
    const second = await context.newPage()
    second.on('pageerror', (error) => errors.push(error.name))
    await second.goto('/shelf')
    await expect(reading(second)).toBeVisible()
    await reading(page)
      .getByRole('button', { name: /^Remove Notes/ })
      .click()
    await expect(page.getByText('Removed from Reading')).toBeVisible()
    await expect(reading(second)).toHaveCount(0)
    await open(second).click()
    await accept(second).click()
    await expect(
      second.getByText('Reading history cleared in this browser.')
    ).toBeVisible()
    await expect(page.getByText('Removed from Reading')).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(reading(page)).toHaveCount(0)
    const left = await page.evaluate(
      (key) => [
        localStorage.getItem(key),
        localStorage.getItem('quilltip:reading-progress:v1'),
        sessionStorage.getItem('quilltip:reading-visits:v1'),
        document.cookie,
      ],
      PLACE_KEY
    )
    expect(left).toEqual([null, null, null, 'preference=dark'])
    expect(errors).toEqual([])
  })

  test('a finished article leaves only a cookie. Cancelling and clearing both work at 200%', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 600 })
    await page.addInitScript(() => {
      document.cookie = 'qt_finished=aaaaaaaaaaaaaaaa; Path=/'
    })
    await page.goto('/shelf')
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await open(page).click()
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(open(page)).toBeFocused()
    expect(await page.evaluate(() => document.cookie)).toContain('qt_finished')
    await open(page).click()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth
      )
    ).toBeLessThanOrEqual(1)
    await accept(page).click()
    await expect(
      page.getByText('Reading history cleared in this browser.')
    ).toBeFocused()
    expect(await page.evaluate(() => document.cookie)).not.toContain(
      'qt_finished'
    )
  })

  test('leaves signed-in tips and kept lines alone and keeps the other exact position on remove', async ({
    page,
  }) => {
    const other = {
      ...PLACE,
      articleId: 'placefixture0002',
      title: 'My other article',
      at: 751,
      gap: 42.5,
    }
    await seed(page, [PLACE, other])
    await page.goto('/shelf?auth=signed-in&tips=ready&kept=ready')
    await expect(tips(page)).toBeVisible()
    await expect(kept(page)).toBeVisible()
    await reading(page)
      .getByRole('button', { name: /^Remove Notes/ })
      .click()
    expect(
      await page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key)!),
        PLACE_KEY
      )
    ).toEqual([other])
    await open(page).click()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(reading(page)).toBeVisible()
    await open(page).click()
    await accept(page).click()
    await expect(reading(page)).toHaveCount(0)
    await expect(tips(page)).toBeVisible()
    await expect(kept(page)).toBeVisible()
    await page.reload()
    await expect(tips(page)).toBeVisible()
    await expect(reading(page)).toHaveCount(0)
    await expect(open(page)).toHaveCount(0)
  })

  test('never claims success while this browser still has a saved position', async ({
    page,
  }) => {
    await seed(page, [PLACE])
    await page.goto('/shelf')
    await expect(reading(page)).toBeVisible()
    await page.evaluate((key) => {
      const remove = Storage.prototype.removeItem
      Storage.prototype.removeItem = function (name) {
        if (name === key) throw new DOMException('Unavailable', 'SecurityError')
        return remove.call(this, name)
      }
    }, PLACE_KEY)
    await open(page).click()
    await accept(page).click()
    await expect(
      page.getByText('Couldn’t confirm', { exact: false })
    ).toBeFocused()
    await expect(
      page.getByText('Reading history cleared in this browser.')
    ).toHaveCount(0)
    await expect(reading(page)).toBeVisible()
  })
})
