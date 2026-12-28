import { expect, test, type Page } from '@playwright/test'
import { expectWholeLetters } from './helpers/letterTails'
import { pastTheEdge } from './helpers/systemAudit'
import { FONTS, setInAWideFont, unreadableWords } from './helpers/wideFont'

// Today (`/`) on its fixture server: the real components, rendered on the
// server and hydrated, in the real application shell. The session and
// the rows' queries are stand-ins that answer after a delay; what the browser
// keeps is its real storage. The production route itself (no script, first response,
// redirects, CSP) is e2e/today-app.spec.ts.

const TITLE = 'The Lamp on Orchard Street'
const TESTNET = 'Quilltip runs on Stellar testnet. Tips have no cash value.'
const SENTENCE =
  'The lamp on Orchard Street came on every evening at a quarter past six'
const PLACE = {
  articleId: 'placefixture0001',
  href: '/noor/notes-on-a-borrowed-kitchen#s-12',
  title: 'Notes on a borrowed kitchen',
  sentence: 'Every kitchen has a drawer that is not yours to open.',
  percent: 0.46,
  updatedAt: 2,
}
const FINISHED = {
  articleId: 'donefixture0001',
  href: '/ama/a-city-that-sleeps-at-noon',
  title: 'A city that sleeps at noon',
  percent: 1,
  updatedAt: 1,
  finished: true,
}

type Seed = {
  token?: boolean
  places?: object[]
  /** What the last visit of the fixture's person left. */
  memory?: {
    draft?: boolean
    latest?: string
    tips?: boolean
    /** Only `true` in a record from before it kept the time. */
    thanks?: boolean | { at: number; tip: string | null }
  }
  /** Articles this browser opened (the article view's cookie). */
  opened?: string
  /** The newest tip this writer saw in Balance here. */
  seen?: number
  /** The newest thanks Today showed this reader here. */
  thanksSeen?: number
}

/** Browser storage as a returning person left it, before any page script. */
async function seed(
  page: Page,
  { token, places, memory, opened, seen, thanksSeen }: Seed
) {
  await page.addInitScript(
    ({ token, places, memory, opened, seen, thanksSeen }) => {
      // Only the first load of the test: later loads keep what the page wrote.
      if (sessionStorage.getItem('seeded')) return
      sessionStorage.setItem('seeded', '1')
      if (token) localStorage.setItem('__convexAuthJWT_fixture', 'token')
      if (places)
        localStorage.setItem(
          'quilltip:reading-position:v2',
          JSON.stringify(places)
        )
      if (memory)
        localStorage.setItem(
          'quilltip:today-rows:v1',
          JSON.stringify({ account: 'reader1', ...memory })
        )
      if (seen)
        localStorage.setItem(
          'quilltip:tips-seen:v1',
          JSON.stringify({ reader1: seen })
        )
      if (thanksSeen)
        localStorage.setItem(
          'quilltip:thanks-seen:v1',
          JSON.stringify({ reader1: thanksSeen })
        )
      if (opened) document.cookie = `qt_opened=${opened}; path=/`
    },
    { token, places, memory, opened, seen, thanksSeen }
  )
}

/**
 * Records where the title is when the document is first parsed, and every
 * layout shift (where the engine reports them), from before the first paint.
 */
async function watchShifts(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __shift: number; __firstTop?: number }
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
      // WebKit reports no layout shifts; the title's position is checked.
    }
    document.addEventListener('DOMContentLoaded', () => {
      w.__firstTop = document
        .querySelector('#today-title')
        ?.getBoundingClientRect().top
    })
  })
}

const titleTop = (page: Page) =>
  page.evaluate(
    () => document.querySelector('#today-title')!.getBoundingClientRect().top
  )
const firstTop = (page: Page) =>
  page.evaluate(() => (window as unknown as { __firstTop: number }).__firstTop)
const shift = (page: Page) =>
  page.evaluate(() => (window as unknown as { __shift: number }).__shift)

const place = (page: Page) => page.getByRole('link', { name: /^Your place: / })
const draft = (page: Page) => page.getByRole('link', { name: /^Your draft: / })
const latest = (page: Page) => page.getByRole('link', { name: /^Latest from / })
/** Waits for the page's script, so a label is the hydrated one. */
const hydrated = (page: Page) =>
  expect(page.locator('html')).toHaveAttribute('data-fixture-hydrated', '')
/** The space held for the signed-in person's row, with nothing to show in
 * it: the same box, undrawn, and nothing to read. */
const ownSpaceKept = async (page: Page) => {
  const slot = page.locator('.qt-today__slot[data-slot="own"]')
  await expect(slot).toHaveAttribute('data-quiet', 'true')
  await expect(slot).toHaveAttribute('aria-hidden', 'true')
  expect(
    await slot.evaluate((el) => {
      const style = getComputedStyle(el)
      const { height } = el.getBoundingClientRect()
      return [height, style.backgroundColor, style.borderBottomColor]
    })
  ).toEqual([48, 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'])
  await expect(
    page.getByText('Writing you can tip, down to the sentence.')
  ).toBeHidden()
}
/** The next visit holds nothing. */
const nextVisitFree = async (page: Page) => {
  await page.reload()
  await ownSpaceFree(page)
  await hydrated(page)
}
/** The session is over: the auth library takes the stored token away when
 * the server refuses to renew it. The fixture has no library to do so. */
const sessionEnds = (page: Page) =>
  page.evaluate(() => localStorage.removeItem('__convexAuthJWT_fixture'))
/** No space is held for the signed-in person's row. */
const ownSpaceFree = (page: Page) =>
  expect(page.locator('html')).not.toHaveAttribute('data-today-own', /.*/)
const still = async (page: Page) => {
  expect(await titleTop(page)).toBe(await firstTop(page))
  expect(await shift(page)).toBe(0)
}
const LATEST_ID = 'latestfixture0001'
/** The writer's tips row (the Balance item is outside main). */
const tips = (page: Page) =>
  page.getByRole('main').getByRole('link', { name: /Open balance$/ })
/** When the fixture's newest tip came (state.ts, TIPS_AT). */
const TIPS_AT = Date.UTC(2026, 10, 28, 7)
/** The sentence that tip was for (state.ts, TIPPED_LINE). */
const TIPPED_LINE = 'The rye keeps the shape of the wind for an hour.'

test.describe('first visit, signed out', () => {
  test('opens on the article: title, byline, a sentence, Read more', async ({
    page,
  }) => {
    // Tall enough for the whole opening with any fonts: at 844 it fits by
    // about 20 px, and a platform with wider fallback fonts shows a shorter
    // cut (checked in "a phone too short for the whole opening").
    await page.setViewportSize({ width: 390, height: 1000 })
    await page.goto('/')
    const opening = page.getByRole('article')
    await expect(
      opening.getByRole('heading', { level: 1, name: TITLE })
    ).toBeVisible()
    await expect(
      opening.getByRole('link', { name: 'Fixture Writer' })
    ).toHaveAttribute('href', '/fixture-writer')
    await expect(opening.getByText(SENTENCE)).toBeVisible()
    await expect(
      opening.getByRole('link', { name: `Read more: ${TITLE}`, exact: true })
    ).toHaveAttribute(
      'href',
      // The article's top, not the paragraph where the opening stopped.
      '/fixture-writer/the-lamp-on-orchard-street'
    )
    await expect(
      page.getByText('Writing you can tip, down to the sentence.')
    ).toBeVisible()
    // The first line in small capitals (Prose's lead-in), and the time left
    // beside Read more.
    await expect(opening.locator('.qt-prose[data-lead-in]')).toHaveCount(1)
    await expect(
      opening.getByText(/^\d+ min left$/).filter({ visible: true })
    ).toBeVisible()
    // Every line the opening shows is clear: only the next words, where Read
    // more continues, fade into it, hidden from screen readers.
    await expect(opening.locator('.qt-today__prose')).toHaveCSS(
      'mask-image',
      'none'
    )
    const peek = opening.locator('.qt-today__peek').filter({ visible: true })
    await expect(peek).toHaveAttribute('aria-hidden', 'true')
    await expect(peek).toHaveText(/^That changed on the evening it did not/)
    // The balance item says Sign in; no rows, nothing reserved.
    await expect(
      page.getByRole('link', { name: 'Sign in' }).first()
    ).toBeVisible()
    await expect(place(page)).toHaveCount(0)
    await expect(draft(page)).toHaveCount(0)
    expect(
      await page.evaluate(() => [
        document.documentElement.hasAttribute('data-today-place'),
        document.documentElement.hasAttribute('data-today-own'),
      ])
    ).toEqual([false, false])
  })

  test('landmarks: one main, no banner, one navigation named Main', async ({
    page,
  }) => {
    await page.goto('/')
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(page.getByRole('banner')).toHaveCount(0)
    await expect(page.getByRole('navigation')).toHaveCount(1)
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
  })

  test('nothing covers or animates the text before it is readable', async ({
    page,
  }) => {
    await page.goto('/')
    await page.waitForLoadState('load')
    const result = await page.evaluate(() => {
      const today = document.querySelector('.qt-today')!
      const h1 = document.querySelector('#today-title')!
      const box = h1.getBoundingClientRect()
      const hit = document.elementFromPoint(
        box.left + Math.min(box.width / 2, 40),
        box.top + box.height / 2
      )
      return {
        animating: document.getAnimations().filter((a) => {
          const target = (a.effect as KeyframeEffect | null)?.target
          return target instanceof Node && today.contains(target)
        }).length,
        opacity: getComputedStyle(h1).opacity,
        covered: !(hit && h1.contains(hit)),
        dialogs: document.querySelectorAll('dialog[open], [aria-modal="true"]')
          .length,
        scrollLocked: getComputedStyle(document.body).overflow === 'hidden',
      }
    })
    expect(result).toEqual({
      animating: 0,
      opacity: '1',
      covered: false,
      dialogs: 0,
      scrollLocked: false,
    })
  })

  test('More to read is a list that ends; a tap anywhere on an item opens it', async ({
    page,
  }) => {
    await page.goto('/')
    const more = page.getByRole('region', { name: 'More to read' })
    const items = more.getByRole('listitem')
    await expect(items).toHaveCount(12)
    await expect(
      page.getByText('You are up to date. New writing arrives through the day.')
    ).toBeVisible()
    const link = items.first().getByRole('link', { name: /^Read more: / })
    const href = await link.getAttribute('href')
    expect(href).toMatch(/^\/fixture-writer\/fixture-article-\d+$/)
    // A real tap on the title, which the link's box covers.
    const title = items.first().getByRole('heading', { level: 3 })
    await title.scrollIntoViewIfNeeded()
    const box = (await title.boundingBox())!
    await page.touchscreen.tap(box.x + 20, box.y + box.height / 2)
    await expect(page).toHaveURL(new RegExp(`${href}$`))
  })
})

for (const [font, wideFont] of FONTS)
  test(`in large text and ${font}, Search, the account and every button stay on the page and say all their words`, async ({
    page,
  }) => {
    for (const [query, words] of [
      ['auth=signed-in&latest=some&draft=some', 'Read more'],
      ['data=empty', 'Write the first article'],
    ] as const) {
      await seed(page, { token: query.startsWith('auth') })
      await page.goto(`/?${query}`)
      await hydrated(page)
      if (wideFont) await setInAWideFont(page)
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%'
      })
      const button = page.locator('.qt-button', { hasText: words }).first()
      await expect(button).toBeVisible()
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 })
        const at = `${query} at ${width}`
        expect(await pastTheEdge(page), at).toEqual([])
        expect(
          await unreadableWords(page.locator('.qt-today__top')),
          at
        ).toEqual([])
        expect(await unreadableWords(button), at).toEqual([])
      }
    }
  })

