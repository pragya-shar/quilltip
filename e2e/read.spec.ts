import { expect, test, type Locator, type Page } from '@playwright/test'
import { SKIP_SELECTOR } from '../hooks/read/passageOffsets'
import { SHARE_CHANGED_NOTICE } from '../lib/share/landing'
import { isolated } from '../lib/text/isolate'
import {
  ARTICLE,
  ARTICLE_PATH,
  LINES,
  TITLE,
  WRITER,
} from './fixtures/read/article'
import {
  TIP_FINAL_REFUSAL_SHORT,
  TIP_FINAL_REFUSAL_WORDS,
} from '../system/money/tip'
import {
  PRICE_PAUSE_AT_PRESS,
  PRICE_PAUSE_FIGURE,
  PRICE_PAUSE_WORDS,
} from '../lib/payments/pricePause'
import { FONTS, notWhole, setInAWideFont } from './helpers/wideFont'

// The article view on the application shell, on a fake payments runtime
// (e2e/fixtures/read). Real input only: touch taps on touch contexts, keys
// on the keyboard, mouse drags on the desktop. No synthetic events and no
// `force`. Each test has its own run id, so the fixture server keeps its
// tips and saved lines apart.

let run = ''
test.beforeEach(({}, info) => {
  run = `${info.project.name}-${info.testId}-${Date.now()}`
})

const touch = (page: Page) =>
  page.context().browser() !== null && test.info().project.use.hasTouch === true
const isWebKit = (page: Page) =>
  page.context().browser()?.browserType().name() === 'webkit'
/** Tab, with WebKit's option that includes buttons (as Safari's setting). */
const tabKey = (page: Page) => (isWebKit(page) ? 'Alt+Tab' : 'Tab')

/** The embedded player's host: never reached from the suite. */
const VIDEO_HOST = /^https:\/\/www\.youtube-nocookie\.com\//

async function open(page: Page, query = '') {
  await page.route(VIDEO_HOST, (route) => route.abort())
  await page.goto(`${ARTICLE_PATH}?run=${run}${query}`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

/**
 * A finger tap or a mouse click at the middle of `target`, as a person
 * makes it. Playwright's own tap scrolls a sticky element "into view" first,
 * which no finger does, so the point is pressed directly.
 */
async function press(page: Page, target: Locator) {
  await expect(target).toBeVisible()
  // A tap lands where the target is once the page has stopped scrolling,
  // and, in a sheet, once the sheet has stopped moving in.
  await settled(page)
  await sheetAtRest(target)
  let box = await target.boundingBox()
  const viewport = page.viewportSize()!
  if (!box || box.y < 0 || box.y + box.height > viewport.height) {
    await target.scrollIntoViewIfNeeded()
    box = await target.boundingBox()
  }
  const x = box!.x + box!.width / 2
  const y = box!.y + box!.height / 2
  // The page clips what runs off its sides, so no scroll brings it back: a
  // press there reaches nothing, and the test would fail later, elsewhere.
  if (x < 0 || x >= viewport.width)
    throw new Error(
      `The point to press is off the screen sideways: x ${Math.round(x)}, and the screen is ${viewport.width} px wide (${target}).`
    )
  if (touch(page)) await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)
}

/**
 * The middle of `needle` in the body, scrolled to the middle of the screen
 * (or only measured, with `scroll: false`). The middle is taken within the
 * page's scroll padding, which the pushed header changes as it shows or
 * hides: a second scroll can move the page by half of it.
 */
async function pointAt(page: Page, needle: string, { scroll = true } = {}) {
  return page.evaluate(
    ([needle, scroll]) => {
      const body = document.getElementById('read-body')!
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(needle)
        if (at < 0) continue
        const range = document.createRange()
        const middle = at + Math.floor(needle.length / 2)
        range.setStart(node, middle)
        range.setEnd(node, middle + 1)
        if (scroll)
          node.parentElement!.scrollIntoView({
            block: 'center',
            behavior: 'instant',
          })
        const rect = range.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      }
      throw new Error(`Not in the body: ${needle}`)
    },
    [needle, scroll] as const
  )
}

/**
 * Waits until the page has stopped scrolling: WebKit can still be moving a
 * moment after a landing or a chosen line, and a tap must hit where it aims.
 */
/**
 * Waits until the page has fired no scroll event for `quietMs`. For the
 * browser's own smooth scrolls (PageDown): under load WebKit can pause one
 * for longer than `settled`'s 100 ms polls, which then reads a page still
 * in mid-scroll as still.
 */
async function scrollQuiet(page: Page, quietMs = 600) {
  await page.evaluate(
    (quietMs) =>
      new Promise<void>((done) => {
        let timer = setTimeout(finish, quietMs)
        function finish() {
          removeEventListener('scroll', again)
          done()
        }
        function again() {
          clearTimeout(timer)
          timer = setTimeout(finish, quietMs)
        }
        addEventListener('scroll', again, { passive: true })
      }),
    quietMs
  )
}

async function settled(page: Page) {
  let last = -1
  await expect
    .poll(
      async () => {
        const now = await page.evaluate(() => window.scrollY)
        const held = now === last
        last = now
        return held
      },
      { intervals: [100] }
    )
    .toBe(true)
}

/** A tap (touch) or a click (mouse) on a sentence in the text. */
/**
 * Waits until the pushed header watches the scroll and no gesture of the
 * reader's is under way (`data-scrolling`, where the header marks one),
 * then until the page is still: its show or hide, and the scroll padding
 * it sets, have happened.
 */
async function headerAtRest(page: Page) {
  const header = page.locator('.qt-pushed__header')
  await expect(header).toHaveAttribute('data-watching', '')
  await expect(header).not.toHaveAttribute('data-scrolling', '')
  await settled(page)
}

/**
 * Waits until the sheet or dialog holding `target`, if any, has finished
 * moving: its animations done and its panel at rest. A tap measured while
 * a sheet slides in lands where the control was, not where it is.
 */
async function sheetAtRest(target: Locator) {
  const moving = () =>
    target.evaluate(async (el) => {
      const dialog = el.closest('dialog')
      if (!dialog) return false
      await Promise.all(
        dialog
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished.catch(() => {}))
      )
      const panel = dialog.firstElementChild
      const transform = panel ? getComputedStyle(panel).transform : 'none'
      return !(
        transform === 'none' || /^matrix\(1, 0, 0, 1, 0, 0\)$/.test(transform)
      )
    })
  await expect.poll(moving, { intervals: [50] }).toBe(false)
}

/** A tap on `needle`, brought to the middle first unless `scroll: false`. */
async function tapLine(page: Page, needle: string, { scroll = true } = {}) {
  if (scroll) {
    await pointAt(page, needle)
    await settled(page)
  }
  const { x, y } = await pointAt(page, needle, { scroll: false })
  if (touch(page)) await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)
}

/** Marks the kept intent as the sign-in that follows it does. */
async function signedIn(page: Page) {
  await page.evaluate(() => {
    const key = 'quilltip:sign-in-intent'
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (stored)
      sessionStorage.setItem(key, JSON.stringify({ ...stored, signedIn: true }))
  })
}

async function server(page: Page) {
  const response = await page.request.get(`/api/tips?run=${run}`)
  return (await response.json()) as {
    requests: number
    accepted: {
      requestId: string
      cents: number
      target: {
        kind: string
        passage?: { text: string; startOffset: number; endOffset: number }
      }
    }[]
  }
}

const TITLE_FOR_PLACE = TITLE

const tipButton = (page: Page) =>
  page.locator('.qt-read__dock').getByRole('button', { name: /^Tip/ })
const chosenTick = (page: Page) =>
  page.locator('.qt-read__tick[data-kind="chosen"]')

/** Waits until the scroll and the saved place both hold. */
async function placeHeld(page: Page) {
  await settled(page)
  let lastAt: number | null = null
  await expect
    .poll(
      async () => {
        const at = await page.evaluate(
          () =>
            (JSON.parse(
              localStorage.getItem('quilltip:reading-position:v2') ?? '[]'
            )[0]?.at as number | undefined) ?? null
        )
        const held = at !== null && at === lastAt
        lastAt = at
        return held
      },
      { intervals: [300] }
    )
    .toBe(true)
}

/**
 * How far the saved sentence sits from the reading line, a third down. The
 * saved offset counts the body's text as the view does, without captions.
 */
async function offFromReadingLine(page: Page) {
  return page.evaluate((skip) => {
    const [place] = JSON.parse(
      localStorage.getItem('quilltip:reading-position:v2') ?? '[]'
    )
    const body = document.getElementById('read-body')!
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    let seen = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest(skip)) continue
      const length = node.textContent!.length
      if (seen + length > place.at) {
        const range = document.createRange()
        range.setStart(node, place.at - seen)
        range.setEnd(node, place.at - seen + 1)
        return Math.abs(range.getBoundingClientRect().top - innerHeight / 3)
      }
      seen += length
    }
    return Infinity
  }, SKIP_SELECTOR)
}

/** The external page an article links to, served by the suite. */
const EXTERNAL = /^https:\/\/example\.org\//
const externalLink = (page: Page) =>
  page.locator('#read-body a[href="https://example.org/ledgers"]')

test('the article reads in full with its title, byline and end', async ({
  page,
}) => {
  await open(page)
  await expect(page.getByRole('link', { name: 'Tomás Reyes' })).toHaveAttribute(
    'href',
    '/tomas'
  )
  await expect(page.getByText('6 min read')).toBeVisible()
  await expect(page.locator('#read-body')).toContainText(LINES.late)
  await expect(page.locator('#read-body h2#h-the-line')).toHaveText('The line')
  await expect(
    page.getByRole('link', {
      name: 'Read more: The last keeper of the Ras al-Hadd light',
    })
  ).toHaveAttribute('href', '/noor/the-last-keeper')
  // Signed in with a balance: the caption states it once, with testnet.
  await expect(
    page.locator('.qt-read__dock .qt-balance-caption')
  ).toContainText('$18.40')
  await expect(
    page.locator('.qt-read__dock .qt-read__testnet-first')
  ).toHaveText('Stellar testnet. No cash value.')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
})

test('the embedded video is a fixed, sandboxed no-cookie frame', async ({
  page,
}) => {
  await open(page)
  const frame = page.locator('#read-body [data-youtube-video] iframe')
  await expect(frame).toHaveCount(1)
  expect(
    await frame.evaluate((el) =>
      Object.fromEntries(Array.from(el.attributes, (a) => [a.name, a.value]))
    )
  ).toEqual({
    src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    title: 'YouTube video',
    width: '640',
    height: '360',
    loading: 'lazy',
    referrerpolicy: 'strict-origin-when-cross-origin',
    sandbox: 'allow-scripts allow-same-origin allow-presentation',
    allow: 'encrypted-media; picture-in-picture; fullscreen',
    allowfullscreen: 'true',
  })
  // The image is the site's own path, sent with no referrer.
  await expect(page.locator('#read-body img').first()).toHaveAttribute(
    'referrerpolicy',
    'no-referrer'
  )
})

test('a tap on a line chooses that sentence, for free, and a second tap lets it go', async ({
  page,
}) => {
  await open(page)
  const height = () =>
    page
      .locator('#read-body')
      .evaluate((el) => el.getBoundingClientRect().height)
  const before = await height()
  await tapLine(page, 'person next to')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await expect(chosenTick(page)).toBeVisible()
  // The mark adds no padding or margin: no line moves when a line is chosen.
  expect(await height()).toBe(before)
  // Not colour alone: the chosen line is the system's underlined mark.
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate
  )
  expect((await server(page)).requests).toBe(0)

  await tapLine(page, 'person next to')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(chosenTick(page)).toHaveCount(0)
})

test('Escape lets the chosen line go', async ({ page }) => {
  await open(page)
  await tapLine(page, 'boy who carried')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await page.keyboard.press('Escape')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
})

test('a tip on a line is sent once, keeps the line in view, and has a receipt', async ({
  page,
}) => {
  await open(page)
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  const status = page.locator('.qt-read__dock .qt-tip__button')
  await expect(status).toContainText('Sent')
  await expect(status).toBeFocused()

  const { accepted, requests } = await server(page)
  expect(requests).toBe(1)
  expect(accepted).toHaveLength(1)
  expect(accepted[0]!.cents).toBe(100)
  expect(accepted[0]!.target.passage?.text).toBe(LINES.gate)

  // The tipped line stays visible above the dock and the confirmation.
  await expect(
    sharePeek(page).getByRole('button', { name: 'Share this line' })
  ).toBeVisible()
  const measure = () =>
    page.evaluate((line) => {
      const body = document.getElementById('read-body')!
      const at = body.textContent!.indexOf(line)
      void at
      const dock = document
        .querySelector('.qt-read__dock')!
        .getBoundingClientRect()
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const i = node.textContent!.indexOf(line)
        if (i < 0) continue
        const range = document.createRange()
        range.setStart(node, i)
        range.setEnd(node, i + line.length)
        const rect = range.getBoundingClientRect()
        return {
          top: rect.top,
          bottom: rect.bottom,
          dockTop: dock.top,
          // Tipped by you: the full marker and a ✓ with words.
          tipped:
            node.parentElement?.matches('mark.qt-mark[data-state="mine"]') ===
              true &&
            (node.parentElement.nextElementSibling?.textContent ?? '').includes(
              'You tipped this line'
            ),
        }
      }
      return null
    }, LINES.gate)
  // Settled: the view may scroll the line up smoothly.
  await expect
    .poll(async () => {
      const at = await measure()
      return at !== null && at.top >= 0 && at.bottom < at.dockTop
    })
    .toBe(true)
  const visible = await measure()
  expect(visible).not.toBeNull()
  expect(visible!.top).toBeGreaterThanOrEqual(0)
  expect(visible!.bottom).toBeLessThan(visible!.dockTop)
  expect(visible!.tipped).toBe(true)

  // The receipt opens as a sheet with focus on its title.
  await press(page, page.getByRole('button', { name: 'Receipt' }))
  const sheet = page.getByRole('dialog', { name: 'Receipt' })
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText(LINES.gate)
  await expect(sheet).toContainText('to Tomás Reyes for this line')
  await expect(sheet).toContainText('Final')
  // The split, by the server's rule, and the one testnet sentence.
  await expect(sheet).toContainText('To Tomás$0.975 (97.5%)')
  await expect(sheet).toContainText('To Quilltip$0.025 (2.5%)')
  await expect(sheet).toContainText(
    'Quilltip runs on Stellar testnet. Tips have no cash value.'
  )
  await expect(sheet.locator('[data-modal-title]')).toBeFocused()
  await press(page, sheet.getByRole('button', { name: 'Keep reading' }))
  await expect(sheet).toBeHidden()
  expect((await server(page)).accepted).toHaveLength(1)

  // Back to idle after Sent, with nothing chosen. A later line still
  // gets its own offsets: the ✓ is not part of the text.
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await tapLine(page, 'rarely remembers')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  const after = await server(page)
  expect(after.accepted.map((tip) => tip.target.passage?.text)).toEqual([
    LINES.gate,
    LINES.quote,
  ])
})

test('the tip bar works by keyboard: amount, then tip', async ({ page }) => {
  test.skip(touch(page), 'Keyboard on the desktop projects')
  await open(page)
  const amount = page.getByRole('button', { name: 'Change amount' })
  await amount.focus()
  await page.keyboard.press('Enter')
  const tray = page.getByRole('radiogroup', { name: 'Tip amount' })
  await expect(tray).toBeVisible()
  await expect(
    tray.getByRole('radio', { name: '$1', exact: true })
  ).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(
    tray.getByRole('radio', { name: '$2', exact: true })
  ).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Enter')
  await expect(tray).toBeHidden()
  await expect(amount).toBeFocused()
  // Choosing an amount never sends.
  expect((await server(page)).requests).toBe(0)
  await page.keyboard.press(tabKey(page))
  await expect(tipButton(page)).toBeFocused()
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $2')
  await page.keyboard.press('Enter')
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  const { accepted } = await server(page)
  expect(accepted.map((tip) => [tip.cents, tip.target.kind])).toEqual([
    [200, 'article'],
  ])
})

test('the receipt sheet keeps focus inside and gives it back', async ({
  page,
}) => {
  test.skip(touch(page), 'Keyboard on the desktop projects')
  await open(page)
  await tipButton(page).focus()
  await page.keyboard.press('Enter')
  const receipt = page.getByRole('button', { name: 'Receipt' })
  await expect(receipt).toBeVisible()
  await receipt.focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Receipt' })
  await expect(sheet.locator('[data-modal-title]')).toBeFocused()
  // Tab moves through the sheet and wraps; it never leaves it.
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press(tabKey(page))
    expect(
      await sheet.evaluate((el) => el.contains(document.activeElement))
    ).toBe(true)
  }
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  // The toast that opened it may be gone; focus is never left on nothing.
  expect(
    await page.evaluate(
      () =>
        document.activeElement !== null &&
        document.activeElement !== document.body
    )
  ).toBe(true)
})

test('the receipt leads to more from the writer and closes on the way', async ({
  page,
}) => {
  const sheet = await openTipReceipt(page, false)
  await expect(sheet).toBeVisible()
  const more = sheet.getByRole('link', { name: 'More from Tomás' })
  await expect(more).toBeVisible()
  await expect(more).toHaveAttribute('href', `/${WRITER}`)
  // Measured once the sheet has stopped moving in (a desktop dialog scales).
  await sheetAtRest(more)
  const box = (await more.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(44)
  expect(box.width).toBeGreaterThanOrEqual(44)
  // The receipt's own lines are as before.
  await expect(sheet).toContainText('To Tomás$0.975 (97.5%)')
  await expect(sheet).toContainText('To Quilltip$0.025 (2.5%)')

  await press(page, more)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Tomás Reyes' })
  ).toBeVisible()
  expect(new URL(page.url()).pathname).toBe(`/${WRITER}`)
  await expect(page.getByRole('dialog', { name: 'Receipt' })).toHaveCount(0)

  // Back returns to the article, with the receipt closed.
  await page.goBack()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  expect(new URL(page.url()).pathname).toBe(ARTICLE_PATH)
  await expect(tipButton(page)).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Receipt' })).toBeHidden()
})

