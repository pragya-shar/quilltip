import { holdLazyPart } from './helpers/lazyParts'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { expectFocusWraps, expectOpensOnTitle } from './helpers/modalFocus'
import { expectWholeLetters } from './helpers/letterTails'
import { fakeKeyboard } from './helpers/fakeKeyboard'
import { signInPathFromRoutes } from '../lib/routing/signInPath'
import sharp from 'sharp'

// The application shell around the gallery, the sample reading page
// and the shell's own pages (e2e/fixtures/system): the bar or the rail with
// Today, Shelf, Write and the balance; the Pocket over the page; pushed
// screens; the bar stepping aside for the keyboard.

test.skip(
  !process.env.SYSTEM_FIXTURES,
  'Needs the design system fixture server (bun run test:e2e:fixtures --suite system)'
)

const wide = () => (test.info().project.use.viewport?.width ?? 0) >= 1024
const hasTouch = () => Boolean(test.info().project.use.hasTouch)

async function press(target: Locator) {
  if (hasTouch()) await target.tap()
  else await target.click()
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' })

test('one navigation: three places and the balance, as real links', async ({
  page,
}) => {
  await page.goto('/shelf')
  await expect(nav(page)).toHaveCount(1)
  const links = nav(page).getByRole('link')
  await expect(links).toHaveCount(wide() ? 5 : 4)
  await expect(nav(page).getByRole('link', { name: 'Today' })).toHaveAttribute(
    'href',
    '/'
  )
  await expect(nav(page).getByRole('link', { name: 'Write' })).toHaveAttribute(
    'href',
    '/write'
  )
  const shelf = nav(page).getByRole('link', { name: 'Shelf' })
  await expect(shelf).toHaveAttribute('href', '/shelf')
  await expect(shelf).toHaveAttribute('aria-current', 'page')
  const balance = nav(page).getByRole('link', {
    name: 'Balance, 18 dollars 40. Open balance',
  })
  await expect(balance).toHaveAttribute('href', '/pocket')
  await expect(balance).toContainText('$18.40')
  if (wide()) {
    await expect(page.locator('.qt-rail')).toBeVisible()
    await expect(page.locator('.qt-navbar')).toBeHidden()
  } else {
    await expect(page.locator('.qt-navbar')).toBeVisible()
    await expect(page.locator('.qt-rail')).toBeHidden()
    for (const link of await links.all()) {
      const box = await link.boundingBox()
      expect(box!.height).toBeGreaterThanOrEqual(44)
      expect(box!.width).toBeGreaterThanOrEqual(44)
    }
  }
})

test('a tab looks pressed from the touch until its page arrives, and a long press selects and previews nothing', async ({
  page,
}) => {
  test.skip(wide(), 'The phone bar')
  await page.goto('/shelf')
  const current = nav(page).getByRole('link', { name: 'Shelf' })
  const next = nav(page).getByRole('link', { name: 'Today' })
  const ground = (link: typeof next) =>
    link.evaluate((el) => getComputedStyle(el).backgroundColor)
  const pressed = await ground(current)
  expect(await ground(next)).not.toBe(pressed)
  // While its page loads (the link's pending mark), the tab stays pressed.
  await next
    .locator('.qt-nav__pending')
    .evaluate((el) => el.setAttribute('data-pending', 'true'))
  await expect.poll(() => ground(next)).toBe(pressed)
  const style = await next.evaluate((el) => {
    const s = getComputedStyle(el) as CSSStyleDeclaration & {
      webkitUserSelect?: string
    }
    return { select: s.userSelect || s.webkitUserSelect }
  })
  expect(style.select).toBe('none')
})

test('signed out, the balance item reads Sign in', async ({ page }) => {
  await page.goto('/shelf?balance=signed-out')
  const item = nav(page).getByRole('link', { name: 'Sign in' })
  await expect(item).toBeVisible()
  await expect(item).toHaveAttribute('href', signInPathFromRoutes())
})

for (const balance of ['signed-out', 'ready'])
  test(`the bar and the rail show whole letters, balance ${balance}`, async ({
    page,
  }) => {
    await page.goto(`/shelf?balance=${balance}`)
    await expect(nav(page).getByRole('link', { name: 'Today' })).toBeVisible()
    await expectWholeLetters(page)
  })

test('signed out, Sign in is a dark pill, and no line shows beside the bar', async ({
  page,
}) => {
  test.skip(wide(), 'The phone bar')
  await page.goto('/shelf?balance=signed-out')
  const item = nav(page).getByRole('link', { name: 'Sign in' })
  await expect(item).toBeVisible()
  // The action colours, and the word alone.
  const look = await item.evaluate((el) => {
    const probe = document.createElement('span')
    probe.style.backgroundColor = 'var(--qt-action-bg)'
    probe.style.color = 'var(--qt-action-ink)'
    document.body.append(probe)
    const want = getComputedStyle(probe)
    const got = getComputedStyle(el)
    const result = {
      background: got.backgroundColor === want.backgroundColor,
      ink: got.color === want.color,
      icons: el.querySelectorAll('svg').length,
    }
    probe.remove()
    return result
  })
  expect(look).toEqual({ background: true, ink: true, icons: 0 })

  // Text runs behind the bar: beside it there is only paper.
  await page.evaluate(() => {
    const main = document.querySelector('main')!
    const block = document.createElement('div')
    block.style.font = '20px/1.5 serif'
    block.textContent = 'Every line of this page is ink on paper. '.repeat(400)
    main.append(block)
    window.scrollTo(0, 600)
  })
  const bar = (await nav(page).locator('ul').boundingBox())!
  // Clear of the bar's own shadow.
  const width = Math.floor(bar.x - 32)
  expect(width).toBeGreaterThan(0)
  const shot = await page.screenshot({
    clip: { x: 0, y: bar.y, width, height: bar.height },
  })
  const { data, info } = await sharp(shot)
    .raw()
    .toBuffer({ resolveWithObject: true })
  let spread = 0
  for (let at = 0; at < data.length; at += info.channels)
    for (let c = 0; c < 3; c += 1)
      spread = Math.max(spread, Math.abs(data[at + c]! - data[c]!))
  expect(spread).toBeLessThanOrEqual(2)
})

for (const width of [320, 360, 390]) {
  test(`with the root font at 200%, the bar stays on screen (${width} px)`, async ({
    page,
  }) => {
    test.skip(wide(), 'The phone bar')
    await page.setViewportSize({ width, height: 800 })
    for (const state of ['signed-out', 'converted']) {
      await page.goto(`/shelf?balance=${state}`)
      await page.addStyleTag({
        content: 'html { font-size: 200% !important; }',
      })
      const links = nav(page).getByRole('link')
      await expect(links).toHaveCount(4)
      // The places keep their names when they drop to icons.
      for (const name of ['Today', 'Shelf', 'Write'])
        await expect(nav(page).getByRole('link', { name })).toBeVisible()
      await expect(
        nav(page).getByRole('link', {
          name: state === 'signed-out' ? 'Sign in' : /^Balance/,
        })
      ).toBeVisible()
      // Nothing runs wider than the page (a classic scrollbar takes room
      // from the page, not from the bar).
      const { scrollWidth, clientWidth } = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }))
      expect(scrollWidth, state).toBeLessThanOrEqual(clientWidth)
      for (const link of await links.all()) {
        const box = (await link.boundingBox())!
        expect(box.x, state).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, state).toBeLessThanOrEqual(width)
        expect(box.width, state).toBeGreaterThanOrEqual(44)
      }
    }
  })
}