test('More to read shows each first sentence in two lines at most', async ({
  page,
}) => {
  // Worst-case text at the narrowest phone: every excerpt still stops at two
  // lines, and its whole sentence stays in the page for screen readers.
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/?data=long')
  const excerpts = page.locator('.qt-today__item-first')
  await expect(excerpts.first()).toBeVisible()
  const lines = await excerpts.evaluateAll((nodes) =>
    nodes.map((node) => {
      const style = getComputedStyle(node)
      return {
        lines:
          node.getBoundingClientRect().height / parseFloat(style.lineHeight),
        clipped: node.scrollHeight > node.clientHeight,
      }
    })
  )
  expect(lines.length).toBeGreaterThan(0)
  for (const item of lines) expect(item.lines).toBeLessThanOrEqual(2.05)
  // The long text is clipped, not dropped: the sentence is all there.
  expect(lines.some((item) => item.clipped)).toBe(true)
  await expect(excerpts.first()).toHaveText(/^Unbreakable/)
})

test('no title or label loses the tail of a letter', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.qt-today__clamp').first()).toBeVisible()
  await expectWholeLetters(page)
  // The opening's title stops at three lines on a small phone.
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/?title=long')
  await expect(page.locator('html')).toHaveAttribute('data-today-fit', '3')
  await expectWholeLetters(page)
})

test('worst-case text: right to left where it is Arabic, three title lines at most in the list', async ({
  page,
}) => {
  // Tall enough for the whole opening, so no paragraph is held back.
  await page.setViewportSize({ width: 360, height: 2000 })
  await page.goto('/?data=worst')
  await expect(page.locator('.qt-today__prose > p').first()).toBeVisible()
  // An Arabic title, excerpt and paragraph run right to left: their text
  // ends at the right edge of its block, and the full stop is at its end.
  const rightToLeft = await page.evaluate(() => {
    const arabic = /[\u0600-\u06FF]/
    const blocks = [
      ...document.querySelectorAll(
        '.qt-today__prose > p, .qt-today__clamp, .qt-today__item-first'
      ),
    ].filter((node) => arabic.test(node.textContent ?? ''))
    return blocks.map((node) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      const text = range.getBoundingClientRect()
      const box = node.getBoundingClientRect()
      return { gap: Math.round(box.right - text.right) }
    })
  })
  expect(rightToLeft.length).toBeGreaterThanOrEqual(3)
  // The first of them is the opening's first paragraph, with its lead-in.
  await expect(page.locator('.qt-today__prose > p').first()).toHaveText(
    /^[\u0600-\u06FF]/
  )
  for (const block of rightToLeft) expect(block.gap).toBeLessThanOrEqual(1)
  // The case the article view shares: at 390, an Arabic first paragraph
  // under the lead-in ends flush with the right edge (at most 1 px off).
  await page.setViewportSize({ width: 390, height: 2000 })
  const leadGap = await page.evaluate(() => {
    const first = document.querySelector('.qt-prose[data-lead-in] > p')!
    const range = document.createRange()
    range.selectNodeContents(first)
    return Math.abs(
      first.getBoundingClientRect().right - range.getBoundingClientRect().right
    )
  })
  expect(leadGap).toBeLessThanOrEqual(1)
  // A 200-character title is read whole on the article; the list shows
  // three lines of it.
  const titleLines = await page
    .locator('.qt-today__clamp')
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const style = getComputedStyle(node)
        // Under the last line there is room for the letters' tails.
        const tails = parseFloat(style.paddingBottom)
        return (
          (node.getBoundingClientRect().height - tails) /
          parseFloat(style.lineHeight)
        )
      })
    )
  for (const lines of titleLines) expect(lines).toBeLessThanOrEqual(3.05)
  // The twelve fixture articles cycle through seven titles. Both copies
  // of the title with markup render those characters as text.
  const markupTitles = page.getByRole('heading', {
    level: 3,
    name: '<b>Bold</b> &amp; **not bold**',
    exact: true,
  })
  await expect(markupTitles).toHaveCount(2)
  for (const title of await markupTitles.all())
    await expect(title).toBeVisible()
})

test.describe('a phone too short for the whole opening', () => {
  // Read more stays on the first screen, above the bar: the opening is
  // shortened before the first paint, never after.
  const sizes = [
    { width: 390, height: 844, title: true },
    { width: 375, height: 667, title: false },
    { width: 360, height: 640, title: true },
    { width: 360, height: 780, title: false },
    { width: 320, height: 568, title: false },
  ]
  for (const { width, height, title } of sizes) {
    test(`Read more is above the bar at ${width} x ${height}${title ? ' with a three-line title' : ''}`, async ({
      page,
    }) => {
      await watchShifts(page)
      await page.setViewportSize({ width, height })
      await page.goto(title ? '/?title=long' : '/')
      const opening = page.getByRole('article')
      const readMore = opening.getByRole('link', { name: /^Read more: / })
      await expect(readMore).toHaveCount(1)
      await expect(readMore).toBeVisible()
      const at = await page.evaluate(() => {
        const link = [
          ...document.querySelectorAll<HTMLAnchorElement>(
            '.qt-today__onward a'
          ),
        ].find((a) => a.getBoundingClientRect().height > 0)!
        return {
          bottom: link.getBoundingClientRect().bottom,
          // The bar's whole box: its paper fade starts here.
          bar: document.querySelector('.qt-navbar')!.getBoundingClientRect()
            .top,
          level: document.documentElement.getAttribute('data-today-fit'),
          hash: new URL(link.href).hash,
          titleLines:
            document.querySelector('#today-title')!.getBoundingClientRect()
              .height /
            parseFloat(
              getComputedStyle(document.querySelector('#today-title')!)
                .lineHeight
            ),
        }
      })
      if (title) expect(Math.round(at.titleLines)).toBeGreaterThanOrEqual(3)
      // Read more clears the bar's fade, unless even the floor (the last
      // level, 20 words) does not: then the floor stays and Read more
      // needs a scroll.
      if (at.level !== '3') expect(at.bottom).toBeLessThanOrEqual(at.bar)
      // Read more opens the article at its top.
      expect(at.hash).toBe('')
      // Shortened before the first paint: nothing moved.
      expect(await titleTop(page)).toBe(await firstTop(page))
      expect(await shift(page)).toBe(0)
    })
  }

  test('a phone that fits it shows the whole opening', async ({ page }) => {
    // Tall enough with any fonts (see the first visit's test).
    await page.setViewportSize({ width: 390, height: 1000 })
    await page.goto('/')
    expect(
      await page.evaluate(() =>
        document.documentElement.hasAttribute('data-today-fit')
      )
    ).toBe(false)
    await expect(
      page.getByRole('article').getByRole('link', { name: /^Read more: / })
    ).toHaveAttribute('href', '/fixture-writer/the-lamp-on-orchard-street')
  })

  test('at 390 x 844 the opening shows whole or at its first cut, clear of the bar (Chromium)', async ({
    page,
    browserName,
  }) => {
    // The common phone size, in one engine whose fonts are the bundled
    // ones on every machine. WebKit's line breaks differ between machines.
    test.skip(browserName !== 'chromium', 'Chromium only')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')
    const level = await page.evaluate(
      () => document.documentElement.getAttribute('data-today-fit') ?? '0'
    )
    // The whole opening, or its first shorter level.
    expect(['0', '1']).toContain(level)
    const readMore = page
      .getByRole('article')
      .getByRole('link', { name: /^Read more: / })
    await expect(readMore).toBeVisible()
    const box = (await readMore.boundingBox())!
    const bar = (await page.locator('.qt-navbar').boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y)
  })

  test('an arrival from inside the app fits the opening too, and clears an old level', async ({
    page,
  }) => {
    // Font metrics vary by platform. A client arrival must choose the
    // same cut as a fresh visit at this size, even with a different old cut.
    await page.setViewportSize({ width: 360, height: 640 })
    await page.goto('/?title=long')
    const root = page.locator('html')
    await expect(root).toHaveAttribute('data-today-fit', /^[123]$/)
    const fresh = (await root.getAttribute('data-today-fit'))!
    const stale = fresh === '3' ? '1' : '3'
    await page.goto(`/?arrive=client&stale=${stale}&title=long`)
    const readMore = page
      .getByRole('article')
      .getByRole('link', { name: /^Read more: / })
    await expect(readMore).toBeVisible()
    await expect(root).toHaveAttribute('data-today-fit', fresh)
    const box = (await readMore.boundingBox())!
    const bar = (await page.locator('.qt-navbar').boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y)
    // Tall enough: the old level goes, and the whole opening shows.
    await page.setViewportSize({ width: 390, height: 1000 })
    await page.goto('/?arrive=client&stale=3')
    await expect(page.getByRole('article')).toBeVisible()
    expect(
      await page.evaluate(() =>
        document.documentElement.hasAttribute('data-today-fit')
      )
    ).toBe(false)
    await expect(
      page.getByRole('article').getByRole('link', { name: /^Read more: / })
    ).toHaveAttribute('href', '/fixture-writer/the-lamp-on-orchard-street')
  })

  test.describe('with no script', () => {
    test.use({ javaScriptEnabled: false })
    test('the whole opening shows, with its own Read more', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 360, height: 640 })
      await page.goto('/')
      const opening = page.getByRole('article')
      await expect(opening.getByText(SENTENCE)).toBeVisible()
      const readMore = opening.getByRole('link', { name: /^Read more: / })
      await expect(readMore).toHaveCount(1)
      await expect(readMore).toHaveAttribute(
        'href',
        '/fixture-writer/the-lamp-on-orchard-street'
      )
    })
  })
})