test.describe('Follow on the receipt', () => {
  const receipt = async (page: Page, query = '') => {
    await open(page, query)
    await press(page, tipButton(page))
    await press(page, page.getByRole('button', { name: 'Receipt' }))
    const sheet = page.getByRole('dialog', { name: 'Receipt' })
    await expect(sheet.getByRole('link', { name: /^More from / })).toBeVisible()
    return sheet
  }
  const follow = (sheet: Locator) =>
    sheet.getByRole('button', { name: 'Follow Tomás', exact: true })
  const following = (sheet: Locator) =>
    sheet.getByRole('button', { name: 'Following Tomás. Stop following' })
  const asked = (page: Page) =>
    page.evaluate(async (run) => {
      const response = await fetch(`/api/mutations?run=${run}`)
      const saved = (await response.json()) as { name: string; args: unknown }[]
      return saved.filter((m) => m.name === 'follows:set').map((m) => m.args)
    }, run)

  test('a tap follows, a second tap stops, and nothing moves', async ({
    page,
  }) => {
    const sheet = await receipt(page)
    await expect(follow(sheet)).toBeVisible()
    await expect(follow(sheet)).toHaveText(/Follow Tomás/)
    await sheetAtRest(follow(sheet))
    const box = (await follow(sheet).boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.width).toBeGreaterThanOrEqual(44)

    await press(page, follow(sheet))
    await expect(following(sheet)).toBeVisible()
    await expect(
      following(sheet).getByText('Following', { exact: true })
    ).toBeVisible()
    await expect(
      sheet.getByRole('status').filter({ hasText: 'You follow Tomás.' })
    ).toHaveCount(1)
    expect(await following(sheet).boundingBox()).toEqual(box)

    await press(page, following(sheet))
    await expect(follow(sheet)).toBeVisible()
    expect(await asked(page)).toEqual([
      { writerId: ARTICLE.author.id, on: true },
      { writerId: ARTICLE.author.id, on: false },
    ])
    await expect(sheet).toBeVisible()
  })

  /** The marks that show in the button, and where its words start. */
  const label = (button: Locator) =>
    button.evaluate((el) => {
      const shown = (node: Element) =>
        getComputedStyle(node).visibility === 'visible'
      const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const starts: number[] = []
      while (words.nextNode()) {
        if (!shown(words.currentNode.parentElement!)) continue
        const range = document.createRange()
        range.selectNodeContents(words.currentNode)
        starts.push(range.getBoundingClientRect().left)
      }
      return {
        words: [...el.querySelectorAll(':scope > span')]
          .filter(shown)
          .map((span) => (span as HTMLElement).innerText.trim()),
        marks: [...el.querySelectorAll('svg')]
          .filter(shown)
          .map((svg) =>
            svg
              .querySelector('use')!
              .getAttribute('href')!
              .split('#qt-i-')
              .at(1)
          ),
        start: Math.min(...starts),
      }
    })

  for (const [query, words] of [
    ['', 'the usual name'],
    ['&writer=longest', 'the longest name'],
  ] as const)
    test(`a plus, then a tick, leads words that start in one place (${words})`, async ({
      page,
    }) => {
      const sheet = await receipt(page, query)
      const button = sheet.getByRole('button', { name: /^Follow/ })
      await sheetAtRest(button)
      const before = await label(button)
      const box = await button.boundingBox()
      expect(before.marks).toEqual(['add'])
      expect(before.words).toEqual([
        `Follow ${query ? 'Wolfgangalexandrovic' : 'Tomás'}`,
      ])
      await press(page, button)
      await expect(button).toHaveAccessibleName(/^Following /)
      const after = await label(button)
      expect(after.marks).toEqual(['done'])
      expect(after.words).toEqual(['Following'])
      expect(after.start).toBe(before.start)
      expect(await button.boundingBox()).toEqual(box)
    })

  test('the link to the writer is underlined, the button is not', async ({
    page,
  }) => {
    const sheet = await receipt(page)
    await sheetAtRest(follow(sheet))
    if (!touch(page)) await page.mouse.move(0, 0)
    const line = (of: Locator) =>
      of.evaluate((el) => getComputedStyle(el).textDecorationLine)
    const more = sheet.getByRole('link', { name: 'More from Tomás' })
    expect(await line(more)).toBe('underline')
    expect(await line(follow(sheet))).toBe('none')
    if (touch(page)) return
    // Under a mouse its line takes the ink of the words.
    await more.hover()
    await expect
      .poll(() =>
        more.evaluate((el) => {
          const { color, textDecorationColor } = getComputedStyle(el)
          return textDecorationColor === color
        })
      )
      .toBe(true)
  })

  test('a space shows between "More from" and the name', async ({ page }) => {
    const sheet = await receipt(page)
    const more = sheet.getByRole('link', { name: 'More from Tomás' })
    await sheetAtRest(more)
    const gap = await more.evaluate((el) => {
      const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const ink = (from: number, to: number) => {
        const range = document.createRange()
        range.setStart(words.currentNode, from)
        range.setEnd(words.currentNode, to)
        return range.getBoundingClientRect()
      }
      words.nextNode()
      const before = ink(0, words.currentNode.textContent!.trimEnd().length)
      words.nextNode()
      const name = ink(0, words.currentNode.textContent!.length)
      return {
        line: name.top - before.top,
        space:
          (name.left - before.right) /
          parseFloat(getComputedStyle(el).fontSize),
      }
    })
    // The two parts share one line: a wrapped name sits a full line lower.
    expect(Math.abs(gap.line)).toBeLessThan(1)
    // A word space, of about a quarter of the text's size.
    expect(gap.space).toBeGreaterThan(0.15)
    expect(gap.space).toBeLessThan(0.5)
  })

  for (const [font, wide] of FONTS)
    test(`both actions share one line on a 320 wide screen (${font})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 568 })
      const sheet = await receipt(page)
      if (wide) await setInAWideFont(page)
      await sheetAtRest(follow(sheet))
      const button = (await follow(sheet).boundingBox())!
      const link = sheet.getByRole('link', { name: 'More from Tomás' })
      const more = (await link.boundingBox())!
      expect(more.y).toBe(button.y)
      expect(more.x).toBeGreaterThanOrEqual(button.x + button.width)
      // Its words take a second line in its own box where they need one.
      expect(more.height).toBe(button.height)
      expect(await notWhole(link)).toEqual([])
    })

  test('a writer already followed reads Following', async ({ page }) => {
    const sheet = await receipt(page, '&follow=on')
    await expect(following(sheet)).toBeVisible()
    await expect(follow(sheet)).toHaveCount(0)
  })

  test('a tap that fails goes back and says so', async ({ page }) => {
    const sheet = await receipt(page, '&follow=refused')
    await press(page, follow(sheet))
    await expect(
      page.getByText(`Not following ${isolated('Tomás')}. Try again.`)
    ).toBeVisible()
    await expect(follow(sheet)).toBeVisible()
    await expect(following(sheet)).toHaveCount(0)
  })

  for (const [code, words] of [
    [
      'NOT_SIGNED_IN',
      `Not following ${isolated('Tomás')}. Sign in again, then try once more.`,
    ],
    ['FOLLOW_SELF', `Not following ${isolated('Tomás')}. Try again.`],
    ['WRITER_NOT_FOUND', 'This writer is no longer on Quilltip.'],
  ] as const)
    test(`a tap the server refuses goes back, and nothing says it was kept (${code})`, async ({
      page,
    }) => {
      const sheet = await receipt(page, `&follow=${code}`)
      const button = follow(sheet)
      await sheetAtRest(button)
      const box = await button.boundingBox()
      await press(page, button)
      await expect(page.getByText(words, { exact: true })).toBeVisible()
      await expect(button).toBeVisible()
      expect(await button.boundingBox()).toEqual(box)
      await expect(
        sheet.getByRole('status').filter({ hasText: /follow/i })
      ).toHaveCount(0)
    })

  /** The fixture's Follow: what the server does while the receipt is open. */
  const followServer = (page: Page, act: 'answer' | 'failRead' | 'signOut') =>
    page.evaluate(
      (act) =>
        (window as unknown as { follow: Record<string, () => void> }).follow[
          act
        ]!(),
      act
    )

  /** How far the toast on the screen reaches over the receipt's next steps
   * and its buttons, and past the screen's edges: nothing, or it is named. */
  const toastCovers = async (sheet: Locator) => {
    const toast = sheet.locator('.qt-toast')
    await expect(toast).toBeVisible()
    await sheetAtRest(toast)
    return sheet.evaluate((el) => {
      const toast = el.querySelector('.qt-toast')!.getBoundingClientRect()
      const under = [
        ...el.querySelectorAll(
          '.qt-receipt__follow, .qt-receipt__next a, .qt-receipt__actions button'
        ),
      ].flatMap((step) => {
        const { top, bottom } = step.getBoundingClientRect()
        return top < toast.bottom && bottom > toast.top ? [step.className] : []
      })
      return toast.top < 0 || toast.bottom > innerHeight
        ? [...under, 'off the screen']
        : under
    })
  }

  for (const [width, height, scale] of [
    [390, 844, 100],
    [390, 844, 200],
    [320, 568, 100],
    [900, 600, 100],
    [1440, 900, 100],
  ] as const)
    test(`at ${width} by ${height} and ${scale}% text a toast leaves the next steps in sight`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      await page.addInitScript((scale) => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = `${scale}%`
        })
      }, scale)
      const sheet = await receipt(page, '&follow=refused')
      await press(page, follow(sheet))
      expect(await toastCovers(sheet)).toEqual([])
    })

  test('with no answer for 8 s the follow stays, and one toast says it is still saving', async ({
    page,
  }) => {
    const sheet = await receipt(page, '&follow=slow')
    await press(page, follow(sheet))
    await expect(following(sheet)).toBeVisible()
    const late = page.getByText('Still saving. Quilltip keeps trying.')
    await expect(late).toHaveCount(0)
    await expect(late).toBeVisible({ timeout: 10_000 })
    // Said once: by the toast's own region, and by no other.
    await expect(
      sheet.getByRole('status').filter({ hasText: /still saving/i })
    ).toHaveCount(1)
    expect(await toastCovers(sheet)).toEqual([])
    await expect(following(sheet)).toBeVisible()
    await followServer(page, 'answer')
    await expect(late).toHaveCount(0)
    await page.waitForTimeout(300)
    await expect(page.locator('.qt-toast')).toHaveCount(0)
    await expect(following(sheet)).toBeVisible()
  })

  for (const [name, act] of [
    ['the read fails', 'failRead'],
    ['the reader is signed out', 'signOut'],
  ] as const)
    test(`when ${name} the button goes and the link beside it stays where it was`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 568 })
      const sheet = await receipt(page)
      const slot = sheet.locator('.qt-receipt__follow')
      const more = sheet.getByRole('link', { name: 'More from Tomás' })
      await sheetAtRest(more)
      const link = await more.boundingBox()
      const held = await slot.boundingBox()
      await followServer(page, act)
      await expect(follow(sheet)).toHaveCount(0)
      await expect(slot).toBeHidden()
      expect(await more.boundingBox()).toEqual(link)
      expect(await slot.boundingBox()).toEqual(held)
      // Not reached by key, and its status region is still there.
      await slot.evaluate((el) => (el as HTMLElement).focus())
      await expect(slot).not.toBeFocused()
      await expect(
        sheet.locator('.qt-receipt__next [role="status"]')
      ).toHaveText('')
    })

  test('at the limit the reader is told why', async ({ page }) => {
    const sheet = await receipt(page, '&follow=FOLLOW_LIMIT')
    await press(page, follow(sheet))
    await expect(
      page.getByText(
        `Not following ${isolated('Tomás')}. You already follow 200 writers, the most you can.`
      )
    ).toBeVisible()
    await expect(follow(sheet)).toBeVisible()
  })

  for (const state of ['own', 'unread', 'silent']) {
    test(`not offered when the answer is ${state}`, async ({ page }) => {
      // The same receipt offers it when the answer is there.
      await expect(follow(await receipt(page))).toBeVisible()
      const sheet = await receipt(page, `&follow=${state}`)
      await expect(
        sheet.getByRole('button', { name: 'Keep reading' })
      ).toBeVisible()
      // Long enough for an answer to have drawn it.
      await page.waitForTimeout(300)
      await expect(follow(sheet)).toHaveCount(0)
      await expect(following(sheet)).toHaveCount(0)
      await expect(
        page.getByRole('heading', {
          level: 1,
          name: TITLE,
          includeHidden: true,
        })
      ).toHaveCount(1)
    })
  }

  for (const [writer, name] of [
    ['longest', 'Wolfgangalexandrovic'],
    ['over', 'the writer'],
    ['one', 'Q'],
  ] as const)
    for (const [font, wide] of FONTS)
      test(`fits a 320 wide receipt and stays put (${writer} name, ${font})`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 320, height: 568 })
        const sheet = await receipt(page, `&writer=${writer}`)
        if (wide) await setInAWideFont(page)
        const button = sheet.getByRole('button', {
          name: new RegExp(`^Follow(ing)? ${name}`),
        })
        // On this short screen the two buttons stay at the bottom edge: Follow
        // is above them without a scroll.
        await sheetAtRest(button)
        await expect(button).toBeVisible()
        const box = (await button.boundingBox())!
        const actions = (await sheet
          .locator('.qt-receipt__actions')
          .boundingBox())!
        expect(box.y + box.height).toBeLessThanOrEqual(actions.y)
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(320)
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(box.width).toBeGreaterThanOrEqual(44)
        // Follow first; the link is after it, beside or on its own line.
        const link = sheet.getByRole('link', { name: /^More from / })
        const more = (await link.boundingBox())!
        expect(await notWhole(link)).toEqual([])
        if (more.y < box.y + box.height)
          expect(more.x).toBeGreaterThanOrEqual(box.x + box.width)
        else expect(more.x).toBe(box.x)
        await press(page, button)
        await expect(button).toHaveAccessibleName(
          `Following ${name}. Stop following`
        )
        expect(await button.boundingBox()).toEqual(box)
      })
})

for (const [writer, name] of [
  ['longest', 'More from Wolfgangalexandrovic'],
  ['over', 'More from the writer'],
  ['one', 'More from Q'],
] as const) {
  test(`the writer link fits a 320 wide receipt (${writer} name)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await open(page, `&writer=${writer}`)
    await press(page, tipButton(page))
    await press(page, page.getByRole('button', { name: 'Receipt' }))
    const sheet = page.getByRole('dialog', { name: 'Receipt' })
    const more = sheet.getByRole('link', { name })
    await more.scrollIntoViewIfNeeded()
    await expect(more).toBeVisible()
    await sheetAtRest(more)
    const width = page.viewportSize()!.width
    const link = (await more.boundingBox())!
    expect(link.x).toBeGreaterThanOrEqual(0)
    expect(link.x + link.width).toBeLessThanOrEqual(width)
    expect(link.height).toBeGreaterThanOrEqual(44)
    // Share and Keep reading stay on the sheet, side by side or stacked.
    for (const action of [
      sheet.getByRole('button', { name: 'Share article' }),
      sheet.getByRole('button', { name: 'Keep reading' }),
    ]) {
      await action.scrollIntoViewIfNeeded()
      await expect(action).toBeInViewport()
      const at = (await action.boundingBox())!
      expect(at.x + at.width).toBeLessThanOrEqual(width)
    }
  })
}

test.describe('the receipt on a short screen', () => {
  /** Opens a receipt for an article or a line tip, at rest. */
  const shortReceipt = async (page: Page, query: string, line = false) => {
    await open(page, query)
    if (line) await tapLine(page, 'person next to')
    await press(page, tipButton(page))
    await press(page, page.getByRole('button', { name: 'Receipt' }))
    const sheet = page.getByRole('dialog', { name: 'Receipt' })
    await sheetAtRest(sheet.getByRole('button', { name: 'Keep reading' }))
    return sheet
  }

  for (const size of [
    { width: 320, height: 568 },
    // A 375 by 667 phone with the browser's bars shown.
    { width: 375, height: 553 },
  ])
    for (const line of [false, true])
      for (const [query, words] of [
        [
          '&writer=longest&supporter=1',
          'You’re the first supporter of this article.',
        ],
        ['&supporter=12', 'You’re supporter 12 of this article.'],
      ] as const)
        test(`every next step shows whole, with no scroll, at ${size.width} by ${size.height} (${line ? 'line' : 'article'} tip, ${words})`, async ({
          page,
        }) => {
          await page.setViewportSize(size)
          const sheet = await shortReceipt(page, query, line)
          await expect(sheet.getByText(words, { exact: true })).toBeVisible()
          const buttons = (await sheet
            .locator('.qt-receipt__actions')
            .boundingBox())!
          for (const step of [
            sheet.getByRole('button', { name: /^Follow / }),
            sheet.getByRole('link', { name: /^More from / }),
          ]) {
            const box = (await step.boundingBox())!
            expect(box.height).toBeGreaterThanOrEqual(44)
            expect(box.y + box.height).toBeLessThanOrEqual(buttons.y)
            // Nothing lies over it: its corners answer to it.
            expect(
              await step.evaluate((el) => {
                const { left, right, top, bottom } = el.getBoundingClientRect()
                return [
                  [left + 4, top + 4],
                  [right - 4, bottom - 4],
                ].every(([x, y]) =>
                  el.contains(document.elementFromPoint(x!, y!))
                )
              })
            ).toBe(true)
          }
          expect(
            await sheet
              .locator('.qt-modal__body')
              .evaluate((body) => body.scrollTop)
          ).toBe(0)
        })

  /** The actions that do not show whole: past an edge, or with something
   * over them. */
  const notWhole = (sheet: Locator) =>
    sheet.locator('.qt-receipt__foot').evaluate((foot) =>
      [...foot.querySelectorAll('a, button')]
        .filter((el) => {
          const { left, right, top, bottom } = el.getBoundingClientRect()
          const [x, y] = [(left + right) / 2, (top + bottom) / 2]
          return ![
            [x, top + 2],
            [x, bottom - 2],
            [left + 3, y],
            [right - 3, y],
          ].every(([x, y]) => el.contains(document.elementFromPoint(x!, y!)))
        })
        .map((el) => el.textContent)
    )

  for (const size of [
    { width: 320, height: 621 },
    { width: 320, height: 655 },
    // Either side of the height where the two buttons stack.
    { width: 320, height: 730 },
    { width: 320, height: 731 },
    { width: 375, height: 647 },
  ])
    test(`at ${size.width} by ${size.height} no action is cut, and the testnet line can be scrolled to`, async ({
      page,
    }) => {
      await page.setViewportSize(size)
      for (const line of [false, true])
        for (const query of ['&writer=longest&supporter=1', '&supporter=12']) {
          const sheet = await shortReceipt(page, query, line)
          const label = `${line ? 'line' : 'article'} tip ${query}`
          await expect(sheet.getByText(/supporter/)).toBeVisible()
          await expect(
            sheet.locator('.qt-receipt__foot').locator('a, button')
          ).toHaveCount(4)
          expect(await notWhole(sheet), label).toEqual([])
          // The receipt scrolls behind the actions, to its last line.
          await sheet.locator('.qt-modal__body').evaluate((body) => {
            body.scrollTop = body.scrollHeight
          })
          const note = (await sheet
            .getByText(/Quilltip runs on Stellar testnet/)
            .boundingBox())!
          const foot = (await sheet.locator('.qt-receipt__next').boundingBox())!
          expect(note.y + note.height, label).toBeLessThanOrEqual(foot.y + 0.5)
          expect(await notWhole(sheet), label).toEqual([])
        }
    })

  /** What the foot says of the receipt behind it, and where things are. */
  const foot = (sheet: Locator) =>
    sheet.locator('.qt-receipt__foot').evaluate((el) => {
      const body = el.closest('.qt-modal__body')!
      const line = getComputedStyle(el, '::before')
      return {
        hint: line.content !== 'none' && parseFloat(line.height) > 24,
        sideways: body.scrollWidth - body.clientWidth,
      }
    })
  const scrollTo = (sheet: Locator, end: boolean) =>
    sheet.locator('.qt-modal__body').evaluate((body, end) => {
      body.scrollTop = end ? body.scrollHeight : 0
    }, end)

  for (const line of [false, true])
    test(`the foot shows that the receipt goes on, until its end (${line ? 'line' : 'article'} tip)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 621 })
      const sheet = await shortReceipt(
        page,
        '&writer=longest&supporter=1',
        line
      )
      await expect(sheet.getByText(/first supporter/)).toBeVisible()
      await expect.poll(() => foot(sheet)).toEqual({ hint: true, sideways: 0 })
      // It takes no room: without it everything is where it was.
      const places = () =>
        sheet.evaluate((el) =>
          [...el.querySelectorAll('a, button, p, dl > div')].map((each) => {
            const { x, y, width, height } = each.getBoundingClientRect()
            return [x, y, width, height]
          })
        )
      const shown = await places()
      const mark = (on: boolean) =>
        sheet
          .locator('.qt-receipt__foot')
          .evaluate((el, on) => el.toggleAttribute('data-more', on), on)
      await mark(false)
      expect((await foot(sheet)).hint).toBe(false)
      expect(await places()).toEqual(shown)
      await mark(true)

      await scrollTo(sheet, true)
      await expect.poll(() => foot(sheet)).toEqual({ hint: false, sideways: 0 })
      const note = (await sheet
        .getByText(/Quilltip runs on Stellar testnet/)
        .boundingBox())!
      const next = (await sheet.locator('.qt-receipt__next').boundingBox())!
      expect(note.y + note.height).toBeLessThanOrEqual(next.y + 0.5)
      await scrollTo(sheet, false)
      await expect.poll(async () => (await foot(sheet)).hint).toBe(true)
    })

  for (const size of [
    { width: 375, height: 667 },
    { width: 390, height: 844 },
  ])
    test(`a receipt that fits has no such hint at ${size.width} by ${size.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(size)
      const sheet = await shortReceipt(page, '&writer=longest&supporter=1')
      // Long enough for the observer to have answered.
      await page.waitForTimeout(300)
      expect(await foot(sheet)).toEqual({ hint: false, sideways: 0 })
    })

  test('a long tipped line does not show again under the buttons', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 621 })
    const sheet = await shortReceipt(page, '&supporter=12', true)
    const buttons = (await sheet.locator('.qt-receipt__actions').boundingBox())!
    const top = Math.ceil(buttons.y + buttons.height)
    const under = () =>
      page.screenshot({
        clip: { x: 0, y: top, width: 320, height: 621 - top },
      })
    const bare = await under()
    await sheet.locator('.qt-receipt__line p').evaluate((el) => {
      el.append(' A line as long as a paragraph can be.'.repeat(24))
    })
    expect((await under()).equals(bare)).toBe(true)
  })

  test('the pinned actions are read and reached after the receipt', async ({
    page,
    browserName,
  }) => {
    await page.setViewportSize({ width: 320, height: 621 })
    const sheet = await shortReceipt(page, '&writer=longest&supporter=1', true)
    // Read in this order.
    const read = await sheet.locator('.qt-receipt').ariaSnapshot()
    const at = [
      'first supporter',
      'Status',
      'Quilltip runs on Stellar testnet',
      'Follow Wolfgangalexandrovic',
      'More from Wolfgangalexandrovic',
      'Share this line',
      'Keep reading',
    ].map((words) => read.indexOf(words))
    expect(Math.min(...at)).toBeGreaterThan(0)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    // Reached in this order, and each one shows whole when it has focus.
    await sheet.getByRole('heading', { name: 'Receipt' }).focus()
    const names: string[] = []
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
      names.push(
        await page.evaluate(() => {
          const el = document.activeElement as HTMLElement
          return el.getAttribute('aria-label') ?? el.innerText.trim()
        })
      )
      expect(await notWhole(sheet)).toEqual([])
    }
    expect(names).toEqual([
      'Follow Wolfgangalexandrovic',
      'More from Wolfgangalexandrovic',
      'Share this line',
      'Keep reading',
    ])
  })

  test('leaves out where it came from and that it is final, for everyone', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    const sheet = await shortReceipt(page, '')
    const terms = () =>
      sheet
        .getByRole('term')
        .evaluateAll((all) => all.map((term) => term.textContent))
    expect(await terms()).toEqual(['To Tomás', 'To Quilltip'])
    for (const words of ['From', 'Your balance', 'Status', 'Final'])
      await expect(sheet.getByText(words, { exact: true })).toBeHidden()
    // A taller screen says all four.
    await page.setViewportSize({ width: 320, height: 693 })
    expect(await terms()).toEqual(['To Tomás', 'To Quilltip', 'From', 'Status'])
  })

  for (const height of [568, 693])
    test(`a late first-supporter line of two rows moves nothing at 320 by ${height}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height })
      const sheet = await shortReceipt(page, '&writer=longest&supporter=slow')
      const places = () =>
        sheet.evaluate((el) =>
          [...el.querySelectorAll('a, button, dl, p')].map((each) => {
            const { x, y, width, height } = each.getBoundingClientRect()
            return [x, y, width, height]
          })
        )
      const before = await places()
      await page.evaluate(() =>
        (window as unknown as { supporter: SupporterFixture }).supporter.answer(
          1
        )
      )
      const words = sheet.getByText(
        'You’re the first supporter of this article.'
      )
      await expect(words).toBeVisible()
      // Two rows of words, in the space held for them.
      expect((await words.boundingBox())!.height).toBeGreaterThan(40)
      expect(await places()).toEqual(before)
    })

  /** The browser's own text size, from before the first paint. */
  const textSize = (page: Page, scale: number) =>
    page.addInitScript((scale) => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${scale}%`
      })
    }, scale)

  for (const scale of [100, 200])
    for (const [number, words] of [
      [1, 'You’re the first supporter of this article.'],
      [2000, 'You’re supporter 2,000 of this article.'],
    ] as const)
      test(`at ${scale}% text supporter ${number} moves nothing, from 320 to 340 wide`, async ({
        page,
      }) => {
        await textSize(page, scale)
        for (const width of [320, 326, 332, 340]) {
          await page.setViewportSize({ width, height: 844 })
          const sheet = await shortReceipt(page, '&supporter=slow')
          const places = () =>
            sheet.evaluate((el) =>
              [...el.querySelectorAll('a, button, dl, dl > div, p')].map(
                (each) => {
                  const { x, y, width, height } = each.getBoundingClientRect()
                  return [x, y, width, height]
                }
              )
            )
          const before = await places()
          await page.evaluate(
            (number) =>
              (
                window as unknown as { supporter: SupporterFixture }
              ).supporter.answer(number),
            number
          )
          await expect(sheet.getByText(words)).toBeVisible()
          expect(await places(), `at ${width}`).toEqual(before)
        }
      })

  test('at 390 by 844 and 200% text no fact scrolled to the middle is under the pinned actions', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await textSize(page, 200)
    const sheet = await shortReceipt(page, '&supporter=1')
    const foot = sheet.locator('.qt-receipt__foot')
    expect(await foot.evaluate((el) => getComputedStyle(el).position)).toBe(
      'sticky'
    )
    const facts = await sheet.evaluate((el) => {
      const foot = el.querySelector('.qt-receipt__foot')!
      return [...el.querySelectorAll<HTMLElement>('.qt-receipt__row dd')]
        .filter((fact) => fact.offsetHeight > 0)
        .map((fact) => {
          fact.scrollIntoView({ block: 'center' })
          return {
            fact: fact.innerText,
            clear:
              fact.getBoundingClientRect().bottom <=
              foot.getBoundingClientRect().top,
          }
        })
    })
    expect(facts.length).toBeGreaterThan(1)
    expect(facts.filter(({ clear }) => !clear)).toEqual([])
  })

  for (const size of [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 900, height: 600 },
  ])
    for (const scale of [100, 200])
      for (const [writer, words] of [
        ['usual', 'the usual name'],
        ['fifty', 'a name of 50 characters'],
        ['arabic', 'an Arabic name'],
      ] as const)
        test(`at ${size.width} by ${size.height} and ${scale}% text every step and the last fact can be reached (${words})`, async ({
          page,
        }) => {
          await page.setViewportSize(size)
          await textSize(page, scale)
          const sheet = await shortReceipt(
            page,
            `&writer=${writer}&supporter=1`
          )
          await expect(sheet.getByText(/first supporter/)).toBeVisible()
          const missed = await sheet.evaluate((el) => {
            const facts = [
              ...el.querySelectorAll<HTMLElement>('.qt-receipt__row dd'),
            ].filter((fact) => fact.offsetHeight > 0)
            const steps = {
              Follow: el.querySelector('.qt-receipt__follow'),
              'More from': el.querySelector('.qt-receipt__next a'),
              'the last fact': facts.at(-1),
            }
            return Object.entries(steps).flatMap(([name, step]) => {
              if (!step) return [`${name}: not there`]
              step.scrollIntoView({ block: 'center' })
              const { left, top, width, height } = step.getBoundingClientRect()
              const at = document.elementFromPoint(
                left + width / 2,
                top + height / 2
              )
              return step.contains(at)
                ? []
                : [`${name}: under ${at?.className}`]
            })
          })
          expect(missed).toEqual([])
          // Pinned as one block, or not at all; pinned, it leaves the receipt
          // room above it.
          const foot = await sheet
            .locator('.qt-receipt__foot')
            .evaluate((el) => {
              const body = el.closest('.qt-modal__body')!
              const rem = parseFloat(
                getComputedStyle(document.documentElement).fontSize
              )
              return {
                pinned: getComputedStyle(el).position === 'sticky',
                inside: [...el.querySelectorAll('*')].filter(
                  (each) => getComputedStyle(each).position === 'sticky'
                ).length,
                room: (body.clientHeight - el.clientHeight) / rem,
              }
            })
          expect(foot.inside).toBe(0)
          expect(foot.pinned).toBe(foot.room >= 6)
        })

  test('at twice the text size both buttons stay inside the sheet', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    const sheet = await shortReceipt(page, '&writer=longest')
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    const { right, buttons, sideways } = await sheet.evaluate((el) => {
      const body = el.querySelector('.qt-modal__body')!
      return {
        right: el.getBoundingClientRect().right,
        sideways: body.scrollWidth - body.clientWidth,
        buttons: [...el.querySelectorAll('.qt-receipt__actions button')].map(
          (button) => button.getBoundingClientRect().right
        ),
      }
    })
    expect(buttons).toHaveLength(2)
    for (const edge of buttons) expect(edge).toBeLessThanOrEqual(right)
    expect(sideways).toBeLessThanOrEqual(0)
  })
})