test('the balance opens the Pocket over the page and gives focus back', async ({
  page,
}) => {
  await page.goto('/shelf')
  const item = nav(page).getByRole('link', { name: /^Balance/ })
  await press(item)
  await expect(page).toHaveURL(/\/shelf/)
  const pocket = wide()
    ? page.getByRole('complementary', { name: 'Balance' })
    : page.getByRole('dialog', { name: 'Balance' })
  await expect(pocket).toBeVisible()
  await expect(pocket.locator('.qt-money')).toContainText('$18.40')
  await expect(pocket.getByText('Ready to tip')).toBeVisible()
  await expect(
    pocket.getByText(
      'Quilltip runs on Stellar testnet. Tips have no cash value.'
    )
  ).toBeVisible()
  await expect(pocket.getByRole('heading', { name: 'Balance' })).toBeFocused()
  expect(
    await page.evaluate(
      () => getComputedStyle(document.activeElement as Element).outlineStyle
    )
  ).toBe('none')
  // The page underneath is still there.
  await expect(
    page.getByRole('heading', { level: 1, name: 'Shelf' })
  ).toBeAttached()
  await page.keyboard.press('Escape')
  await expect(pocket).toBeHidden()
  // Back on the item, opened by a tap or a click as well (Safari focuses no
  // pressed link, so the sheet remembers what was pressed).
  await expect(item).toBeFocused()
  await expect(item).toHaveAttribute('aria-expanded', 'false')
})

/** The first family of the reading variable on <html>. */
const readingLead = (page: Page) =>
  page.evaluate(() =>
    getComputedStyle(document.documentElement)
      .getPropertyValue('--qt-face-read')
      .split(',')[0]!
      .trim()
      .replace(/["']/g, '')
  )

/** A client change of path, as a link makes. */
const goTo = (page: Page, path: string) =>
  page.evaluate((to) => {
    history.pushState({}, '', to)
    dispatchEvent(new PopStateEvent('popstate'))
  }, path)

// Loaded when the page is idle, after late fonts on a slow runner too.
const secondNameLoaded = (page: Page) =>
  expect(page.locator('html')).toHaveAttribute(
    'data-reading-faces-loaded',
    /\blatin\b/,
    { timeout: 15_000 }
  )

test('the next page reads in the loaded face under its second name', async ({
  page,
}) => {
  await page.goto('/reading')
  await secondNameLoaded(page)
  // Inside the page view nothing changes.
  expect(await readingLead(page)).toBe('Literata Fixture')
  await goTo(page, '/shelf')
  await expect.poll(() => readingLead(page)).toBe('Literata Fixture Next')
})

test('no face changes at a change of page while a sheet or panel is up', async ({
  page,
}) => {
  test.skip(!wide(), 'The rail, with its balance item, shows from 1024 px')
  await page.goto('/reading')
  await secondNameLoaded(page)
  await press(nav(page).getByRole('link', { name: /^Balance/ }))
  const pocket = page.getByRole('complementary', { name: 'Balance' })
  await expect(pocket).toBeVisible()
  await goTo(page, '/shelf')
  await expect(pocket).toBeHidden()
  expect(await readingLead(page)).toBe('Literata Fixture')
  // The next change, with nothing up.
  await goTo(page, '/reading')
  await expect.poll(() => readingLead(page)).toBe('Literata Fixture Next')
})

/** The first family of a reading variable on <html>. */
const lead = (page: Page, variable: string) =>
  page.evaluate(
    (name) =>
      getComputedStyle(document.documentElement)
        .getPropertyValue(name)
        .split(',')[0]!
        .trim()
        .replace(/["']/g, ''),
    variable
  )

test('a face not yet loaded under its second name keeps its first name', async ({
  page,
}) => {
  // The italic file answers late: its second name is not loaded at the
  // first change of page, the roman's is.
  await page.route('**/fonts/literata-latin-italic.woff2', async (route) => {
    await new Promise((done) => setTimeout(done, 4000))
    await route.continue().catch(() => {})
  })
  await page.goto('/reading', { waitUntil: 'domcontentloaded' })
  await secondNameLoaded(page)
  await expect(page.locator('html')).not.toHaveAttribute(
    'data-reading-faces-loaded',
    /latinItalic/
  )
  await goTo(page, '/shelf')
  await expect
    .poll(() => lead(page, '--qt-face-read'))
    .toBe('Literata Fixture Next')
  expect(await lead(page, '--qt-face-read-italic')).toBe(
    'Literata Fixture Italic'
  )
  // Once it loads, a later change of page switches it.
  await expect(page.locator('html')).toHaveAttribute(
    'data-reading-faces-loaded',
    /latinItalic/,
    { timeout: 15_000 }
  )
  await goTo(page, '/reading')
  await expect
    .poll(() => lead(page, '--qt-face-read-italic'))
    .toBe('Literata Fixture Italic Next')
})

test('the balance figure changing face at a change of page moves no nav item', async ({
  page,
}) => {
  // Every font late: the first view stays in the fallback, the next page
  // reads in Literata.
  await page.route('**/fonts/*.woff2', async (route) => {
    await new Promise((done) => setTimeout(done, 1500))
    await route.continue().catch(() => {})
  })
  await page.goto('/shelf', { waitUntil: 'domcontentloaded' })
  const figure = nav(page).locator('[data-balance]:visible .qt-money')
  await expect(figure).toBeVisible()
  await secondNameLoaded(page)
  const items = () =>
    nav(page)
      .locator('a:visible')
      .evaluateAll((links) =>
        links.map((a) => {
          const r = a.getBoundingClientRect()
          return [r.x, r.y, r.width, r.height].map(Math.round).join(',')
        })
      )
  const before = await items()
  const width = () => figure.evaluate((el) => el.getBoundingClientRect().width)
  const figureBefore = await width()
  await goTo(page, '/pocket')
  await expect
    .poll(() => lead(page, '--qt-face-read'))
    .toBe('Literata Fixture Next')
  expect(await items()).toEqual(before)
  // The figure itself may change width inside its fixed slot.
  test.info().annotations.push({
    type: 'figure width',
    description: `${figureBefore.toFixed(1)} px to ${(await width()).toFixed(1)} px`,
  })
})

/** A surface renames its page inside the view (shell/renameAddress.ts). */
const renameInView = (page: Page, path: string) =>
  page.evaluate((to) => {
    ;(
      window as unknown as { __replaceAddressInView: (url: string) => void }
    ).__replaceAddressInView(to)
  }, path)

const historyNow = (page: Page) =>
  page.evaluate(() => {
    const h = (
      window as unknown as {
        __appHistory: { canGoBack: () => boolean; pages: () => string[] }
      }
    ).__appHistory
    return { canGoBack: h.canGoBack(), pages: h.pages() }
  })

test('an address change inside the view switches no face, and the next page does', async ({
  page,
}) => {
  await page.route('**/fonts/*.woff2', async (route) => {
    await new Promise((done) => setTimeout(done, 1500))
    await route.continue().catch(() => {})
  })
  await page.goto('/reading', { waitUntil: 'domcontentloaded' })
  await secondNameLoaded(page)
  await renameInView(page, '/reading-renamed')
  await expect(page).toHaveURL(/\/reading-renamed$/)
  await page.waitForTimeout(200)
  expect(await lead(page, '--qt-face-read')).toBe('Literata Fixture')
  // A real change of page after it upgrades as usual.
  await goTo(page, '/shelf')
  await expect
    .poll(() => lead(page, '--qt-face-read'))
    .toBe('Literata Fixture Next')
})

test('an address change inside the view keeps the sheet open and the history entry', async ({
  page,
}) => {
  await page.goto('/shelf')
  await press(nav(page).getByRole('link', { name: /^Balance/ }))
  const pocket = wide()
    ? page.getByRole('complementary', { name: 'Balance' })
    : page.getByRole('dialog', { name: 'Balance' })
  await expect(pocket).toBeVisible()
  const before = await historyNow(page)
  await renameInView(page, '/shelf-renamed')
  await expect(page).toHaveURL(/\/shelf-renamed$/)
  await page.waitForTimeout(300)
  await expect(pocket).toBeVisible()
  // The same entry with a new path: back goes where it went before.
  const after = await historyNow(page)
  expect(after.canGoBack).toBe(before.canGoBack)
  expect(after.pages).toEqual([...before.pages.slice(0, -1), '/shelf-renamed'])
})

/** Every text block's place in the page's layout (not on screen). */
/** The sample article ends within one screen at 768 and 1440: more text
 * in the article, before its dock (sticky to the article's end), so a
 * scroll stays clear of the page's end, where the header shows. */
const lengthen = (page: Page) =>
  page.evaluate(() => {
    const dock = document.querySelector('.qt-dock')
    const main = document.querySelector('main')!
    for (let i = 0; i < 12; i += 1) {
      const p = document.createElement('p')
      p.textContent = 'More of the article, for room to scroll. '.repeat(20)
      if (dock) dock.before(p)
      else main.append(p)
    }
  })

const textLayout = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('main p, main h1, main h2')]
      // The text of the page, not the header that slides over it.
      .filter((el) => !el.closest('.qt-pushed__header'))
      .map((el) => {
        let top = 0
        for (
          let n: HTMLElement | null = el;
          n;
          n = n.offsetParent as HTMLElement | null
        )
          top += n.offsetTop
        return top
      })
      .join(',')
  )

const pushedHeader = (page: Page) => page.locator('.qt-pushed__header')
// The header's scroll behavior loads after the page's first load
// (shell/headerOnScroll.ts): the tests scroll once it watches.
async function openReading(page: Page) {
  await page.goto('/reading')
  await expect(pushedHeader(page)).toHaveAttribute('data-watching', '')
  await lengthen(page)
  // Let the longer page settle (two frames) before a wheel: WebKit can drop
  // a wheel that comes before it has drawn the page that grew under it.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done))
      )
  )
}