test.describe('an opening whose first sentence is long', () => {
  // The opening sentence runs past 60 words, so no shorter level ends at a
  // sentence: each ends at a word with "…", and none shows fewer than 20.
  for (const [width, height] of [
    [360, 740],
    [375, 812],
    [390, 844],
  ] as const) {
    test(`at ${width} x ${height} it opens on reading, never on the faded line alone`, async ({
      page,
    }) => {
      await watchShifts(page)
      await page.setViewportSize({ width, height })
      await page.goto('/?data=sentence')
      const at = await page.evaluate(() => {
        const prose = document.querySelector('.qt-today__prose')!
        // The text a reader sees: every shown run, in order.
        let text = ''
        const walk = (node: Node) => {
          for (const child of node.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) text += child.textContent
            else if (
              child instanceof Element &&
              getComputedStyle(child).display !== 'none'
            )
              walk(child)
          }
        }
        for (const p of prose.children) {
          if (getComputedStyle(p).display === 'none') continue
          walk(p)
          text += ' '
        }
        const link = [
          ...document.querySelectorAll<HTMLAnchorElement>(
            '.qt-today__onward a'
          ),
        ].find((a) => a.getBoundingClientRect().height > 0)!
        const title = document.querySelector('#today-title')!
        return {
          text: text.trim(),
          level: document.documentElement.getAttribute('data-today-fit'),
          bottom: link.getBoundingClientRect().bottom,
          bar: document.querySelector('.qt-navbar')!.getBoundingClientRect()
            .top,
          titleLines:
            title.getBoundingClientRect().height /
            parseFloat(getComputedStyle(title).lineHeight),
        }
      })
      const words = at.text.split(/\s+/).filter(Boolean)
      expect(words.length).toBeGreaterThanOrEqual(20)
      // It ends after a sentence, or at a whole word with "…", never
      // straight after a comma.
      expect(at.text).toMatch(/(\p{L}…|[.!?])$/u)
      // Read more clears the bar, unless the floor itself does not.
      if (at.level !== '3') expect(at.bottom).toBeLessThanOrEqual(at.bar)
      expect(Math.round(at.titleLines)).toBeLessThanOrEqual(3)
      expect(await titleTop(page)).toBe(await firstTop(page))
      expect(await shift(page)).toBe(0)
    })
  }
})

test.describe('a wide screen', () => {
  for (const width of [1280, 1440]) {
    test(`at ${width}, More to read is a side column beside the opening`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/')
      const opening = (await page.getByRole('article').boundingBox())!
      const more = (await page
        .getByRole('region', { name: 'More to read' })
        .boundingBox())!
      // Beside it, at least the gap apart, starting near the opening's top.
      expect(more.x).toBeGreaterThanOrEqual(opening.x + opening.width + 40)
      expect(more.y).toBeLessThan(opening.y + opening.height / 2)
      expect(Math.round(more.width)).toBe(360)
      // The opening keeps a full reading measure, and no more.
      expect(opening.width).toBeGreaterThanOrEqual(544)
      expect(opening.width).toBeLessThanOrEqual(680)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth
        )
      ).toBeLessThanOrEqual(0)
    })
  }

  test('at 1024, beside the rail, the opening keeps its measure in one column', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 900 })
    await page.goto('/')
    const opening = (await page.getByRole('article').boundingBox())!
    const more = (await page
      .getByRole('region', { name: 'More to read' })
      .boundingBox())!
    expect(opening.width).toBeGreaterThanOrEqual(544)
    expect(more.y).toBeGreaterThan(opening.y + opening.height)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth
      )
    ).toBeLessThanOrEqual(0)
  })

  test('on a phone, More to read stays under the opening', async ({ page }) => {
    await page.goto('/')
    const opening = (await page.getByRole('article').boundingBox())!
    const more = (await page
      .getByRole('region', { name: 'More to read' })
      .boundingBox())!
    expect(more.y).toBeGreaterThan(opening.y + opening.height)
  })
})

test.describe('the shell over Today', () => {
  test('a tap just after the balance sheet closes is held, and a later one opens the article', async ({
    page,
  }) => {
    // The shell holds pointer clicks for 400 ms after any sheet closes, so
    // a second tap of a double tap on Close never reaches Today below it.
    // Before the app's scripts: when each tap ends (a held click may never
    // reach a listener), and when the sheet, once open, leaves the page.
    await page.addInitScript(() => {
      const w = window as unknown as { __gone?: number; __taps?: number[] }
      w.__taps = []
      window.addEventListener(
        'pointerup',
        (event) => w.__taps!.push(event.timeStamp),
        true
      )
      let opened = false
      new MutationObserver(() => {
        const open = !!document.querySelector(
          'dialog[open], [role="dialog"]:not(dialog)'
        )
        if (open) opened = true
        else if (opened && w.__gone === undefined) w.__gone = performance.now()
      }).observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['open'],
      })
    })
    await page.goto('/?auth=signed-in')
    const link = page
      .getByRole('region', { name: 'More to read' })
      .getByRole('link', { name: /^Read more: / })
      .first()
    const href = (await link.getAttribute('href'))!
    await link.scrollIntoViewIfNeeded()
    const box = (await link.boundingBox())!
    const x = box.x + 20
    const y = box.y + box.height / 2
    await page
      .getByRole('navigation')
      .getByRole('link', { name: /Open balance$/ })
      .click()
    const sheet = page.getByRole('dialog')
    await expect(sheet).toBeVisible()
    await sheet.getByRole('button', { name: 'Close' }).click()
    await page.touchscreen.tap(x, y)
    await expect(sheet).toHaveCount(0)
    const { gone, tap } = await page.evaluate(() => {
      const w = window as unknown as { __gone?: number; __taps?: number[] }
      return { gone: w.__gone!, tap: w.__taps!.at(-1)! }
    })
    // The tap fell before the hold ended: during the sheet's exit, or in the
    // 400 ms after it left the page.
    expect(tap - gone).toBeLessThan(400)
    await page.waitForTimeout(500)
    expect(new URL(page.url()).pathname).toBe('/')
    await page.touchscreen.tap(x, y)
    await expect(page).toHaveURL(new RegExp(`${href}$`))
  })
})