type SupporterFixture = {
  calls: Array<{ name: string; args: { requestId: string } }>
  answer: (number: number) => void
}
const supporterCalls = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { supporter: SupporterFixture }).supporter.calls
  )

for (const [number, words] of [
  ['12', 'You’re supporter 12 of this article.'],
  ['1', 'You’re the first supporter of this article.'],
  ['1204', 'You’re supporter 1,204 of this article.'],
] as const) {
  test(`the receipt says the reader's supporter number (${number})`, async ({
    page,
  }) => {
    await open(page, `&supporter=${number}`)
    await press(page, tipButton(page))
    const receipt = page.getByRole('button', { name: 'Receipt' })
    await expect(receipt).toBeVisible()
    // Not in the peek, and not asked for before the receipt opens.
    await expect(page.getByText(/supporter/)).toHaveCount(0)
    expect(await supporterCalls(page)).toEqual([])
    await press(page, receipt)
    const sheet = page.getByRole('dialog', { name: 'Receipt' })
    await expect(sheet.getByText(words, { exact: true })).toBeVisible()
    // Asked once, for this tip.
    const { accepted } = await server(page)
    expect(await supporterCalls(page)).toEqual([
      {
        name: 'supporters:mine',
        args: { requestId: accepted[0]!.requestId },
      },
    ])
  })
}

for (const mode of ['none', 'error', 'throw', 'slow']) {
  test(`with no supporter number the receipt says nothing (${mode})`, async ({
    page,
  }) => {
    await open(page, `&supporter=${mode}`)
    await press(page, tipButton(page))
    await press(page, page.getByRole('button', { name: 'Receipt' }))
    const sheet = page.getByRole('dialog', { name: 'Receipt' })
    const keep = sheet.getByRole('button', { name: 'Keep reading' })
    await expect(keep).toBeVisible()
    await expect.poll(async () => (await supporterCalls(page)).length).toBe(1)
    await expect(sheet).toContainText('to Tomás Reyes for')
    await expect(sheet.getByText(/supporter/)).toHaveCount(0)
    // The page behind it is the article still, not an error.
    await press(page, keep)
    await expect(sheet).toBeHidden()
    await expect(
      page.getByRole('heading', { level: 1, name: TITLE })
    ).toBeVisible()
    await expect(tipButton(page)).toBeVisible()
  })
}

for (const line of [false, true]) {
  test(`a late supporter number moves nothing on the receipt (${line ? 'line' : 'article'} tip)`, async ({
    page,
  }) => {
    await open(page, '&supporter=slow')
    if (line) await tapLine(page, 'person next to')
    await press(page, tipButton(page))
    await press(page, page.getByRole('button', { name: 'Receipt' }))
    const sheet = page.getByRole('dialog', { name: 'Receipt' })
    const more = sheet.getByRole('link', { name: 'More from Tomás' })
    await sheetAtRest(more)
    const places = () =>
      sheet.evaluate((el) =>
        [...el.querySelectorAll('a, button, dl')].map((each) => {
          const { x, y, width, height } = each.getBoundingClientRect()
          return [x, y, width, height]
        })
      )
    const before = await places()
    await page.evaluate(() =>
      (window as unknown as { supporter: SupporterFixture }).supporter.answer(
        12
      )
    )
    await expect(
      sheet.getByText('You’re supporter 12 of this article.')
    ).toBeVisible()
    expect(await places()).toEqual(before)
  })
}

test('a drag across a paragraph selects and never pays', async ({ page }) => {
  test.skip(touch(page), 'Mouse drags on the desktop projects')
  await open(page)
  // One scroll, then both points once the page and the header are still: a
  // header that hides changes the scroll padding a second scroll would use.
  await pointAt(page, 'Two pesos')
  await headerAtRest(page)
  await settled(page)
  const from = await pointAt(page, 'Two pesos', { scroll: false })
  const to = await pointAt(page, 'peso for the bus', { scroll: false })
  await page.mouse.move(from.x - 30, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 12 })
  await page.mouse.up()
  // The dock can tip the selected words once the drag settles.
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  expect(
    await page.evaluate(() => window.getSelection()?.toString())
  ).toContain('pesos')
  await page.waitForTimeout(500)
  expect((await server(page)).requests).toBe(0)
})

async function selectText(
  page: Page,
  from: string,
  to: string,
  action?: 'press' | 'dismiss-and-press'
) {
  await page.locator('#read-body').evaluate(
    (body, { from, to, action }) => {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      let start: Text | undefined
      for (
        let node = walker.nextNode() as Text | null;
        node;
        node = walker.nextNode() as Text | null
      ) {
        if (!start && node.data.includes(from)) start = node
        if (!start || !node.data.includes(to)) continue
        const selection = window.getSelection()!
        selection.setBaseAndExtent(
          node,
          node.data.indexOf(to) + to.length,
          start,
          start.data.indexOf(from)
        )
        // An assistive-technology activation can arrive in the same task,
        // before the dock has committed the new selection.
        if (action === 'dismiss-and-press') selection.removeAllRanges()
        if (action)
          document
            .querySelector<HTMLButtonElement>('.qt-read__dock .qt-tip__button')!
            .click()
        return
      }
      throw new Error(`Selection text missing: ${from}–${to}`)
    },
    { from, to, action }
  )
}

test('selected words tip the same passage on two deliberate presses', async ({
  page,
}) => {
  await open(page)
  await expect(page.locator('#read-body')).toHaveAttribute(
    'aria-describedby',
    'read-keys'
  )
  await pointAt(page, 'green cloth')
  await headerAtRest(page)
  const top = await page.evaluate(() => window.scrollY)
  await selectText(page, 'reen', 'clo', 'press')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
    'reen clo'
  )
  expect(await page.evaluate(() => window.scrollY)).toBe(top)
  expect((await server(page)).requests).toBe(0)
  await press(page, tipButton(page))
  await expect.poll(async () => (await server(page)).requests).toBe(1)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')

  await selectText(page, 'een', 'cloth')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await press(page, tipButton(page))
  await expect.poll(async () => (await server(page)).accepted.length).toBe(2)
  const targets = (await server(page)).accepted.map((entry) => entry.target)
  const start = LINES.opening.length + ' It was a '.length
  expect(targets).toEqual(
    Array(2).fill({
      kind: 'passage',
      articleId: ARTICLE._id,
      passage: {
        text: 'green cloth',
        startOffset: start,
        endOffset: start + 'green cloth'.length,
      },
    })
  )
})

test('a cross-block selection releases the earlier line and keeps the native selection', async ({
  page,
}) => {
  await open(page)
  await tapLine(page, 'green cloth')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await selectText(page, 'cracked spine', 'Two pesos')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(chosenTick(page)).toHaveCount(0)
  expect(
    await page.evaluate(() => window.getSelection()?.toString())
  ).toContain('Two pesos')
  expect((await server(page)).requests).toBe(0)
})

test('dismissing a cross-block range before it settles leaves the article as the tip target', async ({
  page,
}) => {
  await open(page)
  await selectText(page, 'reen', 'clo')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')

  await selectText(page, 'cracked spine', 'Two pesos', 'dismiss-and-press')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  expect((await server(page)).requests).toBe(0)
  await press(page, tipButton(page))
  await expect.poll(async () => (await server(page)).accepted.length).toBe(1)
  expect((await server(page)).accepted[0]?.target).toEqual({
    kind: 'article',
    articleId: ARTICLE._id,
  })
})

test('a matching selected words tip survives a held dock press while its range disappears', async ({
  page,
}) => {
  await open(page)
  await selectText(page, 'reen', 'clo')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  const button = (await tipButton(page).boundingBox())!
  await page.mouse.move(
    button.x + button.width / 2,
    button.y + button.height / 2
  )

  // Changing the handles within the same words queues a selection settle.
  await selectText(page, 'een', 'cloth')
  await page.evaluate(() => {
    window.addEventListener(
      'pointerdown',
      () => getSelection()!.removeAllRanges(),
      { once: true }
    )
  })
  await page.mouse.down()
  await page.waitForTimeout(250)
  await page.mouse.up()
  await expect.poll(async () => (await server(page)).accepted.length).toBe(1)
  expect((await server(page)).accepted[0]?.target.passage?.text).toBe(
    'green cloth'
  )
})

test('a dock press is discarded if the selected words change before it ends', async ({
  page,
}) => {
  await open(page)
  await selectText(page, 'reen', 'clo')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  const button = (await tipButton(page).boundingBox())!
  await page.mouse.move(
    button.x + button.width / 2,
    button.y + button.height / 2
  )
  await page.mouse.down()
  await selectText(page, 'cracked', 'spine')
  await page.waitForTimeout(250)
  await page.mouse.up()
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  expect((await server(page)).requests).toBe(0)
  await selectText(page, 'cracked', 'spine')
  await expect(
    page
      .locator('[aria-live="polite"]')
      .getByText('cracked spine', { exact: true })
  ).toHaveCount(1)
  await press(page, tipButton(page))
  await expect.poll(async () => (await server(page)).accepted.length).toBe(1)
  expect((await server(page)).accepted[0]?.target.passage?.text).toBe(
    'cracked spine'
  )
})

test('a finger drag across the text scrolls and never pays', async ({
  page,
}, info) => {
  test.skip(
    info.project.name !== 'chromium-390',
    'Touch drags are sent through the Chromium touch protocol'
  )
  await open(page)
  const start = await pointAt(page, 'Two pesos')
  const before = await page.evaluate(() => window.scrollY)
  const cdp = await page.context().newCDPSession(page)
  let { x, y } = start
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd') =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
    })
  await send('touchStart')
  for (let i = 0; i < 10; i++) {
    x += 18
    y -= 30
    await send('touchMove')
  }
  await send('touchEnd')
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(before)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  expect((await server(page)).requests).toBe(0)
})

test('a tip interrupted by a reload is accepted exactly once', async ({
  page,
}) => {
  await open(page)
  await page.request.post(`/api/hold?run=${run}`)
  await tapLine(page, 'peso for the bus')
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sending'
  )
  await expect.poll(async () => (await server(page)).requests).toBe(1)
  // The answer never reaches this page: reload while it is held.
  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.request.post(`/api/release?run=${run}`)
  // The outbox resent the same request; the server accepted it once.
  await expect.poll(async () => (await server(page)).requests).toBe(2)
  await expect
    .poll(() =>
      page.evaluate(
        (run) => localStorage.getItem(`read-fixture:outbox:${run}`),
        run
      )
    )
    .toBe('[]')
  expect((await server(page)).accepted).toHaveLength(1)

  // Another reload sends nothing more, and nothing is chosen.
  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.waitForTimeout(500)
  const after = await server(page)
  expect(after.requests).toBe(2)
  expect(after.accepted).toHaveLength(1)
  expect(after.accepted[0]!.target.passage?.text).toBe(LINES.bus)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
})