// A wheel over the page, judged only once the page has scrolled. A wheel
// the engine dropped gets one more, as a reader would give it, and the run
// records it; a page that still did not scroll fails as that. It returns once
// the scroll has ended: WebKit eases a wheel over about 200 ms, and a wheel
// the other way inside that time only shortens it, so the page never turns.
async function wheel(page: Page, dy: number) {
  const scroll = await page.evaluateHandle(() => {
    const state = { ended: false }
    window.addEventListener('scrollend', () => (state.ended = true), {
      once: true,
    })
    return state
  })
  const scrolled = async (from: number) => {
    await expect
      .poll(() => page.evaluate(() => window.scrollY), { timeout: 1500 })
      .not.toBe(from)
    await expect
      .poll(() => scroll.evaluate((state) => state.ended), 'the scroll ends')
      .toBe(true)
  }
  const from = await page.evaluate(() => window.scrollY)
  await page.mouse.wheel(0, dy)
  try {
    await scrolled(from)
    return
  } catch {
    test.info().annotations.push({
      type: 'wheel again',
      description: `the page did not scroll for a wheel of ${dy}; one more`,
    })
  }
  await page.mouse.wheel(0, dy)
  try {
    await scrolled(from)
  } catch {
    throw new Error(`the page did not scroll for two wheels of ${dy}`)
  }
}

test('the pushed header leaves on a scroll down and returns on the reader’s scroll up, moving no text', async ({
  page,
}) => {
  await openReading(page)
  const header = pushedHeader(page)
  await expect(header).toBeVisible()
  const layout = await textLayout(page)
  await page.mouse.move(200, 400)
  await wheel(page, 900)
  await expect(header).toHaveAttribute('data-hidden', '')
  expect(await textLayout(page), 'hiding it').toBe(layout)
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue(
          '--qt-pushed-header-h'
        )
      )
    )
    .toBe('0px')
  // The reader scrolls up a little: it is back, over the page.
  await wheel(page, -120)
  await expect(header).not.toHaveAttribute('data-hidden', '')
  expect(await textLayout(page), 'showing it').toBe(layout)
  const height = (await header.boundingBox())!.height
  const vars = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement)
    return {
      h: parseFloat(style.getPropertyValue('--qt-pushed-header-h')),
      padding: parseFloat(style.scrollPaddingTop),
    }
  })
  // Its exact height, never rounded.
  expect(vars.h).toBeCloseTo(height, 2)
  expect(vars.padding).toBeGreaterThanOrEqual(height)
  // Once its slide back has ended.
  await expect
    .poll(async () => Math.round((await header.boundingBox())!.y))
    .toBe(0)
})

test('in a home-screen app the pushed header stops below the status bar, and hides wholly', async ({
  page,
}) => {
  await openReading(page)
  // A home-screen app on a phone with a notch reports this inset.
  await page.evaluate(() =>
    document.documentElement.style.setProperty('--qt-safe-top', '47px')
  )
  const header = pushedHeader(page)
  await page.mouse.move(200, 400)
  await wheel(page, 900)
  await expect(header).toHaveAttribute('data-hidden', '')
  await expect
    .poll(async () => {
      const box = (await header.boundingBox())!
      return Math.round(box.y + box.height)
    })
    .toBeLessThanOrEqual(0)
  await wheel(page, -120)
  await expect(header).not.toHaveAttribute('data-hidden', '')
  await expect
    .poll(async () => Math.round((await header.boundingBox())!.y))
    .toBe(47)
})

test('the pushed header carries the title only after 140 px of scroll', async ({
  page,
}) => {
  await openReading(page)
  const title = pushedHeader(page).locator('.qt-pushed__title')
  await expect(title).not.toHaveAttribute('data-shown', '')
  await page.mouse.move(200, 400)
  await wheel(page, 400)
  await wheel(page, -60)
  await expect(title).toHaveAttribute('data-shown', '')
  await expect(title).toBeVisible()
})

test('nothing in the pushed header is taller than the hit height, with or without the title', async ({
  page,
}) => {
  // The styles count the hit height from the first paint (shell/shell.css);
  // a taller header would re-aim a landing once its watch runs.
  const fits = () =>
    pushedHeader(page).evaluate((node) => ({
      height: node.getBoundingClientRect().height,
      room: parseFloat(getComputedStyle(node).minBlockSize),
    }))
  await openReading(page)
  const plain = await fits()
  expect(plain.height).toBeCloseTo(plain.room, 2)
  const title = pushedHeader(page).locator('.qt-pushed__title')
  await page.mouse.move(200, 400)
  await wheel(page, 400)
  await wheel(page, -60)
  await expect(title).toHaveAttribute('data-shown', '')
  const titled = await fits()
  expect(titled.height).toBeCloseTo(titled.room, 2)
})

test('a scroll by script never brings the pushed header back', async ({
  page,
}) => {
  await openReading(page)
  const header = pushedHeader(page)
  await page.mouse.move(200, 400)
  await wheel(page, 1200)
  await expect(header).toHaveAttribute('data-hidden', '')
  // Once the reader's gesture has ended: a place restored or an anchor
  // landed, above where the reader is.
  await expect(header).not.toHaveAttribute('data-scrolling', '')
  await page.evaluate(() => window.scrollTo(0, window.scrollY - 400))
  await page.waitForTimeout(400)
  await expect(header).toHaveAttribute('data-hidden', '')
})

test('the way back is reachable by keyboard at any depth', async ({
  page,
  browserName,
}) => {
  await openReading(page)
  const header = pushedHeader(page)
  await page.mouse.move(200, 400)
  await wheel(page, 1500)
  await expect(header).toHaveAttribute('data-hidden', '')
  // Once the wheel's scroll has ended, where the text is.
  await expect(header).not.toHaveAttribute('data-scrolling', '')
  const y = await page.evaluate(() => window.scrollY)
  const textTop = () =>
    page.evaluate(() =>
      Math.round(
        document
          .querySelector('main p:not(.qt-pushed__title)')!
          .getBoundingClientRect().top
      )
    )
  const top = await textTop()
  // From the first control after the header, one step back: the header's
  // last control.
  await page.evaluate(() => {
    const header = document.querySelector('.qt-pushed__header')!
    const next = [
      ...document.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled)'
      ),
    ].find(
      (el) =>
        !header.contains(el) &&
        header.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING
    )!
    next.focus({ preventScroll: true })
  })
  await page.keyboard.press(
    browserName === 'webkit' ? 'Shift+Alt+Tab' : 'Shift+Tab'
  )
  await expect(header).not.toHaveAttribute('data-hidden', '')
  expect(
    await header.evaluate((el) => el.contains(document.activeElement))
  ).toBe(true)
  // In view once the header has slid back in.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const r = document.activeElement!.getBoundingClientRect()
        return r.top >= 0 && r.bottom <= window.innerHeight
      })
    )
    .toBe(true)
  // The text never moved: not at the focus, and not a frame later.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done))
      )
  )
  expect(await page.evaluate(() => window.scrollY), 'no scroll').toBe(y)
  expect(await textTop(), 'the text moved').toBe(top)
})