test.describe('returning, signed in', () => {
  test('both rows attach above the opening without moving it', async ({
    page,
  }) => {
    await seed(page, {
      token: true,
      places: [PLACE, FINISHED],
      memory: { draft: true },
    })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&draft=some&delay=600')
    await expect(place(page)).toBeVisible()
    await expect(draft(page)).toBeVisible()
    await expect(place(page)).toHaveAttribute('href', PLACE.href)
    await expect(place(page)).toContainText('46%')
    await expect(draft(page)).toHaveAttribute(
      'href',
      '/write?id=draftfixture0001'
    )
    await expect(draft(page)).toContainText('812 words')
    expect(await titleTop(page)).toBe(await firstTop(page))
    expect(await shift(page)).toBe(0)
    // The intro gives its place to the rows before the first paint.
    await expect(
      page.getByText('Writing you can tip, down to the sentence.')
    ).toBeHidden()
    await expect(page.getByRole('group', { name: 'For you' })).toBeVisible()
  })

  test('the way to You: beside Search from the first paint, and never signed out', async ({
    page,
  }) => {
    await seed(page, { token: true })
    await watchShifts(page)
    await page.goto('/?auth=signed-in')
    const you = page.getByRole('link', { name: 'You and settings' })
    await expect(you).toBeVisible()
    await expect(you).toHaveAttribute('href', '/you')
    await expect(you.locator('svg use')).toHaveAttribute('href', /#qt-i-you$/)
    const box = (await you.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
    // Left of Search, on its line; Search keeps its place.
    const search = (await page
      .getByRole('link', { name: 'Search' })
      .boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(search.x + 1)
    expect(Math.abs(box.y - search.y)).toBeLessThan(2)
    expect(await shift(page)).toBe(0)
  })

  test('signed out, Today has no way to You', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('link', { name: 'Search' })).toBeVisible()
    await expect(
      page.getByRole('link', { name: 'You and settings' })
    ).toHaveCount(0)
  })

  test('a row the last visit did not show waits for the next visit', async ({
    page,
  }) => {
    // A stored place reserves its row; the draft was never shown here.
    await seed(page, { token: true, places: [PLACE] })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&draft=some&delay=400')
    await expect(place(page)).toBeVisible()
    await page.waitForTimeout(800)
    await expect(draft(page)).toHaveCount(0)
    expect(await titleTop(page)).toBe(await firstTop(page))
    expect(await shift(page)).toBe(0)

    await page.reload()
    await expect(draft(page)).toBeVisible()
    expect(await titleTop(page)).toBe(await firstTop(page))
    expect(await shift(page)).toBe(0)
  })

  test('while the session is checked the space holds and nothing moves', async ({
    page,
  }) => {
    await seed(page, {
      token: true,
      places: [PLACE],
      memory: { draft: true },
    })
    await watchShifts(page)
    await page.goto('/?auth=loading')
    await page.waitForTimeout(800)
    // Your place comes from this browser and shows at once; the draft waits
    // for the session, in a quiet fill at its final size.
    await expect(place(page)).toBeVisible()
    await expect(draft(page)).toHaveCount(0)
    const fill = await page
      .locator('.qt-today__slot[data-slot="own"]')
      .evaluate((slot) => ({
        height: slot.getBoundingClientRect().height,
        background: getComputedStyle(slot).backgroundColor,
      }))
    expect(fill.height).toBe(48)
    expect(fill.background).not.toBe('rgba(0, 0, 0, 0)')
    expect(await titleTop(page)).toBe(await firstTop(page))
    expect(await shift(page)).toBe(0)
  })
})

test.describe('the latest article by a writer the reader follows', () => {
  const memory = { latest: LATEST_ID }

  test('one row above the opening: the writer, the title, Read more', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&latest=some&delay=500')
    await hydrated(page)
    const row = latest(page)
    await expect(row).toBeVisible()
    await expect(row).toHaveAccessibleName(
      'Latest from Tomás: What the river kept. Read more'
    )
    await expect(row).toHaveAttribute(
      'href',
      '/tomas_rivera/what-the-river-kept'
    )
    for (const text of [
      'Latest from Tomás',
      'What the river kept',
      'Read more',
    ])
      await expect(row.getByText(text, { exact: true })).toBeVisible()
    await expect(row).not.toContainText(/\bnew\b/i)
    const box = (await row.boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    await still(page)
  })

  test('two rows at most: the place, then the latest article before a draft', async ({
    page,
  }) => {
    await seed(page, {
      token: true,
      places: [PLACE],
      memory: { ...memory, draft: true },
    })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&latest=some&draft=some')
    await hydrated(page)
    await expect(latest(page)).toBeVisible()
    await expect(place(page)).toBeVisible()
    await expect(draft(page)).toHaveCount(0)
    await expect(page.locator('.qt-today__row')).toHaveCount(2)
    await still(page)
    // The opening still shows on the first screen, with its way in.
    const more = page
      .getByRole('article')
      .getByRole('link', { name: /^Read more: / })
    const bottom = await more.evaluate(
      (link) => link.getBoundingClientRect().bottom
    )
    const bar = await page
      .locator('.qt-navbar')
      .evaluate((node) => node.getBoundingClientRect().top)
    expect(bottom).toBeLessThanOrEqual(bar)
  })

  test('the opening’s order and its own article do not change', async ({
    page,
  }) => {
    const order = () =>
      page.locator('main h1, main h2, main h3').allInnerTexts()
    await page.goto('/')
    await hydrated(page)
    const visitor = await order()
    await page.evaluate((memory) => {
      localStorage.setItem('__convexAuthJWT_fixture', 'token')
      localStorage.setItem(
        'quilltip:today-rows:v1',
        JSON.stringify({ account: 'reader1', ...memory })
      )
    }, memory)
    await page.goto('/?auth=signed-in&latest=some')
    await expect(latest(page)).toBeVisible()
    expect(await order()).toEqual(visitor)
  })

  test('an article opened in this browser holds no space; the next one waits a visit', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&latest=some&delay=200')
    await expect(latest(page)).toBeVisible()
    // The article view notes the article when it opens.
    await page.evaluate((id) => {
      document.cookie = `qt_opened=${id}; path=/`
    }, LATEST_ID)
    await page.reload()
    await ownSpaceFree(page)
    await hydrated(page)
    await page.waitForTimeout(600)
    await expect(latest(page)).toHaveCount(0)
    await still(page)
    await page.reload()
    await expect(latest(page)).toHaveAccessibleName(
      'Latest from Noor: Notes on a lighthouse. Read more'
    )
    await still(page)
  })

  test('back on Today after opening it, the space it had is not held again', async ({
    page,
  }) => {
    await seed(page, { token: true, memory, opened: LATEST_ID })
    // As the visit before left <html>, inside the app.
    await page.addInitScript(() =>
      document.addEventListener('DOMContentLoaded', () =>
        document.documentElement.setAttribute('data-today-own', '')
      )
    )
    await page.goto('/?auth=loading&arrive=client')
    await expect(page.locator('#today-title')).toBeVisible()
    await ownSpaceFree(page)
  })

  for (const [name, query] of [
    ['a read that fails', 'latest=error'],
    ['no article', 'latest=none'],
  ] as const)
    test(`${name}: the draft takes the space, and nothing says why`, async ({
      page,
    }) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(String(error)))
      await seed(page, { token: true, memory })
      await watchShifts(page)
      await page.goto(`/?auth=signed-in&draft=some&${query}`)
      await hydrated(page)
      await expect(draft(page)).toBeVisible()
      await expect(latest(page)).toHaveCount(0)
      await expect(page.locator('#today-title')).toContainText(TITLE)
      await still(page)
      expect(errors).toEqual([])
    })

  for (const [name, query] of [
    ['a read that fails', 'latest=error'],
    ['no article', 'latest=none'],
    ['no article after 5 s', 'latest=none&slow=latest'],
    ['a read that fails after 5 s', 'latest=error&slow=latest'],
  ] as const)
    test(`${name} and nothing else to show: the space stays as it was for this visit`, async ({
      page,
    }) => {
      await seed(page, { token: true, memory })
      await watchShifts(page)
      await page.goto(`/?auth=signed-in&${query}`)
      await hydrated(page)
      const before = await titleTop(page)
      if (query.includes('slow')) {
        // Waited for: the quiet fill, and still nothing moves.
        await page.waitForTimeout(3500)
        expect(await titleTop(page)).toBe(before)
        await expect(page.locator('[data-quiet]')).toHaveCount(0)
        await page.waitForTimeout(1700)
      }
      await ownSpaceKept(page)
      await expect(page.locator('.qt-today__row')).toHaveCount(0)
      await expect(page.getByRole('group', { name: 'For you' })).toHaveCount(0)
      expect(await titleTop(page)).toBe(before)
      await still(page)
      await nextVisitFree(page)
    })

  test('a row that comes later in the visit fills the space that stayed', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&latest=none')
    await hydrated(page)
    await ownSpaceKept(page)
    const before = await titleTop(page)
    await page.evaluate(() =>
      (
        window as unknown as { todayLive: (row: string, value: string) => void }
      ).todayLive('latest', 'some')
    )
    await expect(latest(page)).toBeVisible()
    await expect(page.locator('[data-quiet]')).toHaveCount(0)
    expect(await titleTop(page)).toBe(before)
    await still(page)
  })

  test('only the space with nothing to show is undrawn', async ({ page }) => {
    await seed(page, { token: true, places: [PLACE], memory })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&latest=none')
    await hydrated(page)
    await ownSpaceKept(page)
    await expect(place(page)).toBeVisible()
    await expect(page.locator('[data-quiet]')).toHaveCount(1)
    await still(page)
  })

  test('a slow read: the draft shows after a wait, and stays when the answer comes', async ({
    page,
  }) => {
    await seed(page, { token: true, memory: { ...memory, draft: true } })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&draft=some&latest=some&slow=latest')
    await hydrated(page)
    await page.waitForTimeout(1000)
    await expect(page.locator('.qt-today__row')).toHaveCount(0)
    await expect(draft(page)).toBeVisible()
    await page.waitForTimeout(3500)
    await expect(draft(page)).toBeVisible()
    await expect(latest(page)).toHaveCount(0)
    await still(page)
    // The next visit knows: the article leads.
    await page.goto('/?auth=signed-in&draft=some&latest=some')
    await expect(latest(page)).toBeVisible()
    await expect(draft(page)).toHaveCount(0)
  })

  test('an article the last visit did not know of waits for the next visit', async ({
    page,
  }) => {
    await seed(page, { token: true })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&latest=some&delay=200')
    await hydrated(page)
    await page.waitForTimeout(800)
    await expect(latest(page)).toHaveCount(0)
    await still(page)
    await page.reload()
    await expect(latest(page)).toBeVisible()
    await still(page)
  })

  test('read as signed out, there is no row; the space the next visit needs is kept', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&latest=some')
    await expect(latest(page)).toBeVisible()
    await page.goto('/?auth=signed-out&latest=some&delay=200')
    await hydrated(page)
    await ownSpaceKept(page)
    await expect(latest(page)).toHaveCount(0)
    await still(page)
    // Only a completed sign-out clears it (scripts/auth/account.test.ts).
    await page.goto('/?auth=signed-in&latest=some&delay=500')
    await expect(latest(page)).toBeVisible()
    await still(page)
  })

  test('by key, a row that comes late is one step before the opening, and takes no focus', async ({
    page,
    browserName,
  }) => {
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
    const back = browserName === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab'
    const answer = (value: string) =>
      page.evaluate(
        (value) =>
          (
            window as unknown as {
              todayLive: (row: string, value: string) => void
            }
          ).todayLive('latest', value),
        value
      )
    await seed(page, { token: true, places: [PLACE], memory })
    await page.goto('/?auth=signed-in&latest=none')
    await hydrated(page)
    await ownSpaceKept(page)
    const writer = page.locator('.qt-today__writer')
    // While the space is empty it is no stop.
    await place(page).focus()
    await page.keyboard.press(tab)
    await expect(latest(page)).toHaveCount(0)
    expect(
      await page.evaluate(() =>
        Boolean(document.activeElement?.closest('[data-slot="own"]'))
      )
    ).toBe(false)
    await writer.focus()
    await answer('some')
    await expect(latest(page)).toBeVisible()
    await expect(writer).toBeFocused()
    // From the place it is the next stop.
    await place(page).focus()
    await page.keyboard.press(tab)
    await expect(latest(page)).toBeFocused()
    await page.keyboard.press(back)
    await expect(place(page)).toBeFocused()

    // The return visit: there from the start, in the same order.
    await page.goto('/?auth=signed-in&latest=some')
    await expect(latest(page)).toBeVisible()
    await place(page).focus()
    await page.keyboard.press(tab)
    await expect(latest(page)).toBeFocused()
    // And with nothing to say again, the visit after holds no space.
    await answer('none')
    await ownSpaceKept(page)
    await nextVisitFree(page)
  })

  for (const width of [320, 390, 1280])
    test(`a long name and a long title stay in the row at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 })
      await seed(page, { token: true, places: [PLACE], memory })
      await watchShifts(page)
      await page.goto('/?auth=signed-in&latest=long')
      await hydrated(page)
      const row = latest(page)
      await expect(row).toBeVisible()
      const box = (await row.boundingBox())!
      expect(box.height).toBeLessThanOrEqual(48)
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      // Read more keeps its place; the words before it are cut.
      const more = (await row.getByText('Read more').boundingBox())!
      expect(more.x + more.width).toBeLessThanOrEqual(box.x + box.width)
      const title = (await row.locator('.qt-today__row-title').boundingBox())!
      expect(title.x + title.width).toBeLessThanOrEqual(more.x)
      expect(title.width).toBeGreaterThan(120)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth)
      ).toBeLessThanOrEqual(width)
      await still(page)
    })
})

test.describe('tips the writer has not seen', () => {
  const memory = { tips: true }

  for (const value of ['one', 'many'])
    test(`${value}: one row above the opening names the newest tip, to Balance`, async ({
      page,
    }) => {
      await seed(page, { token: true, places: [PLACE], memory })
      await watchShifts(page)
      await page.goto(`/?auth=signed-in&tips=${value}&delay=500`)
      await hydrated(page)
      const row = tips(page)
      await expect(row).toBeVisible()
      await expect(row).toHaveAccessibleName(
        'A reader tipped “A field of rye”. Open balance'
      )
      await expect(row).toHaveAttribute(
        'href',
        '/pocket#pocket-activity-writer'
      )
      for (const text of ['A reader tipped', '“A field of rye”', 'Balance'])
        await expect(row.getByText(text, { exact: true })).toBeVisible()
      // No number: the server counts tips with no thanks, not new ones.
      await expect(row).not.toContainText(/\d/)
      expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await expect(page.locator('.qt-today__row')).toHaveCount(2)
      await still(page)
    })

  test('they come before the latest article and the draft', async ({
    page,
  }) => {
    await seed(page, { token: true, places: [PLACE], memory })
    await page.goto('/?auth=signed-in&tips=one&latest=some&draft=some')
    await hydrated(page)
    await expect(tips(page)).toBeVisible()
    await expect(latest(page)).toHaveCount(0)
    await expect(draft(page)).toHaveCount(0)
    await expect(page.locator('.qt-today__row')).toHaveCount(2)
  })

  /** The time of the newest tip the app itself noted as seen. */
  const seenTips = (page: Page) =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem('quilltip:tips-seen:v1') ?? 'null')
    )
  const close = (page: Page) => page.getByRole('button', { name: 'Close' })
  /** Presses the row: Balance opens at the tips, and the app notes them. */
  const openTips = async (page: Page) => {
    expect(await seenTips(page)).toBeNull()
    await tips(page).focus()
    await page.keyboard.press('Enter')
    await expect(
      page.getByRole('heading', { name: 'Tips to you', exact: true })
    ).toBeFocused()
    await expect.poll(() => seenTips(page)).toEqual({ reader1: TIPS_AT })
  }

  for (const width of [390, 1280])
    test(`a press opens Balance; the row stays for this visit at ${width}, and is gone at the next load`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 })
      await seed(page, { token: true, memory })
      await watchShifts(page)
      await page.goto('/?auth=signed-in&tips=one')
      await hydrated(page)
      await openTips(page)
      expect(new URL(page.url()).pathname).toBe('/')
      await page.waitForTimeout(300)
      const row = page.locator('.qt-today__row[data-row="tips"]')
      await expect(row).toBeVisible()
      await still(page)
      await close(page).click()
      await expect(close(page)).toBeHidden()
      // Focus comes back to the row that opened it.
      await expect(tips(page)).toBeFocused()
      await still(page)

      await page.reload()
      await ownSpaceFree(page)
      await hydrated(page)
      await page.waitForTimeout(600)
      await expect(row).toHaveCount(0)
      await still(page)
    })

  test('at the next load the draft has the place the tips row had', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await page.goto('/?auth=signed-in&tips=one&draft=some')
    await hydrated(page)
    await expect(tips(page)).toBeVisible()
    await openTips(page)
    await close(page).click()
    await expect(tips(page)).toBeVisible()
    await expect(draft(page)).toHaveCount(0)
    await page.reload()
    await expect(draft(page)).toBeVisible()
    await expect(tips(page)).toHaveCount(0)
  })

  test('tips seen in Balance show no row and hold no space', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&tips=many&delay=200')
    await expect(tips(page)).toBeVisible()
    await openTips(page)
    await page.reload()
    await ownSpaceFree(page)
    await hydrated(page)
    await page.waitForTimeout(600)
    await expect(tips(page)).toHaveCount(0)
    await still(page)
  })

  test('a tip on an article with no link now is named all the same', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await page.goto('/?auth=signed-in&tips=unpublished')
    await hydrated(page)
    await expect(tips(page)).toHaveAccessibleName(
      'A reader tipped “A field of rye”. Open balance'
    )
  })

  test('a tip later than the last one seen shows again', async ({ page }) => {
    await seed(page, { token: true, memory, seen: TIPS_AT - 1 })
    await page.goto('/?auth=signed-in&tips=many')
    await hydrated(page)
    await expect(tips(page)).toHaveAccessibleName(
      'A reader tipped “A field of rye”. Open balance'
    )
  })

  for (const query of ['tips=error', 'tips=none'])
    test(`${query}: the next row takes the space, and the page stands`, async ({
      page,
    }) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(String(error)))
      await seed(page, { token: true, memory })
      await watchShifts(page)
      await page.goto(`/?auth=signed-in&latest=some&${query}`)
      await hydrated(page)
      await expect(latest(page)).toBeVisible()
      await expect(tips(page)).toHaveCount(0)
      await expect(page.locator('#today-title')).toContainText(TITLE)
      await still(page)
      expect(errors).toEqual([])
    })

  test('signed out there is no row', async ({ page }) => {
    await seed(page, { token: true, memory })
    await page.goto('/?auth=signed-in&tips=one')
    await expect(tips(page)).toBeVisible()
    await page.goto('/?auth=signed-out&tips=one&delay=200')
    await hydrated(page)
    await ownSpaceKept(page)
    await expect(tips(page)).toHaveCount(0)
    await sessionEnds(page)
    await nextVisitFree(page)
  })

  test('signed out for a moment, the token still here: the next visit holds the row’s space as before', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await watchShifts(page)
    const kept = () =>
      page.evaluate(() => localStorage.getItem('quilltip:today-rows:v1'))
    await page.goto('/?auth=signed-out&tips=one&delay=200')
    const before = await kept()
    expect(before).not.toBeNull()
    await hydrated(page)
    await ownSpaceKept(page)
    await expect(tips(page)).toHaveCount(0)
    expect(await kept()).toBe(before)

    await page.goto('/?auth=signed-in&tips=one&delay=200')
    await expect(page.locator('html')).toHaveAttribute('data-today-own', '')
    await expect(tips(page)).toBeVisible()
    await still(page)
  })

  test('the first visit after a tip: a dot on Balance in place of a row, and nothing moves', async ({
    page,
  }) => {
    await seed(page, { token: true, places: [PLACE] })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&tips=one&delay=300')
    await hydrated(page)
    const item = page.locator('[data-balance]:visible')
    const dot = item.locator('.qt-balance-news')
    await expect(dot).toBeVisible()
    await expect(item).toHaveAccessibleName(/New tips to you\. Open balance$/)
    await expect(tips(page)).toHaveCount(0)
    await still(page)
    await item.click()
    await expect(
      page.getByRole('heading', { name: 'Tips to you', exact: true })
    ).toBeFocused()
    await expect.poll(() => seenTips(page)).toEqual({ reader1: TIPS_AT })
    await expect(dot).toHaveCount(0)
    await page.reload()
    await hydrated(page)
    await page.waitForTimeout(600)
    await expect(tips(page)).toHaveCount(0)
    await expect(dot).toHaveCount(0)
  })

  test('a tip on one sentence shows the sentence; the name says its article too', async ({
    page,
  }) => {
    await seed(page, { token: true, places: [PLACE], memory })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&tips=line&delay=500')
    await hydrated(page)
    const row = tips(page)
    await expect(row).toBeVisible()
    await expect(row).toHaveAccessibleName(
      `A reader tipped “${TIPPED_LINE}” in “A field of rye”. Open balance`
    )
    await expect(
      row.getByText(`“${TIPPED_LINE}”`, { exact: true })
    ).toBeVisible()
    await expect(row).not.toContainText('A field of rye')
    await still(page)
  })

  for (const [what, value, width] of [
    ['title', 'long', 320],
    ['title', 'long', 390],
    ['sentence', 'line', 320],
    ['sentence', 'line', 390],
  ] as const)
    test(`a long ${what} stays in the row at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await seed(page, { token: true, places: [PLACE], memory })
      await watchShifts(page)
      await page.goto(`/?auth=signed-in&tips=${value}`)
      await hydrated(page)
      await expect(tips(page)).toBeVisible()
      const box = (await tips(page).boundingBox())!
      expect(box.height).toBeLessThanOrEqual(48)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth)
      ).toBeLessThanOrEqual(width)
      await still(page)
    })
})