test('signed out, the tip opens sign-in with the intent and sends nothing', async ({
  page,
}) => {
  // The default amount from public bounds shows before sign-in, never a
  // bare "Tip" and never an assumed "$1". A low cap (today's testnet,
  // about 64¢) offers 10¢, 25¢ and 50¢: the default is the smallest.
  await open(page, '&pay=signed-out&offer=low')
  const link = page.locator('.qt-read__dock').getByRole('link', {
    name: 'Tip Tomás $0.10',
    exact: true,
  })
  // The shell's one sign-in address (`signInHref`), back to this article.
  await expect(link).toHaveAttribute(
    'href',
    new RegExp(
      `^/(login|signin)\\?returnTo=${encodeURIComponent(ARTICLE_PATH).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
    )
  )
  await expect(page.locator('.qt-read__dock .qt-balance-caption')).toHaveCount(
    0
  )

  // A high cap offers $1 and up: the default is $1.
  await open(page, '&pay=signed-out&offer=high')
  await expect(
    page
      .locator('.qt-read__dock')
      .getByRole('link', { name: 'Tip Tomás $1', exact: true })
  ).toBeVisible()

  await open(page, '&pay=signed-out&offer=low&signin=sheet')
  await tapLine(page, 'person next to')
  const line = page
    .locator('.qt-read__dock')
    .getByRole('link', { name: 'Tip this line $0.10', exact: true })
  await press(page, line)
  await expect(
    page.getByRole('dialog', { name: 'Sign in to Quilltip' })
  ).toBeVisible()
  expect((await server(page)).requests).toBe(0)
})

test('Keep is a toggle that saves the chosen line privately, never a tip', async ({
  page,
}) => {
  await open(page)
  await tapLine(page, 'rarely remembers')
  const keep = page.locator('.qt-read__dock').locator('.qt-keep')
  await expect(keep).toHaveAttribute('aria-pressed', 'false')
  await press(page, keep)
  // Kept: pressed, labelled Kept, the line still chosen, and a marker-ink
  // underline on this visit (a highlight or a mark). The toggle's state is
  // the confirmation: no toast covers the bar.
  await expect(keep).toHaveAttribute('aria-pressed', 'true')
  await expect(keep).toContainText('Kept')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  const keptDrawn = async () =>
    (await page.locator('mark.qt-mark[data-state="kept"]').count()) > 0
  expect(await keptDrawn()).toBe(true)
  await expect(page.getByText('Kept on your Shelf.')).toHaveCount(0)
  const mutations = async () =>
    (await (await page.request.get(`/api/mutations?run=${run}`)).json()) as {
      name: string
      args: { text?: string; isPublic?: boolean; id?: string }
    }[]
  const [created] = await mutations()
  expect(created!.name).toBe('highlights:createHighlight')
  expect(created!.args.text).toBe(LINES.quote)
  expect(created!.args.isPublic).toBe(false)

  // A second press lets it go: the saved line is removed.
  await press(page, keep)
  await expect(keep).toHaveAttribute('aria-pressed', 'false')
  expect((await mutations()).map((m) => [m.name, m.args.id])).toEqual([
    ['highlights:createHighlight', undefined],
    ['highlights:deleteHighlight', 'h1'],
  ])
  expect(await keptDrawn()).toBe(false)
  expect((await server(page)).requests).toBe(0)
})

test("Share beside Keep opens the chosen line's Share sheet with its own address", async ({
  page,
}) => {
  // The narrowest phone first: Keep and Share sit side by side in the dock.
  if (page.viewportSize()!.width < 768)
    await page.setViewportSize({ width: 320, height: 640 })
  await open(page)
  await tapLine(page, 'rarely remembers')
  const dock = page.locator('.qt-read__dock')
  const share = dock.getByRole('button', { name: 'Share', exact: true })
  const keep = dock.locator('.qt-keep')
  await expect(share).toBeVisible()
  const [keepBox, shareBox, dockBox] = await Promise.all([
    keep.boundingBox(),
    share.boundingBox(),
    dock.boundingBox(),
  ])
  expect(Math.abs(keepBox!.y - shareBox!.y)).toBeLessThan(4)
  expect(shareBox!.x).toBeGreaterThan(keepBox!.x + keepBox!.width - 1)
  expect(shareBox!.x + shareBox!.width).toBeLessThanOrEqual(
    dockBox!.x + dockBox!.width
  )
  // Keep's height (the hit size), so a chosen line never grows the dock.
  expect(Math.round(shareBox!.height)).toBe(Math.round(keepBox!.height))
  expect(shareBox!.height).toBeGreaterThanOrEqual(44)

  await press(page, share)
  const sheet = page.getByRole('dialog', { name: 'Share this line' })
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('blockquote')).toHaveText(`“${LINES.quote}”`)
  await expect(
    sheet.getByText('The link opens the article at this line.')
  ).toBeVisible()
  const names = async () =>
    (
      (await (await page.request.get(`/api/mutations?run=${run}`)).json()) as {
        name: string
      }[]
    ).map((m) => m.name)
  // Opening the sheet makes nothing.
  expect(await names()).toEqual([])
  // Copy link makes the line's code, with the line's offsets, and copies
  // its address (or shows it for a copy by hand where the browser refuses).
  await press(page, sheet.getByRole('button', { name: 'Copy link' }))
  await expect.poll(names).toEqual(['shares:create'])
  const [made] = (await (
    await page.request.get(`/api/mutations?run=${run}`)
  ).json()) as {
    args: {
      articleId: string
      passage: { startOffset: number; endOffset: number }
    }
  }[]
  expect(made!.args.articleId).toBe(ARTICLE._id)
  expect(made!.args.passage.endOffset - made!.args.passage.startOffset).toBe(
    LINES.quote.length
  )
  await expect
    .poll(async () => {
      if (await sheet.getByRole('button', { name: 'Link copied' }).count())
        return 'copied'
      const field = sheet.getByRole('textbox', { name: 'Copy this link' })
      return (await field.count()) ? await field.inputValue() : null
    })
    .toMatch(/^(copied|https?:\/\/[^/]+\/p\/k7m2p9qa)$/)
  await expect(keep).toHaveAttribute('aria-pressed', 'false')
  expect((await server(page)).requests).toBe(0)
})

const RECEIPT_SHARE_PATH = '/p/k7m2p9qa'

type ReceiptShareCall = {
  url: string
  text?: string
  fileCount: number
  duringPress: boolean
}

async function stubReceiptShare(
  page: Page,
  options: {
    expired?: boolean
    cancel?: boolean
    refuseOnce?: boolean
    hold?: boolean
    copy?: boolean
    holdOnce?: boolean
    rejectCopy?: boolean
  }
) {
  await page.addInitScript(
    ({ expired, cancel, refuseOnce, hold, copy, holdOnce, rejectCopy }) => {
      const calls: ReceiptShareCall[] = []
      const copyCalls: string[] = []
      Object.assign(window, { receiptShareCalls: calls, copyCalls })
      if (rejectCopy) {
        Object.assign(window, { copyBySelection: false })
        Object.defineProperty(document, 'execCommand', {
          value: () => {
            Object.assign(window, { copyBySelection: true })
            return false
          },
        })
      }
      // Model a browser where a delayed answer loses the original gesture.
      let duringPress = false
      document.addEventListener(
        'click',
        () => {
          duringPress = true
        },
        true
      )
      document.addEventListener('click', () => {
        duringPress = false
      })
      Object.defineProperties(navigator, {
        canShare: { value: () => true },
        clipboard: {
          value: {
            writeText: async (url: string) => {
              Object.assign(window, { copiedTipAddress: url })
              copyCalls.push(url)
              if (hold || (holdOnce && copyCalls.length === 1))
                await new Promise<void>((resolve, reject) => {
                  Object.assign(window, {
                    dismissNativeShare: rejectCopy
                      ? () =>
                          reject(new DOMException('Refused', 'NotAllowedError'))
                      : resolve,
                  })
                })
            },
          },
        },
        share: {
          value: copy
            ? undefined
            : async (data: ShareData) => {
                calls.push({
                  url: data.url!,
                  text: data.text,
                  fileCount: data.files?.length ?? 0,
                  duringPress,
                })
                if (hold || (holdOnce && calls.length === 1))
                  await new Promise<void>((resolve) => {
                    Object.assign(window, { dismissNativeShare: resolve })
                  })
                if (cancel) throw new DOMException('Dismissed', 'AbortError')
                if (
                  (expired && !duringPress) ||
                  (refuseOnce && calls.length === 1)
                )
                  throw new DOMException('Gesture expired', 'NotAllowedError')
              },
        },
      })
    },
    options
  )
}

function receiptShareCalls(page: Page) {
  return page.evaluate(
    () =>
      (window as Window & { receiptShareCalls?: ReceiptShareCall[] })
        .receiptShareCalls ?? []
  )
}

async function openTipReceipt(page: Page, line: boolean) {
  await open(page)
  if (line) await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  await press(page, page.getByRole('button', { name: 'Receipt' }))
  return page.getByRole('dialog', { name: 'Receipt' })
}

const sharePeek = (page: Page) =>
  page.locator('.qt-read__peek[data-row="peek"]')

async function tippedLinePeek(page: Page, query = '') {
  await open(page, query)
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  await expect(
    sharePeek(page).getByRole('button', { name: 'Share this line' })
  ).toBeVisible()
  return sharePeek(page)
}

async function shareRows(page: Page) {
  const response = await page.request.get(`/api/mutations?run=${run}`)
  const writes = (await response.json()) as Array<{
    name: string
    args: { passage?: { startOffset: number; endOffset: number } }
  }>
  return writes.filter((write) => write.name === 'shares:create')
}

test('the tip share chip sends the line once and restores focus after sharing', async ({
  page,
}) => {
  await stubReceiptShare(page, { hold: true })
  const peek = await tippedLinePeek(page)
  const share = peek.getByRole('button', { name: 'Share this line' })
  await expect(peek).not.toContainText('You tipped')
  await expect(share).toHaveClass(/qt-read__chip/)
  expect(await shareRows(page)).toHaveLength(0)
  await share.focus()
  await page.keyboard.press('Enter')
  await expect
    .poll(() => receiptShareCalls(page))
    .toEqual([
      {
        url: new URL(RECEIPT_SHARE_PATH, page.url()).href,
        text: `“${LINES.gate}” Tomás Reyes on Quilltip`,
        fileCount: 0,
        duringPress: false,
      },
    ])
  await expect(peek).toBeVisible()
  await page.evaluate(() =>
    (window as Window & { dismissNativeShare?: () => void })
      .dismissNativeShare!()
  )
  await expect(peek).toBeHidden()
  await expect(page.getByRole('main')).toBeFocused()
  const { accepted } = await server(page)
  const line = accepted[0]!.target.passage!
  expect(line.text).toBe(LINES.gate)
  expect(await shareRows(page)).toMatchObject([
    {
      args: {
        passage: { startOffset: line.startOffset, endOffset: line.endOffset },
      },
    },
  ])
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('the tip share chip copies the address and closes the peek', async ({
  page,
}) => {
  await stubReceiptShare(page, { copy: true })
  const peek = await tippedLinePeek(page)
  await press(page, peek.getByRole('button', { name: 'Share this line' }))
  await expect(page.locator('.qt-toasts').getByRole('status')).toHaveText(
    'Link copied'
  )
  expect(
    await page.evaluate(
      () => (window as Window & { copiedTipAddress?: string }).copiedTipAddress
    )
  ).toBe(new URL(RECEIPT_SHARE_PATH, page.url()).href)
  await expect(peek).toBeHidden()
})

test('a refused tip share waits past the original timer and retries the prepared link', async ({
  page,
}) => {
  await page.clock.install()
  await stubReceiptShare(page, { refuseOnce: true })
  const peek = await tippedLinePeek(page)
  await press(page, peek.getByRole('button', { name: 'Share this line' }))
  await expect(peek.getByRole('status')).toHaveText('Share now')
  const retry = peek.getByRole('button', { name: 'Share now' })
  await page.clock.fastForward(6200)
  await expect(retry).toBeVisible()
  await press(page, retry)
  await expect(peek).toBeHidden()
  expect(await shareRows(page)).toHaveLength(1)
  const [first, second] = await receiptShareCalls(page)
  expect(second).toEqual({ ...first, duringPress: true })
})

test('a tap outside dismisses a refused tip share', async ({ page }) => {
  await stubReceiptShare(page, { refuseOnce: true })
  const peek = await tippedLinePeek(page)
  await press(page, peek.getByRole('button', { name: 'Share this line' }))
  await expect(peek.getByRole('button', { name: 'Share now' })).toBeVisible()
  await press(page, page.getByRole('heading', { level: 1 }))
  await expect(peek).toBeHidden()
})

test('cancelling a tip share is quiet and keeps the original deadline', async ({
  page,
}) => {
  await page.clock.install()
  await stubReceiptShare(page, { hold: true, cancel: true })
  const peek = await tippedLinePeek(page)
  const share = peek.getByRole('button', { name: 'Share this line' })
  await share.focus()
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await receiptShareCalls(page)).length).toBe(1)
  await page.clock.fastForward(4200)
  await expect(share).toBeVisible()
  await page.evaluate(() =>
    (window as Window & { dismissNativeShare?: () => void })
      .dismissNativeShare!()
  )
  await expect(share).not.toHaveAttribute('aria-busy', 'true')
  await expect(share).toBeFocused()
  await page.clock.fastForward(1900)
  await expect(peek).toBeHidden()
  await expect(page.getByRole('main')).toBeFocused()
  await expect(page.locator('.qt-toasts').getByRole('status')).toBeEmpty()
})

const endShare = (page: Page) =>
  page.evaluate(() =>
    (window as Window & { dismissNativeShare?: () => void })
      .dismissNativeShare!()
  )
const shareFeedback = (page: Page) =>
  page.locator('.qt-toasts').getByRole('status')

test('a second press has no effect until the current share settles', async ({
  page,
}) => {
  await stubReceiptShare(page, { hold: true })
  const peek = await tippedLinePeek(page)
  const share = peek.getByRole('button', { name: 'Share this line' })
  await share.focus()
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await receiptShareCalls(page)).length).toBe(1)
  await page.keyboard.press('Enter')
  expect(await receiptShareCalls(page)).toHaveLength(1)
  await endShare(page)
  await expect(peek).toBeHidden()
})

test('opening Receipt ends a pending share without late feedback or focus changes', async ({
  page,
}) => {
  await stubReceiptShare(page, { hold: true, copy: true })
  const peek = await tippedLinePeek(page)
  await press(page, peek.getByRole('button', { name: 'Share this line' }))
  await expect
    .poll(() => page.evaluate(() => 'dismissNativeShare' in window))
    .toBe(true)
  const receipt = peek.getByRole('button', { name: 'Receipt' })
  await receipt.focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Receipt' })
  await expect(sheet).toBeVisible()
  await expect(peek).toBeHidden()
  await endShare(page)
  await expect(shareFeedback(page)).toBeEmpty()
  await expect(sheet.getByRole('heading')).toBeFocused()
  await press(page, sheet.getByRole('button', { name: 'Keep reading' }))
  await expect(page.getByRole('main')).toBeFocused()
})

for (const { copy, rejectCopy, method } of [
  { copy: true, rejectCopy: false, method: 'clipboard' },
  { copy: true, rejectCopy: true, method: 'clipboard that later refuses' },
]) {
  test(`an unresolved ${method} ends at the deadline and ignores a late result`, async ({
    page,
  }) => {
    await page.clock.install()
    await stubReceiptShare(page, { hold: true, copy, rejectCopy })
    const peek = await tippedLinePeek(page)
    const share = peek.getByRole('button', { name: 'Share this line' })
    await share.focus()
    await page.keyboard.press('Enter')
    await expect
      .poll(() => page.evaluate(() => 'dismissNativeShare' in window))
      .toBe(true)
    await page.clock.fastForward(6400)
    await expect(share).toBeVisible()
    await expect(shareFeedback(page)).toBeEmpty()
    await page.clock.fastForward(1600)
    await expect(shareFeedback(page)).toHaveText(
      'Sharing could not be confirmed'
    )
    await expect(peek).toBeHidden()
    await expect(page.getByRole('main')).toBeFocused()
    await endShare(page)
    await expect(shareFeedback(page)).toHaveText(
      'Sharing could not be confirmed'
    )
    await expect(page.getByRole('main')).toBeFocused()
    expect(await shareRows(page)).toHaveLength(1)
    if (rejectCopy)
      expect(
        await page.evaluate(
          () =>
            (window as Window & { copyBySelection?: boolean }).copyBySelection
        )
      ).toBe(false)
  })
}

for (const { cancel, refuseOnce, result } of [
  { cancel: false, refuseOnce: false, result: 'success' },
  { cancel: true, refuseOnce: false, result: 'cancellation' },
  { cancel: false, refuseOnce: true, result: 'refusal' },
]) {
  test(`the tip share accepts a native ${result} after eight seconds`, async ({
    page,
  }) => {
    await page.clock.install()
    await stubReceiptShare(page, { hold: true, cancel, refuseOnce })
    const peek = await tippedLinePeek(page)
    const share = peek.getByRole('button', { name: 'Share this line' })
    await share.focus()
    await page.keyboard.press('Enter')
    await expect
      .poll(async () => (await receiptShareCalls(page)).length)
      .toBe(1)
    await page.clock.fastForward(60_000)
    await expect(share).toHaveAttribute('aria-busy', 'true')
    await expect(shareFeedback(page)).toBeEmpty()
    await endShare(page)
    if (refuseOnce)
      await expect(
        peek.getByRole('button', { name: 'Share now' })
      ).toBeEnabled()
    else {
      await expect(peek).toBeHidden()
      await expect(page.getByRole('main')).toBeFocused()
    }
    await expect(shareFeedback(page)).toBeEmpty()
  })
}

test('closing the receipt ignores a deferred share result', async ({
  page,
}) => {
  await page.clock.install()
  await stubReceiptShare(page, { hold: true, refuseOnce: true })
  const sheet = await openTipReceipt(page, false)
  const share = sheet.getByRole('button', { name: 'Share article' })
  await share.focus()
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await receiptShareCalls(page)).length).toBe(1)
  await page.clock.fastForward(60_000)
  await expect(share).toHaveAttribute('aria-busy', 'true')
  await expect(shareFeedback(page)).toBeEmpty()
  await sheet.getByRole('button', { name: 'Keep reading' }).press('Enter')
  await endShare(page)
  await expect(sheet).toBeHidden()
  await expect(shareFeedback(page)).toBeEmpty()
})

test('an outside pointer press dismisses a pending share', async ({ page }) => {
  await stubReceiptShare(page, { hold: true })
  const peek = await tippedLinePeek(page)
  await press(page, peek.getByRole('button', { name: 'Share this line' }))
  await expect
    .poll(() => page.evaluate(() => 'dismissNativeShare' in window))
    .toBe(true)
  await press(page, page.getByRole('heading', { level: 1 }))
  await expect(peek).toBeHidden()
  await endShare(page)
  await expect(shareFeedback(page)).toBeEmpty()
})

test('a copy can retry its prepared link after the bound while a waited tip stays', async ({
  page,
}) => {
  await page.clock.install()
  await stubReceiptShare(page, { holdOnce: true, copy: true })
  await page.request.post(`/api/hold?run=${run}`)
  await open(page, '&pay=late')
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sending'
  )
  await page.clock.fastForward(6100)
  await expect(page.locator('.qt-read__dock')).toContainText('Checking')
  await page.request.post(`/api/release?run=${run}`)
  const peek = sharePeek(page)
  const share = peek.getByRole('button', { name: 'Share this line' })
  await press(page, share)
  const writes = () =>
    page.evaluate(() => (window as Window & { copyCalls?: string[] }).copyCalls)
  const url = new URL(RECEIPT_SHARE_PATH, page.url()).href
  await expect.poll(writes).toEqual([url])
  await page.clock.fastForward(8100)
  await expect(shareFeedback(page)).toHaveText('Sharing could not be confirmed')
  await expect(share).toBeEnabled()
  await press(page, share)
  await expect(peek).toBeHidden()
  expect(await shareRows(page)).toHaveLength(1)
  expect(await writes()).toEqual([url, url])
  const confirmation = shareFeedback(page).getByText('Link copied', {
    exact: true,
  })
  await expect(confirmation).toHaveCount(1)
  await endShare(page)
  await expect(confirmation).toHaveCount(1)
})

type ReceiptChunk = typeof import('./fixtures/read/receiptLoader').receiptChunk
const receiptChunk = (page: Page) =>
  page.evaluate(() => {
    const { ready, attempts } = (
      window as Window & { receiptChunk?: ReceiptChunk }
    ).receiptChunk!
    return { ready, attempts }
  })
const releaseReceiptChunk = (page: Page) =>
  page.evaluate(() =>
    (window as Window & { receiptChunk?: ReceiptChunk }).receiptChunk!.release()
  )

test('a slow receipt chunk cannot add Share to a row that already appeared', async ({
  page,
}) => {
  await page.clock.install()
  await open(page, '&receipt-chunk=slow')
  await tapLine(page, 'person next to')
  await expect
    .poll(() => receiptChunk(page))
    .toEqual({ attempts: 1, ready: false })
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__said')).toContainText('You tipped Tomás')
  const peek = sharePeek(page)
  await page.clock.fastForward(300)
  await expect(peek.getByRole('button')).toHaveText(['Receipt'])
  await releaseReceiptChunk(page)
  await expect
    .poll(() => receiptChunk(page))
    .toEqual({ attempts: 1, ready: true })
  await expect(peek.getByRole('button')).toHaveText(['Receipt'])
  await press(page, page.getByRole('heading', { level: 1 }))
  await expect(peek).toBeHidden()
})

test('a failed receipt preload leaves a dismissible row and retries on opening Receipt', async ({
  page,
}) => {
  await open(page, '&receipt-chunk=fail')
  await tapLine(page, 'person next to')
  await expect
    .poll(() => receiptChunk(page))
    .toEqual({ attempts: 1, ready: false })
  await press(page, tipButton(page))
  const peek = sharePeek(page)
  await expect(peek.getByRole('button')).toHaveText(['Receipt'])
  expect((await receiptChunk(page)).attempts).toBeGreaterThan(1)
  await releaseReceiptChunk(page)
  await press(page, peek.getByRole('button', { name: 'Receipt' }))
  await expect(
    page
      .getByRole('dialog', { name: 'Receipt' })
      .getByRole('button', { name: 'Keep reading' })
  ).toBeVisible()
  await expect(peek).toBeHidden()
  expect((await receiptChunk(page)).ready).toBe(true)
})

test('an article tip still gives a timed receipt without a share chip', async ({
  page,
}) => {
  await open(page)
  await press(page, tipButton(page))
  const peek = sharePeek(page)
  await expect(peek).toContainText('You tipped Tomás')
  await expect(peek.getByRole('button')).toHaveText(['Receipt'])
  expect(await shareRows(page)).toHaveLength(0)
  await expect(peek).toBeHidden({ timeout: 8000 })
})

for (const size of [
  { width: 375, height: 667 },
  { width: 390, height: 844 },
]) {
  test(`receipt actions fit the first view at ${size.width} by ${size.height}`, async ({
    page,
  }) => {
    test.skip(!touch(page), 'Phone layout')
    await page.setViewportSize(size)
    const sheet = await openTipReceipt(page, true)
    const share = sheet.getByRole('button', { name: 'Share this line' })
    await sheetAtRest(share)
    const measures = await sheet
      .locator('.qt-receipt__actions')
      .evaluate((footer) => ({
        scroll: footer.closest('.qt-modal__body')!.scrollTop,
        buttons: [...footer.querySelectorAll('button')].map((button) => {
          const rect = button.getBoundingClientRect()
          return {
            y: rect.top,
            visible:
              rect.bottom <= window.innerHeight &&
              button.contains(
                document.elementFromPoint(
                  rect.x + rect.width / 2,
                  rect.y + rect.height / 2
                )
              ),
            height: rect.height,
          }
        }),
      }))
    expect(measures.scroll).toBe(0)
    expect(
      measures.buttons.map(({ visible, height }) => visible && height >= 44)
    ).toEqual([true, true])
    if (size.height === 667)
      expect(measures.buttons[0]!.y).toEqual(measures.buttons[1]!.y)
    else expect(measures.buttons[0]!.y).toBeLessThan(measures.buttons[1]!.y)
    await press(page, sheet.getByRole('button', { name: 'Keep reading' }))
    await expect(sheet).toBeHidden()
  })
}

test('receipt actions show their full labels at twice the text size', async ({
  page,
}) => {
  test.skip(!touch(page), 'Phone layout')
  await page.setViewportSize({ width: 375, height: 667 })
  const sheet = await openTipReceipt(page, true)
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%'
  })
  const actions = sheet.locator('.qt-receipt__actions')
  await actions.scrollIntoViewIfNeeded()
  await expect(actions.getByRole('button')).toHaveText([
    'Share this line',
    'Keep reading',
  ])
  const boxes = await actions.locator('button').evaluateAll((buttons) =>
    buttons.map((button) => {
      const label = button.querySelector('.qt-button__label')!
      return {
        top: button.getBoundingClientRect().top,
        fits:
          label.scrollWidth <= label.clientWidth &&
          getComputedStyle(label).whiteSpace === 'normal',
      }
    })
  )
  expect(boxes.map(({ fits }) => fits)).toEqual([true, true])
  expect(boxes[0]!.top).toBeLessThan(boxes[1]!.top)
  await press(page, actions.getByRole('button', { name: 'Keep reading' }))
  await expect(sheet).toBeHidden()
})

test('a line receipt shares its address from one press', async ({ page }) => {
  await stubReceiptShare(page, {})
  const cardReads: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === `${RECEIPT_SHARE_PATH}/card`)
      cardReads.push(request.url())
  })
  const sheet = await openTipReceipt(page, true)
  const actions = sheet.locator('.qt-receipt__actions').getByRole('button')
  await expect(actions).toHaveText(['Share this line', 'Keep reading'])
  await expect(actions.last()).toHaveAttribute('data-variant', 'primary')
  expect(cardReads).toEqual([])
  const address = new URL(RECEIPT_SHARE_PATH, page.url()).href
  await press(page, actions.first())
  await expect
    .poll(() => receiptShareCalls(page))
    .toEqual([
      {
        url: address,
        text: `“${LINES.gate}” Tomás Reyes on Quilltip`,
        fileCount: 0,
        duringPress: false,
      },
    ])
  expect(cardReads).toEqual([])
})

test('after a slow answer the receipt shares the prepared address during the second press', async ({
  page,
}) => {
  await stubReceiptShare(page, { expired: true })
  let answerAddress!: () => void
  let requests = 0
  const waitingForAddress = new Promise<void>((resolve) => {
    answerAddress = resolve
  })
  await page.route('**/api/mutations?*', async (route) => {
    requests++
    await waitingForAddress
    await route.continue()
  })
  const sheet = await openTipReceipt(page, true)
  const receipt = sheet.locator('.qt-receipt')
  const share = receipt.getByRole('button', { name: 'Share this line' })
  await settled(page)
  await sheetAtRest(share)
  const box = (await share.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const tapShare = () =>
    touch(page) ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)

  // Hold the fallback timer still while making two presses on the same
  // control. Release the address response only after the duplicate press.
  await page.clock.install()
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000)
  await tapShare()
  await expect(share).toHaveAttribute('aria-busy', 'true')
  await tapShare()
  answerAddress()
  await page.clock.resume()
  const ready = sheet.getByRole('button', { name: 'Share now' })
  await expect(ready).toBeVisible()
  await expect(
    sheet.locator('.qt-receipt__actions').getByRole('status')
  ).toHaveText('Share now')
  await press(page, ready)
  await expect
    .poll(async () =>
      (await receiptShareCalls(page)).map(({ url, fileCount, duringPress }) => [
        new URL(url).pathname,
        fileCount,
        duringPress,
      ])
    )
    .toEqual([
      [RECEIPT_SHARE_PATH, 0, false],
      [RECEIPT_SHARE_PATH, 0, true],
    ])
  expect(requests).toBe(1)
})

test('an article receipt shares the article address during the press without a file', async ({
  page,
}) => {
  await stubReceiptShare(page, {})
  const sheet = await openTipReceipt(page, false)
  await expect(
    sheet.locator('.qt-receipt__actions').getByRole('button')
  ).toHaveText(['Share article', 'Keep reading'])
  await press(page, sheet.getByRole('button', { name: 'Share article' }))
  await expect
    .poll(() => receiptShareCalls(page))
    .toEqual([
      {
        url: new URL(ARTICLE_PATH, page.url()).href,
        fileCount: 0,
        duringPress: true,
      },
    ])
})

test('a refused article share is offered again and Keep reading works', async ({
  page,
}) => {
  await stubReceiptShare(page, { refuseOnce: true })
  const sheet = await openTipReceipt(page, false)
  await press(page, sheet.getByRole('button', { name: 'Share article' }))
  await expect(sheet.getByRole('button', { name: 'Share now' })).toBeVisible()
  await expect(
    sheet.locator('.qt-receipt__actions').getByRole('status')
  ).toHaveText('Share now')
  await press(page, sheet.getByRole('button', { name: 'Keep reading' }))
  await expect(sheet).toBeHidden()
})

test('cancelling a share leaves Keep reading working', async ({ page }) => {
  await stubReceiptShare(page, { cancel: true })
  const sheet = await openTipReceipt(page, true)
  await press(page, sheet.getByRole('button', { name: 'Share this line' }))
  await expect
    .poll(() => receiptShareCalls(page))
    .toEqual([
      {
        url: new URL(RECEIPT_SHARE_PATH, page.url()).href,
        text: `“${LINES.gate}” Tomás Reyes on Quilltip`,
        fileCount: 0,
        duringPress: false,
      },
    ])
  await expect(sheet.getByRole('button', { name: 'Share now' })).toHaveCount(0)
  await press(page, sheet.getByRole('button', { name: 'Keep reading' }))
  await expect(sheet).toBeHidden()
})

test("a shared line's page chooses its line and places it at the reading line", async ({
  page,
}) => {
  await open(page, '&shared=line')
  const chosen = page.locator('mark.qt-mark[data-state="chosen"]')
  await expect(chosen).toHaveText(LINES.quote)
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await expect(
    page
      .locator('.qt-read__dock')
      .getByRole('button', { name: 'Share', exact: true })
  ).toBeVisible()
  // In view, above the bar.
  const [mark, dock] = await Promise.all([
    chosen.first().boundingBox(),
    page.locator('.qt-read__dock').boundingBox(),
  ])
  expect(mark!.y).toBeGreaterThanOrEqual(0)
  expect(mark!.y + mark!.height).toBeLessThanOrEqual(dock!.y)
  await expect(page.getByText(SHARE_CHANGED_NOTICE)).toHaveCount(0)
  expect((await server(page)).requests).toBe(0)
})

test("a shared line's page draws and places its line before the page's code, and the line engine adopts it", async ({
  page,
}) => {
  await open(page, '&shared=line&hold-lines')
  await page.waitForFunction(
    () => typeof window.mountReadFixtureLines === 'function'
  )
  // Before the line engine: the server's mark, at the reading line (or
  // where it already was above it).
  const served = page.locator('mark[data-shared-line]')
  await expect(served).toHaveText(LINES.quote)
  const place = async () =>
    page.evaluate(() => ({
      top: document.getElementById('read-shared-line')!.getBoundingClientRect()
        .top,
      third: window.innerHeight / 3,
      y: window.scrollY,
    }))
  // Placed again once the fonts are in.
  await page.evaluate(() => document.fonts.ready)
  const before = await place()
  if (before.y > 0) expect(Math.abs(before.top - before.third)).toBeLessThan(2)
  else expect(before.top).toBeLessThanOrEqual(before.third + 1)
  await page.evaluate(() => window.mountReadFixtureLines!())
  const chosen = page.locator('mark.qt-mark[data-state="chosen"]')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await expect(served).toHaveCount(0)
  await expect(chosen).toHaveText(LINES.quote)
  expect(
    Math.abs((await page.evaluate(() => window.scrollY)) - before.y)
  ).toBeLessThan(4)
})

test("a shared line's page never moves a reader who scrolled before the line engine came", async ({
  page,
}) => {
  await open(page, '&shared=line&hold-lines')
  await page.waitForFunction(
    () => typeof window.mountReadFixtureLines === 'function'
  )
  await page.keyboard.press('PageDown')
  await scrollQuiet(page)
  const moved = await page.evaluate(() => window.scrollY)
  await page.evaluate(() => window.mountReadFixtureLines!())
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await expect(page.locator('mark[data-shared-line]')).toHaveCount(0)
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => window.scrollY)).toBe(moved)
})

test("a shared line's page chooses a line the page writes with a no-break space", async ({
  page,
}) => {
  await open(page, '&shared=nbsp')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    'It rarely\u00a0remembers anyone.'
  )
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await expect(page.locator('mark[data-shared-line]')).toHaveCount(0)
})

test("a shared line's page chooses nothing when the text no longer reads the line, and says when it changed", async ({
  page,
}) => {
  await open(page, '&shared=stale')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveCount(0)
  await expect(page.getByText(SHARE_CHANGED_NOTICE)).toHaveCount(0)

  await open(page, '&shared=changed')
  const notice = page.getByText(SHARE_CHANGED_NOTICE)
  await expect(notice).toBeVisible()
  const [said, title] = await Promise.all([
    notice.boundingBox(),
    page.getByRole('heading', { level: 1 }).boundingBox(),
  ])
  expect(said!.y).toBeLessThan(title!.y)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveCount(0)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
})

test('a failed tip says nothing was charged and takes focus', async ({
  page,
}) => {
  await open(page, '&pay=failed')
  await press(page, tipButton(page))
  const note = page.getByText(
    'That tip did not go through. You were not charged.'
  )
  await expect(note).toBeVisible()
  await expect(note).toBeFocused()
  // The button that sends again names the amount it sends.
  await expect(
    page.locator('.qt-read__dock').getByRole('button', { name: /^Try again/ })
  ).toHaveAccessibleName('Try again: tip $1')
})

test('a refusal no retry can change: Keep reading alone, then tipping stays off for the page view', async ({
  page,
}) => {
  await open(page, '&pay=failed-final')
  const dock = page.locator('.qt-read__dock')
  await press(page, tipButton(page))
  // Said once in the control's status, and shown in its note.
  await expect(dock.locator('.qt-tip__note')).toHaveText(
    TIP_FINAL_REFUSAL_WORDS
  )
  await expect(dock.getByRole('button', { name: /^Try again/ })).toHaveCount(0)
  await expect(dock.getByRole('button', { name: 'Not now' })).toHaveCount(0)
  const keep = dock.getByRole('button', { name: 'Keep reading' })
  // A button that now means another action holds presses for 500 ms
  // (pressHoldAfter), so the second tap of a double tap is not taken.
  await page.waitForTimeout(600)
  await press(page, keep)
  await expect(dock.locator('[data-row="stopped"]')).toHaveText(
    TIP_FINAL_REFUSAL_SHORT
  )
  const button = tipButton(page)
  await expect(button).toHaveAccessibleName(/^Tip Tomás/)
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  // A press anyway (aria-disabled still takes clicks) sends nothing.
  await button.click({ force: true })
  await expect(dock.locator('[data-row="stopped"]')).toBeVisible()
  expect((await server(page)).requests).toBe(0)
  await offStaysSteady(page)
})

test('a refusal no retry can change stops the article at once: a line chosen before Keep reading sends nothing', async ({
  page,
}) => {
  await open(page, '&pay=failed-final')
  const dock = page.locator('.qt-read__dock')
  await press(page, tipButton(page))
  await expect(dock.locator('.qt-tip__note')).toHaveText(
    TIP_FINAL_REFUSAL_WORDS
  )
  // Another line, with Keep reading not pressed.
  await tapLine(page, 'rarely remembers')
  const off = dock.locator('[data-row="stopped"]')
  await expect(off).toHaveText(TIP_FINAL_REFUSAL_SHORT)
  const button = tipButton(page)
  await expect(button).toHaveAccessibleName(/^Tip this line/)
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await expect(button).toHaveAttribute(
    'aria-describedby',
    (await off.getAttribute('id'))!
  )
  await button.click({ force: true })
  await page.waitForTimeout(300)
  expect((await server(page)).requests).toBe(0)
})

/** While tipping is off, its sentence keeps its own row whether a line is
 * chosen or not: choosing and letting go change neither it nor the dock's
 * height, and the button keeps its words and takes no press. */
async function offStaysSteady(page: Page, disabled = true) {
  const dock = page.locator('.qt-read__dock')
  const off = dock.locator('[data-row="stopped"]')
  const height = async () => Math.round((await dock.boundingBox())!.height)
  const before = await height()
  await tapLine(page, 'person next to')
  await expect(dock.getByRole('button', { name: /^Keep/ })).toBeVisible()
  await expect(off).toBeVisible()
  if (disabled)
    await expect(tipButton(page)).toHaveAttribute('aria-disabled', 'true')
  else
    await expect(tipButton(page)).not.toHaveAttribute('aria-disabled', 'true')
  expect(await height()).toBe(before)
  await tapLine(page, 'person next to')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveCount(0)
  await expect(off).toBeVisible()
  expect(await height()).toBe(before)
  // The shorter notices fit in two lines. Every notice must be fully visible.
  const { lines, cut } = await off.evaluate((el) => {
    const style = getComputedStyle(el)
    const text =
      el.scrollHeight -
      parseFloat(style.paddingTop) -
      parseFloat(style.paddingBottom)
    return {
      lines: Math.round(text / parseFloat(style.lineHeight)),
      cut: el.scrollHeight > el.clientHeight,
    }
  })
  const shortWords = [TIP_FINAL_REFUSAL_SHORT, PRICE_PAUSE_WORDS]
  if (shortWords.includes((await off.textContent()) ?? ''))
    expect(lines).toBeLessThanOrEqual(2)
  expect(cut).toBe(false)
}

test('the price pause found on load: why, on its own row; the button keeps its words and takes no press', async ({
  page,
}) => {
  await open(page, '&pay=price-paused')
  const dock = page.locator('.qt-read__dock')
  // Nothing about sending before a press; beside the balance figure, the
  // price it is drawn at, in Balance's words.
  const off = dock.locator('[data-row="stopped"]')
  await expect(off).toHaveText(
    (await dock.locator('.qt-balance-caption').count())
      ? `${PRICE_PAUSE_WORDS} ${PRICE_PAUSE_FIGURE}`
      : PRICE_PAUSE_WORDS
  )
  await expect(off).not.toContainText('Nothing was sent')
  const button = tipButton(page)
  await expect(button).toHaveAccessibleName('Tip Tomás $1')
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await expect(dock).not.toContainText('Tipping is not available now')
  await button.click({ force: true })
  expect((await server(page)).requests).toBe(0)
  await offStaysSteady(page)
})

test('the price pause met only at a press: the pause, not a refusal to try again', async ({
  page,
}) => {
  await open(page, '&pay=price-at-press')
  const dock = page.locator('.qt-read__dock')
  await press(page, tipButton(page))
  await expect(dock.locator('[data-row="stopped"]')).toHaveText(
    PRICE_PAUSE_AT_PRESS
  )
  await expect(dock.getByRole('button', { name: /^Try again/ })).toHaveCount(0)
  await expect(dock).not.toContainText('That tip did not go through')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await offStaysSteady(page, false)
})

test('a failure with a code of no known meaning is being checked: no Try again, no "not charged", lines still free', async ({
  page,
}) => {
  await open(page, '&pay=failed-unknown')
  await press(page, tipButton(page))
  const dock = page.locator('.qt-read__dock')
  await expect(dock).toContainText('Checking your tip')
  await expect(dock.getByRole('button', { name: 'In Balance' })).toBeVisible()
  await expect(dock.getByRole('button', { name: /^Try again/ })).toHaveCount(0)
  await expect(page.getByText('You were not charged.')).toHaveCount(0)
  // Reading goes on: a line can still be chosen.
  await tapLine(page, 'rarely remembers')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.quote
  )
})

test('the reader comes back to their place, with a tick and nothing chosen', async ({
  page,
}) => {
  await open(page)
  // The middle of the article: a place is kept between 3% and 95% read.
  await pointAt(page, 'Ten to the school')
  await placeHeld(page)
  const before = await page.evaluate(() => window.scrollY)
  expect(before).toBeGreaterThan(400)
  // Today's "Your place" reads the sentence and the share read from here.
  const [saved] = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('quilltip:reading-position:v2') ?? '[]')
  )
  expect(saved).toMatchObject({
    href: '/tomas/what-the-ledger-kept',
    title: TITLE_FOR_PLACE,
    finished: false,
  })
  expect(saved.sentence.length).toBeGreaterThan(5)
  expect(saved.percent).toBeGreaterThan(0.1)
  expect(saved.percent).toBeLessThan(0.95)
  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  // The saved sentence, not a share of the scroll, sits at the reading line
  // (a third down), wherever the reader had it on the screen.
  await expect.poll(() => offFromReadingLine(page)).toBeLessThan(60)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(400)
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(1)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
})

test('an external link opens in place, and Back returns to the same passage', async ({
  page,
}) => {
  await page.route(EXTERNAL, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Ledgers</title><p>Elsewhere.</p>',
    })
  )
  // Whether the article comes back from the back-forward cache or loads
  // again: `pageshow` says which.
  await page.addInitScript(() =>
    addEventListener('pageshow', (event) =>
      sessionStorage.setItem('qt-test:pageshow', String(event.persisted))
    )
  )
  await open(page)
  const link = externalLink(page)
  // Same tab, and the page vouches for nothing it links to.
  expect(await link.getAttribute('target')).toBeNull()
  expect(await link.getAttribute('rel')).toBe(
    'noopener noreferrer nofollow ugc'
  )
  // Midway down: the link's paragraph, as a reader reaches it.
  await pointAt(page, 'Read about the ledger tradition')
  await placeHeld(page)
  const before = await page.evaluate(() => window.scrollY)
  expect(before).toBeGreaterThan(400)
  const pages = page.context().pages().length
  // An inline link can wrap. The middle of its bounding box can be plain
  // paragraph text between the two fragments. Press a letter in the link.
  await settled(page)
  const point = await pointAt(page, 'Read about the ledger tradition', {
    scroll: false,
  })
  expect(
    await link.evaluate(
      (anchor, { x, y }) => anchor.contains(document.elementFromPoint(x, y)),
      point
    )
  ).toBe(true)
  if (touch(page)) await page.touchscreen.tap(point.x, point.y)
  else await page.mouse.click(point.x, point.y)
  await page.waitForURL(EXTERNAL)
  expect(page.context().pages()).toHaveLength(pages)
  await page.goBack()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  const restored = await page.evaluate(() =>
    sessionStorage.getItem('qt-test:pageshow')
  )
  test.info().annotations.push({
    type: 'back',
    description: restored === 'true' ? 'back-forward cache' : 'loaded again',
  })
  // The passage the reader left, at the reading line.
  await expect.poll(() => offFromReadingLine(page)).toBeLessThan(60)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(400)
  // Back is a return, not a choice: nothing chosen, nothing sent.
  await expect(chosenTick(page)).toHaveCount(0)
  expect((await server(page)).requests).toBe(0)
})

test('a page shown again from the back-forward cache keeps the reader where they were', async ({
  page,
}) => {
  await open(page)
  await pointAt(page, 'Read about the ledger tradition')
  await placeHeld(page)
  const place = () =>
    page.evaluate(() => ({
      scroll: window.scrollY,
      saved: localStorage.getItem('quilltip:reading-position:v2'),
    }))
  const before = await place()
  // The suite's engines never keep the article in the cache, so the event
  // the cache sends is fired here: the one synthetic event in this suite.
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await settled(page)
  expect(await place()).toEqual(before)
  // Nothing chosen, and no place tick: the reader never left the page.
  await expect(chosenTick(page)).toHaveCount(0)
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(0)
})

test('a modified, middle or right click on an article link is left to the browser', async ({
  page,
}) => {
  test.skip(touch(page), 'a mouse with modifier keys and a middle button')
  await page.route(EXTERNAL, (route) => route.abort())
  await open(page)
  // After the view's own handlers: whether any of them took the press. The
  // suite then keeps the page, so no new tab or menu opens.
  await page.evaluate(() => {
    const seen: string[] = []
    ;(window as unknown as { seen: string[] }).seen = seen
    for (const type of ['click', 'auxclick', 'contextmenu'] as const)
      addEventListener(type, (event) => {
        seen.push(`${type}:${event.defaultPrevented}`)
        event.preventDefault()
      })
  })
  const link = externalLink(page)
  await link.scrollIntoViewIfNeeded()
  await settled(page)
  const box = (await link.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  for (const key of ['ControlOrMeta', 'Shift'] as const) {
    await page.keyboard.down(key)
    await page.mouse.click(x, y)
    await page.keyboard.up(key)
  }
  await page.mouse.click(x, y, { button: 'middle' })
  await page.mouse.click(x, y, { button: 'right' })
  // Every press reached the browser untouched (a right click also sends
  // auxclick in some engines).
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { seen: string[] }).seen)
    )
    .toEqual(
      expect.arrayContaining([
        'click:false',
        'auxclick:false',
        'contextmenu:false',
      ])
    )
  const seen = await page.evaluate(
    () => (window as unknown as { seen: string[] }).seen
  )
  expect(seen.filter((entry) => entry === 'click:false')).toHaveLength(2)
  expect(seen.every((entry) => entry.endsWith(':false'))).toBe(true)
  // None of them chose the line the link sits in.
  await expect(chosenTick(page)).toHaveCount(0)
  expect(new URL(page.url()).pathname).toBe(ARTICLE_PATH)
})

test('a long press on an article link keeps the native link menu', async ({
  page,
}) => {
  await open(page)
  // Nothing in the view turns off the link callout or the text selection
  // a long press uses, on the link or the text around it.
  const styles = await externalLink(page).evaluate((link) => {
    const seen = [
      link,
      link.parentElement!,
      document.getElementById('read-body')!,
    ]
    return seen.map((node) => {
      const style = getComputedStyle(node) as CSSStyleDeclaration & {
        webkitTouchCallout?: string
      }
      return {
        callout: style.webkitTouchCallout ?? 'default',
        select: style.userSelect || style.webkitUserSelect,
      }
    })
  })
  for (const style of styles) {
    expect(style.callout).not.toBe('none')
    expect(style.select).not.toBe('none')
  }
})

test('an article edited since the page was rendered says so, quietly', async ({
  page,
}) => {
  await open(page, '&doc=changed')
  await expect(page.getByText('This article was updated.')).toBeVisible()
  await expect(page.locator('#read-body')).toContainText(LINES.opening)
})

test('no horizontal page scroll at 360, 375 and 390', async ({ page }) => {
  test.skip(!touch(page), 'Phone widths on the touch projects')
  for (const width of [360, 375, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await open(page)
    await tapLine(page, 'person next to')
    await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    )
    expect(overflow, `at ${width}`).toBeLessThanOrEqual(0)
  }
})

/** The dock's sign-in button: of its two copies (signed in, signed out), the one shown. */
const signInButton = (page: Page) =>
  page.locator('.qt-read__dock .qt-read__signin').filter({ visible: true })

/** The dock's box, a part's box in it, and the screen's height. */
async function dockBoxes(page: Page, part: Locator) {
  await settled(page)
  const dock = (await page.locator('.qt-read__dock').boundingBox())!
  const box = (await part.boundingBox())!
  return { dock, box, height: page.viewportSize()!.height }
}

for (const [who, query] of [
  ['signed in', ''],
  ['signed out', '&pay=signed-out&offer=high'],
] as const)
  test(`a phone on its side, ${who}: the dock keeps to about a third of the height, with the testnet line and the tip button in view`, async ({
    page,
  }) => {
    test.skip(!touch(page), 'Phone sizes on the touch projects')
    await page.setViewportSize({ width: 844, height: 300 })
    await open(page, query)
    const button = who === 'signed in' ? tipButton(page) : signInButton(page)
    await expect(button).toHaveAccessibleName('Tip Tomás $1')
    const testnet = page.locator('.qt-read__dock .qt-read__testnet-first')
    await expect(testnet).toHaveText('Stellar testnet. No cash value.')
    const { dock, box, height } = await dockBoxes(page, button)
    // At least about 60% of the height is left for reading.
    expect(dock.height / height).toBeLessThanOrEqual(0.4)
    // The button and the testnet line are on the screen.
    expect(box.y + box.height).toBeLessThanOrEqual(height)
    const line = (await testnet.boundingBox())!
    expect(line.y).toBeGreaterThanOrEqual(dock.y)
    expect(line.y + line.height).toBeLessThanOrEqual(height)
    // The control sits beside the dock's lines, not under them.
    expect(box.x).toBeGreaterThan(line.x + line.width)
    // Under half the height: pinned, once the dock has measured itself.
    await expect(page.locator('html')).toHaveAttribute('data-docked', '')
    await expect(page.locator('.qt-read__dock')).not.toHaveAttribute(
      'data-in-flow'
    )
  })

test('a phone upright keeps the dock in rows: the control under the balance', async ({
  page,
}) => {
  test.skip(!touch(page), 'Phone sizes on the touch projects')
  await open(page)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  const row = (await page.locator('.qt-read__row-one').boundingBox())!
  const { box, dock, height } = await dockBoxes(
    page,
    page.locator('.qt-read__dock-row')
  )
  expect(box.y).toBeGreaterThanOrEqual(row.y + row.height)
  // A tall screen: pinned at its foot.
  await expect(page.locator('html')).toHaveAttribute('data-docked', '')
  await expect(page.locator('.qt-read__dock')).not.toHaveAttribute(
    'data-in-flow'
  )
  expect(Math.abs(dock.y + dock.height - height)).toBeLessThanOrEqual(1)
})

test('the suite refuses a press on a point off the screen sideways', async ({
  page,
}) => {
  await open(page)
  const button = tipButton(page)
  await expect(button).toHaveAccessibleName('Tip Tomás $1')
  for (const side of [-1, 1]) {
    await button.evaluate((node, side) => {
      node.style.translate = `${side * innerWidth}px`
    }, side)
    await expect(press(page, button)).rejects.toThrow('off the screen sideways')
  }
})

for (const [amount, offer] of [
  ['$1', 'high'],
  ['$0.10', 'low'],
] as const)
  test(`at 200% page zoom, signed out with ${amount}: the button keeps to the dock and shows the writer's name`, async ({
    page,
  }) => {
    test.skip(!touch(page), 'Phone sizes on the touch projects')
    // A 390-point phone at 200% zoom lays the page out 195 points wide.
    await page.setViewportSize({ width: 195, height: 422 })
    await open(page, `&pay=signed-out&offer=${offer}`)
    const link = signInButton(page)
    await expect(link).toHaveAccessibleName(`Tip Tomás ${amount}`)
    const { box } = await dockBoxes(page, link)
    const row = (await page.locator('.qt-read__dock-row').boundingBox())!
    // The button fills the dock's row, and keeps to it on both sides.
    expect(box.x).toBeGreaterThanOrEqual(row.x - 0.5)
    expect(box.x + box.width).toBeLessThanOrEqual(row.x + row.width + 0.5)
    expect(box.width).toBeGreaterThanOrEqual(row.width - 1)
    await expect(link.locator('.qt-read__signin-amount')).toBeVisible()
    // The words are cut only when the button has no room left for them,
    // whatever the font's width: the free space goes to the words.
    const words = await link.evaluate((button) => {
      const words = button.querySelector<HTMLElement>('.qt-read__signin-words')!
      const style = getComputedStyle(button)
      const shown = [...button.children].filter(
        (child) => child.getClientRects().length > 0
      ) as HTMLElement[]
      const others = shown
        .filter((child) => child !== words)
        .reduce((sum, child) => sum + child.getBoundingClientRect().width, 0)
      const room =
        button.clientWidth -
        parseFloat(style.paddingInlineStart) -
        parseFloat(style.paddingInlineEnd) -
        others -
        parseFloat(style.columnGap) * (shown.length - 1)
      return {
        cut:
          words.scrollWidth > words.clientWidth ||
          words.scrollHeight > words.clientHeight,
        spare: room - words.getBoundingClientRect().width,
      }
    })
    if (words.cut) expect(words.spare).toBeLessThanOrEqual(1)
  })

for (const [phone, width, height] of [
  ['a 390-point phone', 426, 196],
  ['a 320-point phone', 334, 188],
] as const)
  test(`at 200% page zoom on its side, ${phone}: the dock stays in rows, the testnet line on one line and clear of the control`, async ({
    page,
  }) => {
    test.skip(!touch(page), 'Phone sizes on the touch projects')
    // Too narrow for the side-by-side dock: its lines would get no room.
    await page.setViewportSize({ width, height })
    await open(page)
    await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
    const testnet = page.locator('.qt-read__dock .qt-read__testnet-first')
    const { box: control, dock } = await dockBoxes(
      page,
      page.locator('.qt-read__dock-row')
    )
    const line = (await testnet.boundingBox())!
    const lineHeight = await testnet.evaluate((node) =>
      parseFloat(getComputedStyle(node).lineHeight)
    )
    expect(line.height).toBeLessThan(lineHeight * 1.5)
    expect(line.y + line.height).toBeLessThanOrEqual(control.y)
    const balance = (await page.locator('.qt-read__row-one').boundingBox())!
    expect(control.y).toBeGreaterThanOrEqual(balance.y + balance.height)
    expect(dock.x + dock.width).toBeLessThanOrEqual(width + 0.5)
  })

/**
 * The outcome only, at a small fixed viewport: where the dock sits, and that
 * it does not move over five scroll cycles. Not a model of iOS Page Zoom:
 * Playwright cannot lay a page out at a scale other than 1 with its heights
 * in zoomed CSS pixels, as Safari does. Here the viewport set is the zoomed
 * size in CSS pixels, with the bars shown; `visualViewport.scale` reads
 * `zoom`; and `bars` adds `by` pixels to `innerHeight` and the visible
 * height, as Safari's bars do when they hide on a scroll down, while
 * `100svh` stays. The measured iOS views are in
 * scripts/read/dock-place.test.ts.
 */
async function pageZoom(page: Page, zoom: number) {
  await page.addInitScript((zoom) => {
    const visible = window.visualViewport!
    const height = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(visible),
      'height'
    )!.get!
    const inner = Object.getOwnPropertyDescriptor(window, 'innerHeight')!.get!
    let hidden = 0
    Object.defineProperty(visible, 'scale', { get: () => zoom })
    Object.defineProperty(visible, 'height', {
      get: () => height.call(visible) + hidden,
    })
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      get: () => inner.call(window) + hidden,
    })
    Object.assign(window, {
      bars: (by: number) => {
        hidden = by
        visible.dispatchEvent(new Event('resize'))
        window.dispatchEvent(new Event('resize'))
      },
    })
  }, zoom)
}