test('a change of path closes the sheets over the old page', async ({
  page,
}) => {
  test.skip(wide(), 'On a desktop the balance is a panel, not a sheet')
  await page.goto('/shelf')
  await press(nav(page).getByRole('link', { name: /^Balance/ }))
  const pocket = page.getByRole('dialog', { name: 'Balance' })
  await expect(pocket).toBeVisible()
  // A client navigation, as a link inside the sheet would make.
  await page.evaluate(() => {
    history.pushState({}, '', '/')
    dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(pocket).toBeHidden()
})

test('while no amount is known, the item reads Balance, not a figure', async ({
  page,
}) => {
  await page.goto('/shelf?balance=unavailable')
  const item = nav(page).getByRole('link', { name: 'Balance' })
  await expect(item).toHaveText('Balance')
  await expect(item).not.toContainText('$')
})

test('signed out, a registered sign-in sheet opens over the page', async ({
  page,
}) => {
  await page.goto('/shelf?balance=signed-out&signin=sheet')
  await press(nav(page).getByRole('link', { name: 'Sign in' }))
  const sheet = page.getByRole('dialog', { name: 'Sign in to Quilltip' })
  await expect(sheet).toBeVisible()
  await expect(page).toHaveURL(/\/shelf/)
  await expect(
    sheet.getByRole('heading', { name: 'Sign in to Quilltip' })
  ).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
})

test('while a sheet is open the root takes the scrim’s colour for the status bar, and the page stays one scrim deep', async ({
  page,
}) => {
  // iOS Safari colours the band behind the status bar from the root, not
  // from the scrim, so the root takes the scrim over paper. The page's own
  // ground stays paper: under the one scrim it keeps the tone it had, and
  // nothing behind the sheet is darkened twice.
  await page.goto('/shelf?balance=signed-out&signin=sheet')
  const colours = () =>
    page.evaluate(() => {
      const resolve = (value: string) => {
        const probe = document.createElement('div')
        probe.style.backgroundColor = value
        document.body.append(probe)
        const colour = getComputedStyle(probe).backgroundColor
        probe.remove()
        return colour
      }
      // The first painted background behind the page's heading, as the
      // contrast audit finds it.
      let el: Element | null = document.querySelector('main h1')
      let ground = ''
      while (el) {
        const bg = getComputedStyle(el).backgroundColor
        if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
          ground = bg
          break
        }
        el = el.parentElement
      }
      return {
        root: getComputedStyle(document.documentElement).backgroundColor,
        ground,
        groundIsRoot: el === document.documentElement,
        paper: resolve('var(--qt-paper)'),
        scrimPaper: resolve('var(--qt-scrim-paper)'),
      }
    })
  await expect(page.locator('main h1')).toBeVisible()
  const closed = await colours()
  expect(closed.scrimPaper).not.toBe(closed.paper)
  expect(closed.root).toBe(closed.paper)
  expect(closed.ground).toBe(closed.paper)
  await press(nav(page).getByRole('link', { name: 'Sign in' }))
  const sheet = page.getByRole('dialog', { name: 'Sign in to Quilltip' })
  await expect(sheet).toBeVisible()
  const open = await colours()
  expect(open.root).toBe(open.scrimPaper)
  expect(open.groundIsRoot).toBe(false)
  expect(open.ground).toBe(open.paper)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect.poll(async () => (await colours()).root).toBe(closed.paper)
})

for (const [width, height, keyboard] of [
  [390, 844, 336],
  [360, 640, 260],
] as const)
  test(`a sheet with a field stays above the keyboard (${width} by ${height})`, async ({
    page,
  }) => {
    test.skip(wide(), 'Phone widths')
    await page.setViewportSize({ width, height })
    const setKeyboard = await fakeKeyboard(page)
    await page.goto('/shelf?balance=signed-out&signin=sheet')
    await expect(page.locator('main h1')).toBeVisible()
    await lengthen(page)
    await page.evaluate(() => window.scrollTo(0, 200))
    const scrolled = await page.evaluate(() => window.scrollY)
    expect(scrolled, 'the page scrolls').toBe(200)
    await press(nav(page).getByRole('link', { name: 'Sign in' }))
    const sheet = page.getByRole('dialog', { name: 'Sign in to Quilltip' })
    await expect(sheet).toBeVisible()
    const field = sheet.getByLabel('Password')
    await field.focus()
    await setKeyboard(keyboard)
    const visible = height - keyboard
    const inView = async (name: string, locator: Locator) => {
      await expect
        .poll(
          async () => {
            const box = (await locator.boundingBox())!
            return box.y >= 0 && box.y + box.height <= visible
          },
          { message: `${name} inside the visible area (0 to ${visible} px)` }
        )
        .toBe(true)
    }
    await inView('the focused field', field)
    await inView(
      'the primary action',
      sheet.getByRole('button', { name: 'Sign in' })
    )
    await inView(
      'the other way in',
      sheet.getByRole('button', { name: 'Create an account' })
    )
    // The sheet's surface reaches on under the bars the browser floats over
    // the keyboard: no page shows between the sheet and the keyboard.
    await expect
      .poll(() =>
        sheet.evaluate((dialog) =>
          Math.round(dialog.getBoundingClientRect().bottom)
        )
      )
      .toBe(height)
    expect(
      await sheet.locator('.qt-modal__panel').evaluate((panel) => {
        const below = getComputedStyle(panel, '::after')
        return { content: below.content, height: below.height }
      })
    ).toEqual({ content: '""', height: `${keyboard}px` })
    await expect(field).toBeFocused()
    expect(await page.evaluate(() => window.scrollY), 'the page behind').toBe(
      scrolled
    )
    // The keyboard closes: the sheet is back at the bottom.
    await setKeyboard(0)
    await expect
      .poll(async () => {
        const panel = (await sheet.locator('.qt-modal__panel').boundingBox())!
        return Math.round(panel.y + panel.height)
      })
      .toBe(height)
  })

test('on a phone on its side, a sheet takes the whole visible area and keeps its field in view above the keyboard (844 by 390)', async ({
  page,
}) => {
  test.skip(wide(), 'Phone widths')
  const [width, height, keyboard] = [844, 390, 210]
  await page.setViewportSize({ width, height })
  const setKeyboard = await fakeKeyboard(page)
  await page.goto('/shelf?balance=signed-out&signin=sheet')
  await press(nav(page).getByRole('link', { name: 'Sign in' }))
  const sheet = page.getByRole('dialog', { name: 'Sign in to Quilltip' })
  await expect(sheet).toBeVisible()
  const field = sheet.getByLabel('Password')
  await field.focus()
  await setKeyboard(keyboard)
  const visible = height - keyboard
  const inView = async (name: string, locator: Locator) => {
    await expect
      .poll(
        async () => {
          const box = (await locator.boundingBox())!
          return box.y >= 0 && box.y + box.height <= visible
        },
        { message: `${name} inside the visible area (0 to ${visible} px)` }
      )
      .toBe(true)
  }
  await inView('the focused field', field)
  // The body cannot hold the field under the head: the sheet takes the
  // whole visible area, down to the keyboard, and scrolls as one, head
  // included.
  await expect(sheet).toHaveAttribute('data-whole', '')
  await expect
    .poll(async () => {
      const panel = (await sheet.locator('.qt-modal__panel').boundingBox())!
      return Math.round(panel.y + panel.height)
    })
    .toBe(visible)
  expect(
    await sheet
      .locator('.qt-modal__panel')
      .evaluate((panel) => panel.scrollHeight > panel.clientHeight)
  ).toBe(true)
  await expect(field).toBeFocused()
  // A field with nothing kept around it stays where the reader scrolled
  // it, while in view: the next viewport event or focus moves nothing.
  const email = sheet.getByLabel('Email')
  await email.focus()
  await expect(sheet).toHaveAttribute('data-whole', '')
  await inView('the email field', email)
  const panel = sheet.locator('.qt-modal__panel')
  const scrolled = await panel.evaluate((node) => {
    const own = document
      .activeElement!.closest('.qt-field')!
      .getBoundingClientRect()
    const box = node.getBoundingClientRect()
    const above = Math.floor(own.top - box.top) - 17
    const below = Math.floor(box.bottom - own.bottom) - 17
    const step =
      above >= below
        ? Math.min(
            24,
            above,
            node.scrollHeight - node.clientHeight - node.scrollTop
          )
        : -Math.min(24, below, node.scrollTop)
    node.scrollTop += step
    return { step, top: node.scrollTop }
  })
  expect(Math.abs(scrolled.step)).toBeGreaterThan(0)
  await page.evaluate(() =>
    window.visualViewport!.dispatchEvent(new Event('resize'))
  )
  await email.evaluate((input) =>
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  )
  expect(await panel.evaluate((node) => node.scrollTop)).toBe(scrolled.top)
  // The keyboard goes: the sheet is a sheet again.
  await setKeyboard(0)
  await expect(sheet).not.toHaveAttribute('data-whole', '')
  await expect(sheet.getByRole('heading', { level: 2 })).toBeInViewport()
})

test('a declared sheet opens before its code has loaded, then fills in', async ({
  page,
}) => {
  await page.goto('/sheets')
  await press(page.getByRole('button', { name: 'Open the lazy sheet' }))
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet).toBeVisible()
  await expect(
    sheet.getByRole('heading', { name: 'Add money to tip $3' })
  ).toBeFocused()
  await expect(sheet.getByText('Loaded on demand for $3.')).toBeVisible()
  await expect(sheet.locator('[aria-busy="true"]')).toHaveCount(0)
  await press(sheet.getByRole('button', { name: 'Done' }))
  await expect(sheet).toBeHidden()
})

