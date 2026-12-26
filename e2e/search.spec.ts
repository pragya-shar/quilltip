import { expect, test, type Page } from '@playwright/test'
import { fakeKeyboard } from './helpers/fakeKeyboard'
import { expectWholeLetters } from './helpers/letterTails'

// Search (`/search?q=…`) on its fixture server: the real components,
// rendered on the server and hydrated in the real shell. Fixture results:
// "lamp" finds two articles, "no" two writers, "al" a writer and an
// article, "zebra" nothing; `backend=down` fails the server read,
// `live=down` every live read, and `latency` delays each live answer (ms).

const noScript = (name: string) => name.endsWith('-no-script')
const field = (page: Page) =>
  page.getByRole('searchbox', { name: 'Search writers and articles' })
const results = (page: Page) =>
  page.getByRole('region', { name: 'Articles' }).getByRole('listitem')
/** A touch screen: focus outside a tap opens no keyboard there. */
/** A touch-only screen: no pointer that could type at once. */
const coarse = (page: Page) =>
  page.evaluate(() => !matchMedia('(any-pointer: fine)').matches)

test.describe('with no script', () => {
  test.beforeEach(({}, info) => {
    test.skip(!noScript(info.project.name), 'Runs with JavaScript off')
  })

  test('the form is a plain GET: Enter loads the results page', async ({
    page,
  }) => {
    await page.goto('/search')
    await field(page).fill('lamp')
    await field(page).press('Enter')
    await expect(page).toHaveURL(/\/search\?q=lamp$/)
    await expect(results(page)).toHaveCount(2)
    await expect(
      page.getByRole('link', { name: 'Read more: The Lamp on Orchard Street' })
    ).toHaveAttribute('href', '/fixture-writer/the-lamp-on-orchard-street')
  })

  test('the first response holds the results for the query', async ({
    request,
  }) => {
    const html = await (await request.get('/search?q=light')).text()
    expect(html).toContain('The last keeper of the Ras al-Hadd light')
    expect(html).not.toContain('<template id="B:')
  })
})