/** Five scroll cycles of the bars, by `by` pixels: whether the dock is in
 * the flow after each step. */
async function barCycles(page: Page, by: number) {
  const dock = page.locator('.qt-read__dock')
  const seen: boolean[] = []
  for (let cycle = 0; cycle < 5; cycle++)
    for (const step of [by, 0]) {
      await page.evaluate(
        (step) =>
          (window as unknown as { bars: (by: number) => void }).bars(step),
        step
      )
      // Past the quiet second after which a lasting height counts.
      await page.waitForTimeout(1200)
      seen.push(
        await dock.evaluate((node) => node.hasAttribute('data-in-flow'))
      )
    }
  return seen
}

for (const [phone, width, height] of [
  ['a 390-point phone', 426, 196],
  ['a 320-point phone', 334, 188],
] as const)
  test(`at 200% page zoom on its side, ${phone}: the dock is not pinned; it sits after the article, and nothing covers the text`, async ({
    page,
  }) => {
    test.skip(!touch(page), 'Phone sizes on the touch projects')
    await page.setViewportSize({ width, height })
    await pageZoom(page, 2)
    await open(page)
    await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
    const dock = page.locator('.qt-read__dock')
    // More than half the small viewport, both in CSS pixels: measured, then
    // in the page's flow.
    await expect(dock).toHaveAttribute('data-in-flow', '')
    const share = await dock.evaluate((node) => {
      const ruler = document.createElement('div')
      ruler.style.cssText = 'position:fixed;block-size:100svh'
      document.body.append(ruler)
      const small = ruler.getBoundingClientRect().height
      ruler.remove()
      return (node as HTMLElement).offsetHeight / small
    })
    expect(share).toBeGreaterThan(0.5)
    // The bars hiding and showing, as a scroll does, never move it.
    expect(await barCycles(page, Math.round(height / 3))).toEqual(
      Array(10).fill(true)
    )
    // At the top of the article the text has the whole screen.
    await page.evaluate(() => window.scrollTo(0, 0))
    const atTop = (await dock.boundingBox())!
    expect(atTop.y).toBeGreaterThanOrEqual(height)
    // After the article's end, with the testnet line.
    const end = (await page.locator('.qt-read__end').boundingBox())!
    expect(atTop.y).toBeGreaterThanOrEqual(end.y + end.height)
    await expect(dock.locator('.qt-read__testnet-first')).toHaveText(
      'Stellar testnet. No cash value.'
    )
    // The switch moves no text: the article's place in the page is the
    // same pinned or not.
    const place = () =>
      page.evaluate(
        () =>
          document.getElementById('read-body')!.getBoundingClientRect().top +
          window.scrollY
      )
    const inFlow = await place()
    const pin = (on: boolean) =>
      dock.evaluate((node, on) => {
        ;(node as HTMLElement).style.position = on ? '' : 'static'
      }, on)
    await pin(true)
    expect(await dock.evaluate((node) => getComputedStyle(node).position)).toBe(
      'sticky'
    )
    const pinned = await place()
    const dockHeight = () =>
      dock.evaluate((node) => (node as HTMLElement).offsetHeight)
    const heightPinned = await dockHeight()
    await pin(false)
    expect(pinned).toBe(inFlow)
    // The dock is as tall in the flow as pinned: its place never feeds back
    // into its height.
    expect(await dockHeight()).toBe(heightPinned)
    // Scrolling never decides it again: still in the flow, at the end.
    for (const to of [0.3, 0.7, 1])
      await page.evaluate(
        (to) =>
          window.scrollTo(
            0,
            (document.documentElement.scrollHeight - innerHeight) * to
          ),
        to
      )
    await page.waitForTimeout(100)
    await expect(dock).toHaveAttribute('data-in-flow', '')
    const atEnd = (await dock.boundingBox())!
    expect(atEnd.y + atEnd.height).toBeLessThanOrEqual(height + 1)
    await expect(tipButton(page)).toBeInViewport()
  })

test('at 200% page zoom upright: the dock stays pinned, and the bars never move it', async ({
  page,
}) => {
  test.skip(!touch(page), 'Phone sizes on the touch projects')
  // A 390-point phone at 200% zoom, upright, the bars shown.
  await page.setViewportSize({ width: 195, height: 422 })
  await pageZoom(page, 2)
  await open(page)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(page.locator('html')).toHaveAttribute('data-docked', '')
  await expect(page.locator('.qt-read__dock')).not.toHaveAttribute(
    'data-in-flow'
  )
  expect(await barCycles(page, 20)).toEqual(Array(10).fill(false))
})

test('a long web address never widens the page, and an Arabic paragraph runs right to left', async ({
  page,
}) => {
  test.skip(!touch(page), 'Phone widths on the touch projects')
  const address =
    'https://web.archive.org/web/20190301000000/northwind-industries-holdings.example.com/press/2019/annual-report-final-v12.pdf'
  await page.setViewportSize({ width: 360, height: 800 })
  await open(page)
  // The writer's text as the page renders it: in the title, a paragraph,
  // the writer's name and Read next.
  await page.evaluate((address) => {
    document.querySelector('h1')!.textContent = address
    document.getElementById('s-1-0')!.textContent = `See ${address} for it.`
    for (const node of document.querySelectorAll(
      '.qt-read__writer, .qt-read__end-name, .qt-read__next-title'
    ))
      node.textContent = address
  }, address)
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(0)

  // The title, the first paragraph (under the lead-in's styled first
  // line) and a later one: the full stop at the left end, the text against
  // the right edge.
  const sides = await page.evaluate(() => {
    const words = 'كتبت هذه الملاحظات في الصيف.'
    const side = (node: HTMLElement) => {
      node.textContent = words
      const text = node.firstChild as Text
      const range = document.createRange()
      range.setStart(text, text.length - 1)
      range.setEnd(text, text.length)
      const stop = range.getBoundingClientRect()
      range.setStart(text, 0)
      range.setEnd(text, 1)
      const first = range.getBoundingClientRect()
      const box = node.getBoundingClientRect()
      return {
        stopAtLeft: stop.left < first.left,
        fromRight: Math.round(box.right - first.right),
      }
    }
    return {
      title: side(document.querySelector('h1')!),
      lead: side(document.getElementById('s-0-0')!),
      paragraph: side(document.getElementById('s-2-0')!),
    }
  })
  for (const [name, at] of Object.entries(sides)) {
    expect(at.stopAtLeft, name).toBe(true)
    expect(at.fromRight, name).toBeLessThanOrEqual(1)
  }
})

test('the body is a labelled region whose keys are named once they work, and the writer link is a 44 px target', async ({
  page,
}) => {
  await open(page)
  const body = page.locator('#read-body')
  await expect(body).toHaveAttribute('role', 'region')
  await expect(body).toHaveAttribute('aria-label', 'Article text')
  // The line engine has loaded: its keys work, so they are described.
  await expect(body).toHaveAttribute('aria-describedby', 'read-keys')
  await expect(page.locator('#read-keys')).not.toHaveAttribute('hidden', '')
  const target = await page
    .locator('.qt-read__writer')
    .evaluate((link) => getComputedStyle(link, '::before').height)
  expect(parseFloat(target)).toBeGreaterThanOrEqual(44)
})