test('Back closes the Balance sheet and keeps the page where it was', async ({
  page,
}) => {
  test.skip(wide(), 'The Balance is a panel on a desktop')
  await page.goto('/shelf')
  await expect(page.locator('main h1')).toBeVisible()
  await page.evaluate(() => {
    const main = document.querySelector('main')!
    const block = document.createElement('div')
    block.style.height = '3000px'
    main.append(block)
    window.scrollTo(0, 449)
  })
  const at = () => page.evaluate(() => Math.round(window.scrollY))
  const start = await at()
  await press(nav(page).getByRole('link', { name: /^Balance/ }))
  const sheet = page.getByRole('dialog', { name: 'Balance' })
  await expect(sheet).toBeVisible()
  await page.goBack()
  await expect(sheet).toBeHidden()
  await expect(page).toHaveURL(/\/shelf$/)
  expect(await at()).toBe(start)
})

test('a sheet closed by its own control leaves no entry for Back', async ({
  page,
}) => {
  test.skip(wide(), 'The Balance is a panel on a desktop')
  await page.goto('/sheets')
  await page.goto('/shelf')
  await press(nav(page).getByRole('link', { name: /^Balance/ }))
  const sheet = page.getByRole('dialog', { name: 'Balance' })
  await expect(sheet).toBeVisible()
  await press(sheet.getByRole('button', { name: 'Close' }))
  await expect(sheet).toBeHidden()
  await page.goBack()
  await expect(page).toHaveURL(/\/sheets$/)
})

test('Back closes a sheet over a sheet, then the one under it', async ({
  page,
}) => {
  await page.goto('/sheets')
  await press(page.getByRole('button', { name: 'Open the lazy sheet' }))
  const outer = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(outer.getByText('Loaded on demand for $3.')).toBeVisible()
  await press(outer.getByRole('button', { name: 'Open another sheet' }))
  const inner = page.getByRole('dialog', { name: 'A sheet over a sheet' })
  await expect(inner.getByText('Loaded on demand.')).toBeVisible()
  await page.goBack()
  await expect(inner).toBeHidden()
  await expect(outer).toBeVisible()
  await page.goBack()
  await expect(outer).toBeHidden()
  await expect(page).toHaveURL(/\/sheets$/)
})

test('a sheet closed by an action that leaves the page: Back returns to the page under it', async ({
  page,
}) => {
  await page.goto('/sheets')
  await press(page.getByRole('button', { name: 'Open the lazy sheet' }))
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet.getByText('Loaded on demand for $3.')).toBeVisible()
  await press(sheet.getByRole('button', { name: 'Go to the Shelf' }))
  await expect(page).toHaveURL(/\/shelf$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/sheets$/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Open the lazy sheet' })
  ).toBeVisible()
})

test('a sheet opened and closed quickly, again and again, keeps one entry', async ({
  page,
}) => {
  await page.goto('/shelf')
  await page.goto('/sheets')
  const length = () => page.evaluate(() => window.history.length)
  const before = await length()
  const opener = page.getByRole('button', { name: 'Open the lazy sheet' })
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  const lengths: number[] = []
  for (let i = 0; i < 3; i += 1) {
    await opener.focus()
    await page.keyboard.press('Enter')
    await expect(sheet).toBeVisible()
    lengths.push(await length())
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
  }
  expect(lengths).toEqual([before + 1, before + 1, before + 1])
  // Closed: one Back leaves the page.
  await page.goBack()
  await expect(page).toHaveURL(/\/shelf$/)
})

test('Forward after a sheet closed by Back reopens nothing', async ({
  page,
}) => {
  await page.goto('/sheets')
  await press(page.getByRole('button', { name: 'Open the lazy sheet' }))
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet.getByText('Loaded on demand for $3.')).toBeVisible()
  await page.goBack()
  await expect(sheet).toBeHidden()
  await page.goForward()
  // A step with nothing to show: it lands back on the page.
  await expect
    .poll(() => page.evaluate(() => window.history.state?.qtModal ?? 0))
    .toBe(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).toHaveURL(/\/sheets$/)
})

test('a page back from the cache with a sheet open closes it, and one Back leaves', async ({
  page,
}) => {
  await page.goto('/shelf')
  await page.goto('/sheets')
  await press(page.getByRole('button', { name: 'Open the lazy sheet' }))
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet.getByText('Loaded on demand for $3.')).toBeVisible()
  // What the browser fires when it restores the page from its cache.
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true })
    )
  )
  await expect(sheet).toBeHidden()
  await page.goBack()
  await expect(page).toHaveURL(/\/shelf$/)
})

/** The modal depth and closed mark of the entry the browser is on; null
 * while a page is loading. */
const entry = (page: Page) =>
  page
    .evaluate(() => ({
      depth: (window.history.state?.qtModal as number | undefined) ?? 0,
      closed: window.history.state?.qtModalClosed === true,
    }))
    .catch(() => null)

test('a page reloaded on a sheet’s entry shows no sheet and marks the entry closed; one Back steps off it', async ({
  page,
}) => {
  await page.goto('/shelf')
  await page.goto('/sheets')
  await press(page.getByRole('button', { name: 'Open the lazy sheet' }))
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet.getByText('Loaded on demand for $3.')).toBeVisible()
  expect(await entry(page)).toEqual({ depth: 1, closed: false })
  await page.reload()
  await expect(
    page.getByRole('button', { name: 'Open the lazy sheet' })
  ).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(() => entry(page)).toEqual({ depth: 1, closed: true })
  await page.goBack()
  // A page's entry: the page under the sheet or the one before it, as the
  // engine takes the step (no sheet in either).
  await expect.poll(() => entry(page)).toEqual({ depth: 0, closed: false })
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('two fast Backs close a sheet over a sheet, then the one under it, and stay on the page', async ({
  page,
}) => {
  await page.goto('/shelf')
  await page.goto('/sheets')
  await press(page.getByRole('button', { name: 'Open the lazy sheet' }))
  const outer = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(outer.getByText('Loaded on demand for $3.')).toBeVisible()
  await press(outer.getByRole('button', { name: 'Open another sheet' }))
  const inner = page.getByRole('dialog', { name: 'A sheet over a sheet' })
  await expect(inner.getByText('Loaded on demand.')).toBeVisible()
  // The second Back in the next task, before the first has landed.
  await page.evaluate(() => {
    window.history.back()
    setTimeout(() => window.history.back(), 0)
  })
  await expect(inner).toBeHidden()
  await expect(outer).toBeHidden()
  await expect.poll(() => entry(page)).toEqual({ depth: 0, closed: false })
  await expect(page).toHaveURL(/\/sheets$/)
  // Nothing steps on after them.
  await page.waitForTimeout(500)
  await expect(page).toHaveURL(/\/sheets$/)
  expect(await entry(page)).toEqual({ depth: 0, closed: false })
})

test('Back closes a sheet that changed its own steps, not one step', async ({
  page,
}) => {
  await page.goto('/sheets')
  await press(page.getByRole('button', { name: 'Open the lazy sheet' }))
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet.getByText('Step 1')).toBeVisible()
  await press(sheet.getByRole('button', { name: 'Next step' }))
  await press(sheet.getByRole('button', { name: 'Next step' }))
  await expect(sheet.getByText('Step 3')).toBeVisible()
  await page.goBack()
  await expect(sheet).toBeHidden()
  await expect(page).toHaveURL(/\/sheets$/)
})