test.describe('a writer’s thanks for the reader’s tip', () => {
  const memory = { thanks: true }
  /** When the fixture's writer said thanks (state.ts, THANKS_AT). */
  const THANKS_AT = Date.UTC(2026, 10, 28, 6)
  const NAME = 'Tomás thanked you for your tip on “A field of rye”. Read more'
  const ARTICLE = '/tomas_rivera/a-field-of-rye'
  const thanks = (page: Page) =>
    page.getByRole('main').getByRole('link', { name: /thanked you for/ })
  const seenThanks = (page: Page) =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem('quilltip:thanks-seen:v1') ?? 'null')
    )
  const asked = (page: Page) =>
    page.evaluate(
      () => (window as unknown as { todayAsked: string[] }).todayAsked
    )

  // An hour after the thanks: a thanks over 30 days old never shows.
  test.beforeEach(({ page }) => page.clock.setFixedTime(THANKS_AT + 3600_000))

  test('one row above the opening: who thanked the reader, the article, Read more', async ({
    page,
  }) => {
    await seed(page, { token: true, places: [PLACE], memory })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&thanks=one&delay=500')
    await hydrated(page)
    const row = thanks(page)
    await expect(row).toBeVisible()
    await expect(row).toHaveAccessibleName(NAME)
    await expect(row).toHaveAttribute('href', ARTICLE)
    for (const text of ['Tomás thanked you', 'A field of rye', 'Read more'])
      await expect(row.getByText(text, { exact: true })).toBeVisible()
    await expect(row.locator('bdi')).toHaveText('Tomás')
    await expect(row).not.toContainText(/\d/)
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await expect(page.locator('.qt-today__row')).toHaveCount(2)
    await still(page)
  })

  test('shown once, it stays for the visit; the next load has no row and the latest article is back', async ({
    page,
  }) => {
    await seed(page, { token: true, memory: { ...memory, latest: LATEST_ID } })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&thanks=one&latest=some')
    await hydrated(page)
    await expect(thanks(page)).toHaveAccessibleName(NAME)
    await expect(latest(page)).toHaveCount(0)
    // Seen once shown, with no press; the row stays while the page does.
    await expect.poll(() => seenThanks(page)).toEqual({ reader1: THANKS_AT })
    await page.waitForTimeout(400)
    await expect(thanks(page)).toHaveAccessibleName(NAME)
    await still(page)

    await page.reload()
    await hydrated(page)
    await expect(latest(page)).toBeVisible()
    await expect(thanks(page)).toHaveCount(0)
    await still(page)
  })

  test('a press opens the article; the next load has no row and holds no space', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await watchShifts(page)
    await page.goto('/?auth=signed-in&thanks=one')
    await hydrated(page)
    await thanks(page).click()
    await expect(page).toHaveURL(new RegExp(`${ARTICLE}$`))
    expect(await seenThanks(page)).toEqual({ reader1: THANKS_AT })

    await page.goto('/?auth=signed-in&thanks=one')
    await ownSpaceFree(page)
    await hydrated(page)
    await page.waitForTimeout(600)
    await expect(thanks(page)).toHaveCount(0)
    await still(page)
  })

  test('a thanks newer than the one last shown shows again', async ({
    page,
  }) => {
    await seed(page, { token: true, memory, thanksSeen: THANKS_AT - 1 })
    await page.goto('/?auth=signed-in&thanks=one')
    await hydrated(page)
    await expect(thanks(page)).toHaveAccessibleName(NAME)
    await expect.poll(() => seenThanks(page)).toEqual({ reader1: THANKS_AT })
  })

  test('the thanks shown last time shows no row', async ({ page }) => {
    await seed(page, { token: true, memory, thanksSeen: THANKS_AT })
    await page.goto('/?auth=signed-in&thanks=one&delay=200')
    await hydrated(page)
    await ownSpaceKept(page)
    await expect(thanks(page)).toHaveCount(0)
  })

  test('a thanks the last visit did not know of waits for the next visit', async ({
    page,
  }) => {
    await seed(page, { token: true, places: [PLACE] })
    await page.goto('/?auth=signed-in&thanks=one')
    await hydrated(page)
    await page.waitForTimeout(800)
    await expect(thanks(page)).toHaveCount(0)
    expect(await seenThanks(page)).toBeNull()
    await page.reload()
    await expect(thanks(page)).toHaveAccessibleName(NAME)
  })

  test('a writer with tips not seen still sees the tips row first', async ({
    page,
  }) => {
    await seed(page, { token: true, memory: { tips: true, thanks: true } })
    await page.goto('/?auth=signed-in&tips=one&thanks=one&latest=some')
    await hydrated(page)
    await expect(tips(page)).toBeVisible()
    await page.waitForTimeout(300)
    await expect(thanks(page)).toHaveCount(0)
    await expect(latest(page)).toHaveCount(0)
    // Not shown, so not seen.
    expect(await seenThanks(page)).toBeNull()
  })

  test('it comes before the latest article, which has the row at the next load', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await page.goto('/?auth=signed-in&thanks=one&latest=some&draft=some')
    await hydrated(page)
    await expect(thanks(page)).toHaveAccessibleName(NAME)
    await expect(latest(page)).toHaveCount(0)
    await expect(draft(page)).toHaveCount(0)
    await page.reload()
    await hydrated(page)
    await expect(latest(page)).toBeVisible()
    await expect(thanks(page)).toHaveCount(0)
  })

  test('thanks=error: no row, and the page stands', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await seed(page, { token: true, memory })
    await page.goto('/?auth=signed-in&thanks=error&latest=some')
    await hydrated(page)
    await expect(latest(page)).toBeVisible()
    await expect(thanks(page)).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('signed out there is no row and no request for it', async ({ page }) => {
    await seed(page, { token: true, memory })
    await page.goto('/?auth=signed-out&thanks=one&delay=200')
    await hydrated(page)
    await ownSpaceKept(page)
    await page.waitForTimeout(400)
    await expect(thanks(page)).toHaveCount(0)
    expect(await asked(page)).not.toContain('thanks:received')
    await sessionEnds(page)
    await page.goto('/?thanks=one')
    await hydrated(page)
    await page.waitForTimeout(400)
    await expect(thanks(page)).toHaveCount(0)
    expect(await asked(page)).not.toContain('thanks:received')
    // Signed in, the same page asks.
    await page.goto('/?auth=signed-in&thanks=one')
    await expect.poll(() => asked(page)).toContain('thanks:received')
  })

  /** The page reads as hidden (a tab in the background) at its first load
   * in the test, and as visible after; `showPage` makes it visible now. */
  const startHidden = (page: Page) =>
    page.addInitScript(() => {
      if (!sessionStorage.getItem('visibility-started')) {
        sessionStorage.setItem('visibility-started', '1')
        sessionStorage.setItem('page-hidden', '1')
      }
      let state = sessionStorage.getItem('page-hidden') ? 'hidden' : 'visible'
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => state,
      })
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => state === 'hidden',
      })
      Object.assign(window, {
        showPage: () => {
          state = 'visible'
          sessionStorage.removeItem('page-hidden')
          document.dispatchEvent(new Event('visibilitychange'))
        },
      })
    })
  const showPage = (page: Page) =>
    page.evaluate(() =>
      (window as unknown as { showPage: () => void }).showPage()
    )

  test('a row drawn on a hidden page is not seen; the next load shows it again', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await startHidden(page)
    await page.goto('/?auth=signed-in&thanks=one')
    await hydrated(page)
    await expect(thanks(page)).toHaveAccessibleName(NAME)
    await page.waitForTimeout(600)
    expect(await seenThanks(page)).toBeNull()

    // The page was closed unseen: the next load is visible.
    await page.evaluate(() => sessionStorage.removeItem('page-hidden'))
    await page.reload()
    await hydrated(page)
    await expect(thanks(page)).toHaveAccessibleName(NAME)
    await expect.poll(() => seenThanks(page)).toEqual({ reader1: THANKS_AT })
  })

  test('a row drawn on a hidden page is seen when the page shows; the next load has no row', async ({
    page,
  }) => {
    await seed(page, { token: true, memory })
    await startHidden(page)
    await page.goto('/?auth=signed-in&thanks=one')
    await hydrated(page)
    await expect(thanks(page)).toHaveAccessibleName(NAME)
    await page.waitForTimeout(300)
    expect(await seenThanks(page)).toBeNull()
    await showPage(page)
    await expect.poll(() => seenThanks(page)).toEqual({ reader1: THANKS_AT })
    // It stays for this visit.
    await expect(thanks(page)).toHaveAccessibleName(NAME)

    await page.reload()
    await ownSpaceFree(page)
    await hydrated(page)
    await page.waitForTimeout(600)
    await expect(thanks(page)).toHaveCount(0)
  })

  // The first visit after a thanks: a dot on the balance in place of a row.
  // The newest thanks can be for a tip older than those the balance lists
  // first (20, the newest tips).
  const balanceItem = (page: Page) => page.locator('[data-balance]:visible')
  const dot = (page: Page) => balanceItem(page).locator('.qt-balance-news')
  const yourTips = (page: Page) =>
    page.getByRole('heading', { name: 'Your tips', exact: true })
  const receipt = (page: Page) => page.getByRole('dialog', { name: 'Receipt' })
  const tipAsks = (page: Page) =>
    page.evaluate(() => (window as unknown as { tipAsks: string[] }).tipAsks)
  const pressDot = async (page: Page, query: string) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await seed(page, { token: true, places: [PLACE] })
    await page.goto(`/?auth=signed-in&${query}`)
    await hydrated(page)
    await expect(dot(page)).toBeVisible()
    await expect(balanceItem(page)).toHaveAccessibleName(
      /A writer thanked you\. Open balance$/
    )
    await expect(thanks(page)).toHaveCount(0)
    await balanceItem(page).click()
    return errors
  }
  /** Over in this visit, and at the next load no row, no dot, no space. */
  const isOver = async (page: Page) => {
    await expect.poll(() => seenThanks(page)).toEqual({ reader1: THANKS_AT })
    await expect(dot(page)).toHaveCount(0)
    await page.reload()
    await ownSpaceFree(page)
    await hydrated(page)
    await page.waitForTimeout(600)
    await expect(thanks(page)).toHaveCount(0)
    await expect(dot(page)).toHaveCount(0)
  }

  for (const width of [390, 1280])
    for (const [older, thanked] of [
      ['', '21'],
      [', with an older thanks on the newest one', '21,1'],
    ])
      test(`a dot for the oldest of 21 tips${older} opens its receipt over Your tips at ${width}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 844 })
        const errors = await pressDot(
          page,
          `thanks=one&sent=21&thanked=${thanked}`
        )
        await expect(
          receipt(page).getByText('Tomás thanked you.', { exact: true })
        ).toBeInViewport({ ratio: 1 })
        await expect.poll(() => tipAsks(page)).toEqual(['sent-21'])
        await expect
          .poll(() => seenThanks(page))
          .toEqual({ reader1: THANKS_AT })
        await expect(dot(page)).toHaveCount(0)
        // Closed, it leaves the balance at the tips, and stays closed.
        await receipt(page).getByRole('button', { name: 'Close' }).click()
        await expect(receipt(page)).toHaveCount(0)
        await expect(yourTips(page)).toBeFocused()
        await expect(yourTips(page)).toBeInViewport({ ratio: 1 })
        await page.waitForTimeout(600)
        await expect(receipt(page)).toHaveCount(0)
        await isOver(page)
        expect(errors).toEqual([])
      })

  // As ever where the balance shows it, and from a server that does not say
  // which receipt it was.
  for (const server of ['one', 'unnamed'])
    test(`a dot for a tip on the first screen opens Your tips and no receipt (thanks=${server})`, async ({
      page,
    }) => {
      const errors = await pressDot(page, `thanks=${server}&sent=3&thanked=1`)
      await expect(yourTips(page)).toBeFocused()
      await expect(
        page.getByText('Tomás thanked you', { exact: true })
      ).toBeInViewport({ ratio: 1 })
      await page.waitForTimeout(600)
      await expect(receipt(page)).toHaveCount(0)
      expect(await tipAsks(page)).toEqual([])
      await isOver(page)
      expect(errors).toEqual([])
    })

  test('an older thanks shown in the balance leaves the newest waiting', async ({
    page,
  }) => {
    // This server does not say which receipt the newest was for.
    await pressDot(page, 'thanks=unnamed&sent=21&thanked=21,1')
    await expect(yourTips(page)).toBeFocused()
    await expect
      .poll(() => seenThanks(page))
      .toEqual({ reader1: THANKS_AT - 86_400_000 })
    await expect(dot(page)).toHaveCount(1)
    // The next load holds the space of its row, and shows it.
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-today-own', '')
    await expect(thanks(page)).toHaveAccessibleName(NAME)
    await expect.poll(() => seenThanks(page)).toEqual({ reader1: THANKS_AT })
  })

  // Widths and text sizes, with how the title shows: phones at 100% text
  // (one line), a phone at 150% text (two lines, the title shortened), a
  // phone at 200% text and a phone at 200% page zoom, whose view is 201 by
  // 357 (two lines, the title not drawn).
  const SIZES = [
    [320, 844, 100, 'one line'],
    [360, 844, 100, 'one line'],
    [393, 852, 150, 'shortened'],
    [320, 844, 200, 'not drawn'],
    [201, 357, 100, 'not drawn'],
  ] as const
  /** The least a shortened title keeps, in px. Measured at 393 x 852 and
   * 150% text: 172 in the usual font, 158 in the wide one. */
  const TITLE_FLOOR = 120
  for (const [width, height, scale, title] of SIZES)
    for (const wide of [false, true])
      test(`at ${width} x ${height}, ${scale}% text, ${wide ? 'a wide font' : 'its usual font'}: “thanked you” and Read more stay whole, the name and the title give way`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height })
        await seed(page, { token: true, places: [PLACE], memory })
        await watchShifts(page)
        if (scale !== 100)
          await page.addInitScript((scale) => {
            document.addEventListener('DOMContentLoaded', () => {
              document.documentElement.style.fontSize = `${scale}%`
            })
          }, scale)
        await page.goto('/?auth=signed-in&thanks=long')
        await hydrated(page)
        const row = thanks(page)
        await expect(row).toBeVisible()
        // Nothing moved for the row (the text size and the font, set by the
        // test, move the text themselves).
        if (scale === 100 && !wide) await still(page)
        if (wide) await setInAWideFont(page)
        // The whole sentence is the link's name, whatever is drawn.
        await expect(row).toHaveAccessibleName(
          /^Wilhelmina-Alexandra thanked you for your tip on “Notes from three winters.*”\. Read more$/
        )
        const parts = await row.evaluate((el) => {
          const box = (q: string) => {
            const part = q ? el.querySelector(q)! : el
            const { left, right, top, bottom } = part.getBoundingClientRect()
            return {
              left,
              right,
              top,
              bottom,
              shown: getComputedStyle(part).visibility === 'visible',
              cut: part.scrollWidth > part.clientWidth + 0.5,
              lines: part.getClientRects().length,
            }
          }
          return {
            row: box(''),
            label: box('.qt-today__thanks-label'),
            name: box('.qt-today__thanks-name'),
            verb: box('.qt-today__thanks-verb'),
            title: box('.qt-today__row-title'),
            go: box('.qt-today__row-go'),
          }
        })
        const inside = (
          part: { left: number; right: number; top: number; bottom: number },
          box: { left: number; right: number; top: number; bottom: number }
        ) =>
          part.left >= box.left - 0.5 &&
          part.right <= box.right + 0.5 &&
          part.top >= box.top - 0.5 &&
          part.bottom <= box.bottom + 0.5
        expect(parts.row.bottom - parts.row.top).toBeGreaterThanOrEqual(44)
        expect(parts.row.right).toBeLessThanOrEqual(width)
        // “thanked you”: all its words, on one line, inside the label, which
        // clips, and inside the row.
        expect(parts.verb).toMatchObject({ shown: true, cut: false, lines: 1 })
        expect(inside(parts.verb, parts.label)).toBe(true)
        expect(inside(parts.label, parts.row)).toBe(true)
        // The name gives way before the words.
        expect(parts.name.right).toBeLessThanOrEqual(parts.verb.left + 0.5)
        // Read more: whole, inside the row, clear of the label.
        await expect(row.getByText('Read more', { exact: true })).toBeVisible()
        expect(parts.go).toMatchObject({ shown: true, cut: false, lines: 1 })
        expect(inside(parts.go, parts.row)).toBe(true)
        expect(
          parts.label.right <= parts.go.left + 0.5 ||
            parts.label.bottom <= parts.go.top + 0.5
        ).toBe(true)
        // The title gives way: shortened, or not drawn when nothing of it
        // would fit; when drawn, clear of Read more and inside the row.
        expect(parts.title.cut || !parts.title.shown).toBe(true)
        if (parts.title.shown) {
          expect(parts.title.right).toBeLessThanOrEqual(parts.go.left + 0.5)
          expect(inside(parts.title, parts.row)).toBe(true)
        }
        if (title === 'one line') {
          // All three share the usual row.
          expect(parts.title.shown).toBe(true)
          expect(parts.title.right - parts.title.left).toBeGreaterThan(100)
          expect(parts.label.right).toBeLessThanOrEqual(parts.go.left + 0.5)
        } else {
          // The label has the first line, over Read more.
          expect(parts.label.bottom).toBeLessThanOrEqual(parts.go.top + 0.5)
        }
        if (title === 'shortened') {
          expect(parts.title).toMatchObject({ shown: true, cut: true })
          expect(parts.title.right - parts.title.left).toBeGreaterThan(
            TITLE_FLOOR
          )
          expect(parts.title.right).toBeLessThanOrEqual(parts.go.left + 0.5)
        }
        if (title === 'not drawn') expect(parts.title.shown).toBe(false)
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth)
        ).toBeLessThanOrEqual(width)
      })
})

test('signed out, Your place still shows from this browser; the next visit holds no draft space', async ({
  page,
}) => {
  await seed(page, {
    token: true,
    places: [PLACE],
    memory: { draft: true },
  })
  await watchShifts(page)
  await page.goto('/?auth=signed-out&delay=200')
  await expect(place(page)).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => [
        document.documentElement.hasAttribute('data-today-place'),
        document.documentElement.hasAttribute('data-today-own'),
      ])
    )
    .toEqual([true, true])
  await ownSpaceKept(page)
  await expect(draft(page)).toHaveCount(0)
  await still(page)
  await sessionEnds(page)
  await nextVisitFree(page)
  await expect(place(page)).toBeVisible()
})

test('a first visit with a stored place: the row shows at once, nothing moves', async ({
  page,
}) => {
  await seed(page, { places: [PLACE] })
  await watchShifts(page)
  await page.goto('/')
  await expect(place(page)).toBeVisible()
  expect(await titleTop(page)).toBe(await firstTop(page))
  expect(await shift(page)).toBe(0)
})

test.describe('a place in an article Today leads nobody to', () => {
  const OTHER = {
    ...PLACE,
    articleId: 'otherfixture0001',
    href: '/ama/the-last-ferry',
    title: 'The last ferry',
    updatedAt: 1,
  }
  const placeHeld = (page: Page) =>
    page.evaluate(() =>
      document.documentElement.hasAttribute('data-today-place')
    )
  /** Notes every article "Your place" names at any moment of the visit. */
  const watchPlace = (page: Page) =>
    page.addInitScript(() => {
      const seen = new Set<string>()
      Object.assign(window, { __places: seen })
      new MutationObserver(() => {
        const row = document.querySelector('[data-slot="place"] a')
        if (row) seen.add(row.getAttribute('href')!)
      }).observe(document, { childList: true, subtree: true })
    })
  const placesSeen = (page: Page) =>
    page.evaluate(() => [
      ...(window as unknown as { __places: Set<string> }).__places,
    ])
  const arrivals = ['load', 'client'] as const

  for (const arrive of arrivals)
    test(`no row, no space for one, and the place is kept (${arrive})`, async ({
      page,
    }) => {
      await page.goto(`/?arrive=${arrive}`)
      await hydrated(page)
      const free = await titleTop(page)
      await seed(page, { places: [PLACE] })
      await watchPlace(page)
      if (arrive === 'load') await watchShifts(page)
      await page.goto(`/?arrive=${arrive}&leave=${PLACE.articleId}`)
      await hydrated(page)
      await expect(page.locator('#today-title')).toBeVisible()
      // Later than the session and the rows' own answers.
      await page.waitForTimeout(700)
      expect(await placesSeen(page)).toEqual([])
      await expect(page.getByText(PLACE.title)).toHaveCount(0)
      expect(await placeHeld(page)).toBe(false)
      expect(await titleTop(page)).toBe(free)
      if (arrive === 'load') await still(page)
      expect(
        await page.evaluate(
          () =>
            JSON.parse(localStorage.getItem('quilltip:reading-position:v2')!)
              .length
        )
      ).toBe(1)
      // The same browser, when the article is one like any other.
      await page.goto(`/?arrive=${arrive}`)
      await expect(place(page)).toHaveAttribute('href', PLACE.href)
      expect(await placesSeen(page)).toEqual([PLACE.href])
    })

  for (const arrive of arrivals)
    test(`the next article being read takes the row (${arrive})`, async ({
      page,
    }) => {
      await seed(page, { places: [PLACE, OTHER] })
      await watchPlace(page)
      if (arrive === 'load') await watchShifts(page)
      await page.goto(`/?arrive=${arrive}&leave=${PLACE.articleId}`)
      await expect(place(page)).toHaveAttribute('href', OTHER.href)
      expect(await placesSeen(page)).toEqual([OTHER.href])
      expect(await placeHeld(page)).toBe(true)
      if (arrive === 'load') await still(page)
    })
})

test.describe('the way to the volunteer form', () => {
  const study = (page: Page) =>
    page.getByRole('link', {
      name: 'Volunteer for a reading or writing study',
      exact: true,
    })

  test('is one plain link after all the reading, the same for everyone', async ({
    page,
  }) => {
    for (const auth of ['signed-out', 'signed-in']) {
      await page.goto(`/?auth=${auth}`)
      await hydrated(page)
      await expect(study(page)).toHaveCount(1)
      await expect(study(page)).toBeVisible()
      // The form's own address, with nothing added to it.
      await expect(study(page)).toHaveAttribute('href', '/contact#volunteer')
      // After the end line, which comes after every article.
      const order = await study(page).evaluate((link) => {
        const after = (node: Element | null) =>
          !!node &&
          !!(
            node.compareDocumentPosition(link) &
            Node.DOCUMENT_POSITION_FOLLOWING
          )
        const today = document.querySelector('.qt-today')!
        const reading = [
          ...today.querySelectorAll('article, .qt-today__item, .qt-today__row'),
        ]
        return {
          reading: reading.length > 1 && reading.every(after),
          end: after(today.querySelector('.qt-today__end > p')),
        }
      })
      expect(order).toEqual({ reading: true, end: true })
    }
  })

  test('takes the keyboard, with the usual ring', async ({ page }) => {
    await page.goto('/')
    await hydrated(page)
    // From the last article's link, the next stop is this one.
    await page
      .getByRole('region', { name: 'More to read' })
      .getByRole('link')
      .last()
      .focus()
    // WebKit on a Mac takes Option with Tab to stop at a link.
    const webkit = page.context().browser()!.browserType().name() === 'webkit'
    await page.keyboard.press(
      webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
    )
    await expect(study(page)).toBeFocused()
    const ring = await study(page).evaluate((el) => {
      const { outlineStyle, outlineWidth } = getComputedStyle(el)
      return { outlineStyle, wide: parseFloat(outlineWidth) >= 2 }
    })
    expect(ring).toEqual({ outlineStyle: 'solid', wide: true })
  })

  // A small phone, the same at 200% text, and phones at 200% page zoom.
  for (const [width, height, scale] of [
    [320, 640, 100],
    [320, 640, 200],
    [201, 357, 100],
    [188, 277, 100],
  ] as const)
    for (const wide of [false, true])
      test(`at ${width} x ${height}, ${scale}% text, ${wide ? 'a wide font' : 'its usual font'}: whole, and a full target`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height })
        await watchShifts(page)
        await page.goto('/')
        await hydrated(page)
        await study(page).scrollIntoViewIfNeeded()
        expect(await shift(page)).toBe(0)
        if (scale !== 100)
          await page.evaluate((scale) => {
            document.documentElement.style.fontSize = `${scale}%`
          }, scale)
        if (wide) await setInAWideFont(page)
        await study(page).scrollIntoViewIfNeeded()
        const at = await study(page).evaluate((link) => {
          const words = document.createRange()
          words.selectNodeContents(link)
          const text = words.getBoundingClientRect()
          const box = link.getBoundingClientRect()
          const end = document.querySelector('.qt-today__end > p')!
          const note = document.querySelector('.qt-today__testnet')!
          return {
            height: box.height,
            inside:
              text.left >= box.left - 0.5 &&
              text.right <= box.right + 0.5 &&
              text.top >= box.top - 0.5 &&
              text.bottom <= box.bottom + 0.5,
            left: text.left,
            right: text.right,
            clear:
              end.getBoundingClientRect().bottom <= box.top + 0.5 &&
              box.bottom <= note.getBoundingClientRect().top + 0.5,
            page: document.documentElement.scrollWidth,
          }
        })
        expect(at.height).toBeGreaterThanOrEqual(44)
        expect(at).toMatchObject({ inside: true, clear: true })
        expect(at.left).toBeGreaterThanOrEqual(0)
        expect(at.right).toBeLessThanOrEqual(width)
        expect(at.page).toBeLessThanOrEqual(width)
      })

  test('is not on a page with nothing to read', async ({ page }) => {
    for (const data of ['empty', 'unreachable']) {
      await page.goto(`/?data=${data}`)
      await expect(page.getByText(TESTNET)).toBeVisible()
      await expect(study(page)).toHaveCount(0)
    }
  })

  test.describe('with no script', () => {
    test.use({ javaScriptEnabled: false })
    test('is there as a plain link', async ({ page }) => {
      await page.goto('/')
      await expect(study(page)).toBeVisible()
      await expect(study(page)).toHaveAttribute('href', '/contact#volunteer')
    })
  })
})

test.describe('the way to the Quilltip Library', () => {
  const library = (page: Page) =>
    page.getByRole('link', {
      name: 'Read more from the Quilltip Library',
      exact: true,
    })
  const ARTICLE = '/fixture-writer/the-lamp-on-orchard-street'
  const END = 'You are up to date.'
  const MORE_COMES = 'New writing arrives through the day.'
  const endLine = (page: Page) => page.locator('.qt-today__end > p')
  /** Where the links the keyboard stops at lead, from the opening's Read
   * more to the last one of the page itself. */
  const stops = async (page: Page) => {
    // WebKit on a Mac takes Option with Tab to stop at a link.
    const webkit = page.context().browser()!.browserType().name() === 'webkit'
    const key = webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
    await page.locator('.qt-today__opening .qt-button').focus()
    const leadsTo: (string | null)[] = []
    for (let at = 0; at < 20; at++) {
      const now = await page.evaluate(() => ({
        onPage: !!document.activeElement!.closest('.qt-today'),
        href: document.activeElement!.getAttribute('href'),
      }))
      if (!now.onPage) break
      leadsTo.push(now.href)
      await page.keyboard.press(key)
    }
    return leadsTo
  }
  /** Where the row, the opening and the end line are drawn, top to bottom. */
  const drawn = (page: Page) =>
    page.evaluate(() =>
      ['.qt-today__opening', '.qt-today__library', '.qt-today__end']
        .map((part) => ({
          part,
          box: document.querySelector(part)!.getBoundingClientRect(),
        }))
        .sort((a, b) => a.box.top - b.box.top)
        .map(({ part, box }, at, all) => ({
          part,
          covers: at > 0 && box.top < all[at - 1]!.box.bottom - 0.5,
        }))
    )
  const inThisOrder = (...parts: string[]) =>
    parts.map((part) => ({ part: `.qt-today__${part}`, covers: false }))

  test('with one article it is on the first screen, right under the opening', async ({
    page,
  }) => {
    // As much as a browser on a phone of this size shows of the page.
    await page.setViewportSize({ width: 390, height: 664 })
    await watchShifts(page)
    await page.goto('/?data=one&library=open')
    await hydrated(page)
    await expect(library(page)).toHaveAttribute('href', '/library')
    await expect(library(page)).toHaveCount(1)
    // Drawn, and the topmost thing at its middle: the bar does not cover it.
    expect(
      await library(page).evaluate((link) => {
        const { left, top, width, height } = link.getBoundingClientRect()
        return link.contains(
          document.elementFromPoint(left + width / 2, top + height / 2)
        )
      })
    ).toBe(true)
    await expect(endLine(page)).toHaveText(END)
    await expect(page.getByText(MORE_COMES)).toHaveCount(0)
    expect(await drawn(page)).toEqual(inThisOrder('opening', 'library', 'end'))
    expect(await shift(page)).toBe(0)
  })

  test('after a list of articles it stands under the end line', async ({
    page,
  }) => {
    await page.goto('/?library=open')
    await hydrated(page)
    await expect(library(page)).toHaveCount(1)
    await expect(endLine(page)).toHaveText(`${END} ${MORE_COMES}`)
    expect(await drawn(page)).toEqual(inThisOrder('opening', 'end', 'library'))
  })

  for (const said of ['closed', 'unsaid'])
    test(`with one article and the Library ${said}, the page speaks of none`, async ({
      page,
    }) => {
      await page.goto(`/?data=one&library=${said}`)
      await hydrated(page)
      await expect(page.getByText('Quilltip Library')).toHaveCount(0)
      await expect(endLine(page)).toHaveText(`${END} ${MORE_COMES}`)
      expect(await stops(page)).toEqual([ARTICLE, '/contact#volunteer'])
    })

  test('the keyboard takes it right after the article, with the usual ring', async ({
    page,
  }) => {
    await page.goto('/?data=one&library=open')
    await hydrated(page)
    expect(await stops(page)).toEqual([
      ARTICLE,
      '/library',
      '/contact#volunteer',
    ])
    await page.locator('.qt-today__opening .qt-button').focus()
    const webkit = page.context().browser()!.browserType().name() === 'webkit'
    await page.keyboard.press(
      webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
    )
    await expect(library(page)).toBeFocused()
    const ring = await library(page).evaluate((link) => {
      const { outlineStyle, outlineWidth } = getComputedStyle(link)
      return { outlineStyle, wide: parseFloat(outlineWidth) >= 2 }
    })
    expect(ring).toEqual({ outlineStyle: 'solid', wide: true })
  })

  // With room for a second column, the page is a grid: it is drawn in the
  // order it is read there too.
  for (const width of [1024, 1440])
    test(`at ${width} it is drawn where it is read`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/?data=one&library=open')
      await hydrated(page)
      expect(await drawn(page)).toEqual(
        inThisOrder('opening', 'library', 'end')
      )
      await page.goto('/?library=open')
      await hydrated(page)
      expect(await drawn(page)).toEqual(
        inThisOrder('opening', 'end', 'library')
      )
    })

  for (const [width, height] of [
    [320, 640],
    [390, 844],
  ] as const)
    for (const scale of [100, 200])
      for (const [font, wide] of FONTS)
        test(`at ${width} x ${height}, ${scale}% text, in ${font}: all its words, and a full target`, async ({
          page,
        }) => {
          await page.setViewportSize({ width, height })
          for (const data of ['one', 'ready']) {
            await page.goto(`/?data=${data}&library=open`)
            await hydrated(page)
            await page.evaluate((scale) => {
              document.documentElement.style.fontSize = `${scale}%`
            }, scale)
            if (wide) await setInAWideFont(page)
            await library(page).scrollIntoViewIfNeeded()
            const row = page.locator('.qt-today__library')
            expect(await unreadableWords(row), data).toEqual([])
            expect(await pastTheEdge(page), data).toEqual([])
            expect(
              (await library(page).boundingBox())!.height,
              data
            ).toBeGreaterThanOrEqual(44)
            expect(await drawn(page), data).toEqual(
              data === 'one'
                ? inThisOrder('opening', 'library', 'end')
                : inThisOrder('opening', 'end', 'library')
            )
          }
        })

  test('a page that could not be read speaks of none', async ({ page }) => {
    await page.goto('/?data=unreachable&library=open')
    await expect(page.getByText(TESTNET)).toBeVisible()
    await expect(page.getByText('Quilltip Library')).toHaveCount(0)
  })

  test.describe('with no script', () => {
    test.use({ javaScriptEnabled: false })
    test('is there as a plain link', async ({ page }) => {
      await page.goto('/?data=one&library=open')
      await expect(library(page)).toBeVisible()
      await expect(library(page)).toHaveAttribute('href', '/library')
    })
  })
})

test('an empty catalogue says so and offers the one way to fill it', async ({
  page,
}) => {
  await page.goto('/?data=empty')
  await expect(page.getByText('Nothing to read yet.')).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Write the first article' })
  ).toHaveAttribute('href', '/write')
  await expect(page.getByRole('region', { name: 'More to read' })).toHaveCount(
    0
  )
  // The page keeps one level-1 heading, and still says tips are practice.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Today')
  await expect(page.getByText(TESTNET)).toBeVisible()
})

test('a backend that does not answer still gives a page', async ({ page }) => {
  await page.goto('/?data=unreachable')
  await expect(page.getByText(TESTNET)).toBeVisible()
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'Today could not be loaded right now.',
    })
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Try again' })).toHaveAttribute(
    'href',
    '/'
  )
})

for (const width of [360, 375, 390, 768]) {
  for (const data of ['ready', 'long', 'worst']) {
    test(`no horizontal page scroll at ${width} (${data} text)`, async ({
      page,
    }) => {
      await seed(page, {
        token: true,
        places: [{ ...PLACE, title: `${PLACE.title} `.repeat(8) }],
        memory: { draft: true },
      })
      await page.setViewportSize({ width, height: 800 })
      await page.goto(`/?data=${data}&auth=signed-in&draft=some`)
      await expect(place(page)).toBeVisible()
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth
        )
      ).toBeLessThanOrEqual(0)
    })
  }
}

test('offline: a note over the top edge, and the text stays where it is', async ({
  page,
  context,
}) => {
  await watchShifts(page)
  await page.goto('/')
  const before = await titleTop(page)
  await context.setOffline(true)
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'Offline. Reading still works.' })
  ).toBeVisible()
  expect(await titleTop(page)).toBe(before)
  await context.setOffline(false)
  await expect(page.getByText('Offline. Reading still works.')).toHaveCount(0)
})

// Today is a size container on every width (the side column follows the
// page's width). Inline-size containment does not make it the containing
// block of a fixed element, so the offline note stays at the top of the
// screen while the page scrolls under it.
for (const width of [390, 1280, 1440]) {
  test(`offline at ${width}: the note stays at the top edge while the page scrolls`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/')
    const before = await titleTop(page)
    await context.setOffline(true)
    const note = page
      .getByRole('status')
      .filter({ hasText: 'Offline. Reading still works.' })
    await expect(note).toBeVisible()
    expect(await titleTop(page)).toBe(before)
    const top = async () => (await note.boundingBox())!.y
    const at = await top()
    expect(at).toBeLessThanOrEqual(1)
    await page.evaluate(() => scrollBy(0, 1000))
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(900)
    expect(await top()).toBe(at)
    await expect(note).toBeInViewport()
    await context.setOffline(false)
  })
}

test('stored text goes into the page as text, never as markup', async ({
  page,
}) => {
  const markup = '<img src=x onerror="window.__ran=1">Kitchen'
  await seed(page, {
    places: [{ ...PLACE, title: markup, sentence: markup }],
  })
  await page.goto('/')
  await expect(place(page)).toContainText(markup)
  expect(await page.locator('.qt-today__resume img').count()).toBe(0)
  expect(await page.evaluate(() => (window as { __ran?: number }).__ran)).toBe(
    undefined
  )
})