test('the testnet sentence is above the bar before the first tip on this device, and stays on the next load', async ({
  page,
}) => {
  const SENTENCE = 'Stellar testnet. No cash value.'
  const line = page.locator('.qt-read__dock .qt-read__testnet-first')
  await open(page)
  // Before any press that moves value, for a reader with a balance.
  await expect(line).toBeVisible()
  await expect(line).toHaveText(SENTENCE)
  const dock = await page.locator('.qt-read__dock').boundingBox()
  const said = await line.boundingBox()
  expect(said!.y).toBeLessThan(dock!.y + 40)
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  // Never removed under the reader: it stays for this page.
  await expect(line).toBeVisible()
  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toBeVisible()
  await expect(line).toBeVisible()
  await expect(line).toHaveText(SENTENCE)
})

test('the testnet sentence is said once while the receipt is open', async ({
  page,
}) => {
  const line = page.locator('.qt-read__dock .qt-read__testnet-first')
  await open(page)
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  await expect(line).toBeVisible()
  await press(page, page.getByRole('button', { name: 'Receipt' }))
  const sheet = page.getByRole('dialog', { name: 'Receipt' })
  await expect(sheet).toContainText('Stellar testnet')
  // The receipt carries it: the dock above "You tipped" keeps its room,
  // unseen, so the screen says it once.
  await expect(line).toBeHidden()
  await expect(
    page.getByText(/Stellar testnet/).filter({ visible: true })
  ).toHaveCount(1)
  await press(page, sheet.getByRole('button', { name: 'Keep reading' }))
  await expect(sheet).toBeHidden()
  await expect(line).toBeVisible()
})

test('signed out, the testnet sentence is by the tip button from the first paint, said once', async ({
  page,
}) => {
  const SENTENCE = 'Stellar testnet. No cash value.'
  await open(page, '&pay=signed-out')
  // The visible line, not the first match in the DOM.
  const shown = page.getByText(/Stellar testnet/).filter({ visible: true })
  await expect(shown).toHaveCount(1)
  await expect(shown).toHaveText(SENTENCE)
  await expect(
    page.locator('.qt-read__dock .qt-read__testnet-first')
  ).toBeVisible()
  // Next to the tip control, in the dock.
  const dock = await page.locator('.qt-read__dock').boundingBox()
  const said = await shown.boundingBox()
  expect(said!.y).toBeGreaterThanOrEqual(dock!.y)
  expect(said!.y).toBeLessThan(dock!.y + 40)
})

test('signed in, the testnet sentence is said once', async ({ page }) => {
  await open(page)
  await expect(
    page.locator('.qt-read__dock .qt-read__testnet-first')
  ).toBeVisible()
  await expect(
    page.getByText(/Stellar testnet/).filter({ visible: true })
  ).toHaveCount(1)
})

test('the testnet sentence keeps its room unseen with tips off', async ({
  page,
}) => {
  const line = page.locator('.qt-read__dock .qt-read__testnet-first')
  await open(page, '&tippable=no')
  await expect(page.locator('.qt-read__dock')).toBeVisible()
  await expect(line).toBeHidden()
})

test('on the own article the balance shows, and the testnet sentence with it', async ({
  page,
}) => {
  await open(page, '&pay=own-article')
  const dock = page.locator('.qt-read__dock')
  await expect(dock).toContainText('This is your article.')
  await expect(dock.locator('.qt-read__testnet-first')).toBeVisible()
  await expect(
    page.getByText(/Stellar testnet/).filter({ visible: true })
  ).toHaveCount(1)
})

test('every control on the tip bar is at least 44 by 44', async ({ page }) => {
  await open(page)
  await tapLine(page, 'person next to')
  const sizes = await page
    .locator('.qt-read__dock')
    .locator('button, a')
    .evaluateAll((els) =>
      // Rendered controls only: the caption is hidden from 1024 px.
      els
        .filter((el) => el.getClientRects().length > 0)
        .map((el) => {
          const r = el.getBoundingClientRect()
          return {
            name: el.textContent || el.getAttribute('aria-label'),
            w: r.width,
            h: r.height,
          }
        })
    )
  for (const size of sizes) {
    expect(size.w, `${size.name}`).toBeGreaterThanOrEqual(44)
    expect(size.h, `${size.name}`).toBeGreaterThanOrEqual(44)
  }
})

test('reaching the end marks the article finished for Today', async ({
  page,
}) => {
  await open(page)
  await pointAt(page, LINES.late)
  await page.evaluate(() =>
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })
  )
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem('quilltip:reading-position:v2') ?? '[]'
          )[0]?.finished
      )
    )
    .toBe(true)
  const cookies = await page.context().cookies()
  expect(cookies.find((c) => c.name === 'qt_finished')?.value).toBe(
    'k57rdfxtrartc1e0000000000000000001'
  )
})

/** Where an anchored block lands: its scroll margin plus the scroll padding. */
const anchorTopOf = (page: Page, id: string) =>
  page.evaluate((id) => {
    const block = document.getElementById(id)!
    return (
      parseFloat(getComputedStyle(block).scrollMarginTop) +
      parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)
    )
  }, id)

test('a link into the article lands on its paragraph or sentence at one offset, with nothing chosen', async ({
  page,
}) => {
  // Paragraph 9 by its id in the HTML (works with no script).
  await open(page, '#s-9-0')
  await headerAtRest(page)
  const expected = await anchorTopOf(page, 's-9-0')
  expect(expected).toBeGreaterThan(0)
  const top = await page.evaluate(
    () => document.getElementById('s-9-0')!.getBoundingClientRect().top
  )
  expect(Math.abs(top - expected), `landed at ${top}`).toBeLessThanOrEqual(4)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')

  // Sentence 1 of paragraph 1, brought to the same offset by the view.
  await page.evaluate(() =>
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })
  )
  await open(page, '#s-1-1')
  await headerAtRest(page)
  const line = await page.evaluate((line) => {
    const p = document.getElementById('s-1-0')!
    const node = [...p.childNodes].find((n) => n.textContent!.includes(line))!
    const at = node.textContent!.indexOf(line)
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + line.length)
    return range.getBoundingClientRect().top
  }, LINES.bus)
  const sentenceExpected = await anchorTopOf(page, 's-1-0')
  expect(
    Math.abs(line - sentenceExpected),
    `landed at ${line}`
  ).toBeLessThanOrEqual(4)
  await expect(chosenTick(page)).toHaveCount(0)
})

test('a link to a sentence or paragraph the article no longer has lands at the top, with no error', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  for (const hash of ['#s-1-99', '#s-99-0', '#s-0-0x']) {
    await open(page, hash)
    await headerAtRest(page)
    expect(await page.evaluate(() => window.scrollY), hash).toBeLessThanOrEqual(
      2
    )
    await expect(chosenTick(page)).toHaveCount(0)
  }
  expect(errors).toEqual([])
})

test('opening an article records it for Today in qt_opened', async ({
  page,
}) => {
  await open(page)
  await expect
    .poll(
      async () =>
        (await page.context().cookies()).find((c) => c.name === 'qt_opened')
          ?.value
    )
    .toBe('k57rdfxtrartc1e0000000000000000001')
})

test('after a tip, the confirmation is a quiet row in the bar: one announcement, nothing covered', async ({
  page,
}) => {
  await open(page)
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  // The tip control's "Sent" holds focus; the peek is not a live region and
  // no toast repeats it.
  const peek = page.locator('.qt-read__peek')
  await expect(
    peek.getByRole('button', { name: 'Share this line' })
  ).toBeVisible()
  await expect(page.locator('.qt-read__said')).toContainText('You tipped Tomás')
  expect(await peek.getAttribute('role')).toBeNull()
  expect(await peek.getAttribute('aria-live')).toBeNull()
  await expect(page.locator('.qt-toast')).toHaveCount(0)
  // A new line chosen while the peek shows: Keep and the tip button are
  // pressable, under nothing.
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await tapLine(page, 'rarely remembers')
  for (const control of [
    page.locator('.qt-read__dock .qt-keep'),
    tipButton(page),
  ]) {
    const box = (await control.boundingBox())!
    const inDock = await page.evaluate(
      ([x, y]) =>
        document.elementFromPoint(x!, y!)?.closest('.qt-read__dock') !== null,
      [box.x + box.width / 2, box.y + box.height / 2]
    )
    expect(inDock).toBe(true)
  }
})

test('the line tipped is the line pressed, even if another is tapped while sending', async ({
  page,
}) => {
  await open(page)
  await page.request.post(`/api/hold?run=${run}`)
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  const status = page.locator('.qt-read__dock .qt-tip__button')
  await expect(status).toContainText('Sending')
  // A tap on another line while the tip is out changes nothing.
  await tapLine(page, 'rarely remembers')
  await expect(status).toContainText('Sending')
  // Nor does Escape: the press captured the line, and it stays chosen.
  await page.keyboard.press('Escape')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate
  )
  await expect(status).toContainText('Sending')
  await page.request.post(`/api/release?run=${run}`)
  await expect(status).toContainText('Sent')
  const { accepted } = await server(page)
  expect(accepted.map((tip) => tip.target.passage?.text)).toEqual([LINES.gate])
  // The mark and the receipt name the line the server booked. The mark is
  // painted in the frame after "Sent".
  await expect
    .poll(() =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll('mark.qt-mark[data-state="mine"]'))
          .map((m) => m.textContent)
          .join('')
      )
    )
    .toBe(LINES.gate)
  await press(page, page.getByRole('button', { name: 'Receipt' }))
  await expect(page.getByRole('dialog', { name: 'Receipt' })).toContainText(
    LINES.gate
  )
})

test('a double press or a held Enter sends one tip', async ({ page }, info) => {
  test.skip(
    info.project.name !== 'chromium-1440',
    'Mouse double click and key repeat through Chromium'
  )
  await open(page)
  // A double click on Tip.
  const box = (await tipButton(page).boundingBox())!
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  await page.waitForTimeout(500)
  expect((await server(page)).requests).toBe(1)

  // Held Enter after Sent: the key repeats while focus comes back to Tip.
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await tipButton(page).focus()
  const cdp = await page.context().newCDPSession(page)
  const key = {
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
    text: '\r',
  }
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key })
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(80)
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      autoRepeat: true,
      ...key,
    })
  }
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
  await page.waitForTimeout(500)
  expect((await server(page)).requests).toBe(2)
})

test('the second tap of a double tap on Keep reading never tips', async ({
  page,
}) => {
  test.skip(!touch(page), 'Touch taps on the phone')
  await open(page)
  await press(page, tipButton(page))
  await press(page, page.getByRole('button', { name: 'Receipt' }))
  const sheet = page.getByRole('dialog', { name: 'Receipt' })
  const keep = sheet.getByRole('button', { name: 'Keep reading' })
  await expect(keep).toBeVisible()
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await settled(page)
  const box = (await keep.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  // The point is on Tip once the sheet has gone: the second tap would tip
  // but for the shell's press guard.
  const tip = (await page
    .locator('.qt-read__dock .qt-read__control')
    .boundingBox())!
  expect(y).toBeGreaterThan(tip.y)
  expect(y).toBeLessThan(tip.y + tip.height)
  await page.touchscreen.tap(x, y)
  await page.waitForTimeout(120)
  await page.touchscreen.tap(x, y)
  await expect(sheet).toBeHidden()
  await page.waitForTimeout(600)
  expect((await server(page)).requests).toBe(1)
})

test('a tip by another reader moves no "updated" notice; a removed article leaves the page', async ({
  page,
}) => {
  await open(page, '&doc=tipped')
  await page.waitForTimeout(400)
  await expect(page.getByText('This article was updated.')).toHaveCount(0)

  // Gone: the title leaves with the text, so no wait for it here.
  await page.goto(`${ARTICLE_PATH}?run=${run}&doc=gone`)
  await expect(page.getByText('This article is not here')).toBeVisible()
  await expect(page.locator('#read-body')).not.toContainText(LINES.opening)
  await expect(page.locator('.qt-read__dock')).toHaveCount(0)
})

test('by keyboard: the arrows move between sentences, Enter chooses, Escape lets go', async ({
  page,
}) => {
  test.skip(touch(page), 'Keyboard on the desktop projects')
  await open(page)
  await page.locator('#read-body').focus()
  await page.keyboard.press('ArrowDown')
  const cursor = page.locator('mark.qt-read__cursor')
  await expect(cursor).toHaveText(LINES.opening)
  await page.keyboard.press('ArrowDown')
  await expect(cursor).toHaveText(LINES.green)
  await page.keyboard.press('Enter')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  expect((await server(page)).requests).toBe(0)
  await page.keyboard.press('Escape')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
})

test('kept lines come back on open, and ?highlight= lands on one with nothing chosen', async ({
  page,
}) => {
  await open(page, '&kept=1&highlight=hk1')
  const kept = page.locator('mark.qt-mark[data-state="kept"]')
  await expect(kept).toHaveText(LINES.quote)
  const top = await kept.evaluate((el) => el.getBoundingClientRect().top)
  expect(top).toBeGreaterThan(0)
  expect(top).toBeLessThan(page.viewportSize()!.height * 0.6)
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(1)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  // Choosing the kept line shows it as kept; Keep would not add it again.
  await tapLine(page, 'rarely remembers')
  await expect(page.locator('.qt-read__dock .qt-keep')).toHaveAttribute(
    'aria-pressed',
    'true'
  )
})

test('a kept row whose words have changed is not drawn, and Keep is not shown as pressed', async ({
  page,
}) => {
  await open(page, '&kept=stale&highlight=hk1')
  await expect(page.locator('#read-body')).toContainText(LINES.quote)
  await expect(page.locator('mark.qt-mark[data-state="kept"]')).toHaveCount(0)
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(0)
  await tapLine(page, 'rarely remembers')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await expect(page.locator('.qt-read__dock .qt-keep')).toHaveAttribute(
    'aria-pressed',
    'false'
  )
})

test('with no balance, the button names what it adds money for', async ({
  page,
}) => {
  await open(page, '&pay=no-balance')
  const add = page.locator('.qt-read__dock').getByRole('button', {
    name: 'Add money to tip $1',
  })
  await expect(add).toBeVisible()
  // With a line chosen too: the amount the reader was about to tip.
  await tapLine(page, 'person next to')
  await expect(add).toBeVisible()
  await expect(
    page.locator('.qt-read__dock').getByRole('button', {
      name: 'Add money',
      exact: true,
    })
  ).toHaveCount(0)
})

test('an account that cannot add money gets one line, never Add money', async ({
  page,
}) => {
  const dock = page.locator('.qt-read__dock')
  const addMoney = dock.getByRole('button', { name: /Add money/ })
  // A passkey account whose practice money is all tipped: as the balance
  // page says it, no way to add money that leads nowhere.
  await open(page, '&pay=no-balance&holds=practice&acct=passkey')
  const line = dock.locator('.qt-read__control .qt-read__dock-line')
  await expect(line).toHaveText(
    'Your practice money is spent. Adding your own money comes later.'
  )
  await expect(addMoney).toHaveCount(0)
  await expect(dock.locator('.qt-read__testnet-first')).toBeVisible()
  // With a line chosen too.
  await tapLine(page, 'person next to')
  await expect(line).toHaveText(
    'Your practice money is spent. Adding your own money comes later.'
  )
  await expect(addMoney).toHaveCount(0)
  // A passkey account that never had practice money.
  await open(page, '&pay=no-balance&acct=passkey')
  await expect(line).toHaveText('Adding your own money comes later.')
  await expect(addMoney).toHaveCount(0)
  // A few cents of practice money left, short of every amount: not spent.
  await open(page, '&pay=needs-funds&holds=practice&acct=passkey')
  await expect(line).toHaveText('Adding your own money comes later.')
  await expect(addMoney).toHaveCount(0)
})

test('while the account kind is not known, nothing flashes and the row keeps its height', async ({
  page,
}) => {
  const control = page.locator('.qt-read__dock .qt-read__control')
  await open(page, '&pay=no-balance')
  const add = page
    .locator('.qt-read__dock')
    .getByRole('button', { name: 'Add money to tip $1' })
  await expect(add).toBeVisible()
  const height = (await control.boundingBox())!.height
  await open(page, '&pay=no-balance&acct=slow')
  await expect(page.locator('.qt-read__dock-row[data-live]')).toBeVisible()
  await expect(
    control.locator('.qt-read__dock-line[aria-busy="true"]')
  ).toBeAttached()
  await expect(
    page.locator('.qt-read__dock').getByRole('button', { name: /Add money/ })
  ).toHaveCount(0)
  expect((await control.boundingBox())!.height).toBe(height)
})

// --- The arrival after a first publish (`?live=1`) ----------------------

const ARRIVAL_KEY = 'quilltip:just-published:v1'
const arrival = (page: Page) => page.getByTestId('live-arrival')

/** Opens the article once, sets the publish token, then opens `?live=1`. */
async function arriveLive(
  page: Page,
  token: { articleId: string; age: number } | null,
  query = ''
) {
  await open(page, query)
  await page.evaluate(
    ({ key, token }) => {
      if (token)
        sessionStorage.setItem(
          key,
          JSON.stringify({
            articleId: token.articleId,
            at: Date.now() - token.age,
          })
        )
    },
    { key: ARRIVAL_KEY, token }
  )
  await open(page, `${query}&live=1`)
}

test('a reader with ?live=1 sees nothing, and the parameter is gone', async ({
  page,
}) => {
  await arriveLive(page, { articleId: ARTICLE._id, age: 0 })
  await expect(page).not.toHaveURL(/[?&]live=/)
  await expect(page).toHaveURL(new RegExp(`run=${run}`))
  await expect(arrival(page)).toHaveCount(0)
  // The token is spent all the same.
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), ARRIVAL_KEY)
  ).toBeNull()
})

test('the author arrives once: the slot runs, and Done, Escape and a reload end it', async ({
  page,
}) => {
  await arriveLive(
    page,
    { articleId: ARTICLE._id, age: 1_000 },
    '&pay=own-article'
  )
  await expect(page).not.toHaveURL(/[?&]live=/)
  await expect(arrival(page)).toContainText(`Live: ${ARTICLE._id}`)
  await expect(arrival(page)).toContainText(TITLE)
  await expect(arrival(page)).toContainText(`${ARTICLE_PATH}#s-1-0`)
  await press(page, arrival(page).getByRole('button', { name: 'Done' }))
  await expect(arrival(page)).toHaveCount(0)

  await arriveLive(
    page,
    { articleId: ARTICLE._id, age: 1_000 },
    '&pay=own-article'
  )
  await expect(arrival(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(arrival(page)).toHaveCount(0)

  // A reload runs nothing again: the parameter and the token are gone.
  await arriveLive(
    page,
    { articleId: ARTICLE._id, age: 1_000 },
    '&pay=own-article'
  )
  await expect(arrival(page)).toBeVisible()
  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await expect(arrival(page)).toHaveCount(0)
})

test('a stale or wrong-article token does nothing', async ({ page }) => {
  for (const token of [
    { articleId: ARTICLE._id, age: 61_000 },
    { articleId: 'another-article', age: 0 },
    null,
  ]) {
    await arriveLive(page, token, '&pay=own-article')
    await expect(page).not.toHaveURL(/[?&]live=/)
    await expect(arrival(page)).toHaveCount(0)
  }
})

// --- The money layer's answers before a press ---------------------------

/** The balance, opened: a sheet on a phone, the side panel on a desktop. */
const balanceOpen = (page: Page) =>
  page.getByRole('dialog').or(page.locator('aside.qt-pocket-panel:visible'))

const mineText = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('mark.qt-mark[data-state="mine"]'))
      .map((m) => m.textContent)
      .join('')
  )

test('not enough balance offers Add money with the need, before any press', async ({
  page,
}) => {
  await open(page, '&pay=needs-funds')
  const add = page
    .locator('.qt-read__dock')
    .getByRole('button', { name: 'Add money to tip $1' })
  await expect(add).toBeVisible()
  await expect(page.locator('.qt-read__dock')).not.toContainText(
    'Choose an amount'
  )
  await press(page, add)
  await expect(balanceOpen(page).first()).toBeVisible()
  expect((await server(page)).requests).toBe(0)
})

test('with no price known, the dock says so plainly and offers no tip', async ({
  page,
}) => {
  await open(page, '&pay=no-price')
  await expect(page.locator('.qt-read__dock')).toContainText(
    'Dollar amounts are not available right now, so tipping is paused.'
  )
  await expect(tipButton(page)).toHaveCount(0)
  await expect(page.locator('.qt-read__dock')).not.toContainText(
    'Choose an amount'
  )
})

test('a tipped line is still marked after a reload', async ({ page }) => {
  await open(page)
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  // The mark is painted a frame after "Sent".
  await expect.poll(() => mineText(page)).toBe(LINES.gate)
  await open(page)
  await expect.poll(() => mineText(page), { timeout: 5_000 }).toBe(LINES.gate)
  // Nothing is chosen, and no second tip went out.
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveCount(0)
  expect((await server(page)).requests).toBe(1)
})

test('a tip still sending after a few seconds offers Balance, one tap away, at least 44 by 44', async ({
  page,
}) => {
  await page.request.post(`/api/hold?run=${run}`)
  await open(page)
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  const dock = page.locator('.qt-read__dock')
  await expect(dock).toContainText('Sending')
  const inBalance = dock.getByRole('button', { name: 'In Balance' })
  await expect(inBalance).toHaveCount(0)
  await expect(inBalance).toBeVisible({ timeout: 6000 })
  const box = (await inBalance.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  await page.request.post(`/api/release?run=${run}`)
})

test('the dock keeps its height through Sending, In Balance, the check and Sent', async ({
  page,
}) => {
  await page.request.post(`/api/hold?run=${run}`)
  await open(page, '&pay=late')
  await tapLine(page, 'person next to')
  const dock = page.locator('.qt-read__dock')
  const height = async () => Math.round((await dock.boundingBox())!.height)
  const idle = await height()
  await press(page, tipButton(page))
  await expect(dock).toContainText('Sending')
  expect(await height()).toBe(idle)
  const inBalance = dock.getByRole('button', { name: 'In Balance' })
  await expect(inBalance).toBeVisible({ timeout: 6000 })
  expect(await height()).toBe(idle)
  await expect(dock).toContainText('Checking your tip', { timeout: 6000 })
  await expect(inBalance).toBeVisible()
  expect(await height()).toBe(idle)
  await page.request.post(`/api/release?run=${run}`)
  await expect(dock).toContainText('Sent')
  await expect(inBalance).toHaveCount(0)
  expect(await height()).toBe(idle)
})

test("a tip still not known after a reload: the earlier-tip row takes the balance's place, and goes when the tip is answered", async ({
  page,
}) => {
  await page.request.post(`/api/hold?run=${run}`)
  await open(page)
  const dock = page.locator('.qt-read__dock')
  const height = async () => Math.round((await dock.boundingBox())!.height)
  const idle = await height()
  await press(page, tipButton(page))
  await expect(dock).toContainText('Sending')
  // Another page view: this bar pressed nothing, so the tip is an earlier one.
  await page.reload()
  const row = dock.locator('[data-row="earlier"]')
  await expect(row).toBeVisible()
  await expect(row).toContainText('Your earlier tip is still being checked')
  await expect(row.getByRole('button', { name: 'In Balance' })).toBeVisible()
  expect(await height()).toBe(idle)
  await page.request.post(`/api/release?run=${run}`)
  await expect(row).toHaveCount(0)
  expect(await height()).toBe(idle)
})

test('signed out with no sign-in sheet, the link returns to the line and keeps the intent', async ({
  page,
}) => {
  await open(page, '&pay=signed-out&offer=high')
  await tapLine(page, 'person next to')
  const link = page
    .locator('.qt-read__dock')
    .getByRole('link', { name: 'Tip this line $1', exact: true })
  const href = (await link.getAttribute('href'))!
  const next = new URL(href, 'http://x').searchParams.get('returnTo')!
  expect(next).toMatch(
    new RegExp(`^${ARTICLE_PATH.replace(/\//g, '\\/')}#s-\\d+-\\d+$`)
  )
  await press(page, link)
  await expect(page).toHaveURL(/\/(login|signin)\?returnTo=/)
  // The sign-in contract's stored form and tip intent: the article's own
  // path (the line comes back from its offsets), the amount as a ceiling.
  const stored = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem('quilltip:sign-in-intent') ?? 'null')
  )
  expect(stored).toMatchObject({
    v: 1,
    intent: {
      kind: 'tip',
      path: ARTICLE_PATH,
      articleId: ARTICLE._id,
      passage: { text: LINES.gate },
      amount: { cents: 100, display: '$1.00', short: '$1' },
      writer: 'Tomás Reyes',
    },
  })
  expect(stored.intent.passage.endOffset).toBeGreaterThan(
    stored.intent.passage.startOffset
  )
  expect((await server(page)).requests).toBe(0)
})