test('while a first open waits for its code, the control looks pressed; past the wait the placeholder shows', async ({
  page,
}) => {
  await page.goto('/sheets')
  const opener = page.getByRole('button', { name: 'Open the lazy sheet' })
  // Recorded by order, not by a time window: the mark set (with the style
  // it gives), the mark removed, and the sheet opened.
  await opener.evaluate((el) => {
    const w = window as unknown as { __events: string[] }
    w.__events = []
    new MutationObserver(() => {
      if (el.hasAttribute('data-opening')) {
        // The pressed style itself, not a frame of its transition.
        const button = el as HTMLElement
        button.style.transition = 'none'
        const transform = getComputedStyle(button).transform
        button.style.transition = ''
        w.__events.push(`set ${transform}`)
      } else w.__events.push('removed')
    }).observe(el, { attributes: true, attributeFilter: ['data-opening'] })
    new MutationObserver(() => {
      if (
        document.querySelector('dialog[open]') &&
        !w.__events.includes('open')
      )
        w.__events.push('open')
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open'],
    })
  })
  await press(opener)
  // The demo sheet's code takes 400 ms: past the 200 ms wait the sheet
  // draws with its placeholder, then fills in.
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet.getByText('Loaded on demand for $3.')).toBeVisible()
  const events = await page.evaluate(
    () => (window as unknown as { __events: string[] }).__events
  )
  expect(events[0]).toMatch(/^set matrix/)
  expect(events[0]).not.toBe('set none')
  expect(events.slice(1)).toEqual(['removed', 'open'])
  await expect(opener).not.toHaveAttribute('data-opening')
})

test('while a first open waits for its code, a pointer press on the page does nothing; a key press still works', async ({
  page,
}) => {
  await page.goto('/sheets')
  // Another control on the page, beside the opener.
  await page.evaluate(() => {
    const w = window as unknown as { __elsewhere: number }
    w.__elsewhere = 0
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'Elsewhere'
    button.dataset.fixture = 'elsewhere'
    button.addEventListener('click', () => (w.__elsewhere += 1))
    ;(document.querySelector('main') ?? document.body).append(button)
  })
  await press(page.getByRole('button', { name: 'Open the lazy sheet' }))
  // The demo sheet's code takes 400 ms: the page waits up to 200 ms with
  // nothing over it. Both presses land in the same task, inside the wait.
  const during = await page.evaluate(() => {
    const w = window as unknown as { __elsewhere: number }
    const button = document.querySelector<HTMLElement>(
      '[data-fixture="elsewhere"]'
    )!
    const waiting = !document.querySelector('dialog[open]')
    // A pointer press: a tap or a click gives a click count.
    button.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    )
    const afterPointer = w.__elsewhere
    // A keyboard or assistive press: no count and no pointer.
    button.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
    )
    return { waiting, afterPointer, afterKey: w.__elsewhere }
  })
  expect(during).toEqual({ waiting: true, afterPointer: 0, afterKey: 1 })
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet.getByText('Loaded on demand for $3.')).toBeVisible()
})

test('a sheet whose code fails to load says so and tries again', async ({
  page,
}) => {
  await page.goto('/sheets')
  await press(
    page.getByRole('button', { name: 'Open the sheet that fails once' })
  )
  const sheet = page.getByRole('dialog', { name: 'Withdraw' })
  await expect(sheet.getByText('This did not load')).toBeVisible()
  await sheet.getByRole('button', { name: 'Try again' }).focus()
  await page.keyboard.press('Enter')
  await expect(sheet.getByText('Loaded on demand.')).toBeVisible()
  // Try again went with the notice: focus is on the sheet's title.
  await expect(sheet.getByRole('heading', { name: 'Withdraw' })).toBeFocused()
})

test('when auth hides the balance link that has focus, focus moves to the one shown', async ({
  page,
}) => {
  // The page arrives with a marker, and takes it away with its own first
  // answer, signed out. Only then does the test set its own.
  await page.route(/\/shelf\?balance=signed-out$/, async (route) => {
    const response = await route.fetch()
    const body = await response.text()
    expect(body).toContain('<html lang="en">')
    await route.fulfill({
      response,
      body: body.replace('<html', '<html data-session="held"'),
    })
  })
  await page.goto('/shelf?balance=signed-out')
  await expect(page.locator('html')).not.toHaveAttribute('data-session')
  const signIn = nav(page).getByRole('link', { name: 'Sign in' })
  await signIn.focus()
  // Auth answers: the session marker shows the other link.
  await page.evaluate(() => {
    document.documentElement.dataset.session = 'held'
  })
  await expect(nav(page).getByRole('link', { name: /^Balance/ })).toBeFocused()
})

test('a converted balance reads about, and every state keeps the slot width', async ({
  page,
}) => {
  await page.goto('/shelf?balance=converted')
  const item = nav(page).getByRole('link', {
    name: 'Balance, about 18 dollars 40. Open balance',
  })
  await expect(item).toContainText('≈')
  await expect(item).toContainText('$18')
  const widths: number[] = []
  for (const state of [
    'converted',
    'ready',
    'loading',
    'unavailable',
    'signed-out',
  ]) {
    await page.goto(`/shelf?balance=${state}`)
    const slot = nav(page).locator('.qt-balance-slot:visible')
    await expect(slot).toBeVisible()
    // Read once it holds still: the item may swap its link as auth answers.
    let width = 0
    await expect(async () => {
      const box = await slot.boundingBox()
      expect(box).not.toBeNull()
      width = Math.round(box!.width)
    }).toPass()
    widths.push(width)
  }
  expect(new Set(widths).size).toBe(1)
})

test('choosing an amount in the docked tip bar moves neither the page nor the bar', async ({
  page,
}) => {
  await page.goto('/reading')
  const dock = page.locator('.qt-dock')
  await expect(dock).toBeVisible()
  await lengthen(page)
  await page.evaluate(() => window.scrollTo(0, 900))
  await page.waitForTimeout(200)
  const at = () => page.evaluate(() => Math.round(window.scrollY))
  const start = await at()
  expect(start).toBeGreaterThan(0)
  const before = await dock.boundingBox()
  // Raw input at the control's centre: Playwright's own scroll before a
  // press moves a page under a sticky dock, and that is not the product's.
  const box = (await dock
    .locator('label')
    .filter({ hasText: '$2' })
    .boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  if (hasTouch()) await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)
  await expect(dock.locator('.qt-tip__button')).toHaveText('Tip Tomás $2')
  expect(await at()).toBe(start)
  expect(await dock.boundingBox()).toEqual(before)
})