test.describe('with script', () => {
  test.beforeEach(({}, info) => {
    test.skip(noScript(info.project.name), 'Runs with JavaScript on')
  })

  test('empty: the field, focused where a keyboard is at hand, a hint, and no placeholder lists', async ({
    page,
  }) => {
    await page.goto('/search')
    // Hydrated: the field's focus on arrival has run.
    await page.waitForFunction(() => {
      const input = document.querySelector('input[type="search"]')
      return (
        !!input && Object.keys(input).some((key) => key.startsWith('__react'))
      )
    })
    // On a touch screen the field waits for the tap, which brings the
    // keyboard: a focus ring with no keyboard asks for a second tap.
    if (await coarse(page)) await expect(field(page)).not.toBeFocused()
    else await expect(field(page)).toBeFocused()
    await expect(page.getByText('Find a writer or an article.')).toBeVisible()
    await expect(page.getByRole('region', { name: 'Articles' })).toHaveCount(0)
    await expect(
      page.getByRole('link', { name: 'Back to Today' })
    ).toHaveAttribute('href', '/')
  })

  test('no title in the results loses the tail of a letter', async ({
    page,
  }) => {
    await page.goto('/search?q=light')
    await expect(results(page)).toHaveCount(1)
    await expectWholeLetters(page)
  })

  test('by keyboard: type, Enter, then Tab reaches the results', async ({
    page,
  }) => {
    // WebKit's Tab skips links unless Alt is held, as Safari's own setting.
    const tab =
      page.context().browser()?.browserType().name() === 'webkit'
        ? 'Alt+Tab'
        : 'Tab'
    await page.goto('/search')
    if (await coarse(page)) await field(page).focus()
    await expect(field(page)).toBeFocused()
    await page.keyboard.type('light')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/search\?q=light$/)
    await expect(field(page)).not.toBeFocused()
    await expect(field(page)).toHaveValue('light')
    await expect(results(page)).toHaveCount(1)
    await field(page).focus()
    await page.keyboard.press(tab)
    await expect(
      page.getByRole('button', { name: 'Clear search' })
    ).toBeFocused()
    await page.keyboard.press(tab)
    await expect(
      page.getByRole('link', {
        name: 'Read more: The last keeper of the Ras al-Hadd light',
      })
    ).toBeFocused()
  })

  test('results follow the field as it is typed, with no page load', async ({
    page,
  }) => {
    await page.goto('/search')
    await page.evaluate(() => ((window as { __same?: number }).__same = 1))
    await field(page).pressSequentially('no', { delay: 30 })
    const writers = page.getByRole('region', { name: 'Writers' })
    await expect(writers.getByRole('link')).toHaveText([
      'Noor Haddad',
      'Noah Brooks',
    ])
    await expect(writers.getByRole('link').first()).toHaveAttribute(
      'href',
      '/noor'
    )
    await expect(page).toHaveURL(/\/search\?q=no$/)
    expect(
      await page.evaluate(() => (window as { __same?: number }).__same)
    ).toBe(1)
    // Heard once the results settle (the shell's toast region is a status
    // too, so the count is found by its words).
    await expect(
      page.getByRole('status').filter({ hasText: 'writers' })
    ).toHaveText('2 writers, 1 article for “no”')
  })

  test('the last results stay until the next ones arrive', async ({ page }) => {
    await page.goto('/search?q=light&latency=700')
    await expect(results(page)).toHaveCount(1)
    await field(page).fill('lamp')
    // Still the earlier result, marked busy, never an empty page between.
    await expect(page.locator('.qt-search__results')).toHaveAttribute(
      'aria-busy',
      'true'
    )
    await expect(results(page)).toHaveCount(1)
    await expect(results(page)).toHaveCount(2)
    await expect(page.locator('.qt-search__results')).not.toHaveAttribute(
      'aria-busy',
      'true'
    )
  })

  test('writers come first; headings show only when both kinds are found', async ({
    page,
  }) => {
    await page.goto('/search?q=al')
    const headings = page.getByRole('heading', { level: 2 })
    await expect(headings).toHaveText(['Writers', 'Articles'])
    await expect(headings.first()).not.toHaveClass(/qt-visually-hidden/)
    await page.goto('/search?q=noo')
    await expect(page.getByRole('region', { name: 'Writers' })).toHaveCount(1)
    // One kind alone: the region keeps its name, its heading is not drawn.
    await expect(
      page.getByRole('heading', { level: 2, name: 'Writers' })
    ).toHaveClass(/qt-visually-hidden/)
  })

  test('back to a page drawn before the query was typed: the field and results come from the address', async ({
    page,
  }) => {
    await page.goto('/search?q=lamp&drawn=empty')
    await expect(field(page)).toHaveValue('lamp')
    await expect(results(page)).toHaveCount(2)
    await expect(page).toHaveURL(/\/search\?q=lamp$/)
  })

  test('Clear search empties the field and keeps the keyboard', async ({
    page,
  }) => {
    await page.goto('/search?q=lamp')
    await page.getByRole('button', { name: 'Clear search' }).click()
    await expect(field(page)).toHaveValue('')
    await expect(field(page)).toBeFocused()
    await expect(page.getByText('Find a writer or an article.')).toBeVisible()
    await expect(page).toHaveURL(/\/search$/)
  })

  test('a live read that fails says so; the page stays', async ({ page }) => {
    await page.goto('/search?q=noo&live=down')
    await expect(
      page.getByRole('heading', {
        name: 'Search could not be loaded right now.',
      })
    ).toBeVisible()
    await expect(field(page)).toHaveValue('noo')
    await expect(
      page.getByRole('status').filter({ hasText: 'Search is unavailable' })
    ).toHaveCount(1)
  })

  test('one letter sends nothing; the second sends the search', async ({
    page,
  }) => {
    await page.goto('/search')
    await field(page).pressSequentially('n')
    await page.waitForTimeout(400)
    await expect(page.getByText('Find a writer or an article.')).toBeVisible()
    await expect(page).toHaveURL(/\/search$/)
    await field(page).pressSequentially('o')
    await expect(
      page.getByRole('region', { name: 'Writers' }).getByRole('link').first()
    ).toBeVisible()
    await expect(page).toHaveURL(/\/search\?q=no$/)
  })

  for (const [q, shows] of [
    ['n', 'Noor Haddad'],
    ['李', '李'],
  ] as const)
    test(`a one-character query in the address keeps its results (${q})`, async ({
      page,
    }) => {
      await page.goto(`/search?q=${encodeURIComponent(q)}`)
      const writers = page.getByRole('region', { name: 'Writers' })
      await expect(writers.getByRole('link', { name: shows })).toBeVisible()
      // After hydration, and the live answer, it is still there.
      await page.waitForTimeout(400)
      await expect(writers.getByRole('link', { name: shows })).toBeVisible()
      await expect(field(page)).toHaveValue(q)
      expect(new URL(page.url()).searchParams.get('q')).toBe(q)
    })

  test('a backend still building its index says so, not "Nothing for"', async ({
    page,
  }) => {
    await page.goto('/search?q=zebra&index=building')
    await expect(
      page.getByRole('heading', { level: 2, name: 'Search is not ready yet.' })
    ).toBeVisible()
    await expect(page.getByText(/Nothing for/)).toHaveCount(0)
  })

  test('a tap anywhere on a result opens the article', async ({ page }) => {
    await page.goto('/search?q=light')
    const box = (await results(page).first().boundingBox())!
    // The wait is for the navigation itself, bound by the test's time, not
    // by an assertion's 5 s: a loaded machine can take longer to open it.
    await Promise.all([
      page.waitForURL(/\/noor\/ras-al-hadd$/),
      page.mouse.click(box.x + box.width / 2, box.y + box.height - 12),
    ])
  })

  test('nothing found says so, with the query as text', async ({ page }) => {
    await page.goto('/search?q=zebra')
    await expect(
      page.getByRole('heading', { level: 2, name: 'Nothing for “zebra”.' })
    ).toBeVisible()
    await expect(page.getByRole('region', { name: 'Articles' })).toHaveCount(0)
  })

  test('a read that fails says so and offers to try the same search again', async ({
    page,
  }) => {
    // Live reads fail too, so no live answer can replace the failed state
    // before the test reads it.
    await page.goto('/search?q=lamp&backend=down&live=down')
    await expect(
      page.getByRole('heading', {
        name: 'Search could not be loaded right now.',
      })
    ).toBeVisible()
    await expect(page.getByRole('link', { name: 'Try again' })).toHaveAttribute(
      'href',
      '/search?q=lamp'
    )
  })

  test('a hostile query is text everywhere: no markup, no script', async ({
    page,
  }) => {
    const hostile = '"><img src=x onerror="window.__ran=1">zebra'
    await page.goto(`/search?q=${encodeURIComponent(hostile)}`)
    await expect(field(page)).toHaveValue(hostile)
    await expect(
      page.getByRole('heading', { level: 2, name: `Nothing for “${hostile}”.` })
    ).toBeVisible()
    expect(await page.locator('main img').count()).toBe(0)
    expect(
      await page.evaluate(() => (window as { __ran?: number }).__ran)
    ).toBeUndefined()
  })

  test('worst-case text: right to left where it is Arabic, clamped titles, no page scroll', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await page.goto('/search?q=worst')
    await expect(results(page)).toHaveCount(2)
    const rows = await page.evaluate(() =>
      [
        ...document.querySelectorAll('.qt-search__clamp, .qt-search__first'),
      ].map((node) => {
        const range = document.createRange()
        range.selectNodeContents(node)
        const text = range.getBoundingClientRect()
        const box = node.getBoundingClientRect()
        const style = getComputedStyle(node)
        return {
          title: node.classList.contains('qt-search__clamp'),
          arabic: /[\u0600-\u06FF]/.test(node.textContent ?? ''),
          gap: Math.round(box.right - text.right),
          // Under the last line a title has room for its letters' tails.
          lines:
            (box.height - parseFloat(style.paddingBottom)) /
            parseFloat(style.lineHeight),
        }
      })
    )
    const arabic = rows.filter((row) => row.arabic)
    expect(arabic).toHaveLength(2)
    for (const row of arabic) expect(row.gap).toBeLessThanOrEqual(1)
    for (const row of rows)
      expect(row.lines).toBeLessThanOrEqual(row.title ? 3.05 : 2.05)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth
      )
    ).toBeLessThanOrEqual(0)
  })

  // The keyboard on a phone on its side (844 by 390): iOS leaves a 4 px
  // strip (measured in Safari 27.2); the Android height is a plausible
  // keyboard, not measured. A touch screen (as the phone projects already
  // emulate): only a coarse primary pointer counts an on-screen keyboard.
  test.describe('on a touch screen', () => {
    test.use({ hasTouch: true })
    for (const [model, keyboard] of [
      ['ios', 386],
      ['android', 240],
    ] as const) {
      test(`after the keyboard (${model}), the field comes back unless the reader scrolled or left (844 by 390)`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 844, height: 390 })
        const setKeyboard = await fakeKeyboard(page, model)
        await page.goto('/search?q=lamp')
        await expect(results(page)).toHaveCount(2)
        // Room to scroll the results well past the field.
        await page.evaluate(() => {
          document.body.style.paddingBottom = '1200px'
        })
        const form = page.locator('.qt-search__form')
        const formTop = () =>
          form.evaluate((node) => node.getBoundingClientRect().top)
        const scrollY = () => page.evaluate(() => window.scrollY)
        const focusStill = () =>
          field(page).evaluate((node) => node.focus({ preventScroll: true }))
        // Focus; the keyboard opens and the browser moves the page 10 px past
        // the field's top; the reader acts; then Done.
        const typeThenDone = async (
          reader: (() => Promise<unknown>) | null
        ): Promise<number> => {
          await setKeyboard(0)
          await page.evaluate(() => window.scrollTo(0, 0))
          // A focus that scrolls nothing: WebKit's own reveal of a focused
          // field comes late and could land after the scroll below. The
          // browser's move to the field is that scroll.
          await focusStill()
          await setKeyboard(keyboard)
          const top = await form.evaluate(
            (node) => node.getBoundingClientRect().top + window.scrollY
          )
          await page.evaluate(
            (to) => window.scrollTo(0, to),
            Math.round(top) + 10
          )
          if (reader) await reader()
          const y = await scrollY()
          await field(page).blur()
          await setKeyboard(0)
          return y
        }
        const touch = (by: number) => () =>
          page.evaluate((px) => {
            window.dispatchEvent(new Event('touchstart'))
            window.dispatchEvent(new Event('touchmove'))
            window.scrollBy(0, px)
            window.dispatchEvent(new Event('touchmove'))
            window.dispatchEvent(new Event('touchend'))
          }, by)
        const press = (selector: string) => () =>
          page.evaluate((css) => {
            const target = document.querySelector(css)
            if (!target) throw new Error(`no ${css}`)
            target.dispatchEvent(
              new PointerEvent('pointerdown', { bubbles: true })
            )
          }, selector)
        const settles = async (y: number) => {
          await page.waitForTimeout(700)
          expect(await scrollY()).toBe(y)
        }

        // The reader scrolled the results with the keyboard up: no jump.
        await settles(await typeThenDone(touch(600)))
        // The reader tapped a result or Back: the page does not scroll first.
        await settles(await typeThenDone(press('.qt-search__results a[href]')))
        await settles(
          await typeThenDone(press('a[aria-label="Back to Today"]'))
        )
        // A touch that left the page where it was (3 px), or none at all: the
        // field the browser left just above the top edge comes back.
        for (const reader of [touch(3), null]) {
          await typeThenDone(reader)
          await expect.poll(formTop).toBeGreaterThanOrEqual(0)
        }
      })
    }
  })

  // A desktop: the phone projects emulate touch, so this one turns it off;
  // the primary pointer is then fine.
  test.describe('on a desktop', () => {
    test.use({ hasTouch: false, isMobile: false })
    test('with no on-screen keyboard, leaving the field moves nothing (844 wide)', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 844, height: 390 })
      await page.goto('/search?q=lamp')
      await expect(results(page)).toHaveCount(2)
      await page.evaluate(() => {
        document.body.style.paddingBottom = '1200px'
      })
      // Focus, scroll as a scrollbar does (no touch, no wheel), then the
      // field loses focus: the page stays at 600. Then the same with the
      // window made 300 px shorter while the field has focus (a resize, a
      // docked panel): more than a keyboard's drop, and no keyboard.
      for (const shorter of [0, 300]) {
        await page.setViewportSize({ width: 844, height: 690 })
        await page.evaluate(() => window.scrollTo(0, 0))
        await field(page).evaluate((node) =>
          node.focus({ preventScroll: true })
        )
        if (shorter)
          await page.setViewportSize({ width: 844, height: 690 - shorter })
        await page.evaluate(() => window.scrollTo(0, 600))
        // The field loses focus (a click on a blank area; WebKit without
        // touch keeps the focus on such a click, so blur it directly).
        await field(page).blur()
        await expect(field(page)).not.toBeFocused()
        await page.waitForTimeout(700)
        expect(await page.evaluate(() => window.scrollY)).toBe(600)
      }
    })
  })

  test('a long query is cut to 100 characters', async ({ page }) => {
    await page.goto(`/search?q=${'lamp'.repeat(80)}`)
    expect((await field(page).inputValue()).length).toBe(100)
  })

  test('landmarks: one main with a search region; a pushed screen has no bar', async ({
    page,
  }) => {
    await page.goto('/search?q=lamp')
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(page.getByRole('search')).toHaveCount(1)
    await expect(page.getByRole('banner')).toHaveCount(0)
    await expect(page.getByRole('navigation')).toHaveCount(0)
  })

  for (const width of [360, 375, 390]) {
    test(`no horizontal page scroll at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(`/search?q=${'Unbreakablewordwithoutspaces'.repeat(3)}`)
      await expect(page.getByRole('heading', { level: 2 })).toBeVisible()
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth
        )
      ).toBeLessThanOrEqual(0)
    })
  }
})