test('after sign-in the intent is taken once: the line is chosen, the amount kept within its ceiling, nothing sent', async ({
  page,
}) => {
  // Find the line's anchor and offsets as a signed-out press saved them.
  await open(page, '&pay=signed-out&offer=high')
  await tapLine(page, 'person next to')
  await press(
    page,
    page
      .locator('.qt-read__dock')
      .getByRole('link', { name: 'Tip this line $1', exact: true })
  )
  // No sheet: the sign-in page, with the intent kept for this tab.
  await expect(page).toHaveURL(/\/(login|signin)\?returnTo=/)
  const stored = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem('quilltip:sign-in-intent')!)
  )
  // Back from sign-in, signed in, with a $2.50 ceiling: $2 is offered.
  await page.evaluate((stored) => {
    stored.intent.amount = { cents: 250, display: '$2.50', short: '$2.50' }
    // As the sign-in that follows marks it.
    stored.signedIn = true
    sessionStorage.setItem('quilltip:sign-in-intent', JSON.stringify(stored))
  }, stored)
  // A full page load, signed in, on the intent's own page.
  await page.goto(`${stored.intent.path}?run=${run}`)
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate
  )
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $2')
  expect(
    await page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
  ).toBeNull()
  expect((await server(page)).requests).toBe(0)
  // Taken once: a reload chooses nothing.
  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveCount(0)
})

test('a signed-out Keep is kept after sign-in, once, across a full load', async ({
  page,
}) => {
  await open(page, '&pay=signed-out')
  await tapLine(page, 'rarely remembers')
  await press(page, page.locator('.qt-read__dock').locator('.qt-keep'))
  // No sheet: the sign-in page, with the keep intent stored.
  await expect(page).toHaveURL(/\/(login|signin)\?returnTo=/)
  const stored = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem('quilltip:sign-in-intent') ?? 'null')
  )
  expect(stored.intent).toMatchObject({
    kind: 'keep',
    path: ARTICLE_PATH,
    articleId: ARTICLE._id,
    passage: { text: LINES.quote },
  })
  const mutations = async () =>
    (await (await page.request.get(`/api/mutations?run=${run}`)).json()) as {
      name: string
      args: { text?: string }
    }[]
  expect(await mutations()).toEqual([])
  // Signed in, back on the article: the line is chosen and kept.
  await signedIn(page)
  await open(page)
  await expect(page.locator('.qt-read__dock .qt-keep')).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await expect
    .poll(async () => (await mutations()).map((m) => [m.name, m.args.text]))
    .toEqual([['highlights:createHighlight', LINES.quote]])
  expect((await server(page)).requests).toBe(0)
  // Taken once: a reload keeps nothing again.
  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.waitForTimeout(500)
  expect(await mutations()).toHaveLength(1)
})

test('an article not registered for tips offers no tip, to anyone', async ({
  page,
}) => {
  for (const pay of ['signed-out', 'ready', 'no-balance']) {
    await open(page, `&tippable=no&pay=${pay}`)
    const dock = page.locator('.qt-read__dock')
    await expect(dock).toContainText('Tips are not on for this article.')
    await expect(dock.getByRole('link', { name: /^Tip/ })).toHaveCount(0)
    await expect(
      dock.getByRole('button', { name: /^(Tip|Add money)/ })
    ).toHaveCount(0)
  }
  // Keeping a line is not money: it stays.
  await open(page, '&tippable=no')
  await tapLine(page, 'person next to')
  await expect(page.locator('.qt-read__dock .qt-keep')).toBeVisible()
  expect((await server(page)).requests).toBe(0)
})

test('the balance caption opens the balance, and says what it holds', async ({
  page,
}) => {
  await open(page)
  const caption = page.locator('.qt-read__dock .qt-balance-caption')
  if (!touch(page)) {
    // From 1024 px the rail shows the balance; the dock does not.
    await expect(caption).toBeHidden()
    return
  }
  await expect(caption).toContainText('ready to tip')
  // A chosen line: the compact caption beside its actions, same name.
  await tapLine(page, 'person next to')
  const compact = page.locator(
    '.qt-read__line-actions .qt-balance-caption[data-compact]'
  )
  await expect(compact).toBeVisible()
  await expect(compact).not.toContainText('ready to tip')
  await expect(
    compact.getByRole('button', {
      name: 'about 18 dollars 40 ready to tip. Open balance',
    })
  ).toBeVisible()
  await tapLine(page, 'person next to')
  const open_ = page.getByRole('button', {
    name: 'about 18 dollars 40 ready to tip. Open balance',
  })
  await expect(open_).toBeVisible()
  await expect(
    page.locator('.qt-read__dock .qt-balance-caption')
  ).toContainText('≈')
  await press(page, open_)
  await expect(balanceOpen(page).first()).toBeVisible()
})

test('the tip control comes back when the connection does', async ({
  page,
  context,
}) => {
  await open(page)
  await context.setOffline(true)
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock')).toContainText('Offline')
  expect((await server(page)).requests).toBe(0)
  await context.setOffline(false)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1', {
    timeout: 1_500,
  })
  await expect(tipButton(page)).toBeEnabled()
  // Past the bar's double-press guard, so this press is a new tip.
  await page.waitForTimeout(500)
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  expect((await server(page)).requests).toBe(1)
})

// The tip bar's money layer loads after the page (`?tipbar=` delays, holds or
// fails it in the fixture). Until then the bar draws the server's first
// paint and takes a press, shown as taken, sent once the layer is ready.
const liveIn = (page: Page) =>
  expect(page.locator('.qt-read__dock-row[data-live]')).toHaveCount(1, {
    timeout: 10_000,
  })
/** Lets the money layer that `?tipbar=hold` holds back load, and waits for it. */
async function loadMoneyLayer(page: Page) {
  await page.evaluate(() => window.loadReadFixtureTip!())
  await liveIn(page)
}
const taken = (page: Page) => page.locator('.qt-read__control[data-taken]')
/** The bar's layout box (no transforms) and where the text starts. */
const barBox = (page: Page) =>
  page.evaluate(() => {
    const dock = document.querySelector<HTMLElement>('.qt-read__dock')!
    const control = dock.querySelector<HTMLElement>('.qt-read__control')!
    return {
      dock: dock.offsetHeight,
      control: control.offsetHeight,
      controlWidth: control.offsetWidth,
      text: document.getElementById('read-body')!.offsetTop,
    }
  })

test('a press before the money layer loads is taken at once and sent once', async ({
  page,
}) => {
  await open(page, '&tipbar=hold')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  const before = await barBox(page)
  await press(page, tipButton(page))
  // Taken, not sending: nothing has gone to the server.
  await expect(taken(page)).toHaveCount(1)
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toHaveText(
    /Tip Tomás\s*\$1/
  )
  expect((await server(page)).requests).toBe(0)
  await loadMoneyLayer(page)
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  expect((await server(page)).accepted).toHaveLength(1)
  await expect(taken(page)).toHaveCount(0)
  // The control keeps its box (the receipt row above it is new after Sent).
  const after = await barBox(page)
  expect([after.control, after.controlWidth, after.text]).toEqual([
    before.control,
    before.controlWidth,
    before.text,
  ])
  await page.waitForTimeout(1500)
  expect((await server(page)).accepted).toHaveLength(1)
})

test('a double tap before the money layer loads sends one tip', async ({
  page,
}) => {
  await open(page, '&tipbar=hold')
  await press(page, tipButton(page))
  const box = (await page
    .locator('.qt-read__dock .qt-tip__button')
    .boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  if (touch(page)) await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)
  await loadMoneyLayer(page)
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  await page.waitForTimeout(1000)
  expect((await server(page)).accepted).toHaveLength(1)
})

test('a press that waits past 3 s for the money layer is dropped and says so', async ({
  page,
}) => {
  await open(page, '&tipbar=delay-5000')
  await press(page, tipButton(page))
  await expect(taken(page)).toHaveCount(1)
  await expect(
    page
      .locator('.qt-read__dock')
      .getByRole('button', { name: 'Nothing sent. Tap to tip $1' })
  ).toBeVisible({ timeout: 4000 })
  await expect(taken(page)).toHaveCount(0)
  // The layer arrives later: the dropped press is never sent.
  await liveIn(page)
  await page.waitForTimeout(1000)
  expect((await server(page)).requests).toBe(0)
  // A new press now is a tip.
  await press(
    page,
    tipButton(page).or(
      page
        .locator('.qt-read__dock')
        .getByRole('button', { name: /^Nothing sent/ })
    )
  )
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  expect((await server(page)).accepted).toHaveLength(1)
})

test('when the money layer fails to load, the bar says so, sends nothing and tries again', async ({
  page,
}) => {
  await open(page, '&tipbar=fail-800')
  const before = await barBox(page)
  await press(page, tipButton(page))
  await expect(taken(page)).toHaveCount(1)
  const retry = page.locator('.qt-read__dock').getByRole('button', {
    name: 'Try again',
  })
  await expect(page.locator('.qt-read__dock')).toContainText(
    'Tipping did not load.'
  )
  await expect(taken(page)).toHaveCount(0)
  expect(await barBox(page)).toEqual(before)
  await press(page, retry)
  await liveIn(page)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await page.waitForTimeout(500)
  expect((await server(page)).requests).toBe(0)
})

test('signed out, a press before the money layer loads opens sign-in with the intent', async ({
  page,
}) => {
  await open(page, '&pay=signed-out&tipbar=delay-5000')
  const link = page
    .locator('.qt-read__dock')
    .getByRole('link', { name: 'Tip Tomás $0.10', exact: true })
  await press(page, link)
  await expect(page).toHaveURL(/\/(login|signin)\?returnTo=/)
  const stored = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem('quilltip:sign-in-intent') ?? 'null')
  )
  expect(stored).toMatchObject({
    v: 1,
    intent: {
      kind: 'tip',
      path: ARTICLE_PATH,
      articleId: ARTICLE._id,
      // The amount the server stated (the public offer), as a ceiling.
      amount: { cents: 10, display: '$0.10', short: '$0.10' },
      writer: 'Tomás Reyes',
    },
  })
  expect((await server(page)).requests).toBe(0)
})

test('by keyboard, Enter before the money layer loads is the same press', async ({
  page,
}) => {
  await open(page, '&tipbar=hold')
  await tipButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(taken(page)).toHaveCount(1)
  // A second Enter while it is taken does nothing.
  await page.keyboard.press('Enter')
  await loadMoneyLayer(page)
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  await page.waitForTimeout(1000)
  expect((await server(page)).accepted).toHaveLength(1)
})

test('a chosen line pressed before the money layer loads is the line tipped', async ({
  page,
}) => {
  await open(page, '&tipbar=hold')
  await tapLine(page, 'person next to')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await press(page, tipButton(page))
  await expect(taken(page)).toHaveCount(1)
  await loadMoneyLayer(page)
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  const { accepted } = await server(page)
  expect(accepted.map((tip) => tip.target.passage?.text)).toEqual([LINES.gate])
})

/** Text to match with or without the spaces between a label's parts. */
const loose = (text: string) =>
  new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s*'))

test('the bar keeps its box when the money layer arrives, in every state', async ({
  page,
}) => {
  test.slow()
  // What can change after load: the words and the amount, never the box.
  // Each at 360 and at this project's width, against the default bar.
  const cases: {
    query: string
    before: string
    after: string
    press?: boolean
  }[] = [
    { query: '', before: 'Tip Tomás $1', after: 'Tip Tomás $1' },
    {
      query: '&pay=needs-funds',
      before: 'Tip Tomás $1',
      after: 'Add money to tip $1',
    },
    {
      query: '&pay=no-price',
      before: 'Tip Tomás $1',
      after:
        'Dollar amounts are not available right now, so tipping is paused.',
    },
    {
      query: '&pay=no-price&terms=none',
      before:
        'Dollar amounts are not available right now, so tipping is paused.',
      after:
        'Dollar amounts are not available right now, so tipping is paused.',
    },
    {
      query: '&pay=own-article',
      before: 'Tip Tomás $1',
      after: 'This is your article.',
    },
    {
      query: '&pay=device',
      before: 'Tip Tomás $1',
      after: 'Set up to tip $1',
    },
    {
      query: '&pay=unavailable',
      before: 'Tip Tomás $1',
      after: 'Tipping is not available now',
    },
    {
      query: '&pay=signed-out',
      before: 'Tip Tomás $0.10',
      after: 'Tip Tomás $0.10',
    },
    {
      query: '&tipbar=fail',
      before: 'Tipping did not load. Try again',
      after: 'Tipping did not load. Try again',
    },
    {
      // A press that waits past 3 s: the missed words, in the same button.
      query: '&tipbar=delay-5000',
      before: 'Tip Tomás $1',
      after: 'Nothing sent. Tap to tip $1',
      press: true,
    },
  ]
  const own = page.viewportSize()!
  for (const width of [360, own.width]) {
    await page.setViewportSize({ width, height: own.height })
    await open(page, '&tipbar=delay-300')
    await liveIn(page)
    const standard = await barBox(page)
    for (const { query, before, after, press: pressFirst } of cases) {
      const label = `${width}px ${query || 'default'}`
      await open(
        page,
        query.includes('tipbar=') ? query : `${query}&tipbar=delay-800`
      )
      const row = page.locator('.qt-read__dock .qt-read__dock-row')
      await expect(row, label).toContainText(loose(before))
      const first = await barBox(page)
      expect(first.control, `${label}: first paint`).toBe(standard.control)
      if (pressFirst) {
        await press(page, tipButton(page))
        await expect(row, label).toContainText(loose(after), { timeout: 5000 })
      } else if (!query.includes('fail')) {
        await liveIn(page)
        await expect(row, label).toContainText(loose(after))
      }
      expect(await barBox(page), label).toEqual(first)
    }
  }
})

test('a press before the money layer sends only the amount its button stated', async ({
  page,
}) => {
  // The server read a 10¢ default; the reader's own controller holds $1.
  await open(page, '&terms=low&tipbar=hold')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $0.10')
  await press(page, tipButton(page))
  await expect(taken(page)).toHaveCount(1)
  await loadMoneyLayer(page)
  // Not the amount on the button when pressed: nothing sent, and said.
  const missed = page
    .locator('.qt-read__dock')
    .getByRole('button', { name: 'Nothing sent. Tap to tip $1' })
  await expect(missed).toBeVisible()
  await expect(page.locator('.qt-read__dock .qt-read__said')).toHaveText(
    'Nothing was sent. Tap to tip again.'
  )
  await page.waitForTimeout(500)
  expect((await server(page)).requests).toBe(0)
  // A press now states $1 and sends $1.
  await press(page, missed)
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  const { accepted } = await server(page)
  expect(accepted.map((tip) => tip.cents)).toEqual([100])
})

test('a line chosen again after sign-in waits for a taken press, which tips the article', async ({
  page,
}) => {
  // A signed-out press saved a tip intent for a line.
  await open(page, '&pay=signed-out&offer=high')
  await tapLine(page, 'person next to')
  await press(
    page,
    page
      .locator('.qt-read__dock')
      .getByRole('link', { name: 'Tip this line $1', exact: true })
  )
  await expect(page).toHaveURL(/\/(login|signin)\?returnTo=/)
  const stored = await page.evaluate(() =>
    sessionStorage.getItem('quilltip:sign-in-intent')
  )
  expect(stored).not.toBeNull()
  await signedIn(page)
  // Back signed in. The session answers at 1 s and resumes the intent; the
  // money layer arrives at 2 s; the reader presses the article's tip first.
  await page.goto(
    `${ARTICLE_PATH}?run=${run}&auth=delay-1000&tipbar=delay-2000`
  )
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await press(page, tipButton(page))
  await expect(taken(page)).toHaveCount(1)
  await page.waitForTimeout(1200)
  // The resumed line waits: the taken press captured the article.
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveCount(0)
  await liveIn(page)
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  const { accepted } = await server(page)
  expect(accepted).toHaveLength(1)
  expect(accepted[0]!.target.passage).toBeUndefined()
  // Once lines may change again, the resumed line is chosen; nothing more
  // is sent.
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate,
    { timeout: 5000 }
  )
  expect((await server(page)).accepted).toHaveLength(1)
})

test('a press that goes down before the session answers and up after clicks once', async ({
  page,
}) => {
  await open(page, '&auth=delay-800&tipbar=delay-2500')
  const button = page.locator('.qt-read__dock button.qt-tip__button')
  await expect(button).toBeVisible()
  await settled(page)
  await button.evaluate((node) => {
    ;(window as unknown as { pressed: Element }).pressed = node
  })
  const box = (await button.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  // The session answers while the button is held down.
  await page.waitForTimeout(1100)
  expect(
    await button.evaluate(
      (node) => node === (window as unknown as { pressed: Element }).pressed
    )
  ).toBe(true)
  await page.mouse.up()
  await expect(taken(page)).toHaveCount(1)
  await liveIn(page)
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  await page.waitForTimeout(800)
  expect((await server(page)).accepted).toHaveLength(1)
})

test('a waiting press keeps one focused button, busy, and a drop is said once', async ({
  page,
}) => {
  await open(page, '&tipbar=delay-5000')
  const status = page.locator('.qt-read__dock .qt-read__said')
  // Mounted empty, before anything is said.
  await expect(status).toHaveText('')
  const button = page.locator('.qt-read__dock button.qt-tip__button')
  await button.focus()
  await button.evaluate((node) => {
    ;(window as unknown as { pressed: Element }).pressed = node
  })
  await page.keyboard.press('Enter')
  await expect(button).toHaveAttribute('aria-busy', 'true')
  await expect(button).toBeFocused()
  await expect(button).toHaveAccessibleName('Nothing sent. Tap to tip $1', {
    timeout: 4000,
  })
  await expect(button).not.toHaveAttribute('aria-busy')
  await expect(status).toHaveText('Nothing was sent. Tap to tip again.')
  // The same element throughout, and focus never left it.
  expect(
    await button.evaluate(
      (node) =>
        node === (window as unknown as { pressed: Element }).pressed &&
        document.activeElement === node
    )
  ).toBe(true)
  expect((await server(page)).requests).toBe(0)
})

test('choosing a line moves the page only when the bar would cover it', async ({
  page,
}) => {
  await open(page)
  // A line in the middle of the screen: clear of the bar, even with Keep.
  await pointAt(page, 'person next to')
  await settled(page)
  const before = await page.evaluate(() => window.scrollY)
  await tapLine(page, 'person next to', { scroll: false })
  await expect(chosenTick(page)).toHaveCount(1)
  await expect(page.locator('.qt-read__line-actions')).toBeVisible()
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => window.scrollY)).toBe(before)
  await tapLine(page, 'person next to', { scroll: false })
  await expect(chosenTick(page)).toHaveCount(0)

  // A line partly under the bar as it is now: choosing it brings it up, to
  // just above the bar (with whatever rows the choice adds).
  const where = await page.evaluate(() => {
    const bar = document
      .querySelector('.qt-read__dock')!
      .getBoundingClientRect()
    const body = document.getElementById('read-body')!
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    const needle = 'rarely remembers'
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(needle)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + needle.length)
      const rect = range.getBoundingClientRect()
      // Its bottom 6 px under the bar's top edge: covered, with the
      // middle of the words still above it for the tap.
      window.scrollBy({
        top: rect.bottom - (bar.top + 6),
        behavior: 'instant',
      })
      return true
    }
    return false
  })
  expect(where).toBe(true)
  await settled(page)
  const low = await page.evaluate(() => window.scrollY)
  // Tapped where it is now (no scrolling it to the middle first).
  const point = await page.evaluate(() => {
    const body = document.getElementById('read-body')!
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf('rarely remembers')
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at + 3)
      range.setEnd(node, at + 4)
      const r = range.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    }
    throw new Error('not found')
  })
  if (touch(page)) await page.touchscreen.tap(point.x, point.y)
  else await page.mouse.click(point.x, point.y)
  await expect(page.locator('.qt-read__line-actions')).toBeVisible()
  await settled(page)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(low)
  const gap = await page.evaluate(() => {
    const bar = document
      .querySelector('.qt-read__dock')!
      .getBoundingClientRect()
    const mark = document.querySelector('mark.qt-mark[data-state="chosen"]')!
    const rects = [...mark.getClientRects()]
    return bar.top - Math.max(...rects.map((r) => r.bottom))
  })
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThan(40)
})

test('set-up in place: the quick-tips sheet over the same line, then the tip is ready and nothing is sent', async ({
  page,
}) => {
  await open(page, '&pay=device')
  await tapLine(page, 'person next to')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate
  )
  await settled(page)
  const lineTop = () =>
    page.evaluate(
      () =>
        document
          .querySelector('mark.qt-mark[data-state="chosen"]')!
          .getBoundingClientRect().top
    )
  const before = { url: page.url(), top: await lineTop() }
  const setUp = page
    .locator('.qt-read__dock')
    .getByRole('button', { name: 'Set up to tip $1' })
  // Never a control that cannot be pressed.
  await expect(setUp).toBeEnabled()
  await expect(setUp).not.toHaveAttribute('aria-disabled', 'true')
  // A mark on this document: a page load would drop it. (The sheet's own
  // history entries keep the document and the address.)
  await page.evaluate(() => {
    ;(window as unknown as { __sameDocument?: boolean }).__sameDocument = true
  })
  await press(page, setUp)
  const sheet = page.getByRole('dialog', { name: 'Quick tips' })
  await expect(sheet).toBeVisible()
  // Opened with the tip it is for, to set up (not renew).
  const opened = JSON.parse(
    (await sheet
      .locator('[data-fixture="quick-tips"]')
      .getAttribute('data-props'))!
  )
  expect(opened).toMatchObject({ need: { cents: 100 }, verb: 'set-up' })
  await press(page, sheet.getByRole('button', { name: 'Back to your tip' }))
  await expect(sheet).toBeHidden()
  // The same page, the same line, where it was; the tip ready, not sent.
  expect(
    await page.evaluate(
      () => (window as unknown as { __sameDocument?: boolean }).__sameDocument
    )
  ).toBe(true)
  expect(page.url()).toBe(before.url)
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate
  )
  await settled(page)
  expect(Math.abs((await lineTop()) - before.top)).toBeLessThanOrEqual(2)
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  expect((await server(page)).requests).toBe(0)
  // The next press tips.
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  expect((await server(page)).accepted).toHaveLength(1)
})

test('back from sign-in, the line is chosen again where the reader left it', async ({
  page,
}) => {
  await open(page, '&pay=signed-out&offer=high')
  await tapLine(page, 'person next to')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate
  )
  await placeHeld(page)
  const lineTop = () =>
    page.evaluate(
      () =>
        document
          .querySelector('mark.qt-mark[data-state="chosen"]')!
          .getBoundingClientRect().top
    )
  const before = {
    y: await page.evaluate(() => window.scrollY),
    top: await lineTop(),
  }
  await press(
    page,
    page
      .locator('.qt-read__dock')
      .getByRole('link', { name: 'Tip this line $1', exact: true })
  )
  await expect(page).toHaveURL(/\/(login|signin)\?returnTo=/)
  await signedIn(page)
  // Back on the article, signed in.
  await page.goto(`${ARTICLE_PATH}?run=${run}`)
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate
  )
  await settled(page)
  // The line comes back; the reader's saved place does not move the page.
  expect(
    Math.abs((await lineTop()) - before.top),
    `y ${before.y}`
  ).toBeLessThanOrEqual(2)
  expect((await server(page)).requests).toBe(0)
})