for (const width of [360, 390]) {
  test(`a toast never covers the docked tip bar (${width} px)`, async ({
    page,
  }) => {
    test.skip(wide(), 'Phone widths')
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/reading')
    const dock = page.locator('.qt-dock')
    await press(dock.getByRole('button', { name: /^Tip Tomás/ }))
    const toast = page
      .locator('.qt-toast')
      .filter({ hasText: 'You tipped Tomás' })
    await expect(toast).toBeVisible()
    const a = (await toast.boundingBox())!
    const b = (await dock.boundingBox())!
    const overlap =
      a.x < b.x + b.width &&
      b.x < a.x + a.width &&
      a.y < b.y + b.height &&
      b.y < a.y + a.height
    expect(
      overlap,
      `toast ${JSON.stringify(a)} dock ${JSON.stringify(b)}`
    ).toBe(false)
  })
}

// A phone on its side (844 by 390) has the least visible area of all.
for (const [width, height, keyboard] of [
  [390, 844, 338],
  [320, 568, 227],
  [844, 390, 210],
] as const)
  test(`a toast sits above the keyboard, and above the tip bar once it closes (${width} by ${height})`, async ({
    page,
  }) => {
    test.skip(wide(), 'Phone widths')
    await page.setViewportSize({ width, height })
    const setKeyboard = await fakeKeyboard(page)
    await page.goto('/reading')
    const dock = page.locator('.qt-dock')
    await press(dock.getByRole('button', { name: /^Tip Tomás/ }))
    const toast = page
      .locator('.qt-toast')
      .filter({ hasText: 'You tipped Tomás' })
    await expect(toast).toBeVisible()
    await setKeyboard(keyboard)
    const visible = height - keyboard
    await expect
      .poll(
        async () => {
          const box = (await toast.boundingBox())!
          return box.y >= 0 && box.y + box.height <= visible
        },
        { message: `the toast inside the visible area (0 to ${visible} px)` }
      )
      .toBe(true)
    // The tip bar stays at the foot, under the keyboard: it never rises
    // into the little that is visible.
    expect((await dock.boundingBox())!.y).toBeGreaterThanOrEqual(visible)
    await setKeyboard(0)
    await expect
      .poll(async () => {
        const a = (await toast.boundingBox())!
        const b = (await dock.boundingBox())!
        return a.y + a.height <= b.y
      })
      .toBe(true)
  })

test('when the balance code fails to load, the overlay says so and the page stays', async ({
  page,
}) => {
  await page.goto('/shelf?pocket=fail')
  await press(nav(page).getByRole('link', { name: /^Balance/ }))
  const pocket = wide()
    ? page.getByRole('complementary', { name: 'Balance' })
    : page.getByRole('dialog', { name: 'Balance' })
  await expect(pocket.getByText('This did not load')).toBeVisible()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Shelf' })
  ).toBeAttached()
  await page.evaluate(() => {
    ;(window as unknown as { __pocketLoads: boolean }).__pocketLoads = true
  })
  await press(pocket.getByRole('button', { name: 'Try again' }))
  await expect(pocket.getByText('Ready to tip')).toBeVisible()
})

test('the Pocket page, for links and for no script', async ({ page }) => {
  await page.goto('/pocket')
  await expect(
    page.getByRole('heading', { level: 1, name: 'Balance' })
  ).toBeVisible()
  await expect(page.getByText('Ready to tip')).toBeVisible()
  if (!wide()) await expect(page.locator('.qt-navbar')).toBeHidden()
})

test('a pushed screen hides the phone bar, keeps a way back, and does not animate on arrival', async ({
  page,
}) => {
  await page.goto('/reading')
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'What my grandmother’s ledger taught me about money',
    })
  ).toBeVisible()
  await expect(page.locator('.qt-navbar')).toBeHidden()
  await expect(page.locator('.qt-pushed')).not.toHaveAttribute(
    'data-arrived',
    /.*/
  )
  await expect(
    page.getByRole('link', { name: 'Back to reading' })
  ).toHaveAttribute('href', '/')
  await expect(
    page.getByRole('link', { name: 'Read more articles' })
  ).toHaveAttribute('href', '/articles')
})

for (const [width, height] of [
  [390, 844],
  [320, 568],
] as const)
  test(`a pushed screen reached by a link slides in with its fixed bars at the foot and nothing wider than the screen (${width} px)`, async ({
    page,
  }) => {
    test.skip(wide(), 'Phone widths')
    await page.setViewportSize({ width, height })
    await page.goto('/reading')
    // The page draws its screen a moment after the load event.
    await expect(page.locator('.qt-pushed')).toBeVisible()
    // A fixed bar in the screen, as the editor's toolbar is; then the
    // screen arrives as it does after a link inside the app.
    const slide = await page.evaluate(() => {
      const screen = document.querySelector<HTMLElement>('.qt-pushed')!
      const bar = document.createElement('div')
      bar.style.cssText =
        'position: fixed; inset-inline: 0; bottom: 0; height: 40px'
      screen.append(bar)
      screen.setAttribute('data-arrived', '')
      const animations = screen.getAnimations()
      const frames: {
        left: number
        bottom: number
        scrolls: number
        client: number
        viewport: number
      }[] = []
      // Held at ten places along the slide and at its end, however few
      // frames a busy machine draws.
      for (let step = 0; step <= 10; step++) {
        for (const animation of animations) {
          animation.pause()
          const { endTime } = animation.effect!.getComputedTiming()
          animation.currentTime = (Number(endTime) * step) / 10
        }
        frames.push({
          left: screen.getBoundingClientRect().left,
          bottom: Math.round(bar.getBoundingClientRect().bottom),
          // A classic scrollbar takes its width from the client width,
          // not from the viewport: the page fits when nothing scrolls
          // sideways inside the client width.
          scrolls: document.documentElement.scrollWidth,
          client: document.documentElement.clientWidth,
          viewport: window.innerWidth,
        })
      }
      return frames
    })
    expect(slide[0]!.left, 'the screen slides in').toBeGreaterThan(
      slide[10]!.left
    )
    for (const frame of slide) {
      expect(frame.bottom, 'the fixed bar at the foot of the screen').toBe(
        height
      )
      expect(
        frame.scrolls,
        'the page no wider than the screen'
      ).toBeLessThanOrEqual(frame.client)
      expect(frame.client).toBeLessThanOrEqual(frame.viewport)
    }
  })

// Safari's page zoom narrows the page in CSS pixels: a 390 pt screen at
// 150% is 260 px wide, at 200% 195 px; a 402 pt screen at 250% is 161 px,
// where the bar takes three rows.
for (const width of [260, 195, 161]) {
  test(`zoomed in, every item keeps its own target and none overlaps (${width} px)`, async ({
    page,
  }) => {
    test.skip(wide(), 'The phone bar')
    await page.setViewportSize({ width, height: 640 })
    for (const state of ['signed-out', 'converted']) {
      await page.goto(`/shelf?balance=${state}`)
      const links = nav(page).getByRole('link')
      await expect(links).toHaveCount(4)
      // The page's own width: a classic scrollbar takes its room from it.
      const client = await page.evaluate(
        () => document.documentElement.clientWidth
      )
      expect(client, state).toBeLessThanOrEqual(width)
      const boxes = []
      for (const link of await links.all()) {
        await expect(link, state).toBeVisible()
        const box = (await link.boundingBox())!
        expect(box.width, state).toBeGreaterThanOrEqual(44)
        expect(box.height, state).toBeGreaterThanOrEqual(44)
        expect(box.x, state).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, state).toBeLessThanOrEqual(client)
        boxes.push(box)
      }
      for (const [i, a] of boxes.entries())
        for (const b of boxes.slice(i + 1)) {
          const apart =
            a.x + a.width <= b.x + 0.5 ||
            b.x + b.width <= a.x + 0.5 ||
            a.y + a.height <= b.y + 0.5 ||
            b.y + b.height <= a.y + 0.5
          expect(apart, `${state}: two items overlap`).toBe(true)
        }
      // Each place answers a press at its own centre.
      for (const name of ['Today', 'Shelf', 'Write']) {
        const link = nav(page).getByRole('link', { name })
        const box = (await link.boundingBox())!
        const hit = await page.evaluate(
          ([x, y]) =>
            document.elementFromPoint(x!, y!)?.closest('a')?.textContent ??
            null,
          [box.x + box.width / 2, box.y + box.height / 2]
        )
        expect(hit, `${state}: ${name}`).toContain(name)
      }
      // The bar stays within the page's room for it.
      const bar = (await page
        .locator('.qt-navbar .qt-navbar__list')
        .boundingBox())!
      const room = await page.evaluate(() =>
        parseFloat(
          getComputedStyle(document.querySelector('.qt-shell__main')!)
            .paddingBottom
        )
      )
      expect(640 - bar.y, state).toBeLessThanOrEqual(room)
    }
  })

  test(`zoomed in, a toast and a focused field stay clear of the bar's rows (${width} px)`, async ({
    page,
  }) => {
    test.skip(wide(), 'The phone bar')
    await page.setViewportSize({ width, height: 640 })
    await page.goto('/')
    const bar = (await page
      .locator('.qt-navbar .qt-navbar__list')
      .boundingBox())!
    // The room a focused field scrolls clear of.
    const room = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom)
    )
    expect(room).toBeGreaterThanOrEqual(640 - bar.y)
    await page
      .locator('.qt-gallery__specimen', { hasText: 'Toasts' })
      .getByRole('button', { name: 'Info' })
      .click()
    const toast = page.locator('.qt-toast').filter({ hasText: 'Link copied' })
    await expect(toast).toBeVisible()
    const box = (await toast.boundingBox())!
    expect(
      box.y + box.height,
      `toast ${JSON.stringify(box)} bar ${JSON.stringify(bar)}`
    ).toBeLessThanOrEqual(bar.y)
  })
}