test('back from sign-in, a reader who scrolled before the lines arrived stays where they are', async ({
  page,
}) => {
  await open(page, '&pay=signed-out&offer=high')
  await tapLine(page, 'person next to')
  await press(
    page,
    page
      .locator('.qt-read__dock')
      .getByRole('link', { name: 'Tip this line $1', exact: true })
  )
  await expect(page).toHaveURL(/\/(login|signin)\?returnTo=/)
  await signedIn(page)
  await page.goto(
    `${ARTICLE_PATH}?run=${run}&auth=delay-1500&hold-return-lines`
  )
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  // The text is already readable, but the returning line controls are
  // still downloading. Wait for a real PageDown to move the viewport.
  await page.waitForFunction(
    () => typeof window.mountReadFixtureLines === 'function'
  )
  const before = await page.evaluate(() => window.scrollY)
  await page.keyboard.press('PageDown')
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(before)
  // The browser's own PageDown scroll has ended, not only paused: the
  // position is its target, a page further on, and it holds.
  await scrollQuiet(page)
  const after = await page.evaluate(() => window.scrollY)
  const viewport = page.viewportSize()!.height
  expect(after - before).toBeGreaterThan(viewport / 2)
  await scrollQuiet(page)
  expect(await page.evaluate(() => window.scrollY)).toBe(after)
  await page.evaluate(() => window.mountReadFixtureLines!())
  // The line is chosen again once both auth and the controls are ready.
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate,
    { timeout: 5000 }
  )
  // The return chose the line and moved nothing: the reader is still at
  // the PageDown target, once every scroll has ended.
  await scrollQuiet(page)
  expect(
    Math.abs((await page.evaluate(() => window.scrollY)) - after)
  ).toBeLessThanOrEqual(2)
})

test('tips paused: one quiet line in the bar, nothing to press', async ({
  page,
}) => {
  await open(page, '&pay=paused')
  await tapLine(page, 'person next to')
  const dock = page.locator('.qt-read__dock')
  await expect(dock).toContainText('Tipping is paused')
  await expect(dock.getByRole('button', { name: /^Tip/ })).toBeDisabled()
  expect((await server(page)).requests).toBe(0)
})

test('the check on a tipped line sits in the margin, never over the next sentence', async ({
  page,
}) => {
  await open(page)
  await tapLine(page, 'kept a ledger')
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  const check = page.locator('#read-body .qt-mark__check > *').first()
  await expect(check).toBeAttached()
  const at = await check.evaluate((glyph) => {
    const box = glyph.getBoundingClientRect()
    const body = document.getElementById('read-body')!.getBoundingClientRect()
    const mark = glyph.parentElement!.previousElementSibling!
    const rects = Array.from(mark.getClientRects())
    const last = rects[rects.length - 1]!
    return {
      right: box.right,
      top: box.top,
      bottom: box.bottom,
      textLeft: body.left,
      lineTop: last.top,
      lineBottom: last.bottom,
    }
  })
  // In the margin, left of the text, beside the line's last line box.
  expect(at.right).toBeLessThanOrEqual(at.textLeft)
  expect(at.top).toBeGreaterThanOrEqual(at.lineTop - 1)
  expect(at.bottom).toBeLessThanOrEqual(at.lineBottom + 1)
})

test('marking any line never re-wraps its paragraph, at any phone width', async ({
  page,
}) => {
  test.skip(touch(page) === false, 'Phone widths')
  await open(page)
  let changed: string[] = []
  for (let width = 320; width <= 430; width += 6) {
    await page.setViewportSize({ width, height: 800 })
    // Each sentence of each one-text paragraph, wrapped in the chosen mark
    // as the painter wraps it, then unwrapped: the paragraph's height must
    // not change.
    const found = await page.evaluate(() => {
      const out: string[] = []
      const body = document.getElementById('read-body')!
      for (const p of Array.from(body.querySelectorAll('p'))) {
        if (p.childNodes.length !== 1 || p.firstChild!.nodeType !== 3) continue
        const text = p.firstChild!.textContent!
        const ends: number[] = []
        for (const m of text.matchAll(/[.!?]\s/g)) ends.push(m.index! + 1)
        let start = 0
        for (const end of [...ends, text.length]) {
          const before = p.getBoundingClientRect().height
          const middle = (p.firstChild as Text).splitText(start)
          middle.splitText(end - start)
          const mark = document.createElement('mark')
          mark.className = 'qt-mark'
          mark.dataset.state = 'chosen'
          middle.replaceWith(mark)
          mark.append(middle)
          if (p.getBoundingClientRect().height !== before)
            out.push(text.slice(start, end))
          mark.replaceWith(middle)
          p.normalize()
          start = end + 1
        }
      }
      return out
    })
    changed = changed.concat(found.map((s) => `${width}: ${s}`))
  }
  expect(changed).toEqual([])
})

test('the receipt peek takes the place of the balance row: the dock keeps its height', async ({
  page,
}) => {
  // On a phone the balance is the dock's first row; wider, it is not in
  // the dock.
  test.skip(touch(page) === false, 'Phone widths')
  await open(page)
  const dock = page.locator('.qt-read__dock')
  const height = () =>
    dock.evaluate((d) => Math.round(d.getBoundingClientRect().height))
  await tapLine(page, 'kept a ledger')
  await settled(page)
  // The bar as it is once a tip is sent and the line let go: the balance
  // row first. Its height is the one the peek must keep.
  await press(page, tipButton(page))
  await expect(sharePeek(page)).toBeVisible()
  const withPeek = await height()
  await expect(sharePeek(page)).toBeHidden({
    timeout: 8000,
  })
  expect(await height()).toBe(withPeek)
  // The balance row is back, with the figure after the tip.
  await expect(dock).toContainText('$17.40')
})

test('the receipt peek keeps one row until an outside press and never returns', async ({
  page,
}) => {
  test.skip(touch(page) === false, 'Phone widths')
  await page.clock.install()
  await open(page)
  // Every change to the dock's first row, as the page draws it: which peek
  // node is in it (each node numbered once) and whether the line's row is.
  await page.evaluate(() => {
    const log: { t: number; peek: number | null; lineRow: boolean }[] = []
    const ids = new WeakMap<Element, number>()
    let next = 0
    const look = () => {
      const peek = document.querySelector(
        '.qt-read__dock .qt-read__peek[data-row="peek"]'
      )
      if (peek && !ids.has(peek)) ids.set(peek, ++next)
      const entry = {
        t: performance.now(),
        peek: peek ? ids.get(peek)! : null,
        lineRow:
          document.querySelector('.qt-read__dock .qt-read__line-actions') !==
          null,
      }
      const last = log.at(-1)
      if (!last || last.peek !== entry.peek || last.lineRow !== entry.lineRow)
        log.push(entry)
    }
    new MutationObserver(look).observe(document.body, {
      childList: true,
      subtree: true,
    })
    look()
    Object.defineProperty(window, '__peekLog', { value: log })
  })
  await tapLine(page, 'kept a ledger')
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  // Sent gives way, and the reader chooses the tipped line again while
  // the peek still shows. The outside press dismisses the peek.
  await page.clock.fastForward(3300)
  await expect(tipButton(page)).toHaveAccessibleName(/^Tip Tomás/)
  await expect(sharePeek(page)).toBeVisible()
  await tapLine(page, 'kept a ledger', { scroll: false })
  await expect(page.locator('mark.qt-mark[data-state~="chosen"]')).toHaveCount(
    1
  )
  await expect(sharePeek(page)).toBeHidden({
    timeout: 8000,
  })
  // Gone: the line's row now, and the peek does not come back.
  await expect(page.locator('.qt-read__dock .qt-keep')).toBeVisible()
  await page.clock.fastForward(6100)
  const log = await page.evaluate(
    () =>
      (
        window as unknown as {
          __peekLog: { t: number; peek: number | null; lineRow: boolean }[]
        }
      ).__peekLog
  )
  const nodes = new Set(log.flatMap((entry) => entry.peek ?? []))
  expect(nodes.size, JSON.stringify(log)).toBe(1)
  const shown = log.findIndex((entry) => entry.peek !== null)
  const gone = log.findIndex((entry, i) => i > shown && entry.peek === null)
  expect(gone, JSON.stringify(log)).toBeGreaterThan(shown)
  expect(log[gone]!.t - log[shown]!.t).toBeGreaterThanOrEqual(3000)
  // Never beside the line's row, and never again once gone.
  expect(log.filter((entry) => entry.peek !== null && entry.lineRow)).toEqual(
    []
  )
  expect(log.slice(gone).every((entry) => entry.peek === null)).toBe(true)
})

test('a tipped line chosen again shows its chosen tick, not the check', async ({
  page,
}) => {
  await open(page)
  await tapLine(page, 'kept a ledger')
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__dock .qt-tip__button')).toContainText(
    'Sent'
  )
  // The glyph: the check's own box takes no size.
  const check = page.locator('#read-body .qt-mark__check > *').first()
  await expect(check).toBeVisible()
  // Lines are free again once Sent has given way to the idle bar.
  await expect(tipButton(page)).toHaveAccessibleName(/^Tip Tomás/)
  await tapLine(page, 'kept a ledger')
  await expect(page.locator('mark.qt-mark[data-state~="chosen"]')).toHaveCount(
    1
  )
  await expect(check).toBeHidden()
})

// A reader with money, on a browser that cannot hold a protected quick-tip
// key: the tip button keeps its words and opens choices; nothing is sent.

/** Records what the page copies, in both engines (no clipboard grant). */
async function recordCopies(page: Page) {
  await page.addInitScript(() => {
    const copied: string[] = []
    Object.defineProperty(window, '__copied', { value: copied })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text)
        },
      },
    })
  })
}

/** A browser whose key store cannot open (site data blocked): every
 * IndexedDB open fails. */
async function blockKeyStore(page: Page) {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = function () {
      throw new DOMException('No storage here', 'InvalidStateError')
    }
  })
}

const copies = (page: Page) =>
  page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)

test('a funded reader on a browser without key storage gets choices, not a set-up', async ({
  page,
}) => {
  await recordCopies(page)
  await blockKeyStore(page)
  await open(page, '&pay=no-key')
  await tapLine(page, 'person next to')
  const dock = page.locator('.qt-read__dock')
  await expect(dock.getByRole('button', { name: /^Set up/ })).toHaveCount(0)
  const tip = dock.getByRole('button', { name: 'Tip this line $1' })
  await expect(tip).toBeEnabled()
  const lineTop = () =>
    page.evaluate(
      () =>
        document
          .querySelector('mark.qt-mark[data-state="chosen"]')!
          .getBoundingClientRect().top
    )
  const before = { y: await page.evaluate(() => window.scrollY) }
  const top = await lineTop()
  await press(page, tip)

  const sheet = page.getByRole('dialog', { name: 'Tip this line $1' })
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText(LINES.gate)
  await expect(sheet).toContainText('to Tomás Reyes')
  // The store cannot open: what the reader can try, with no claim of a
  // private window.
  await expect(sheet).toContainText(
    'This browser cannot save what tipping needs on this device. Your balance stays as it is. Allowing site data for Quilltip, or another browser, may fix this.'
  )
  await expect(sheet).not.toContainText('private window')
  // Never a wallet prompt, quick tips, a lost balance or the testnet line.
  await expect(sheet).not.toContainText(
    /wallet|quick tips|lost|locked|testnet/i
  )

  await press(
    page,
    sheet.getByRole('button', { name: 'Copy link to this line' })
  )
  const toast = page.getByRole('status').filter({ hasText: 'Link copied' })
  await expect(toast).toContainText('It opens on this line.')
  const [href = ''] = await copies(page)
  const url = new URL(href)
  expect(url.origin).toBe(new URL(page.url()).origin)
  expect(url.pathname).toBe(ARTICLE_PATH)
  expect(url.hash).toMatch(/^#s-\d+-\d+$/)

  await press(page, sheet.getByRole('button', { name: 'Keep reading' }))
  await expect(sheet).toBeHidden()
  await settled(page)
  // The same passage, the line still chosen, nothing scrolled or sent.
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate
  )
  expect(await page.evaluate(() => window.scrollY)).toBe(before.y)
  expect(Math.abs((await lineTop()) - top)).toBeLessThanOrEqual(1)
  expect((await server(page)).requests).toBe(0)
})

test('a browser without Web Locks is told so, with the same choices', async ({
  page,
}) => {
  await open(page, '&pay=no-key&cause=no-lock')
  await tapLine(page, 'person next to')
  await press(
    page,
    page
      .locator('.qt-read__dock')
      .getByRole('button', { name: 'Tip this line $1' })
  )
  const sheet = page.getByRole('dialog', { name: 'Tip this line $1' })
  await expect(sheet).toContainText(
    'This browser cannot tip from your balance. Your balance stays as it is, and an updated browser can tip from it.'
  )
  await expect(
    sheet.getByRole('button', { name: 'Copy link to this line' })
  ).toBeVisible()
  await expect(
    sheet.getByRole('button', { name: 'Keep reading' })
  ).toBeVisible()
  expect((await server(page)).requests).toBe(0)
})

test('an engine that fails the key check twice gets the same choices', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const subtle = crypto.subtle
    const generateKey = subtle.generateKey.bind(subtle)
    subtle.generateKey = ((algorithm: AlgorithmIdentifier, ...rest: never[]) =>
      (typeof algorithm === 'string' ? algorithm : algorithm.name) === 'Ed25519'
        ? Promise.reject(new DOMException('No Ed25519', 'NotSupportedError'))
        : (generateKey as (...a: unknown[]) => Promise<unknown>)(
            algorithm,
            ...rest
          )) as typeof subtle.generateKey
  })
  await open(page, '&pay=device')
  await tapLine(page, 'person next to')
  const tip = page
    .locator('.qt-read__dock')
    .getByRole('button', { name: 'Tip this line $1' })
  await press(page, tip)
  await expect(
    page.getByRole('dialog', { name: 'Tip this line $1' })
  ).toContainText('This browser cannot tip from your balance.')
  expect((await server(page)).requests).toBe(0)
})

test('an engine that passes the key check keeps the set-up', async ({
  page,
}) => {
  await open(page, '&pay=device')
  await tapLine(page, 'person next to')
  // Settled: the answer is in, and the words stayed.
  await expect(page.locator('.qt-read__dock-row')).toHaveAttribute(
    'data-key-hold',
    'yes'
  )
  await expect(
    page
      .locator('.qt-read__dock')
      .getByRole('button', { name: 'Set up to tip $1' })
  ).toBeVisible()
})

test('a funded reader with no line chosen copies the article address', async ({
  page,
}) => {
  await recordCopies(page)
  await blockKeyStore(page)
  await open(page, '&pay=no-key')
  const tip = page
    .locator('.qt-read__dock')
    .getByRole('button', { name: 'Tip Tomás $1' })
  await press(page, tip)
  const sheet = page.getByRole('dialog', { name: 'Tip Tomás $1' })
  // The title names the writer; the sheet does not say it twice.
  await expect(sheet).not.toContainText('to Tomás Reyes')
  await press(
    page,
    sheet.getByRole('button', { name: 'Copy link to this article' })
  )
  await expect(
    page.getByRole('status').filter({ hasText: 'Link copied' })
  ).toContainText('It opens on this article.')
  const [href = ''] = await copies(page)
  expect(new URL(href).hash).toBe('')
  expect(new URL(href).pathname).toBe(ARTICLE_PATH)
})

// The band under the line while its tip is on its way (the engine's
// holdBand): drawn behind the text, never moving it, flooded on Sent.

test('a line being tipped holds a band that floods on Sent, and the text never moves', async ({
  page,
}) => {
  await open(page)
  await page.request.post(`/api/hold?run=${run}`)
  await tapLine(page, 'person next to')
  const mark = page.locator('mark.qt-mark[data-state="chosen"]')
  const box = await mark.boundingBox()
  await press(page, tipButton(page))
  const status = page.locator('.qt-read__dock .qt-tip__button')
  await expect(status).toContainText('Sending')
  const band = page.locator('#read-body > .qt-line-motion')
  await expect(band).toHaveCount(1)
  await expect(band).toHaveAttribute('aria-hidden', 'true')
  // One bar per line box of the mark, and the text where it was.
  const lines = await mark.evaluate((m) => m.getClientRects().length)
  await expect(band.locator('.qt-line-motion__bar')).toHaveCount(lines)
  expect(await mark.boundingBox()).toEqual(box)
  await expect(band).not.toHaveAttribute('data-flood', '')
  await page.request.post(`/api/release?run=${run}`)
  await expect(status).toContainText('Sent')
  // The flood, then the band leaves the line to its own tipped fill.
  await expect(band).toHaveCount(0, { timeout: 3000 })
  await expect(page.locator('mark.qt-mark[data-state="mine"]')).toHaveText(
    LINES.gate
  )
})

test('a refused tip releases the band without a flood', async ({ page }) => {
  await open(page, '&pay=failed')
  await page.request.post(`/api/hold?run=${run}`)
  await tapLine(page, 'person next to')
  // Every band drawn, and whether it flooded.
  await page.evaluate(() => {
    const seen = { drawn: 0, flooded: 0 }
    Object.defineProperty(window, '__bands', { value: seen })
    new MutationObserver((records) => {
      for (const r of records)
        for (const node of r.addedNodes)
          if (node instanceof HTMLElement && node.matches('.qt-line-motion')) {
            seen.drawn += 1
            new MutationObserver(() => {
              if (node.hasAttribute('data-flood')) seen.flooded += 1
            }).observe(node, { attributes: true })
          }
    }).observe(document.getElementById('read-body')!, { childList: true })
  })
  await press(page, tipButton(page))
  await expect(page.locator('#read-body > .qt-line-motion')).toHaveCount(1)
  await page.request.post(`/api/release?run=${run}`)
  await expect(page.locator('.qt-read__dock')).toContainText(/Try again/)
  const bands = () =>
    page.evaluate(
      () =>
        (window as unknown as { __bands: { drawn: number; flooded: number } })
          .__bands
    )
  expect((await bands()).drawn).toBeGreaterThanOrEqual(1)
  await expect(page.locator('#read-body > .qt-line-motion')).toHaveCount(0)
  expect((await bands()).flooded).toBe(0)
})

test('one storage error on a browser that can hold a key keeps the set-up', async ({
  page,
}) => {
  // The money layer read its key store as unavailable once; the store
  // opens here, so this browser is not told it cannot tip.
  await open(page, '&pay=no-key')
  await tapLine(page, 'person next to')
  await expect(page.locator('.qt-read__dock-row')).toHaveAttribute(
    'data-key-hold',
    'yes'
  )
  await expect(
    page
      .locator('.qt-read__dock')
      .getByRole('button', { name: 'Set up to tip $1' })
  ).toBeVisible()
})

// The article's live reads are optional: a read that fails leaves the text
// on the page. The version read failing closes tipping, since nothing is
// known of the article; the kept-lines read failing marks no kept lines.

test('a failed version read keeps the article on the page and closes tipping', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await open(page, '&doc=throw')
  await page.waitForTimeout(400)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await expect(page.locator('#read-body')).toContainText(LINES.opening)
  await expect(page.getByText('This article is not here')).toHaveCount(0)
  const dock = page.locator('.qt-read__dock')
  await expect(dock).toContainText('Tipping is not available now.')
  await expect(dock.getByRole('button', { name: /^Tip/ })).toHaveCount(0)
  // Lines can still be chosen and read.
  await tapLine(page, 'person next to')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate
  )
  await expect(dock.getByRole('button', { name: /^Tip/ })).toHaveCount(0)
  expect((await server(page)).requests).toBe(0)
  // The failure stays inside the island: nothing reaches the page.
  expect(errors.filter((m) => !m.includes('[fixture]'))).toEqual([])
})

test('a failed kept-lines read keeps the article and tipping', async ({
  page,
}) => {
  await open(page, '&kept=throw')
  await page.waitForTimeout(400)
  await expect(page.locator('#read-body')).toContainText(LINES.opening)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(page.locator('mark.qt-mark[data-state="kept"]')).toHaveCount(0)
})

/** Opens the page as the server sends it, with its script held back until
 * `release` is called: the dock's tip button is there, React is not. */
async function openBeforeScripts(page: Page) {
  let release!: () => void
  const gate = new Promise<void>((done) => (release = done))
  await page.route(VIDEO_HOST, (route) => route.abort())
  await page.route(/\/[^/?]+\.js(\?|$)/, async (route) => {
    await gate
    await route.continue()
  })
  // A module script runs before DOMContentLoaded, so held back it holds
  // that event too: wait for the navigation only.
  await page.goto(`${ARTICLE_PATH}?run=${run}&early=1`, { waitUntil: 'commit' })
  const button = page.locator('.qt-tip__button[data-early-tip]')
  await expect(button).toBeVisible()
  // A real press at the button, with no wait for animation frames: WebKit
  // gives none while the page's script is held back.
  const tap = async () => {
    const box = (await button.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  return { button, release, tap }
}

test('a tip pressed before the page scripts run is held, looks taken, and is sent once', async ({
  page,
}) => {
  const { button, release, tap } = await openBeforeScripts(page)
  await tap()
  // Taken from the press: a second tap cannot stack.
  await expect(button).toHaveAttribute('data-early-taken', '')
  await expect(button).toHaveAttribute('aria-busy', 'true')
  await tap()
  release()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await expect
    .poll(async () => (await server(page)).accepted.length, { timeout: 8000 })
    .toBe(1)
  await page.waitForTimeout(500)
  expect((await server(page)).accepted).toHaveLength(1)
  expect((await server(page)).accepted[0]!.cents).toBe(100)
})

test('a tip pressed before the scripts, with the scripts later than its limit, is not sent and the bar says so', async ({
  page,
}) => {
  const { release, tap } = await openBeforeScripts(page)
  await tap()
  await page.waitForTimeout(3200)
  release()
  await expect(page.locator('.qt-read__dock')).toContainText('Nothing sent', {
    timeout: 8000,
  })
  expect((await server(page)).accepted).toHaveLength(0)
})

test('a tip pressed before the scripts for another amount is not sent and the bar says so', async ({
  page,
}) => {
  const { button, release, tap } = await openBeforeScripts(page)
  // The server's page stated $2; by the time the bar is ready it states $1.
  await button.evaluate((b) => b.setAttribute('data-early-tip', '200'))
  await tap()
  release()
  await expect(page.locator('.qt-read__dock')).toContainText('Nothing sent', {
    timeout: 8000,
  })
  expect((await server(page)).accepted).toHaveLength(0)
})

test('only the writer sees amount-ranked passages and can change time ranges', async ({
  page,
}) => {
  await open(page)
  const section = page.getByRole('region', { name: 'Passage tips' })
  await expect(page.locator('#read-body')).toHaveAttribute(
    'aria-describedby',
    'read-keys'
  )
  await expect(section).toHaveCount(0)
  await open(page, '&pay=signed-out&acct=writer')
  await expect(page.locator('#read-body')).toHaveAttribute(
    'aria-describedby',
    'read-keys'
  )
  await expect(section).toHaveCount(0)

  await open(page, '&acct=writer')
  await expect(section).toBeVisible()
  const list = section.getByRole('list', { name: 'Top tipped passages' })
  const rows = list.getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('green cloth')
  await expect(rows.nth(0)).toContainText('2 tips')
  await expect(rows.nth(0)).toContainText('2 dollars 50')
  await expect(rows.nth(1)).toContainText('1 tip')
  const widths = await list
    .locator('.qt-passage-heat__track span')
    .evaluateAll((bars) => bars.map((bar) => (bar as HTMLElement).style.width))
  expect(widths).toEqual(['100%', '30%'])

  const month = section.getByRole('button', { name: '30 days' })
  await month.focus()
  await page.keyboard.press('Enter')
  await expect(month).toBeFocused()
  await expect(month).toHaveAttribute('aria-pressed', 'true')
  await expect(rows).toHaveCount(1)

  await section.getByRole('button', { name: '7 days' }).click()
  await expect(section).toContainText('No passage tips in this period.')
  await expect(list).toHaveCount(0)
})

test('incomplete passage stats use lower bounds for counts and amounts', async ({
  page,
}) => {
  await open(page, '&acct=writer&heat=partial')
  const section = page.getByRole('region', { name: 'Passage tips' })
  await expect(section).toContainText('At least 2,000')
  await expect(section).toContainText('At least 1,681')
  await expect(section).toContainText('At least $1,383.25')
  await expect(section).toContainText('At least 1,124 tips')
})

test('a passage time range refreshes as the hour changes', async ({ page }) => {
  const now = new Date('2026-01-17T12:59:30Z')
  await page.clock.install({ time: now })
  await open(page, '&acct=writer&heat=rolling')
  const section = page.getByRole('region', { name: 'Passage tips' })
  await section.getByRole('button', { name: '7 days' }).click()
  await expect(section.getByRole('listitem')).toHaveCount(1)
  await page.clock.fastForward(60_000)
  await expect(section).toContainText('No passage tips in this period.')
})