test('the phone bar sits above the content, never over the last line', async ({
  page,
}) => {
  test.skip(wide(), 'Phone and tablet')
  await page.goto('/')
  // The page draws itself after its load: before that it has no end to
  // scroll to.
  const section = page.locator('.qt-gallery__section').last()
  await expect(section).toBeVisible()
  await page.evaluate(async () => {
    await document.fonts.ready
    window.scrollTo(0, document.body.scrollHeight)
  })
  const bar = await page.locator('.qt-navbar .qt-navbar__list').boundingBox()
  const last = await section.boundingBox()
  expect(last!.y + last!.height).toBeLessThanOrEqual(bar!.y)
})

test('the phone bar steps aside while the keyboard is up', async ({ page }) => {
  test.skip(!hasTouch() || wide(), 'Touch phones and tablets')
  await page.goto('/')
  const bar = page.locator('.qt-navbar')
  await expect(bar).toBeVisible()
  await page.getByRole('textbox', { name: 'Name on your tips' }).tap()
  await expect(bar).toBeHidden()
  // A checkbox raises no keyboard: the bar stays.
  await page.getByText('Refuse the next tip').tap()
  await expect(bar).toBeVisible()
})

test('the skip link moves focus to the content', async ({
  page,
  browserName,
}) => {
  await page.goto('/')
  // The fixture renders in the browser: the link is there to take the key.
  await expect(page.locator('.qt-shell')).toBeVisible()
  // WebKit, like Safari, includes links in the Tab order only with Option.
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  await page.keyboard.press('Enter')
  await expect(page.locator('#content')).toBeFocused()
})

test('every sheet: title first, focus wraps, Escape and Close return it', async ({
  page,
}) => {
  // The balance, as a sheet on a phone.
  if (!wide()) {
    await page.goto('/shelf')
    const item = nav(page).getByRole('link', { name: /^Balance/ })
    await item.focus()
    await page.keyboard.press('Enter')
    const pocket = page.getByRole('dialog', { name: 'Balance' })
    await expectOpensOnTitle(pocket)
    await expectFocusWraps(page, pocket)
    await page.keyboard.press('Escape')
    await expect(pocket).toBeHidden()
    await expect(item).toBeFocused()
  }

  // A sheet that loads on demand: still on its title once its body arrives.
  await page.goto('/sheets')
  const opener = page.getByRole('button', { name: 'Open the lazy sheet' })
  await opener.focus()
  await page.keyboard.press('Enter')
  const lazy = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(lazy.getByText('Loaded on demand for $3.')).toBeVisible()
  await expectOpensOnTitle(lazy)
  await expectFocusWraps(page, lazy)
  await lazy.getByRole('button', { name: 'Close' }).focus()
  await page.keyboard.press('Enter')
  await expect(lazy).toBeHidden()
  await expect(opener).toBeFocused()
})

test('with its opener gone, a closed sheet gives focus to the page, never the body', async ({
  page,
}) => {
  await page.goto('/sheets')
  await page.getByRole('button', { name: 'Open, and the opener goes' }).focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'The opener is gone' })
  await expectOpensOnTitle(sheet)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.id ?? ''))
    .toBe('content')
})

test('a sheet that goes while the page moves focus leaves focus there', async ({
  page,
}) => {
  await page.goto('/sheets')
  const opener = page.getByRole('button', {
    name: 'Open, then the page moves on',
  })
  await opener.focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'The page moves on' })
  await expectOpensOnTitle(sheet)
  await sheet.getByRole('button', { name: 'Go on' }).focus()
  await page.keyboard.press('Enter')
  await expect(sheet).toHaveCount(0)
  await page.waitForTimeout(400) // past the sheet's exit
  await expect(
    page.getByRole('button', { name: 'Where the page went' })
  ).toBeFocused()
})

test('while auth loads with a held token, the Balance item opens the balance', async ({
  page,
}) => {
  await page.goto('/shelf?balance=auth-loading')
  await page.evaluate(() =>
    localStorage.setItem('__convexAuthJWT_test', 'held')
  )
  await page.reload()
  // The fixture runs no pre-paint script, so the word on the item is not
  // the point here: where it goes, and what a press does, are.
  const item = nav(page).locator('[data-balance]:visible')
  await expect(item).toHaveAttribute('href', '/pocket')
  await press(item)
  // Over the page, not off to the sign-in page.
  await expect(page).toHaveURL(/\/shelf\?balance=auth-loading$/)
  const pocket = wide()
    ? page.getByRole('complementary', { name: 'Balance' })
    : page.getByRole('dialog', { name: 'Balance' })
  await expect(pocket).toBeVisible()
})

test('while auth loads with no token, the item is still the way to sign in', async ({
  page,
}) => {
  await page.goto('/shelf?balance=auth-loading')
  const item = nav(page).locator('[data-balance]:visible')
  await expect(item).toHaveAttribute('href', /\/(login|signin)/)
})

test('a sheet opened before the sheet layer has loaded opens, takes focus and gives it back', async ({
  page,
}) => {
  // The sheet layer's file held back, so the press comes before it.
  await holdLazyPart(page, 'SheetLayer')
  await page.goto('/sheets')
  const opener = page.getByRole('button', { name: 'Open the lazy sheet' })
  await opener.focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet).toBeVisible({ timeout: 6000 })
  await expect(
    sheet.getByRole('heading', { name: 'Add money to tip $3' })
  ).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(opener).toBeFocused()
})

test('a sheet layer that does not load answers the press with Try again', async ({
  page,
}) => {
  // The sheet layer's file arrives only after a press on Try again: every
  // load the page asks for by itself fails, before the press or after it.
  const pressed = () =>
    page.evaluate(() => '__triedAgain' in window).catch(() => false)
  await holdLazyPart(page, 'SheetLayer', { dropUntil: pressed })
  await page.goto('/sheets')
  await page.evaluate(() =>
    document.addEventListener(
      'click',
      (event) => {
        if ((event.target as Element).closest('.qt-sheet-unloaded button'))
          Object.assign(window, { __triedAgain: true })
      },
      true
    )
  )
  await page.getByRole('button', { name: 'Open the lazy sheet' }).click()
  const again = page
    .getByRole('alert')
    .filter({ hasText: 'This did not load.' })
    .getByRole('button', { name: 'Try again' })
  await expect(again).toBeVisible({ timeout: 12000 })
  await expect(again).toBeFocused()
  const sheet = page.getByRole('dialog', { name: 'Add money to tip $3' })
  await expect(sheet).toHaveCount(0)
  await again.click()
  await expect(sheet).toBeVisible({ timeout: 6000 })
})
