import { expect, test, type Locator, type Page } from '@playwright/test'
import { OUTBOX_KEY } from '../lib/payments/storedTips'
import type { OutboxEntry } from '../lib/payments/outbox'
import { SKIP_SELECTOR } from '../hooks/read/passageOffsets'
import { SHARE_CHANGED_NOTICE } from '../lib/share/landing'
import { isolated } from '../lib/text/isolate'
import { ARTICLE, ARTICLE_PATH, LINES, TITLE } from './fixtures/read/article'
import {
  TIP_FINAL_REFUSAL_SHORT,
  TIP_FINAL_REFUSAL_WORDS,
} from '../system/money/tipNote'
import {
  PRICE_PAUSE_AT_PRESS,
  PRICE_PAUSE_FIGURE,
  PRICE_PAUSE_WORDS,
} from '../lib/payments/pricePause'
import {
  FONTS,
  setInAWideFont,
  SHEET_HEAD_VIEWS,
  sheetHeadFaults,
  showSheetHeadView,
} from './helpers/wideFont'
import {
  UNAVAILABLE_DETAIL,
  unavailableHeading,
} from '../lib/outage/unavailableCopy'
import { AT_TOP_PX } from '../hooks/read/atTop'
import { SETTLE_MS } from '../hooks/addMoney/useSettlingPresses'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
import { WITH_PAGE_MS } from '../components/read/pageShown'
import { FIRST_TIP_RECORD } from '../shell/earlyTipShared'

// The article view on the application shell, on a fake payments runtime
// (e2e/fixtures/read). Real input only: touch taps on touch contexts, keys
// on the keyboard, mouse drags on the desktop. No synthetic events and no
// `force`. Each test has its own run id, so the fixture server keeps its
// tips and saved lines apart.

let run = ''
test.beforeEach(async ({ context }, info) => {
  run = `${info.project.name}-${info.testId}-${Date.now()}`
  await context.route(VIDEO_HOST, (route) => route.abort())
})
// A test can end while an answer that it changes is still on its way.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const touch = (page: Page) =>
  page.context().browser() !== null && test.info().project.use.hasTouch === true
const isWebKit = (page: Page) =>
  page.context().browser()?.browserType().name() === 'webkit'
/** Tab, with WebKit's option that includes buttons (as Safari's setting). */
const tabKey = (page: Page) => (isWebKit(page) ? 'Alt+Tab' : 'Tab')

/** A tip button that has just taken another control's place takes no press
 * for a second. Past that second, it does. */
async function tipTakesAPress(page: Page) {
  await expect(tipButton(page)).toBeVisible()
  await page.waitForTimeout(SELF_CLOSE_HOLD_MS)
}

/** The embedded player's host: never reached from the suite. */
const VIDEO_HOST = /^https:\/\/www\.youtube-nocookie\.com\//

async function open(page: Page, query = '', id = run) {
  await page.route(VIDEO_HOST, (route) => route.abort())
  await page.goto(`${ARTICLE_PATH}?run=${id}${query}`)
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
async function signedIn(page: Page, account = 'u1') {
  await page.evaluate((account) => {
    const key = 'quilltip:sign-in-intent'
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (stored)
      sessionStorage.setItem(
        key,
        JSON.stringify({ ...stored, signedIn: true, account })
      )
  }, account)
}

async function server(page: Page, id = run) {
  const response = await page.request.get(`/api/tips?run=${id}`)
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
/** The signed-in bar's one button, whatever it says. */
const barButton = (page: Page) =>
  page.locator('.qt-read__dock button.qt-tip__button')
/** The receipt in the bar, and the one row it is put away as. */
const receiptIn = (page: Page) => page.locator('.qt-read__dock .qt-receipt')
const tippedRow = (page: Page) => page.locator('.qt-read__dock .qt-tipped')
/**
 * Waits until nothing in `target` is moving. An animation that is cancelled
 * has ended too, and another can follow it, so it looks again until none is
 * left.
 */
async function animationsDone(target: Locator) {
  await target.evaluate(async (el) => {
    for (;;) {
      const moving = el
        .getAnimations({ subtree: true })
        .filter((animation) => animation.playState !== 'finished')
      if (moving.length === 0) return
      await Promise.allSettled(moving.map((animation) => animation.finished))
    }
  })
}
/**
 * The receipt has risen, and the page has made its room. Its place is read,
 * not only its animation: on a busy machine WebKit calls the rise finished
 * a moment before it draws its end, and until then a control in it still
 * has its place under the screen.
 */
async function receiptAtRest(page: Page) {
  await animationsDone(receiptIn(page))
  await expect
    .poll(() => receiptOffFoot(page), { intervals: [50] })
    .toBeLessThan(1)
  await settled(page)
}
/** How far the receipt's foot is from the bar's, in px. */
const receiptOffFoot = (page: Page) =>
  receiptIn(page).evaluate((el) =>
    Math.abs(
      el.getBoundingClientRect().bottom -
        el.closest('.qt-read__dock')!.getBoundingClientRect().bottom
    )
  )
/** The browser's own text size, from before the first paint. */
const textSize = (page: Page, scale: number) =>
  page.addInitScript((scale) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = `${scale}%`
    })
  }, scale)
const chosenTick = (page: Page) =>
  page.locator('.qt-read__tick[data-kind="chosen"]')

/** This article, first in the list of opened ones: the page puts it there. */
const OPENED_FIRST = `qt_opened=${ARTICLE._id}`

/**
 * Waits until the lines have loaded on this browser's first visit: only then
 * does the page save a place. A scroll made by the test itself before that
 * is no reader's, and is not saved.
 */
async function linesLoaded(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain(OPENED_FIRST)
}

/**
 * Before the page comes again on a visit it already has, so that `linesLoaded`
 * waits for it: another article was opened last. This one stays in the list. A
 * page that comes back and is not in it writes nothing until its reader reads
 * on, since somebody may have cleared the list.
 */
async function openedAnotherSince(page: Page) {
  const context = page.context()
  await context.clearCookies()
  await context.addCookies([
    {
      name: 'qt_opened',
      value: `anotherarticle0001,${ARTICLE._id}`,
      domain: new URL(page.url()).hostname,
      path: '/',
    },
  ])
}

/**
 * Makes the next scroll the reader's own, as a turn of the wheel does. With no
 * input before it, the page takes a scroll for the browser's in the frame where
 * the text is laid out again, and keeps no place for it.
 */
async function asTheReader(page: Page) {
  await page.evaluate(() => dispatchEvent(new WheelEvent('wheel')))
}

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
 * How far the saved sentence is from the reading line, a third down: 0 while
 * it is on it, more where a picture or a gap is there and the sentence is the
 * next one. The saved offset counts the body's text as the view does, without
 * captions.
 */
async function offFromReadingLine(page: Page) {
  return page.evaluate((skip) => {
    const [place] = JSON.parse(
      localStorage.getItem('quilltip:reading-position:v2') ?? '[]'
    )
    const body = document.getElementById('read-body')!
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let seen = 0
    let words = ''
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest(skip)) continue
      const text = node.textContent!
      const from = Math.max(0, place.at - seen)
      seen += text.length
      if (seen <= place.at) continue
      if (!words) range.setStart(node, from)
      const rest = text.slice(from)
      // The end of the sentence, or of its paragraph.
      const end = rest.search(/[.?!][”’)]?(\s|$)/)
      words += rest
      range.setEnd(node, end < 0 ? text.length : from + end + 1)
      if (end >= 0) break
    }
    if (!words) return Infinity
    const box = range.getBoundingClientRect()
    const line = innerHeight / 3
    return Math.max(0, box.top - line, line - box.bottom)
  }, SKIP_SELECTOR)
}

/** The reader is back where they were: the saved sentence is no further from
 * the reading line than it was as they left (`was`). */
async function backAtPlace(page: Page, was: number) {
  await expect.poll(() => offFromReadingLine(page)).toBeLessThan(was + 60)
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
  await expect(page.getByText('3 min read')).toBeVisible()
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

// Titles with words longer than a narrow head's line. Each starts with a
// short word: Chromium does not hyphenate a word that starts with a capital.
const LONG_TITLES = [
  'My grandmother’s kitchen',
  'The responsibility of remembering',
  'Our neighbourhood photographers',
]

/** Whether the engine hyphenates English here: a long word in a box far
 * narrower than it, with hyphenation on and no other break, takes more than
 * one line only if the engine breaks it at a syllable. Linux Chromium may
 * have no hyphenation list. */
const hyphenates = (page: Page, word = 'responsibility') =>
  page.evaluate((word) => {
    const probe = document.createElement('span')
    probe.textContent = word
    probe.style.cssText =
      'display: inline-block; width: 4ch; hyphens: auto; -webkit-hyphens: auto; overflow-wrap: normal; word-break: normal; position: absolute; visibility: hidden;'
    document.querySelector('.qt-read__head')!.append(probe)
    const words = document.createRange()
    words.selectNodeContents(probe)
    const lines = new Set(
      [...words.getClientRects()].map((line) => Math.round(line.top))
    ).size
    probe.remove()
    return lines > 1
  }, word)

/** The words of a title broken inside, as "grandmo|ther's", each with a hyphen
 * or with none. A copy of the title with no emergency break (only a break at
 * a syllable, where hyphenation is on) is laid out at the same width: a word
 * the title breaks at a letter where the copy does not was broken with no
 * hyphen. */
const brokenWords = (title: Locator) =>
  title.evaluate((title) => {
    const copy = title.cloneNode(true) as HTMLElement
    copy.removeAttribute('id')
    copy.style.cssText = `overflow-wrap: normal; word-break: normal; width: ${title.clientWidth}px; position: absolute; visibility: hidden; inset-block-start: 0; inset-inline-start: 0;`
    title.after(copy)
    const breaks = (text: Node, from: number, to: number) => {
      const at: number[] = []
      let last: number | null = null
      for (let i = from; i < to; i++) {
        const letter = document.createRange()
        letter.setStart(text, i)
        letter.setEnd(text, i + 1)
        const top = letter.getClientRects()[0]?.top
        if (top === undefined) continue
        if (last !== null && Math.round(top) > Math.round(last)) at.push(i)
        last = top
      }
      return at
    }
    const text = title.textContent!
    const found: { word: string; hyphen: boolean }[] = []
    for (const word of text.matchAll(/\S+/g)) {
      const start = word.index!
      const end = start + word[0].length
      const own = breaks(title.firstChild!, start, end)
      const syllables = breaks(copy.firstChild!, start, end)
      for (const at of own)
        found.push({
          word: `${text.slice(start, at)}|${text.slice(at, end)}`,
          hyphen: syllables.includes(at),
        })
    }
    copy.remove()
    return found
  })
/** Those broken with no hyphen, in the article's own title. */
const brokenWithoutHyphen = async (page: Page) =>
  (await brokenWords(page.locator('.qt-read__head h1')))
    .filter(({ hyphen }) => !hyphen)
    .map(({ word }) => word)

// A narrow head (Page Zoom 200% on a phone, or 200% text) breaks a long word
// of the title only at a syllable, with a hyphen, where the engine
// hyphenates. The title stays one text: no soft hyphen is added to it.
for (const [width, height, text] of [
  [201, 357, '100%'],
  [320, 568, '200%'],
] as const)
  test(`a narrow title, ${width} by ${height} at ${text} text: a long word breaks only at a syllable, with a hyphen, and the title stays one text`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height })
    await page.addInitScript((size) => {
      addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = size
      })
    }, text)
    await page.route(VIDEO_HOST, (route) => route.abort())
    let canHyphenate: boolean | null = null
    const words: Record<string, string[]> = {}
    const notHyphenated: string[] = []
    for (const title of LONG_TITLES) {
      await page.goto(
        `${ARTICLE_PATH}?run=${run}&title=${encodeURIComponent(title)}`
      )
      const heading = page.getByRole('heading', { level: 1 })
      await expect(heading).toHaveAccessibleName(title)
      expect(await heading.textContent()).toBe(title)
      await page.evaluate(() => document.fonts.ready)
      canHyphenate ??= await hyphenates(page)
      words[title] = []
      for (const broken of await brokenWithoutHyphen(page)) {
        // An engine may hyphenate English but not this word: Chromium on
        // Linux leaves one with an apostrophe whole ("grandmother’s"), so
        // it breaks where it must.
        if (canHyphenate && !(await hyphenates(page, broken.replace('|', ''))))
          notHyphenated.push(broken)
        else words[title].push(broken)
      }
    }
    if (!canHyphenate) {
      // No hyphenation list in this engine: a long word can only break
      // where it must, and the rule is not checked here.
      info.annotations.push({
        type: 'not checked',
        description: `this engine does not hyphenate English; words broken where they must: ${JSON.stringify(words)}`,
      })
      return
    }
    if (notHyphenated.length)
      info.annotations.push({
        type: 'not checked',
        description: `this engine does not hyphenate these words, broken where they must: ${JSON.stringify(notHyphenated)}`,
      })
    expect(words).toEqual(
      Object.fromEntries(LONG_TITLES.map((title) => [title, []]))
    )
  })

// The titles under "Read next" keep to the same rule, and no piece of a word
// is short: four letters before the hyphen, and four after it (Chromium on
// Linux counts three there). A short word that fits on a line stays whole.
const NEXT_TITLES = [
  'Of Gardens',
  'The Mowing of a Field',
  'Darwin Among the Machines',
  'Landfalls and Departures',
  'A Dissertation upon Roast Pig',
  'The responsibility of remembering',
  'Our neighbourhood photographers',
]
for (const [width, height, text] of [
  [195, 422, '100%'],
  [320, 568, '200%'],
] as const)
  test(`the titles under "Read next", ${width} by ${height} at ${text} text: a long word breaks only at a syllable, with a hyphen, and a short word stays whole`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height })
    await page.addInitScript((size) => {
      addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = size
      })
    }, text)
    await open(page)
    await page.evaluate(() => document.fonts.ready)
    const title = page.locator('.qt-read__next-title')
    const canHyphenate = await hyphenates(page)
    const broken: string[] = []
    const notChecked: string[] = []
    for (const words of NEXT_TITLES) {
      await title.evaluate((node, words) => {
        node.textContent = words
      }, words)
      for (const { word, hyphen } of await brokenWords(title)) {
        const [before, after] = word.split('|') as [string, string]
        if (hyphen) {
          if (before.length < 4 || after.length < 3) broken.push(word)
        }
        // An engine may hyphenate English but not this word: Chromium leaves
        // one that starts with a capital whole, so it breaks where it must.
        else if (canHyphenate && (await hyphenates(page, before + after)))
          broken.push(word)
        else notChecked.push(word)
      }
    }
    if (notChecked.length)
      info.annotations.push({
        type: 'not checked',
        description: `this engine does not hyphenate these words, broken where they must: ${JSON.stringify(notChecked)}`,
      })
    expect(broken).toEqual([])
    // With no list in the engine, the rule itself is there.
    await expect(title).toHaveCSS('hyphens', 'auto')
  })

for (const [width, height, text] of [
  [320, 568, '100%'],
  [320, 568, '150%'],
  [390, 664, '100%'],
] as const)
  test(`the titles under "Read next", ${width} by ${height} at ${text} text: no word is broken, and none gets a hyphen`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height })
    await page.addInitScript((size) => {
      addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = size
      })
    }, text)
    await open(page)
    await page.evaluate(() => document.fonts.ready)
    const title = page.locator('.qt-read__next-title')
    // The scroll bar of a desktop window takes its own room at 320 px, so the
    // list there is under 10 rem at 150% text and the narrow rule holds.
    const narrow = await page
      .locator('.qt-read__next')
      .evaluate(
        (list) =>
          list.clientWidth <=
          10 * parseFloat(getComputedStyle(document.documentElement).fontSize)
      )
    if (touch(page)) expect(narrow).toBe(false)
    await expect(title).toHaveCSS('hyphens', narrow ? 'auto' : 'manual')
    for (const words of NEXT_TITLES.slice(0, 5)) {
      await title.evaluate((node, words) => {
        node.textContent = words
      }, words)
      expect(await brokenWords(title), words).toEqual([])
    }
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

test('a tip on a line is sent once, keeps the line in view, and its receipt rises from the bar', async ({
  page,
}) => {
  await open(page)
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  const receipt = receiptIn(page)
  await expect(receipt.getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes'
  )
  // Read at once: the title takes focus, and no dialog opens over the text.
  await expect(receipt.getByRole('heading')).toBeFocused()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const { accepted, requests } = await server(page)
  expect(requests).toBe(1)
  expect(accepted).toHaveLength(1)
  expect(accepted[0]!.cents).toBe(100)
  expect(accepted[0]!.target.passage?.text).toBe(LINES.gate)

  // What goes to the writer by the server's rule, what is left, and the one
  // testnet line. The line itself is marked above it, not said again. Share
  // first.
  await expect(receipt.locator('blockquote')).toHaveCount(0)
  await expect(receipt).toContainText('97.5% goes to Tomás.')
  await expect(receipt).toContainText('$17.40 left.')
  await expect(receipt).toContainText(
    'Practice money on testnet, no cash value.'
  )
  await expect(receipt.getByRole('button')).toHaveText([
    'Share this line',
    /Follow Tomás/,
  ])

  const measure = () =>
    page.evaluate((line) => {
      const body = document.getElementById('read-body')!
      const card = document
        .querySelector('.qt-receipt')!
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
          inView: rect.top >= 0 && rect.bottom < card.top,
          half: card.height <= innerHeight / 2 + 1,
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
  await expect.poll(measure).toEqual({ inView: true, half: true, tipped: true })

  // Focus moves through it, and the page stays where it was.
  await receiptAtRest(page)
  const stood = await page.evaluate(() => Math.round(scrollY))
  const next = test.info().project.name.startsWith('webkit') ? 'Alt+Tab' : 'Tab'
  for (const name of [/Share this line/, /Follow Tomás/]) {
    await page.keyboard.press(next)
    await expect(receipt.getByRole('button', { name })).toBeFocused()
  }
  expect(await page.evaluate(() => Math.round(scrollY))).toBe(stood)

  // Put away, it is one row over the usual bar; the row brings it back.
  await page.keyboard.press('Escape')
  await expect(receipt).toHaveCount(0)
  await expect(tippedRow(page)).toContainText('You tipped this line $1')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await press(page, tippedRow(page).getByRole('button', { name: 'Receipt' }))
  await expect(receipt.getByRole('heading')).toBeFocused()
  expect((await server(page)).accepted).toHaveLength(1)
  await page.keyboard.press('Escape')

  // A later line still gets its own offsets: the ✓ is not part of the text.
  await tapLine(page, 'rarely remembers')
  await expect(tippedRow(page)).toHaveCount(0)
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  // Past the bar's double-press guard, so this press is a new tip: these
  // steps can take less than its 400 ms, which no reader's do.
  await page.waitForTimeout(500)
  await press(page, tipButton(page))
  await expect(receipt).toContainText('$16.40 left.')
  const after = await server(page)
  expect(after.accepted.map((tip) => tip.target.passage?.text)).toEqual([
    LINES.gate,
    LINES.quote,
  ])
})

test('Tab while the receipt is still rising takes its first button, and the page stays where it was', async ({
  page,
}) => {
  await open(page)
  // A rise slow enough to press Tab in, as a busy phone draws it.
  await page.addStyleTag({
    content: ':root { --qt-dur-sheet: 20s !important; }',
  })
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  const receipt = receiptIn(page)
  await expect(receipt.getByRole('heading')).toBeFocused()
  await settled(page)
  const stood = await page.evaluate(() => Math.round(scrollY))
  const share = receipt.getByRole('button', { name: 'Share this line' })
  expect(
    await share.evaluate(
      (el) => el.getBoundingClientRect().bottom > window.innerHeight
    ),
    'the button is still below the screen'
  ).toBe(true)
  for (const button of [
    share,
    receipt.getByRole('button', { name: /Follow Tomás/ }),
  ]) {
    await page.keyboard.press(tabKey(page))
    await expect(button).toBeFocused()
    await settled(page)
    expect(await page.evaluate(() => Math.round(scrollY))).toBe(stood)
    // The receipt took its place at once: the button is seen whole.
    expect(await receiptOffFoot(page)).toBeLessThan(1)
    await expect(button).toBeInViewport({ ratio: 1 })
  }
})

test('the amounts stand in the bar: one tap chooses, none sends, and the press sends the one shown', async ({
  page,
}) => {
  await open(page)
  await tapLine(page, 'person next to')
  const before = (await page.locator('.qt-read__dock').boundingBox())!
  const amounts = page
    .locator('.qt-read__dock')
    .locator('[data-when="held"]')
    .getByRole('group', { name: 'Amount' })
  await expect(amounts.getByRole('radio')).toHaveCount(3)
  // Focus goes to the amount, and the text stays where it was.
  await settled(page)
  const at = () => page.evaluate(() => Math.round(scrollY))
  const start = await at()
  for (const [amount, name] of [
    ['$5', 'Tip this line $5'],
    ['$2', 'Tip this line $2'],
  ] as const) {
    const label = amounts.locator('label').filter({ hasText: amount })
    const box = (await label.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
    await press(page, label)
    await expect(tipButton(page)).toHaveAccessibleName(name)
    expect(await at()).toBe(start)
  }
  expect((await server(page)).requests).toBe(0)
  // Choosing one moves nothing.
  expect(await page.locator('.qt-read__dock').boundingBox()).toEqual(before)
  await press(page, tipButton(page))
  await expect(receiptIn(page).getByRole('heading')).toHaveText(
    'Sent $2 to Tomás Reyes'
  )
  expect((await server(page)).accepted.map((tip) => tip.cents)).toEqual([200])
})

test('a tip for the same choice with no outcome yet: the button reads as that tip being checked and takes no press, and another amount or a line can be tipped', async ({
  page,
}) => {
  await open(page, '&recent=pending')
  const dock = page.locator('.qt-read__dock')
  const checking = barButton(page).filter({ hasText: 'Checking this tip' })
  await expect(checking).toBeVisible()
  // Named by the words it shows, the amount with them.
  await expect(checking).toHaveAccessibleName('Checking this tip $1')
  await expect(checking).toHaveAttribute('aria-disabled', 'true')
  await expect(tipButton(page)).toHaveCount(0)
  // Its words are whole beside the amounts.
  expect(
    await checking.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  ).toBe(true)
  const before = (await dock.boundingBox())!
  await checking.click({ force: true })
  expect((await server(page)).requests).toBe(0)
  // Another amount is another tip, and choosing one moves nothing.
  const amounts = dock
    .locator('[data-when="held"]')
    .getByRole('group', { name: 'Amount' })
  await press(page, amounts.locator('label').filter({ hasText: '$2' }))
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $2')
  expect(await dock.boundingBox()).toEqual(before)
  await press(page, amounts.locator('label').filter({ hasText: '$1' }))
  await expect(checking).toBeVisible()
  await expect(tipButton(page)).toHaveCount(0)
  // So is a line: the earlier tip was to the article.
  await tapLine(page, 'person next to')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  expect((await server(page)).requests).toBe(0)
})

test('an earlier tip for the same choice that is accepted: the button reads Sent $1, the bar says so, and the usual button returns', async ({
  page,
}) => {
  await open(page, '&recent=pending')
  const dock = page.locator('.qt-read__dock')
  await expect(barButton(page)).toHaveAccessibleName('Checking this tip $1')
  await page.evaluate(() =>
    (window as unknown as { recent: { end(state: string): void } }).recent.end(
      'accepted'
    )
  )
  await expect(barButton(page)).toHaveAccessibleName('Sent $1')
  await expect(barButton(page)).toHaveAttribute('aria-disabled', 'true')
  const end = dock.locator('[data-row="earlier-end"]')
  await expect(end).toHaveText('Your earlier tip was sent.')
  await expect(dock.locator('.qt-read__said')).toHaveText(
    'Your earlier tip was sent.'
  )
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  // The sentence stands with the usual button, until another amount.
  await expect(end).toHaveText('Your earlier tip was sent.')
  expect((await server(page)).requests).toBe(0)
  await press(
    page,
    dock
      .locator('[data-when="held"]')
      .getByRole('group', { name: 'Amount' })
      .locator('label')
      .filter({ hasText: '$2' })
  )
  await expect(end).toHaveCount(0)
})

for (const recent of ['pending', 'refreshable']) {
  test(`an earlier tip refreshed and accepted between article updates is announced as sent (${recent})`, async ({
    page,
  }) => {
    await open(page, `&recent=${recent}`)
    const dock = page.locator('.qt-read__dock')
    await expect(barButton(page)).toHaveAccessibleName('Checking this tip $1')
    await expect(barButton(page)).toHaveAttribute('aria-disabled', 'true')
    await expect(
      dock
        .getByRole('status')
        .filter({ hasText: 'Checking your earlier tip for this.' })
    ).toHaveCount(1)
    await expect(dock).not.toContainText('did not complete')
    await page.evaluate(() =>
      (
        window as unknown as { recent: { acceptReplacement(): void } }
      ).recent.acceptReplacement()
    )
    await expect(barButton(page)).toHaveAccessibleName('Sent $1')
    await expect(barButton(page)).toHaveAttribute('aria-disabled', 'true')
    await expect(dock.locator('.qt-read__said')).toHaveText(
      'Your earlier tip was sent.'
    )
    await expect(dock).not.toContainText('did not complete')
    await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
    await expect(dock.locator('[data-row="earlier-end"]')).toHaveText(
      'Your earlier tip was sent.'
    )
    expect((await server(page)).requests).toBe(0)
  })
}

test('an earlier tip for the same choice that failed: the usual button at once, the bar says it did not complete, and a press a moment later is a new tip', async ({
  page,
}) => {
  await open(page, '&recent=pending')
  const dock = page.locator('.qt-read__dock')
  await expect(barButton(page)).toHaveAccessibleName('Checking this tip $1')
  await page.evaluate(() =>
    (window as unknown as { recent: { end(state: string): void } }).recent.end(
      'failed'
    )
  )
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  const end = dock.locator('[data-row="earlier-end"]')
  await expect(end).toHaveText('Your earlier tip did not complete.')
  await expect(dock).not.toContainText('Sent')
  await expect(dock).not.toContainText('charged')
  await tipTakesAPress(page)
  await press(page, tipButton(page))
  await expect(receiptIn(page).getByRole('heading')).toHaveText(
    'Sent $1 to Tomás Reyes'
  )
  expect((await server(page)).accepted.map((tip) => tip.cents)).toEqual([100])
  await expect(end).toHaveCount(0)
})

type RecentFixture = {
  recent: { end(state: string): void; switchAccount(): void }
}
const endRecent = (page: Page, state: string) =>
  page.evaluate(
    (state) => (window as unknown as RecentFixture).recent.end(state),
    state
  )

/** Two frames: the page has drawn what the fixture last answered, so a
 * check after it cannot pass on what the page showed before. */
const drawn = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  )

/** The button takes no press for a second after its own tip has a result,
 * whatever it says then (`resultFrom` in TipBar.tsx). */
const pastTheResult = (page: Page) =>
  page.waitForTimeout(SELF_CLOSE_HOLD_MS + 100)

/** A press whose own request is listed as pending, and is then refused
 * because that request holds the choice: the bar holds it as this tip. */
async function heldByOwnTip(page: Page) {
  await open(page, '&recent=own&pay=pending-own')
  const dock = page.locator('.qt-read__dock')
  await press(page, tipButton(page))
  await expect(dock).toContainText('Checking your tip for this.')
  await expect(dock).not.toContainText('earlier')
  await pastTheResult(page)
  await press(page, dock.getByRole('button', { name: 'Keep reading' }))
  await expect(barButton(page)).toHaveAccessibleName('Checking this tip $1')
  await expect(barButton(page)).toHaveAttribute('aria-disabled', 'true')
  await expect(dock).not.toContainText('earlier')
  return dock
}

test('this page’s own tip, refused because it holds the choice, then accepted: the button reads Sent $1 and the bar says it was sent', async ({
  page,
}) => {
  const dock = await heldByOwnTip(page)
  await endRecent(page, 'accepted')
  await expect(barButton(page)).toHaveAccessibleName('Sent $1')
  const end = dock.locator('[data-row="earlier-end"]')
  await expect(end).toHaveText('Sent $1. You tipped Tomás.')
  await expect(dock).not.toContainText('earlier')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
})

test('this page’s own tip, refused because it holds the choice, then failed: the usual button at once, and the bar says the tip did not complete', async ({
  page,
}) => {
  const dock = await heldByOwnTip(page)
  await endRecent(page, 'failed')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  const end = dock.locator('[data-row="earlier-end"]')
  await expect(end).toHaveText('Your tip did not complete.')
  await expect(dock.locator('.qt-read__said')).toHaveText(
    'Your tip did not complete.'
  )
  await expect(dock).not.toContainText('Sent')
  await expect(dock).not.toContainText('charged')
})

test('another reader signs in in the same tab: the usual button, and nothing said of the first reader’s tip', async ({
  page,
}) => {
  await open(page, '&recent=pending')
  const dock = page.locator('.qt-read__dock')
  await expect(barButton(page)).toHaveAccessibleName('Checking this tip $1')
  await endRecent(page, 'accepted')
  await expect(barButton(page)).toHaveAccessibleName('Sent $1')
  await page.evaluate(() =>
    (window as unknown as RecentFixture).recent.switchAccount()
  )
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(dock.locator('[data-row="earlier-end"]')).toHaveCount(0)
  await expect(dock).not.toContainText('Sent')
  await expect(dock).not.toContainText('earlier')
})

test('a line paid for on an earlier visit is marked as tipped', async ({
  page,
}) => {
  await open(page, '&recent=paid')
  const mark = page.locator('#read-body mark.qt-mark[data-state="mine"]')
  await expect(mark).toHaveText('It rarely remembers anyone.')
  // The mark is of that line only, and the bar offers a new tip as usual.
  await expect(mark).toHaveCount(1)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
})

test('a paid line keeps one mark when its tip goes back to accepted and is settled again', async ({
  page,
}) => {
  await open(page, '&recent=paid')
  const mark = page.locator('#read-body mark.qt-mark[data-state="mine"]')
  const dock = page.locator('.qt-read__dock')
  await expect(mark).toHaveText('It rarely remembers anyone.')
  // Settled, then accepted again (its index evidence not there yet), then
  // settled: the same line, one mark, the usual button, no earlier tip.
  for (const state of [null, 'accepted', 'settled']) {
    if (state) await endRecent(page, state)
    await drawn(page)
    await expect(mark).toHaveCount(1)
    await expect(mark).toHaveText('It rarely remembers anyone.')
    await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
    await expect(dock.locator('[data-row="earlier-end"]')).toHaveCount(0)
    await expect(dock).not.toContainText('earlier')
  }
})

test('the tip bar works by keyboard: amount, then tip', async ({ page }) => {
  test.skip(touch(page), 'Keyboard on the desktop projects')
  await open(page)
  const one = page.locator('.qt-read__dock').getByRole('radio', {
    name: '1 dollar',
  })
  // The amounts take no focus until what there is to tip with is known.
  await expect(one).toBeEnabled()
  await one.focus()
  await page.keyboard.press('ArrowRight')
  await expect(
    page.locator('.qt-read__dock').getByRole('radio', { name: '2 dollars' })
  ).toBeChecked()
  // Choosing an amount never sends.
  expect((await server(page)).requests).toBe(0)
  await page.keyboard.press(tabKey(page))
  await expect(tipButton(page)).toBeFocused()
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $2')
  await page.keyboard.press('Enter')
  await expect(receiptIn(page).getByRole('heading')).toBeFocused()
  const { accepted } = await server(page)
  expect(accepted.map((tip) => [tip.cents, tip.target.kind])).toEqual([
    [200, 'article'],
  ])
  // On from the title: Share, then Follow.
  await page.keyboard.press(tabKey(page))
  await expect(
    receiptIn(page).getByRole('button', { name: 'Share article' })
  ).toBeFocused()
  await page.keyboard.press(tabKey(page))
  await expect(
    receiptIn(page).getByRole('button', { name: 'Follow Tomás' })
  ).toBeFocused()
  // Put away from the keyboard, focus goes to its row, never to nothing.
  await page.keyboard.press('Escape')
  await expect(tippedRow(page).locator('span').first()).toBeFocused()
})

for (const [reader, query] of [
  ['signed in', ''],
  ['signed out', '&pay=signed-out&offer=high'],
]) {
  test(`${reader}: a shared line's Tip button is reached with Tab alone`, async ({
    page,
  }) => {
    test.skip(touch(page), 'Keyboard on the desktop projects')
    await open(page, `&shared=line${query}`)
    const button = page
      .locator('.qt-read__dock .qt-tip__button')
      .filter({ visible: true })
    await expect(button).toHaveAccessibleName('Tip this line $1')
    // Safari on a Mac stops only at a control that says it is a stop. Another
    // engine can stop at every one, so the page is asked as well.
    await expect(button).toHaveAttribute('tabindex', '0')
    await page.locator('#read-body').focus()
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab')
      if (await button.evaluate((el) => el === document.activeElement)) break
    }
    await expect(button).toBeFocused()
    // Reached, not pressed.
    expect((await server(page)).requests).toBe(0)
  })
}

test('reading on puts the receipt away, and a tap on the page does too', async ({
  page,
}) => {
  await open(page)
  await press(page, tipButton(page))
  await expect(receiptIn(page)).toBeVisible()
  await receiptAtRest(page)
  if (touch(page)) {
    await press(page, page.getByRole('heading', { level: 1 }))
  } else {
    await pointAt(page, 'green cloth')
    await page.mouse.move(720, 300)
    await page.mouse.wheel(0, 400)
  }
  await expect(receiptIn(page)).toHaveCount(0)
  await expect(tippedRow(page)).toContainText(/You tipped .*Tomás.* \$1/)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
})

test.describe('Follow on the receipt', () => {
  const receipt = async (page: Page, query = '') => {
    await open(page, query)
    await press(page, tipButton(page))
    await expect(receiptIn(page)).toBeVisible()
    await receiptAtRest(page)
    return receiptIn(page)
  }
  const follow = (card: Locator) =>
    card.getByRole('button', { name: 'Follow Tomás', exact: true })
  const following = (card: Locator) =>
    card.getByRole('button', { name: 'Following Tomás. Stop following' })
  const asked = (page: Page) =>
    page.evaluate(async (run) => {
      const response = await fetch(`/api/mutations?run=${run}`)
      const saved = (await response.json()) as { name: string; args: unknown }[]
      return saved.filter((m) => m.name === 'follows:set').map((m) => m.args)
    }, run)

  test('a tap follows, a second tap stops, and nothing moves', async ({
    page,
  }) => {
    const card = await receipt(page)
    await expect(follow(card)).toHaveText(/Follow Tomás/)
    const box = (await follow(card).boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.width).toBeGreaterThanOrEqual(44)

    await press(page, follow(card))
    await expect(following(card)).toBeVisible()
    await expect(
      card.getByRole('status').filter({ hasText: 'You follow Tomás.' })
    ).toHaveCount(1)
    // At rest: the button shows the press for a moment.
    await expect.poll(() => following(card).boundingBox()).toEqual(box)

    await press(page, following(card))
    await expect(follow(card)).toBeVisible()
    // The button turns at the press; its request can come a moment later.
    // Each request names the reader who pressed.
    await expect
      .poll(() => asked(page))
      .toEqual([
        { writerId: ARTICLE.author.id, on: true, forAccount: 'u1' },
        { writerId: ARTICLE.author.id, on: false, forAccount: 'u1' },
      ])
    await expect(card).toBeVisible()
  })

  test('a writer already followed reads Following', async ({ page }) => {
    const card = await receipt(page, '&follow=on')
    await expect(following(card)).toBeVisible()
    await expect(follow(card)).toHaveCount(0)
  })

  for (const [code, words] of [
    ['refused', `Not following ${isolated('Tomás')}. Try again.`],
    [
      'NOT_SIGNED_IN',
      `Not following ${isolated('Tomás')}. Sign in again, then try once more.`,
    ],
    ['FOLLOW_SELF', `Not following ${isolated('Tomás')}. Try again.`],
    ['WRITER_NOT_FOUND', 'This writer is no longer on Quilltip.'],
    [
      'FOLLOW_LIMIT',
      `Not following ${isolated('Tomás')}. You already follow 200 writers, the most you can.`,
    ],
  ] as const)
    test(`a follow the server refuses goes back and says why (${code})`, async ({
      page,
    }) => {
      const card = await receipt(page, `&follow=${code}`)
      const box = await follow(card).boundingBox()
      await press(page, follow(card))
      await expect(page.getByText(words, { exact: true })).toBeVisible()
      await expect(follow(card)).toBeVisible()
      // The same place, once its pressed look has ended.
      await expect.poll(() => follow(card).boundingBox()).toEqual(box)
      await expect(
        card.getByRole('status').filter({ hasText: /follow/i })
      ).toHaveCount(0)
    })

  /**
   * The receipt's steps the next toast lies over, and the toast past an edge.
   * Asked before the press that raises it, and read in the page once it has
   * come in: from here the calls can take longer on a slow machine than the
   * toast stays.
   */
  const nextToastCovers = (page: Page) =>
    page.evaluate(async () => {
      const frame = () => new Promise(requestAnimationFrame)
      const shown = () => document.querySelector('.qt-toast')
      while (!shown()) await frame()
      for (;;) {
        const moving = shown()!
          .getAnimations({ subtree: true })
          .filter((animation) => animation.playState !== 'finished')
        if (moving.length === 0) break
        await Promise.allSettled(moving.map((animation) => animation.finished))
      }
      const toast = shown()!.getBoundingClientRect()
      const under = [
        ...document.querySelectorAll('.qt-receipt :is(button, h2)'),
      ].flatMap((step) => {
        const { top, bottom } = step.getBoundingClientRect()
        return top < toast.bottom - 1 && bottom > toast.top + 1
          ? [step.textContent]
          : []
      })
      return toast.top < 0 || toast.bottom > innerHeight
        ? [...under, 'off the screen']
        : under
    })

  for (const [width, height, scale] of [
    [390, 844, 100],
    [390, 844, 200],
    [320, 568, 100],
    [1440, 900, 100],
  ] as const)
    test(`at ${width} by ${height} and ${scale}% text a toast leaves the receipt in sight`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      await textSize(page, scale)
      const card = await receipt(page, '&follow=refused')
      const [covered] = await Promise.all([
        nextToastCovers(page),
        press(page, follow(card)),
      ])
      expect(covered).toEqual([])
    })

  for (const state of ['own', 'unread', 'silent'])
    test(`not offered when the answer is ${state}`, async ({ page }) => {
      const card = await receipt(page, `&follow=${state}`)
      await expect(
        card.getByRole('button', { name: 'Share article' })
      ).toBeVisible()
      // Long enough for an answer to have drawn it.
      await page.waitForTimeout(300)
      await expect(follow(card)).toHaveCount(0)
      await expect(following(card)).toHaveCount(0)
    })
})

for (const size of [
  { width: 320, height: 568 },
  { width: 375, height: 553 },
  { width: 390, height: 844 },
])
  for (const scale of [100, 200])
    for (const [font, wide] of FONTS)
      test(`the receipt keeps to half of ${size.width} by ${size.height} at ${scale}% text, Share in view and every step whole (${font})`, async ({
        page,
      }) => {
        await page.setViewportSize(size)
        await textSize(page, scale)
        for (const writer of ['usual', 'longest', 'arabic']) {
          await open(page, `&writer=${writer}`)
          if (wide) await setInAWideFont(page)
          await tapLine(page, 'boy who carried')
          await press(page, tipButton(page))
          const card = receiptIn(page)
          await expect(card).toBeVisible()
          await receiptAtRest(page)
          const seen = await card.evaluate((el) => {
            const box = el.getBoundingClientRect()
            const flows = !!el.closest('[data-in-flow]')
            const steps = [...el.querySelectorAll('button')]
            const whole = (step: Element) => {
              const { left, right, top, bottom } = step.getBoundingClientRect()
              const [x, y] = [(left + right) / 2, (top + bottom) / 2]
              return [
                [x, top + 3],
                [x, bottom - 3],
                [left + 6, y],
                [right - 6, y],
              ].every(([x, y]) =>
                step.contains(document.elementFromPoint(x!, y!))
              )
            }
            const share = flows || whole(steps[0]!)
            return {
              half: flows || box.height <= innerHeight / 2 + 1,
              sideways: el.scrollWidth - el.clientWidth,
              share,
              cut: steps
                .filter((step) => {
                  step.scrollIntoView({ block: 'nearest' })
                  return !whole(step)
                })
                .map((step) => step.textContent),
              small: steps
                .map((step) => step.getBoundingClientRect().height)
                .filter((height) => height < 44),
            }
          })
          expect(seen, writer).toEqual({
            half: true,
            sideways: 0,
            share: true,
            cut: [],
            small: [],
          })
        }
      })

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
  await page.clock.install()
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
  await settled(page)
  // The page's clock stands, and goes on in steps, so the press half a
  // second after the first tip's end is that early on any machine.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  const comes = (what: () => Promise<void>) =>
    expect(async () => {
      await page.clock.runFor(20)
      await what()
    }).toPass({ intervals: [50], timeout: 15_000 })
  const tapNow = async () => {
    const box = (await tipButton(page).boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    if (touch(page)) await page.touchscreen.tap(x, y)
    else await page.mouse.click(x, y)
  }
  await tapNow()
  await comes(async () => {
    expect((await server(page)).requests).toBe(1)
    expect(await receiptIn(page).isVisible()).toBe(true)
  })

  // The same words again: the first tip's "Sent" goes with this choice, and
  // from there the button takes no press for a second.
  await selectText(page, 'een', 'cloth')
  await comes(() =>
    expect(tipButton(page)).toHaveAccessibleName('Tip this line $1', {
      timeout: 1,
    })
  )
  await page.clock.runFor(500)
  await tapNow()
  await page.clock.runFor(300)
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  expect((await server(page)).requests).toBe(1)
  // Past that second, one press is one more tip.
  await page.clock.runFor(SELF_CLOSE_HOLD_MS)
  await page.clock.resume()
  await press(page, tipButton(page))
  await expect.poll(async () => (await server(page)).accepted.length).toBe(2)
  expect((await server(page)).requests).toBe(2)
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
  await expect(barButton(page)).toContainText('Sending')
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

for (const [font, wideFont] of FONTS)
  test(`in ${font} the sign-in sheet over an article keeps each word of its title whole beside the close button, at 200% text from 320 to 390 and at 200% Page Zoom (201 and 188)`, async ({
    page,
  }) => {
    test.skip(
      !test.info().project.name.endsWith('-390'),
      'one project per browser'
    )
    await textSize(page, 200)
    await open(page, '&pay=signed-out&offer=low&signin=sheet')
    await press(
      page,
      page
        .locator('.qt-read__dock')
        .getByRole('link', { name: 'Tip Tomás $0.10', exact: true })
    )
    const sheet = page.getByRole('dialog', { name: 'Sign in to Quilltip' })
    await expect(sheet).toBeVisible()
    if (wideFont) await setInAWideFont(page)
    for (const view of SHEET_HEAD_VIEWS) {
      await showSheetHeadView(page, view)
      await animationsDone(sheet)
      expect
        .soft(
          await sheetHeadFaults(sheet),
          `at ${view.width}, ${view.text}% text`
        )
        .toEqual([])
    }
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
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  const keptDrawn = async () =>
    (await page.locator('mark.qt-mark[data-state="kept"]').count()) > 0
  await expect.poll(keptDrawn).toBe(true)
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
  await expect.poll(keptDrawn).toBe(false)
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

// A chosen line's Keep and Share load after the page (components/read/
// lineActsPart.ts). The fixture holds or fails their file (`?line-acts=`,
// e2e/fixtures/read/lineActsLoader.ts): the build is one file, so the hold
// is at the part's loader, where a page's chunk would be.
type LineActsChunk =
  typeof import('./fixtures/read/lineActsLoader').lineActsChunk
const lineActsChunk = (page: Page) =>
  page.evaluate(() => {
    const { ready, attempts } = (
      window as Window & { lineActsChunk?: LineActsChunk }
    ).lineActsChunk!
    return { ready, attempts }
  })
const releaseLineActs = (page: Page) =>
  page.evaluate(() =>
    (
      window as Window & { lineActsChunk?: LineActsChunk }
    ).lineActsChunk!.release()
  )
const actsRow = (page: Page) =>
  page.locator('.qt-read__dock .qt-read__top .qt-read__acts')
/** The dock, its first row and what is in it, and the tip control, as
 * whole pixels. */
const barRects = (page: Page) =>
  page.evaluate(() => {
    const at = (selector: string) => {
      const box = document
        .querySelector(`.qt-read__dock ${selector}`.trim())!
        .getBoundingClientRect()
      return [box.x, box.y, box.width, box.height].map(Math.round)
    }
    return {
      dock: at(''),
      top: at('.qt-read__top'),
      note: at('.qt-read__note'),
      acts: at('.qt-read__acts'),
      control: at('.qt-read__control'),
    }
  })

for (const [view, size] of [
  ['its own size', null],
  ['a phone on its side', { width: 812, height: 265 }],
] as const)
  for (const [font, wide] of FONTS)
    test(`Keep and Share coming after the line move nothing in the bar, at ${view}, in ${font}`, async ({
      page,
    }) => {
      if (size) await page.setViewportSize(size)
      await open(page, '&line-acts=slow')
      if (wide) await setInAWideFont(page)
      const dock = page.locator('.qt-read__dock')
      // The money layer has reported: nothing else changes the bar now.
      await expect(dock.locator('.qt-read__dock-row[data-live]')).toHaveCount(1)
      await tapLine(page, 'rarely remembers')
      await expect(actsRow(page)).toHaveCount(1)
      await settled(page)
      // Their file is still held: the row is there, empty, with its room.
      expect((await lineActsChunk(page)).ready).toBe(false)
      await expect(actsRow(page).locator('button')).toHaveCount(0)
      const before = await barRects(page)
      // The layout in the frame they are drawn in.
      await page.evaluate(() => {
        const row = document.querySelector('.qt-read__dock .qt-read__acts')!
        const seen = new MutationObserver(() => {
          seen.disconnect()
          const box = (selector: string) => {
            const b = document
              .querySelector(`.qt-read__dock ${selector}`.trim())!
              .getBoundingClientRect()
            return [b.x, b.y, b.width, b.height].map(Math.round)
          }
          Object.assign(window, {
            actsArrived: {
              dock: box(''),
              top: box('.qt-read__top'),
              note: box('.qt-read__note'),
              acts: box('.qt-read__acts'),
              control: box('.qt-read__control'),
            },
          })
        })
        seen.observe(row, { childList: true })
      })
      await releaseLineActs(page)
      const keep = actsRow(page).getByRole('button', { name: 'Keep this line' })
      const share = actsRow(page).getByRole('button', {
        name: 'Share',
        exact: true,
      })
      await expect(keep).toBeVisible()
      await expect(share).toBeVisible()
      const arrived = await page.evaluate(
        () => (window as Window & { actsArrived?: unknown }).actsArrived
      )
      await settled(page)
      expect(arrived).toEqual(before)
      expect(await barRects(page)).toEqual(before)
      // Keep, then Share, each a 44 px target, filling the row's room.
      const [keepBox, shareBox] = await Promise.all([
        keep.boundingBox(),
        share.boundingBox(),
      ])
      expect(shareBox!.x).toBeGreaterThan(keepBox!.x)
      expect(Math.round(keepBox!.height)).toBeGreaterThanOrEqual(44)
      expect(Math.round(shareBox!.height)).toBeGreaterThanOrEqual(44)
      expect(Math.round(keepBox!.width + shareBox!.width)).toBe(before.acts[2])
    })

test('Keep and Share are asked for once the page is idle, and are there with the first line', async ({
  page,
}) => {
  await open(page)
  // Nothing chosen, nothing pressed: asked for, and here.
  await expect
    .poll(() => lineActsChunk(page))
    .toEqual({ attempts: 1, ready: true })
  await tapLine(page, 'rarely remembers')
  const row = actsRow(page)
  await expect(
    row.getByRole('button', { name: 'Keep this line' })
  ).toBeVisible()
  await expect(
    row.getByRole('button', { name: 'Share', exact: true })
  ).toBeVisible()
})

test('with no idle moment, Keep and Share are asked for at the first press in the text', async ({
  page,
}) => {
  // The browser never idles: only a sign of a choice asks for them.
  await page.addInitScript(() => {
    Object.assign(window, {
      requestIdleCallback: () => 0,
      cancelIdleCallback: () => {},
    })
  })
  await open(page)
  await page.waitForTimeout(2500)
  expect(await lineActsChunk(page)).toEqual({ attempts: 0, ready: false })
  await tapLine(page, 'rarely remembers')
  await expect(
    actsRow(page).getByRole('button', { name: 'Keep this line' })
  ).toBeVisible()
  expect((await lineActsChunk(page)).attempts).toBe(1)
})

test('Keep and Share that do not load are said once, with Try again, and come back with the next line chosen by keys', async ({
  page,
}) => {
  test.skip(touch(page), 'Keyboard on the desktop projects')
  await open(page, '&line-acts=fail')
  // The keys choose a line once the lines' code is there: before it, they
  // only scroll.
  await linesLoaded(page)
  await page.locator('#read-body').focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  const said = page.getByText('This did not load.', { exact: true })
  // After the retries while the line is drawn: said once, with Try again.
  await expect(said).toHaveCount(1, { timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(actsRow(page).locator('button')).toHaveCount(0)
  // The file can come now: the next line, by keys only, brings them.
  await releaseLineActs(page)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(
    actsRow(page).getByRole('button', { name: 'Keep this line' })
  ).toBeVisible()
  await expect(
    actsRow(page).getByRole('button', { name: 'Share', exact: true })
  ).toBeVisible()
  expect(await said.count()).toBeLessThanOrEqual(1)
})

test('Keep and Share that failed to load once come with the line', async ({
  page,
}) => {
  await open(page, '&line-acts=fail-once')
  // The idle load failed, with no line drawn: nothing is tried on its own.
  await expect
    .poll(() => lineActsChunk(page))
    .toEqual({ attempts: 1, ready: false })
  await tapLine(page, 'rarely remembers')
  await expect(
    actsRow(page).getByRole('button', { name: 'Keep this line' })
  ).toBeVisible()
  await expect(
    actsRow(page).getByRole('button', { name: 'Share', exact: true })
  ).toBeVisible()
})

test('Keep and Share that do not load leave the bar as it is, and come back with the next line, with no reload', async ({
  page,
}) => {
  await open(page, '&line-acts=fail')
  await page.evaluate(() => Object.assign(window, { sameDocument: true }))
  const dock = page.locator('.qt-read__dock')
  await expect(dock.locator('.qt-read__dock-row[data-live]')).toHaveCount(1)
  await tapLine(page, 'rarely remembers')
  await settled(page)
  const before = await barRects(page)
  // Tried again while the line is drawn (500, 2000 and 5000 ms), then left
  // for the next sign of a choice.
  const attempts = async () => (await lineActsChunk(page)).attempts
  await expect.poll(attempts, { timeout: 15_000 }).toBeGreaterThanOrEqual(3)
  let last = -1
  await expect
    .poll(
      async () => {
        const now = await attempts()
        const still = now === last
        last = now
        return still
      },
      { intervals: [6000], timeout: 30_000 }
    )
    .toBe(true)
  // Meanwhile: the row keeps its room, empty, and the tip is there.
  await expect(actsRow(page).locator('button')).toHaveCount(0)
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  expect(await barRects(page)).toEqual(before)
  // The file can come now: the next line asks for it again.
  await releaseLineActs(page)
  await tapLine(page, 'person next to')
  await expect(
    actsRow(page).getByRole('button', { name: 'Keep this line' })
  ).toBeVisible()
  await expect(
    actsRow(page).getByRole('button', { name: 'Share', exact: true })
  ).toBeVisible()
  expect(
    await page.evaluate(
      () => (window as Window & { sameDocument?: boolean }).sameDocument
    )
  ).toBe(true)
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

async function tippedLine(page: Page, query = '') {
  await open(page, query)
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  await expect(receiptIn(page)).toBeVisible()
  await receiptAtRest(page)
  return receiptIn(page)
}

async function shareRows(page: Page) {
  const response = await page.request.get(`/api/mutations?run=${run}`)
  const writes = (await response.json()) as Array<{
    name: string
    args: { passage?: { startOffset: number; endOffset: number } }
  }>
  return writes.filter((write) => write.name === 'shares:create')
}

const endShare = (page: Page) =>
  page.evaluate(() =>
    (window as Window & { dismissNativeShare?: () => void })
      .dismissNativeShare!()
  )
const shareFeedback = (page: Page) =>
  page.locator('.qt-toasts').getByRole('status')
const shareLine = (card: Locator) =>
  card.getByRole('button', { name: 'Share this line' })

test("the receipt's Share sends the tipped line's own address, once per press, and stays", async ({
  page,
}) => {
  await stubReceiptShare(page, { hold: true })
  const cardReads: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === `${RECEIPT_SHARE_PATH}/card`)
      cardReads.push(request.url())
  })
  const card = await tippedLine(page)
  // Nothing is made before the press.
  expect(await shareRows(page)).toHaveLength(0)
  await shareLine(card).focus()
  await page.keyboard.press('Enter')
  const call = {
    url: new URL(RECEIPT_SHARE_PATH, page.url()).href,
    text: `“${LINES.gate}” Tomás Reyes on Quilltip`,
    fileCount: 0,
    duringPress: false,
  }
  await expect.poll(() => receiptShareCalls(page)).toEqual([call])
  // A second press while the system's share is open does nothing.
  await page.keyboard.press('Enter')
  expect(await receiptShareCalls(page)).toHaveLength(1)
  await endShare(page)
  await expect(shareLine(card)).not.toHaveAttribute('aria-busy', 'true')
  await expect(shareLine(card)).toBeFocused()
  await expect(shareFeedback(page)).toBeEmpty()
  const { accepted } = await server(page)
  const line = accepted[0]!.target.passage!
  expect(await shareRows(page)).toMatchObject([
    {
      args: {
        passage: { startOffset: line.startOffset, endOffset: line.endOffset },
        text: LINES.gate,
        contentVersion: ARTICLE.contentVersion,
        repeated: false,
      },
    },
  ])
  expect(cardReads).toEqual([])
})

/** The server's answer to a line whose place holds another sentence now. */
async function lineChanged(
  page: Page,
  held?: Promise<void>,
  code = 'LINE_CHANGED'
) {
  await page.route('**/api/mutations?*', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    await held
    await route.fulfill({
      status: 409,
      json: { data: { code } },
    })
  })
}
const LINE_CHANGED_SAID =
  'The article has changed since you opened it. The link opens the article.'

for (const [ended, options] of [
  ['a cancelled share', { cancel: true }],
  ['a refused share', { refuseOnce: true }],
] as const)
  test(`once another sentence stands at the line’s place, Share gives the article alone, and again after ${ended}`, async ({
    page,
  }) => {
    await stubReceiptShare(page, options)
    await lineChanged(page)
    const card = await tippedLine(page)
    // All that is handed over: no anchor, which names a place in the text
    // too, and none of the old words.
    const url = new URL(ARTICLE_PATH, page.url()).href
    const twice = [false, true].map((duringPress) => ({
      url,
      fileCount: 0,
      duringPress,
    }))
    const calls = () => receiptShareCalls(page)
    await press(page, shareLine(card))
    await expect.poll(calls).toEqual(twice.slice(0, 1))
    await expect(shareFeedback(page)).toHaveText(LINE_CHANGED_SAID)
    await press(
      page,
      card.getByRole('button', { name: /^Share (article|now)$/ })
    )
    await expect.poll(calls).toEqual(twice)
    await expect(
      card.getByRole('button', { name: 'Share article' })
    ).not.toHaveAttribute('aria-busy', 'true')
    await page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)

    // The first of the sheet's shares ends as the receipt's did.
    await page.evaluate(() => {
      ;(
        window as Window & { receiptShareCalls?: unknown[] }
      ).receiptShareCalls!.length = 0
    })
    await tapLine(page, 'rarely remembers')
    await press(
      page,
      page
        .locator('.qt-read__dock')
        .getByRole('button', { name: 'Share', exact: true })
    )
    const sheet = page.getByRole('dialog', { name: 'Share this line' })
    const share = sheet.getByRole('button', { name: 'Share', exact: true })
    await press(page, share)
    await expect.poll(calls).toEqual(twice.slice(0, 1))
    const said = sheet.locator('.qt-share').getByRole('status')
    await expect(said).toHaveText(LINE_CHANGED_SAID)
    await expect(
      sheet.locator('.qt-share p', { hasText: LINE_CHANGED_SAID })
    ).toBeVisible()
    await expect(
      sheet.getByText('The link opens the article at this line.')
    ).toHaveCount(0)
    await press(page, share)
    await expect.poll(calls).toEqual(twice)
    await expect(said).toHaveText(LINE_CHANGED_SAID)
  })

test('an answer that comes late: the next share has none of the old words', async ({
  page,
}) => {
  await stubReceiptShare(page, { cancel: true })
  let answer!: () => void
  await lineChanged(page, new Promise<void>((resolve) => (answer = resolve)))
  const card = await tippedLine(page)
  await press(page, shareLine(card))
  const calls = () => receiptShareCalls(page)
  // Not known yet: the article's link with the line's words.
  await expect.poll(async () => (await calls()).length).toBe(1)
  expect((await calls())[0]).toMatchObject({
    url: expect.stringContaining('#top:~:text='),
    text: `“${LINES.gate}” Tomás Reyes on Quilltip`,
  })
  await expect(shareFeedback(page)).toBeEmpty()
  answer()
  await expect(shareFeedback(page)).toHaveText(LINE_CHANGED_SAID)
  await press(page, card.getByRole('button', { name: 'Share article' }))
  await expect.poll(async () => (await calls()).length).toBe(2)
  expect((await calls())[1]).toEqual({
    url: new URL(ARTICLE_PATH, page.url()).href,
    fileCount: 0,
    duringPress: true,
  })
})

for (const [code, said] of [
  ['LINE_CHANGED', LINE_CHANGED_SAID],
  ['NOT_FOUND', 'A link to this line cannot be made here.'],
] as const)
  test(`an answer that comes late, ${code}: the link to copy by hand has none of the old words, and the reader stays in the sheet`, async ({
    page,
  }) => {
    // Large text on a small phone: what is said then takes the field's room.
    if (touch(page)) {
      await page.setViewportSize({ width: 320, height: 568 })
      await textSize(page, 200)
    }
    await stubReceiptShare(page, { hold: true, rejectCopy: true })
    let answer!: () => void
    const held = new Promise<void>((resolve) => (answer = resolve))
    await lineChanged(page, held, code)
    await open(page)
    // The words themselves in the upper part, clear of the bar: the paragraph
    // is longer than a small phone.
    const words = await pointAt(page, 'rarely remembers')
    await page.evaluate(
      (y) => window.scrollBy({ top: y - innerHeight / 3, behavior: 'instant' }),
      words.y
    )
    await settled(page)
    await tapLine(page, 'rarely remembers', { scroll: false })
    await press(
      page,
      page
        .locator('.qt-read__dock')
        .getByRole('button', { name: 'Share', exact: true })
    )
    const sheet = page.getByRole('dialog', { name: 'Share this line' })
    const copyLink = sheet.getByRole('button', { name: 'Copy link' })
    await press(page, copyLink)
    const field = sheet.getByLabel('Copy this link')
    // Not known yet: the article's link with the line's words.
    await expect
      .poll(() => page.evaluate(() => 'dismissNativeShare' in window))
      .toBe(true)
    await endShare(page)
    await expect(field).toHaveValue(/#top:~:text=/)
    await expect(field).toBeFocused()
    await expect(field).toBeInViewport({ ratio: 1 })
    answer()
    await expect(sheet.locator('.qt-share').getByRole('status')).toHaveText(
      said
    )
    if (code === 'NOT_FOUND') {
      await expect(field).toHaveCount(0)
      await expect(copyLink).toBeFocused()
      await expect(copyLink).toBeInViewport({ ratio: 1 })
      return
    }
    const url = new URL(ARTICLE_PATH, page.url()).href
    await expect(field).toHaveValue(url)
    await expect(field).toBeFocused()
    await expect(field).toBeInViewport({ ratio: 1 })
    // Copy takes the whole of it.
    await expect
      .poll(() =>
        field.evaluate((input: HTMLInputElement) =>
          input.value.slice(input.selectionStart!, input.selectionEnd!)
        )
      )
      .toBe(url)
  })

// The words scroll under the buttons: a long line, or large text, never puts
// them below the screen.
for (const [width, height, size] of [
  [320, 568, 200],
  [390, 664, 200],
  [195, 332, 100],
  [844, 390, 200],
  [390, 664, 100],
] as const)
  test(`the share sheet opens with both buttons on the screen, ${width} by ${height} at ${size}%, and what went wrong beside them`, async ({
    page,
  }) => {
    test.skip(!touch(page), 'Phone sizes on the touch projects')
    await page.setViewportSize({ width, height })
    if (size !== 100) await textSize(page, size)
    await stubReceiptShare(page, {})
    await lineChanged(page)
    await open(page)
    await tapLine(page, 'When I asked her why')
    await press(
      page,
      page.locator('.qt-read__dock').getByRole('button', { name: 'Share' })
    )
    const sheet = page.getByRole('dialog', { name: 'Share this line' })
    await expect(sheet).toBeVisible()
    await settled(page)
    /** What a reader sees of it: each corner of its words' boxes is on the
     * screen, with nothing over it. */
    const seen = (target: Locator) =>
      target.evaluate((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        const lines = [...range.getClientRects()].filter((r) => r.width > 1)
        return (
          lines.length > 0 &&
          lines.every(({ left, right, top, bottom }) =>
            [
              [left + 1, top + 1],
              [right - 1, bottom - 1],
            ].every(([x, y]) => {
              const at = document.elementFromPoint(x!, y!)
              return !!at && (element.contains(at) || at.contains(element))
            })
          )
        )
      })
    const share = sheet.getByRole('button', { name: 'Share', exact: true })
    const copy = sheet.getByRole('button', { name: 'Copy link' })
    for (const button of [share, copy]) {
      await expect(button).toBeInViewport({ ratio: 1 })
      await expect.poll(() => seen(button)).toBe(true)
    }
    // Each word on its button is whole.
    for (const [button, words] of [
      [share, 1],
      [copy, 2],
    ] as const)
      expect(
        await button.locator('.qt-button__label').evaluate((label) => {
          const lines = new Set<number>()
          const range = document.createRange()
          range.selectNodeContents(label)
          for (const { top } of range.getClientRects())
            lines.add(Math.round(top))
          return lines.size
        })
      ).toBeLessThanOrEqual(words)

    // The rest of the words come up to the buttons, and stop above them.
    const note = sheet.getByText('The link opens the article at this line.')
    await note.evaluate((element) => element.scrollIntoView({ block: 'end' }))
    await sheet.evaluate((dialog) => {
      for (const part of dialog.querySelectorAll('*'))
        if (part.scrollHeight > part.clientHeight)
          part.scrollTop = part.scrollHeight
    })
    await expect.poll(() => seen(note)).toBe(true)
    await expect(share).toBeInViewport({ ratio: 1 })
    // Nothing scrolls sideways.
    expect(
      await sheet.evaluate((dialog) =>
        [...dialog.querySelectorAll('.qt-modal__panel, .qt-modal__body')].every(
          (part) => part.scrollWidth <= part.clientWidth
        )
      )
    ).toBe(true)

    // Back at the start of the line, a press that got no line says so where
    // the reader looks.
    await sheet.evaluate((dialog) => {
      for (const part of dialog.querySelectorAll('*')) part.scrollTop = 0
    })
    await press(page, share)
    const said = sheet.locator('p', { hasText: LINE_CHANGED_SAID })
    await expect.poll(() => seen(said)).toBe(true)
    await expect(share).toBeInViewport({ ratio: 1 })
    await expect(copy).toBeInViewport({ ratio: 1 })
  })

test('a line shared with no answer carries its words as its place', async ({
  page,
}) => {
  await stubReceiptShare(page, {})
  await page.route('**/api/mutations?*', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue()
  )
  const card = await tippedLine(page)
  await press(page, shareLine(card))
  const calls = async () =>
    (await receiptShareCalls(page)).map(({ url }) => url)
  await expect.poll(calls).toHaveLength(1)
  const [url] = await calls()
  const [article, words] = url!.split('#top:~:text=')
  expect(article).toBe(new URL(ARTICLE_PATH, page.url()).href)
  expect(decodeURIComponent(words!)).toBe(LINES.gate)
})

test('a line that stands twice says so, and with no answer shares the article alone', async ({
  page,
}) => {
  await stubReceiptShare(page, {})
  const sent: unknown[] = []
  await page.route('**/api/mutations?*', (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    sent.push(route.request().postDataJSON())
    return route.abort()
  })
  const card = await tippedLine(page)
  await page.evaluate((line) => {
    const copy = document.createElement('p')
    copy.append('It rained again. ', line)
    document.getElementById('read-body')!.append(copy)
  }, LINES.gate)
  await press(page, shareLine(card))
  await expect
    .poll(async () => (await receiptShareCalls(page)).map(({ url }) => url))
    .toEqual([new URL(ARTICLE_PATH, page.url()).href])
  expect(sent).toMatchObject([
    { name: 'shares:create', args: { text: LINES.gate, repeated: true } },
  ])
})

test("the receipt's Share copies the address where there is no system share", async ({
  page,
}) => {
  await stubReceiptShare(page, { copy: true })
  const card = await tippedLine(page)
  await press(page, shareLine(card))
  await expect(shareFeedback(page)).toHaveText('Link copied')
  expect(
    await page.evaluate(
      () => (window as Window & { copiedTipAddress?: string }).copiedTipAddress
    )
  ).toBe(new URL(RECEIPT_SHARE_PATH, page.url()).href)
  await expect(card).toBeVisible()
})

test('a refused share is offered again with the prepared link', async ({
  page,
}) => {
  await stubReceiptShare(page, { refuseOnce: true })
  const card = await tippedLine(page)
  await press(page, shareLine(card))
  const retry = card.getByRole('button', { name: 'Share now' })
  await expect(retry).toBeVisible()
  await expect(card.getByRole('status').first()).toHaveText('Share now')
  await press(page, retry)
  await expect.poll(async () => (await receiptShareCalls(page)).length).toBe(2)
  expect(await shareRows(page)).toHaveLength(1)
  const [first, second] = await receiptShareCalls(page)
  expect(second).toEqual({ ...first, duringPress: true })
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
  const card = await tippedLine(page)
  await press(page, shareLine(card))
  await expect(shareLine(card)).toHaveAttribute('aria-busy', 'true')
  await press(page, shareLine(card))
  answerAddress()
  await press(page, card.getByRole('button', { name: 'Share now' }))
  await expect
    .poll(async () =>
      (await receiptShareCalls(page)).map(({ url, duringPress }) => [
        new URL(url).pathname,
        duringPress,
      ])
    )
    .toEqual([
      [RECEIPT_SHARE_PATH, false],
      [RECEIPT_SHARE_PATH, true],
    ])
  expect(requests).toBe(1)
})

for (const { cancel, refuseOnce, result } of [
  { cancel: false, refuseOnce: false, result: 'success' },
  { cancel: true, refuseOnce: false, result: 'cancellation' },
  { cancel: false, refuseOnce: true, result: 'refusal' },
])
  test(`the system's share may take its time: a ${result} after a minute is quiet`, async ({
    page,
  }) => {
    await page.clock.install()
    await stubReceiptShare(page, { hold: true, cancel, refuseOnce })
    const card = await tippedLine(page)
    await shareLine(card).focus()
    await page.keyboard.press('Enter')
    await expect
      .poll(async () => (await receiptShareCalls(page)).length)
      .toBe(1)
    await page.clock.fastForward(60_000)
    await expect(shareLine(card)).toHaveAttribute('aria-busy', 'true')
    await expect(shareFeedback(page)).toBeEmpty()
    await endShare(page)
    await expect(
      card.getByRole('button', {
        name: refuseOnce ? 'Share now' : 'Share this line',
      })
    ).not.toHaveAttribute('aria-busy', 'true')
    await expect(shareFeedback(page)).toBeEmpty()
  })

for (const rejectCopy of [false, true])
  test(`a copy with no answer ends at the deadline and ignores a late one (${rejectCopy ? 'refused' : 'made'})`, async ({
    page,
  }) => {
    await page.clock.install()
    await stubReceiptShare(page, { hold: true, copy: true, rejectCopy })
    const card = await tippedLine(page)
    await shareLine(card).focus()
    await page.keyboard.press('Enter')
    await expect
      .poll(() => page.evaluate(() => 'dismissNativeShare' in window))
      .toBe(true)
    await page.clock.fastForward(6400)
    await expect(shareFeedback(page)).toBeEmpty()
    await page.clock.fastForward(1600)
    await expect(shareFeedback(page)).toHaveText(
      'Sharing could not be confirmed'
    )
    await endShare(page)
    await expect(shareFeedback(page)).toHaveText(
      'Sharing could not be confirmed'
    )
    await expect(shareLine(card)).toBeEnabled()
    expect(await shareRows(page)).toHaveLength(1)
    if (rejectCopy)
      expect(
        await page.evaluate(
          () =>
            (window as Window & { copyBySelection?: boolean }).copyBySelection
        )
      ).toBe(false)
  })

test('a receipt put away ends a pending share, with no late words', async ({
  page,
}) => {
  await stubReceiptShare(page, { hold: true, copy: true })
  const card = await tippedLine(page)
  await press(page, shareLine(card))
  await expect
    .poll(() => page.evaluate(() => 'dismissNativeShare' in window))
    .toBe(true)
  await page.keyboard.press('Escape')
  await expect(card).toHaveCount(0)
  await endShare(page)
  await expect(shareFeedback(page)).toBeEmpty()
  await expect(tippedRow(page)).toBeVisible()
})

test("an article tip's receipt shares the article, within the press", async ({
  page,
}) => {
  await stubReceiptShare(page, {})
  await open(page)
  await press(page, tipButton(page))
  const card = receiptIn(page)
  await expect(card).toContainText('Sent $1 to Tomás Reyes')
  await receiptAtRest(page)
  await press(page, card.getByRole('button', { name: 'Share article' }))
  await expect
    .poll(() => receiptShareCalls(page))
    .toEqual([
      {
        url: new URL(ARTICLE_PATH, page.url()).href,
        fileCount: 0,
        duringPress: true,
      },
    ])
  expect(await shareRows(page)).toHaveLength(0)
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

test('a slow receipt: the button says Sent, the region says it, and the receipt comes when it can', async ({
  page,
}) => {
  await open(page, '&receipt-chunk=slow')
  await tapLine(page, 'person next to')
  await expect
    .poll(() => receiptChunk(page))
    .toEqual({ attempts: 1, ready: false })
  await press(page, tipButton(page))
  await expect(barButton(page)).toContainText('Sent $1')
  await expect(page.locator('.qt-read__said')).toContainText('You tipped Tomás')
  // The bar is ready for another tip even if it never comes.
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await releaseReceiptChunk(page)
  // It is the line's: its Share shares the line.
  await expect(shareLine(receiptIn(page))).toBeVisible()
  expect((await server(page)).accepted).toHaveLength(1)
})

test('a receipt that does not load leaves the bar ready and the article whole', async ({
  page,
}) => {
  await open(page, '&receipt-chunk=fail')
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  await expect(page.locator('.qt-read__said')).toContainText('You tipped Tomás')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  expect((await server(page)).accepted).toHaveLength(1)
})

// Tab goes through the links at the top first, so the page moves to the start
// of the text, and at large text a line further down is then off the screen.
for (const size of [100, 200])
  for (const [where, kind, line, next] of [
    ['near the start', 'pesos', LINES.pesos, LINES.bus],
    ['further down', 'line', LINES.quote, LINES.item],
  ] as const)
    test(`a shared line ${where}, at ${size}% text: by keyboard the arrows go on from it, and from the screen once the reader has scrolled away`, async ({
      page,
    }) => {
      await textSize(page, size)
      await open(page, `&shared=${kind}`)
      const words = (marks: Locator) => async () =>
        (await marks.allTextContents()).join('')
      const chosen = page.locator('mark.qt-mark[data-state="chosen"]')
      const cursor = page.locator('mark.qt-read__cursor')
      const text = page.locator('#read-body')
      const tabToText = async () => {
        await expect(async () => {
          await page.keyboard.press('Tab')
          await expect(text).toBeFocused({ timeout: 200 })
        }).toPass()
      }
      await expect.poll(words(chosen)).toBe(line)
      await settled(page)
      await tabToText()

      // Enter chooses nothing before an arrow key.
      await page.keyboard.press('Enter')
      expect(await words(chosen)()).toBe(line)
      await page.keyboard.press('ArrowDown')
      await expect.poll(words(cursor)).toBe(next)
      await expect(cursor.first()).toBeInViewport()
      expect(await words(chosen)()).toBe(line)

      // Out of the text; the reader scrolls until the line is gone,
      // and the sentence after it.
      await page.keyboard.press('Shift+Tab')
      await expect(text).not.toBeFocused()
      await expect(cursor).toHaveCount(0)
      await settled(page)
      await page.mouse.move(150, 200)
      const lineGone = () =>
        chosen
          .last()
          .evaluate((mark) => mark.getBoundingClientRect().bottom < -500)
      const scrolled = () => page.evaluate(() => window.scrollY)
      await expect(async () => {
        // The whole turn of 600 px has landed: a late one would take the
        // sentence off the screen again.
        const before = await scrolled()
        await page.mouse.wheel(0, 600)
        await expect.poll(scrolled).toBeGreaterThan(before + 500)
        await settled(page)
        expect(await lineGone()).toBe(true)
      }).toPass()
      // Not by Tab, which would move the page.
      await text.evaluate((el) => el.focus({ preventScroll: true }))
      const from = await scrolled()
      await page.keyboard.press('ArrowDown')
      await expect(cursor.first()).toBeInViewport()
      await settled(page)
      expect(await words(cursor)()).not.toBe(next)
      // The sentence was on the screen: it only comes clear of the bars.
      expect(Math.abs((await scrolled()) - from)).toBeLessThan(400)
      expect(await words(chosen)()).toBe(line)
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

test("a shared line's page names its article in the header above the line, before any scroll of the reader's", async ({
  page,
}) => {
  // The page places its line before its code comes, so the header's watch
  // never sees that scroll.
  await page.addInitScript(() =>
    window.addEventListener(
      'scroll',
      (event) => event.stopImmediatePropagation(),
      true
    )
  )
  // Short, so the line is always well down the page.
  await page.setViewportSize({ ...page.viewportSize()!, height: 480 })
  await open(page, '&shared=line')
  await expect(page.locator('.qt-pushed__header')).toHaveAttribute(
    'data-watching',
    ''
  )
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(140)
  await expect(page.locator('.qt-pushed__title')).toBeVisible()
  await expect(page.locator('.qt-pushed__title')).toHaveText(
    `Tomás Reyes · ${TITLE}`
  )
})

for (const text of ['usual', 'large'] as const)
  test(`a shared line's page keeps its header, with the writer's name, over the line until the reader scrolls on (${text} text)`, async ({
    page,
  }) => {
    if (text === 'large') await textSize(page, 200)
    await page.setViewportSize({ ...page.viewportSize()!, height: 700 })
    await open(page, '&shared=line&pay=no-balance')
    await linesLoaded(page)
    await scrollQuiet(page)
    const header = page.locator('.qt-pushed__header')
    await expect(header).not.toHaveAttribute('data-hidden', '')
    await expect(page.locator('.qt-pushed__title')).toBeVisible()
    await expect(page.locator('.qt-pushed__title')).toContainText('Tomás Reyes')
    // Clear of the line's first words.
    const under = await header.evaluate(
      (node) => node.getBoundingClientRect().bottom
    )
    expect(await topOf(page, LINES.quote)).toBeGreaterThanOrEqual(under)
    await page.keyboard.press('PageDown')
    await expect(header).toHaveAttribute('data-hidden', '')
  })

test('a shared line taller than the screen starts under the header, its first words in sight (large text, a small phone)', async ({
  page,
}) => {
  await textSize(page, 200)
  await page.setViewportSize({ width: 320, height: 568 })
  await open(page, '&shared=long')
  await linesLoaded(page)
  await scrollQuiet(page)
  const line = page.locator('mark.qt-mark[data-state="chosen"]').first()
  const box = (await line.boundingBox())!
  expect(box.height).toBeGreaterThan(400)
  const under = await page
    .locator('.qt-pushed__header')
    .evaluate((node) =>
      node.hasAttribute('data-hidden') ? 0 : node.getBoundingClientRect().bottom
    )
  expect(under).toBeGreaterThan(0)
  expect(box.y).toBeGreaterThanOrEqual(under)
  expect(box.y).toBeLessThan(under + 60)
})

/** Where the chosen line is, between the header (0 while that is away) and
 * the bar. */
const linePlace = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) =>
      document.querySelector(selector)?.getBoundingClientRect()
    const line = box('mark.qt-mark[data-state="chosen"]')!
    return {
      line: { top: line.top, bottom: line.bottom },
      head: box('.qt-pushed__header:not([data-hidden])')?.bottom ?? 0,
      bar: box('.qt-read__dock')!.top,
    }
  })

/** The chosen line is whole between the header and the bar, and stays so. A
 * busy machine can take longer to the smooth move than `scrollQuiet` waits. */
async function lineWhole(page: Page) {
  const covered = async () => {
    const { line, head, bar } = await linePlace(page)
    return Math.max(head - line.top, line.bottom - bar)
  }
  await expect.poll(covered).toBeLessThanOrEqual(0)
  await scrollQuiet(page)
  expect(await covered()).toBeLessThanOrEqual(0)
}

// At 548 px the line has no room beside the header, and the header leaves.
for (const height of [600, 568, 548])
  test(`a shared line with little room, ${height} px high at large text, is whole between the header and the bar`, async ({
    page,
  }) => {
    await textSize(page, 200)
    await page.setViewportSize({ width: 320, height })
    await open(page, '&shared=pesos')
    await linesLoaded(page)
    await scrollQuiet(page)
    const header = page.locator('.qt-pushed__header')
    if (height === 548) await expect(header).toHaveAttribute('data-hidden', '')
    await lineWhole(page)
    // The reader's own scroll up brings the header back.
    await page.keyboard.press('ArrowUp')
    await expect(header).not.toHaveAttribute('data-hidden')
  })

// The room left over is less than the page keeps above a line: 20 px, and 2.
// The font of the visit decides how high the line is, so the screen is set by
// the line itself.
for (const left of [20, 2])
  test(`a shared line at large text that fits the screen without the header and with ${left} px to spare is whole over the bar`, async ({
    page,
  }) => {
    await page.route(/\.woff2/, (route) => route.abort())
    await textSize(page, 200)
    await page.setViewportSize({ width: 320, height: 568 })
    await open(page, '&shared=pesos')
    await linesLoaded(page)
    await scrollQuiet(page)
    const { line, bar } = await linePlace(page)
    await page.setViewportSize({
      width: 320,
      height: Math.ceil(line.bottom - line.top + (568 - bar) + 8 + left),
    })
    await openedAnotherSince(page)
    await page.reload()
    await linesLoaded(page)
    await scrollQuiet(page)
    await lineWhole(page)
    expect((await linePlace(page)).head).toBe(0)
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

/** Mounts the lines a `&hold-lines` page keeps back, as late code would. */
async function mountLines(page: Page) {
  await page.waitForFunction(
    () => typeof window.mountReadFixtureLines === 'function'
  )
  await page.evaluate(() => document.fonts.ready)
  await page.evaluate(() => window.mountReadFixtureLines!())
}

/** Reads on by the keys until `line` has left the screen, and the place is
 * saved: one is kept between 3% and 95% of the article. */
async function readOnFrom(page: Page, line: string) {
  await scrollQuiet(page)
  for (let screens = 0; screens < 5; screens++) {
    if ((await topOf(page, line)) < 0) break
    await page.keyboard.press('PageDown')
    await scrollQuiet(page, 300)
  }
  expect(await topOf(page, line)).toBeLessThan(0)
  await placeHeld(page)
}

// Each address names a line of the article.
const NAMED = [
  { name: "a shared line's page", query: '&shared=line', line: LINES.quote },
  { name: 'a link to a sentence', query: '#s-3-1', line: LINES.quote },
  {
    name: 'a link to a kept line',
    query: '&kept=1&highlight=hk1',
    line: LINES.quote,
  },
] as const

/** The top of the words on the screen, wherever a mark splits the text. */
const topOf = (page: Page, words: string) =>
  page.evaluate((words) => {
    const walker = document.createTreeWalker(
      document.getElementById('read-body')!,
      NodeFilter.SHOW_TEXT
    )
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(words)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + words.length)
      return range.getBoundingClientRect().top
    }
    return Infinity
  }, words)

for (const { name, query, line } of NAMED) {
  for (const way of ['a reload', 'Back'] as const)
    test(`${name}: after ${way}, a reader who read on is where they were, not at the line`, async ({
      page,
    }) => {
      await open(page, `&hold-lines${query}`)
      await mountLines(page)
      await linesLoaded(page)
      await scrollQuiet(page)
      const landed = await topOf(page, line)
      expect(landed).toBeGreaterThanOrEqual(0)
      expect(landed).toBeLessThan(page.viewportSize()!.height * 0.6)
      await readOnFrom(page, line)
      const was = await offFromReadingLine(page)

      if (way === 'Back') {
        await externalPage(page)
        await page.goto('https://example.org/ledgers')
        await page.goBack()
      } else await page.reload()
      await expect(
        page.getByRole('heading', { level: 1, name: TITLE })
      ).toBeVisible()
      await mountLines(page)
      await backAtPlace(page, was)
      await scrollQuiet(page)
      await backAtPlace(page, was)
      expect(await topOf(page, line)).toBeLessThan(0)
      if (query === '&shared=line') {
        // The line is still the chosen one, ready to tip, keep and share.
        await expect(
          page.locator('mark.qt-mark[data-state="chosen"]')
        ).toHaveText(line)
        await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
      } else await expect(chosenTick(page)).toHaveCount(0)
    })

  test(`${name}: opened again after reading on, it goes to the line`, async ({
    page,
  }) => {
    await open(page, query)
    await linesLoaded(page)
    await readOnFrom(page, line)
    await page.goto('about:blank')
    await open(page, query)
    await linesLoaded(page)
    await scrollQuiet(page)
    const top = await topOf(page, line)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(top).toBeLessThan(page.viewportSize()!.height * 0.6)
  })
}

/** The external page, as a page of the browser's history. */
const externalPage = (page: Page) =>
  page.route(EXTERNAL, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Ledgers</title><p>Elsewhere.</p>',
    })
  )

/** The page is here again and its line code too (`openedAnotherSince` came
 * before), and the scroll holds. */
async function linesBack(page: Page) {
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await linesLoaded(page)
  await scrollQuiet(page)
}

// The sheet has an entry of its own in the browser's history, and the reader
// reads on from it. Back leaves from it, and Forward comes to the entry below.
for (const way of ['a reload', 'Back and Forward'] as const)
  test(`a shared line's page: a reader who closed the Share sheet and read on is where they were after ${way}`, async ({
    page,
  }) => {
    await externalPage(page)
    await page.goto('https://example.org/ledgers')
    await open(page, '&shared=line')
    await linesLoaded(page)
    await scrollQuiet(page)
    await press(
      page,
      page
        .locator('.qt-read__dock')
        .getByRole('button', { name: 'Share', exact: true })
    )
    const sheet = page.getByRole('dialog', { name: 'Share this line' })
    await expect(sheet).toBeVisible()
    await sheetAtRest(sheet)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await readOnFrom(page, LINES.quote)
    const was = await offFromReadingLine(page)

    await openedAnotherSince(page)
    if (way === 'a reload') await page.reload()
    else {
      await page.evaluate(() => history.back())
      await page.waitForURL(EXTERNAL)
      await page.goForward()
    }
    await linesBack(page)
    await backAtPlace(page, was)
    expect(await topOf(page, LINES.quote)).toBeLessThan(0)
    await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
      LINES.quote
    )
  })

/** Where the page rests. WebKit can tell of the last pixels of a key's scroll
 * much later, with the next frame it draws: this draws frames until the page
 * stands still. */
const scrolledTo = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((done) => {
        let still = 0
        let last = window.scrollY
        const look = () => {
          still = window.scrollY === last ? still + 1 : 0
          last = window.scrollY
          if (still === 10) done(last)
          else requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      })
  )

/** The article in a tab of its own: no page of the browser's history is before
 * it. A line of it is chosen: the one of the address, or one tapped. */
async function inOwnTab(from: Page, query: string, baseURL: string) {
  const context = from.context()
  await context.route(VIDEO_HOST, (route) => route.abort())
  await from.route(EXTERNAL, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Ledgers</title><a target="_blank">Read</a>',
    })
  )
  await from.goto('https://example.org/ledgers')
  const [page] = await Promise.all([
    context.waitForEvent('page'),
    from.evaluate((href) => {
      const link = document.querySelector('a')!
      link.href = href
      link.click()
    }, `${baseURL}${ARTICLE_PATH}?run=${run}${query}`),
  ])
  await linesLoaded(page)
  await scrollQuiet(page)
  if (query.startsWith('#')) await tapLine(page, 'rarely remembers')
  return page
}

/** The Share sheet of the chosen line, open and at rest. */
async function lineSheet(page: Page) {
  await press(
    page,
    page
      .locator('.qt-read__dock')
      .getByRole('button', { name: 'Share', exact: true })
  )
  const sheet = page.getByRole('dialog', { name: 'Share this line' })
  await expect(sheet).toBeVisible()
  await sheetAtRest(sheet)
  return sheet
}

/** The browser's own Back, on this page, and the scroll it brings. */
async function stepBack(page: Page) {
  await page.evaluate(() => {
    addEventListener('popstate', () => {
      document.documentElement.dataset.stepped = ''
    })
    history.back()
  })
  await expect(page.locator('html[data-stepped]')).toBeAttached()
  await scrollQuiet(page)
}

// With no page before this one, Back from the closed sheet's entry leaves the
// reader on the page. The browser itself knows the paragraph of the second
// address, and Safari goes to it before it says that there was a step.
for (const { name, query } of [
  { name: "a shared line's page", query: '&shared=line' },
  { name: 'a link to a paragraph', query: '#s-2-0' },
]) {
  test(`${name} in a tab of its own: Back after the Share sheet was closed keeps the reader where they read on to`, async ({
    page: from,
    baseURL,
  }) => {
    const page = await inOwnTab(from, query, baseURL!)
    const sheet = await lineSheet(page)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await readOnFrom(page, LINES.quote)
    const was = await scrolledTo(page)
    await stepBack(page)
    expect(Math.abs((await scrolledTo(page)) - was)).toBeLessThan(2)
  })

  // The second sheet takes the entry of the first: Back closes it, and the
  // browser brings the scroll from before the first one.
  for (const reducedMotion of ['no-preference', 'reduce'] as const)
    test(`${name}, motion ${reducedMotion}: Back closes a second Share sheet and keeps the reader where they read on to`, async ({
      page: from,
      baseURL,
    }) => {
      const page = await inOwnTab(from, query, baseURL!)
      await page.emulateMedia({ reducedMotion })
      const first = await lineSheet(page)
      await page.keyboard.press('Escape')
      await expect(first).toBeHidden()
      await readOnFrom(page, LINES.quote)
      const was = await scrolledTo(page)
      const second = await lineSheet(page)
      await stepBack(page)
      await expect(second).toBeHidden()
      expect(Math.abs((await scrolledTo(page)) - was)).toBeLessThan(2)
    })
}

// The place holds for a moment after a load. The reader can leave it at once.
for (const way of ['a wheel', 'the focus, with no key'] as const)
  test(`after a reload, a reader who moves on at once with ${way} is not pulled back`, async ({
    page,
  }) => {
    await oneFont(page)
    await open(page, '&shared=line')
    await linesLoaded(page)
    await readOnFrom(page, LINES.quote)
    const was = await scrolledTo(page)
    await page.addInitScript((was) => {
      const look = () => {
        if (Math.abs(scrollY - was) > 2) return requestAnimationFrame(look)
        setTimeout(() => {
          document.documentElement.dataset.back = ''
        }, 100)
      }
      look()
    }, was)
    await page.reload()
    await page.locator('html[data-back]').waitFor({ state: 'attached' })
    if (way === 'a wheel') await page.mouse.wheel(0, -400)
    else await page.locator('.qt-read__writer').focus()
    await expect.poll(() => scrolledTo(page)).toBeLessThan(was - 200)
    await scrollQuiet(page, 1200)
    expect(await scrolledTo(page)).toBeLessThan(was - 200)
  })

/** Both loads in one font, so one scroll is one place. */
const oneFont = (page: Page) => page.route(/\.woff2/, (route) => route.abort())

for (const { name, query } of [
  ...NAMED,
  // The browser itself knows this one, and can go to it as a reload ends.
  { name: 'a link to a paragraph', query: '#s-2-0' },
])
  for (const way of ['a reload', 'Back'] as const)
    test(`${name}: after ${way}, a reader who read to the end is at the end`, async ({
      page,
    }) => {
      await oneFont(page)
      await open(page, query)
      await linesLoaded(page)
      await scrollQuiet(page)
      await page.keyboard.press('End')
      await scrollQuiet(page)
      const end = await scrolledTo(page)
      expect(end).toBeGreaterThan(1000)
      await openedAnotherSince(page)
      if (way === 'Back') {
        await externalPage(page)
        await page.goto('https://example.org/ledgers')
        await page.goBack()
      } else await page.reload()
      await linesBack(page)
      expect(Math.abs((await scrolledTo(page)) - end)).toBeLessThan(4)
    })

// The end counts as reached from one screen or so above it. A link that puts
// the reader there has not finished the article for them, nor has a small move
// up from it. The visit alone knows where they are.
for (const way of ['a reload', 'Back'] as const)
  test(`a link to the last sentence: after ${way}, a reader who went up a little is where they were, and their older place stays`, async ({
    page,
  }) => {
    await oneFont(page)
    await open(page)
    await linesLoaded(page)
    await readOnFrom(page, LINES.bus)
    const older = await savedPlace(page)
    const last = await page.evaluate(
      () => [...document.querySelectorAll('#read-body [id^="s-"]')].at(-1)!.id
    )
    const untouched = async () => {
      expect(await savedPlace(page)).toEqual(older)
      expect(await page.evaluate(() => document.cookie)).not.toContain(
        'qt_finished='
      )
    }

    await page.context().clearCookies()
    await open(page, `&from=link#${last}`)
    await linesLoaded(page)
    await scrollQuiet(page)
    const landed = await scrolledTo(page)
    await untouched()
    for (let step = 0; step < 12; step++) {
      if ((await scrolledTo(page)) <= landed - 100) break
      await page.keyboard.press('ArrowUp', { delay: 100 })
      await scrollQuiet(page, 200)
    }
    await scrollQuiet(page)
    const left = await scrolledTo(page)
    expect(left).toBeLessThanOrEqual(landed - 100)
    await untouched()

    await openedAnotherSince(page)
    if (way === 'Back') {
      await externalPage(page)
      await page.goto('https://example.org/ledgers')
      await page.goBack()
    } else await page.reload()
    await linesBack(page)
    expect(Math.abs((await scrolledTo(page)) - left)).toBeLessThan(4)
    await untouched()
  })

test('two links to one article, read on from both: Back is where the reader was on the first, and Forward on the second', async ({
  page,
}) => {
  await oneFont(page)
  await open(page, '&shared=line')
  await linesLoaded(page)
  await scrollQuiet(page)
  await readOnFrom(page, LINES.quote)
  const first = await scrolledTo(page)
  await open(page, '#s-3-1')
  await linesLoaded(page)
  await scrollQuiet(page)
  await readOnFrom(page, LINES.quote)
  await page.keyboard.press('PageDown')
  await scrollQuiet(page)
  const second = await scrolledTo(page)
  expect(second).toBeGreaterThan(first + 40)

  await openedAnotherSince(page)
  await page.goBack()
  await expect(page).toHaveURL(/shared=line/)
  await linesBack(page)
  expect(Math.abs((await scrolledTo(page)) - first)).toBeLessThan(4)
  await openedAnotherSince(page)
  await page.goForward()
  await expect(page).toHaveURL(/#s-3-1$/)
  await linesBack(page)
  expect(Math.abs((await scrolledTo(page)) - second)).toBeLessThan(4)
})

/** The text takes other room on every visit after `wider` is set. Both visits
 * have one font: the reading font can come on one of them only, and moves the
 * line by a row or two. */
const textWiderLater = async (page: Page) => {
  await oneFont(page)
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('wider')) return
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style')
      style.textContent = '#read-body { letter-spacing: 0.3em !important }'
      document.head.append(style)
    })
  })
}

/** Reloads, and lets the page finish loading only once its line code is there
 * and the scroll holds: a picture at its foot comes late. */
async function reloadedLate(page: Page) {
  let come = () => {}
  const late = new Promise<void>((done) => (come = done))
  await page.route('**/late-picture.png', async (route) => {
    await late
    await route.abort()
  })
  await page.addInitScript(() =>
    addEventListener('DOMContentLoaded', () => {
      const picture = new Image()
      picture.src = '/late-picture.png'
      document.body.append(picture)
    })
  )
  await openedAnotherSince(page)
  await page.reload({ waitUntil: 'commit' })
  // Not `linesLoaded`: a busy machine can take longer than its five seconds
  // from the first byte.
  await expect
    .poll(() => page.evaluate(() => document.cookie), { timeout: 15_000 })
    .toContain(OPENED_FIRST)
  await scrollQuiet(page)
  expect(await page.evaluate(() => document.readyState)).toBe('interactive')
  come()
  await page.waitForLoadState('load')
  await scrollQuiet(page)
}

test('a place in the text is the same after a reload with the text set another way, when the page has loaded after its code', async ({
  page,
}) => {
  await textWiderLater(page)
  await open(page)
  await linesLoaded(page)
  await readOnFrom(page, LINES.quote)
  const was = await offFromReadingLine(page)
  const from = await page.evaluate(() => window.scrollY)
  await page.evaluate(() => sessionStorage.setItem('wider', '1'))
  await reloadedLate(page)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(from + 60)
  expect(Math.abs((await offFromReadingLine(page)) - was)).toBeLessThan(4)
})

// Beside the video the saved sentence is the next one, and so it is anywhere
// along the video: how far off it was is the reader's place there. What stands
// above can take more room on one of two visits, as with the other font; here
// both visits have the same font, so that only the room added counts.
test('a place beside the video is the same part of it after a reload, with more room taken above it', async ({
  page,
}) => {
  await page.route(/\.woff2/, (route) => route.abort())
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('taller')) return
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style')
      style.textContent =
        '#read-body > p:first-of-type { padding-bottom: 80px }'
      document.head.append(style)
    })
  })
  await open(page, '&hold-lines')
  await mountLines(page)
  await linesLoaded(page)
  await asTheReader(page)
  await page.evaluate(() => {
    const video = document.querySelector('#read-body iframe')!
    const { top, height } = video.getBoundingClientRect()
    window.scrollBy({
      top: top + height / 2 - innerHeight / 3,
      behavior: 'instant',
    })
  })
  await placeHeld(page)
  const was = await offFromReadingLine(page)
  expect(was).toBeGreaterThan(60)
  const from = await page.evaluate(() => window.scrollY)
  await page.evaluate(() => sessionStorage.setItem('taller', '1'))
  await page.reload()
  await mountLines(page)
  await linesLoaded(page)
  await scrollQuiet(page)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(from + 60)
  expect(Math.abs((await offFromReadingLine(page)) - was)).toBeLessThan(4)
})

// Chromium lays the text out again in a font that came late as the page is
// left, and scrolls the page itself. The reader has not moved. WebKit does not
// scroll it here.
test('the place stays as the reader left it where the text is laid out again under them', async ({
  page,
}) => {
  await open(page, '&hold-lines')
  await mountLines(page)
  await linesLoaded(page)
  await readOnFrom(page, LINES.quote)
  const stored = () =>
    page.evaluate(() => {
      const [first] = JSON.parse(
        localStorage.getItem('quilltip:reading-progress:v1')!
      )
      const [second] = JSON.parse(
        localStorage.getItem('quilltip:reading-position:v2')!
      )
      return { first, at: second.at, gap: second.gap }
    })
  const before = await stored()
  const from = await page.evaluate(() => window.scrollY)
  await page.addStyleTag({
    content:
      '#read-body { letter-spacing: 0.3em !important } h1 { padding-bottom: 34px }',
  })
  await page.waitForTimeout(600)
  if (test.info().project.name.startsWith('chromium'))
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(from)
  expect(await stored()).toEqual(before)
  // The reader's next scroll counts again.
  await page.keyboard.press('ArrowDown')
  await expect.poll(stored).not.toEqual(before)
})

for (const { name, query, line } of NAMED) {
  const y = (page: Page) => page.evaluate(() => window.scrollY)
  /** The article again on the same history entry, its lines mounted. */
  const reload = async (page: Page) => {
    await page.reload()
    await expect(
      page.getByRole('heading', { level: 1, name: TITLE })
    ).toBeVisible()
    await mountLines(page)
    await linesLoaded(page)
    await scrollQuiet(page)
  }

  test(`${name}: reloaded before the reader moves, it is still at the line`, async ({
    page,
  }) => {
    await open(page, `&hold-lines${query}`)
    await mountLines(page)
    await linesLoaded(page)
    await scrollQuiet(page)
    await reload(page)
    const top = await topOf(page, line)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(top).toBeLessThan(page.viewportSize()!.height * 0.6)
  })

  // The reading font can come on one of the two visits only. Here the text
  // above the line takes many more rows on the second, at every width, so the
  // line stands lower in the page.
  test(`${name}: reloaded before the reader moves, with the text set another way, it is at the line and not at the old scroll`, async ({
    page,
  }) => {
    await textWiderLater(page)
    await open(page, `&hold-lines${query}`)
    await mountLines(page)
    await linesLoaded(page)
    await scrollQuiet(page)
    const landed = await topOf(page, line)
    const was = await y(page)
    await page.evaluate(() => sessionStorage.setItem('wider', '1'))
    await reload(page)
    expect((await y(page)) - was).toBeGreaterThan(60)
    expect(Math.abs((await topOf(page, line)) - landed)).toBeLessThan(4)
  })

  // Chromium goes to the old scroll once more as the page has loaded.
  test(`${name}: with the text set another way, it is at the line when the page has loaded after its code`, async ({
    page,
  }) => {
    await textWiderLater(page)
    await open(page, query)
    await linesLoaded(page)
    await scrollQuiet(page)
    const landed = await topOf(page, line)
    const was = await y(page)
    await page.evaluate(() => sessionStorage.setItem('wider', '1'))
    await reloadedLate(page)
    expect((await y(page)) - was).toBeGreaterThan(60)
    expect(Math.abs((await topOf(page, line)) - landed)).toBeLessThan(4)
    expect(await page.evaluate(() => history.scrollRestoration)).toBe('auto')
  })

  test(`${name}: a reader who went up above the line, or to the title, is there after a reload`, async ({
    page,
  }) => {
    await open(page, `&hold-lines${query}`)
    await mountLines(page)
    await linesLoaded(page)
    await scrollQuiet(page)
    const landed = await topOf(page, line)
    for (let step = 0; step < 12; step++) {
      if ((await topOf(page, line)) > landed + 100) break
      await page.keyboard.press('ArrowUp')
      await scrollQuiet(page, 200)
    }
    expect(await topOf(page, line)).toBeGreaterThan(landed + 60)
    await placeHeld(page)
    const was = await offFromReadingLine(page)
    await reload(page)
    await backAtPlace(page, was)
    expect(await topOf(page, line)).toBeGreaterThan(landed + 60)

    await page.keyboard.press('Home')
    await scrollQuiet(page, 300)
    expect(await y(page)).toBe(0)
    await reload(page)
    expect(await y(page)).toBe(0)
  })

  test(`${name}: it goes to the line over a place from an older visit, and a reload then keeps the new place`, async ({
    page,
  }) => {
    await open(page)
    await linesLoaded(page)
    await readOnFrom(page, line)
    await open(page, `&hold-lines${query}`)
    await mountLines(page)
    await linesLoaded(page)
    await scrollQuiet(page)
    const top = await topOf(page, line)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(top).toBeLessThan(page.viewportSize()!.height * 0.6)
    await readOnFrom(page, line)
    const was = await offFromReadingLine(page)
    await reload(page)
    await backAtPlace(page, was)
    expect(await topOf(page, line)).toBeLessThan(0)
  })

  test(`${name}: after a reload, a reader who scrolls before the page's code comes is not moved`, async ({
    page,
  }) => {
    await open(page, `&hold-lines${query}`)
    await mountLines(page)
    await linesLoaded(page)
    await readOnFrom(page, line)
    await page.reload()
    await page.waitForFunction(
      () => typeof window.mountReadFixtureLines === 'function'
    )
    await page.keyboard.press('PageDown')
    await scrollQuiet(page)
    const moved = await y(page)
    expect(moved).toBeGreaterThan(0)
    await page.evaluate(() => window.mountReadFixtureLines!())
    await linesLoaded(page)
    await page.waitForTimeout(400)
    expect(Math.abs((await y(page)) - moved)).toBeLessThan(4)
  })
}

test.describe('a reload by a reader who had gone up to the title', () => {
  /** On a link to a paragraph, up to the title, and the page again: its text
   * is there, its lines are not. `short`: the way up ended that many px below
   * the very top, as Home does in Safari's engine on a Mac. */
  async function reloadedAtTitle(page: Page, short = 0) {
    await open(page, '&hold-lines#s-3-0')
    await mountLines(page)
    await linesLoaded(page)
    await scrollQuiet(page)
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200)
    await page.keyboard.press('Home')
    await scrollQuiet(page)
    if (short) {
      await page.evaluate(
        (top) => window.scrollTo({ top, behavior: 'instant' }),
        short
      )
      await scrollQuiet(page)
    }
    const { scrollY, visits } = await page.evaluate(() => ({
      scrollY: window.scrollY,
      visits: JSON.parse(
        sessionStorage.getItem('quilltip:reading-visits:v1') ?? '[]'
      ) as { reader?: string }[],
    }))
    expect(scrollY).toBeLessThanOrEqual(AT_TOP_PX)
    expect(visits[0]?.reader).toBe('top')
    await page.reload()
    await page.waitForFunction(
      () => typeof window.mountReadFixtureLines === 'function'
    )
  }
  /** Safari can go to the address's paragraph by itself as a reload ends. */
  const toParagraph = (page: Page) =>
    page.evaluate(() => {
      document
        .getElementById('s-3-0')!
        .scrollIntoView({ block: 'start', behavior: 'instant' })
      return window.scrollY
    })

  for (const short of [0, 2])
    test(`it ends at the title where the browser went to the paragraph first${short ? `, from ${short} px below it` : ''}`, async ({
      page,
    }) => {
      await reloadedAtTitle(page, short)
      expect(await toParagraph(page)).toBeGreaterThan(200)
      await mountLines(page)
      await linesLoaded(page)
      await scrollQuiet(page)
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
    })

  for (const short of [0, 2])
    test(`it ends at the title where the browser goes to the paragraph as the page has loaded${short ? `, from ${short} px below it` : ''}`, async ({
      page,
    }) => {
      await reloadedAtTitle(page, short)
      await mountLines(page)
      await linesLoaded(page)
      expect(await toParagraph(page)).toBeGreaterThan(200)
      await page.evaluate(() => window.dispatchEvent(new Event('load')))
      await scrollQuiet(page)
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
    })

  test('it leaves alone a reader who reads on before the lines come', async ({
    page,
  }) => {
    await reloadedAtTitle(page)
    await page.keyboard.press('PageDown')
    await scrollQuiet(page)
    const at = await page.evaluate(() => window.scrollY)
    expect(at).toBeGreaterThan(200)
    await mountLines(page)
    await linesLoaded(page)
    await scrollQuiet(page)
    expect(
      Math.abs((await page.evaluate(() => window.scrollY)) - at)
    ).toBeLessThan(4)
  })
})

test('Back from a link inside the page returns to where the reader was', async ({
  page,
}) => {
  await open(page, '#s-1-1')
  await linesLoaded(page)
  await readOnFrom(page, LINES.bus)
  const left = await page.evaluate(() => window.scrollY)
  await page.evaluate(() => {
    location.hash = '#s-3-1'
  })
  await scrollQuiet(page)
  const top = await topOf(page, LINES.quote)
  expect(top).toBeGreaterThanOrEqual(0)
  expect(top).toBeLessThan(page.viewportSize()!.height * 0.6)
  await page.goBack()
  await scrollQuiet(page)
  expect(
    Math.abs((await page.evaluate(() => window.scrollY)) - left)
  ).toBeLessThan(4)
})

test('Back from links inside the page, twice in a row, returns each time to where the reader was', async ({
  page,
}) => {
  await open(page)
  await linesLoaded(page)
  const at = () => page.evaluate(() => window.scrollY)
  for (const [line, hash] of [
    [LINES.bus, '#s-9-0'],
    [LINES.quote, '#s-1-1'],
  ] as const) {
    await readOnFrom(page, line)
    const left = await at()
    await page.evaluate((to) => {
      location.hash = to
    }, hash)
    await expect.poll(at).not.toBe(left)
    await scrollQuiet(page)
    expect(Math.abs((await at()) - left)).toBeGreaterThan(100)
    await page.goBack()
    await scrollQuiet(page)
    expect(Math.abs((await at()) - left)).toBeLessThan(4)
  }
})

test('a failed tip says nothing was charged and takes focus', async ({
  page,
}) => {
  await open(page, '&pay=failed')
  await press(page, tipButton(page))
  const note = page
    .locator('.qt-tip__note')
    .filter({ hasText: 'You have reached today’s tipping limit.' })
  await expect(note).toBeVisible()
  await expect(note).toBeFocused()
  await expect(note).toContainText('You were not charged.')
  // One way on. The same tip would meet the same limit, so it is not Try
  // again, and leaving it sends nothing.
  await pastTheResult(page)
  await press(
    page,
    page.locator('.qt-read__dock').getByRole('button', { name: 'Keep reading' })
  )
  // Today's limit holds for the next line too: the bar says it where the tip
  // was, offers no amount and takes no press, so it is not met twice.
  const spent = 'You have reached today’s tipping limit'
  await expect(barButton(page)).toHaveAccessibleName(spent)
  await expect(barButton(page)).toHaveAttribute('aria-disabled', 'true')
  await tapLine(page, 'person next to')
  await expect(barButton(page)).toHaveAccessibleName(spent)
  await barButton(page).click({ force: true })
  expect((await server(page)).requests).toBe(0)
  // Nothing of it is kept past the page: after a reload the tip is offered
  // again, and the answer is the server's own.
  await page.reload()
  await expect(tipButton(page)).toHaveAccessibleName(/^Tip /)
  await expect(tipButton(page)).not.toHaveAttribute('aria-disabled', 'true')
  await press(page, tipButton(page))
  await expect(note).toBeVisible()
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
  await pastTheResult(page)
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

/** How many tips the page has sent, accepted or refused: the fixture asks
 * the server once for each (`/api/wait` for a tip it refuses). */
function countSends(page: Page) {
  let sends = 0
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (
      pathname === '/api/wait' ||
      (pathname === '/api/tips' && request.method() === 'POST')
    )
      sends++
  })
  return () => sends
}
/** The page's clock stands and goes on in steps, so that a press comes at
 * its time on any machine. `now`: the page's clock. `until`: on to that
 * time. `comes`: on in small steps until the check holds. */
async function steppedClock(page: Page) {
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  const now = () => page.evaluate(() => performance.now())
  return {
    now,
    until: async (at: number) => {
      const left = at - (await now())
      if (left > 0) await page.clock.runFor(left)
    },
    comes: (what: () => Promise<void>) =>
      expect(async () => {
        await page.clock.runFor(5)
        await what()
      }).toPass({ intervals: [20], timeout: 15_000 }),
  }
}
/** The middle of what is drawn there. */
async function middleOf(target: Locator) {
  const box = (await target.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
/** A tap (touch) or a click (mouse) on that point, wherever the page has
 * what under it. */
const pointAtPlace = (page: Page, { x, y }: { x: number; y: number }) =>
  touch(page) ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)

// A refusal whose button only leaves it. A press on "Keep reading" is taken
// from 500 ms after the refusal. The tip button then stands in its place,
// and takes no press for a full second from the leave: the second tap of a
// double tap, or a second Space, is no tip. With the leave 1,100 ms after
// the refusal and the second press 200 ms later, releases 75 and 76 send a
// second request.
for (const code of ['TAB_TIP_PENDING', 'TAB_GIFT_TOPPING_UP'] as const)
  for (const how of ['a pointer', 'Space'] as const)
    for (const [leave, again] of [
      [600, 120],
      [1_100, 200],
    ] as const)
      test(`${code}: "Keep reading" pressed by ${how} ${leave} ms after the refusal, and the same place again ${again} ms later: the refusal goes, no second request leaves, and a press after the full second is one`, async ({
        page,
      }) => {
        const sends = countSends(page)
        await page.clock.install()
        await open(page, `&pay=failed&code=${code}`)
        await settled(page)
        const clock = await steppedClock(page)
        const dock = page.locator('.qt-read__dock')
        const keep = dock.getByRole('button', { name: 'Keep reading' })
        await pointAtPlace(page, await middleOf(tipButton(page)))
        await clock.comes(async () => expect(await keep.isVisible()).toBe(true))
        // At most one step after the refusal was drawn.
        const refused = await clock.now()
        expect(sends()).toBe(1)
        // A frame that is drawn late must not count as time of the hold:
        // this wait is the machine's, and the page's clock stands.
        await page.waitForTimeout(100)
        await clock.until(refused + leave)
        const place = await middleOf(keep)
        if (how === 'Space') {
          await keep.focus()
          await page.keyboard.press('Space')
        } else await pointAtPlace(page, place)
        const left = await clock.now()
        await expect(keep).toHaveCount(0)
        const button = tipButton(page)
        await expect(button).toHaveAccessibleName(/^Tip Tomás/)
        await expect(button).not.toHaveAttribute('aria-disabled', 'true')

        // The same place again: the button that sends stands there now.
        await clock.until(left + again)
        if (how === 'Space') {
          await expect(button).toBeFocused()
          await page.keyboard.press('Space')
        } else {
          const box = (await button.boundingBox())!
          expect(
            place.x >= box.x &&
              place.x <= box.x + box.width &&
              place.y >= box.y &&
              place.y <= box.y + box.height,
            `The tip button stands at ${JSON.stringify(box)}, and the first press was at ${JSON.stringify(place)}`
          ).toBe(true)
          await pointAtPlace(page, place)
        }
        await clock.until(left + again + 400)
        expect(sends()).toBe(1)
        await expect(button).toHaveAccessibleName(/^Tip Tomás/)
        await expect(keep).toHaveCount(0)

        // Past the full second, one press is one more tip.
        await clock.until(left + SELF_CLOSE_HOLD_MS + 105)
        if (how === 'Space') await page.keyboard.press('Space')
        else await pointAtPlace(page, await middleOf(button))
        await clock.comes(async () => expect(sends()).toBe(2))
        await page.clock.runFor(1_000)
        expect(sends()).toBe(2)
      })

/**
 * What each press meets, read from the browser's own events before any guard
 * of the page can stop them: call it before the page opens. The two can
 * differ. WebKit clicks a control that stands within some 15 px of the
 * finger, and a sheet can slide under it: the finger goes down on the panel,
 * and the click comes to a button beside it.
 */
async function notePresses(page: Page) {
  await page.addInitScript(() => {
    const noted: Record<string, string> = {}
    ;(window as { pressMet?: Record<string, string> }).pressMet = noted
    const met = (at: EventTarget | null) => {
      const sheet = at instanceof Element ? at.closest('dialog') : null
      if (!sheet || !(at instanceof Element)) return 'the page'
      if (at === sheet) return 'the scrim'
      const control = at.closest('button, a, input')
      if (!control) return 'the sheet'
      const name = control.getAttribute('aria-label') ?? control.textContent
      return `"${name?.trim()}" in the sheet`
    }
    for (const kind of ['pointerdown', 'click'])
      window.addEventListener(
        kind,
        (event) => (noted[kind] = met(event.target)),
        true
      )
  })
  return {
    forget: () =>
      page.evaluate(() => {
        const { pressMet } = window as { pressMet?: Record<string, string> }
        for (const kind of Object.keys(pressMet!)) delete pressMet![kind]
      }),
    last: () =>
      page.evaluate(() => {
        const { pressMet } = window as { pressMet?: Record<string, string> }
        const { pointerdown: down = 'nothing', click = 'nothing' } = pressMet!
        return { down, click }
      }),
  }
}

// A refusal whose button opens a way to money keeps the full second. Its
// press then opens a sheet over the bar. The second tap of a double tap
// comes in the same place: onto the sheet's scrim (the bar is outside the
// panel on a wide screen, and under a panel that still slides in on a
// phone), into the sheet, or onto the bar before the sheet is drawn. A press
// on the scrim closes a sheet, as Escape does, but not the second press of
// the double press that opened it (`secondOfDoublePress`). Nor does a button
// in the sheet take it (`useSettlingPresses`). Whatever the tap meets, the
// sheet stays, no second sheet opens and no tip leaves. Only the sheet's own
// Close, which slides past the finger, still closes it at once. A later
// press on the scrim is one of its own and closes the sheet. An account a
// wallet funds.
for (const [code, words] of [
  ['TAB_OVER_BALANCE', 'Add money'],
  ['TAB_KEY_EXPIRED', 'Set it up'],
  ['TAB_OVER_KEY_LIMIT', 'Set it up'],
] as const)
  for (const again of [120, 300])
    test(`${code}: "${words}" pressed after its full second, and the same place again ${again} ms later: the sheet stays open, no second sheet opens, and no tip leaves`, async ({
      page,
    }, info) => {
      const sends = countSends(page)
      const presses = await notePresses(page)
      await page.clock.install()
      await open(page, `&pay=failed&code=${code}`)
      await settled(page)
      const clock = await steppedClock(page)
      const dock = page.locator('.qt-read__dock')
      const way = dock.getByRole('button', { name: words })
      const sheets = page.getByRole('dialog')
      await pointAtPlace(page, await middleOf(tipButton(page)))
      await clock.comes(async () => expect(await way.isVisible()).toBe(true))
      const refused = await clock.now()
      expect(sends()).toBe(1)
      await expect(sheets).toHaveCount(0)
      await page.waitForTimeout(100)
      await clock.until(refused + SELF_CLOSE_HOLD_MS + 105)
      const place = await middleOf(way)
      await pointAtPlace(page, place)
      const pressed = await clock.now()

      await clock.until(pressed + again)
      await presses.forget()
      await pointAtPlace(page, place)
      // Past every hold of the bar and of the sheet.
      let most = await sheets.count()
      for (let step = 0; step < 15; step++) {
        await page.clock.runFor(100)
        most = Math.max(most, await sheets.count())
      }
      // Read only now: an engine can make a tap's click after the tap itself.
      const { down, click } = await presses.last()
      const met = `the second tap met ${down}, its click ${click}`
      info.annotations.push({ type: 'the second tap', description: met })
      // For a reader of the log: which of the ways below this run took.
      console.log(`${met}: ${info.project.name}, ${words}, ${again} ms`)
      expect(down).not.toBe('nothing')
      // The money first: one refused attempt, and nothing at the server.
      expect(sends()).toBe(1)
      expect((await server(page)).requests).toBe(0)
      // Never two sheets on the way.
      expect(most).toBeLessThanOrEqual(1)
      if (click !== '"Close" in the sheet') {
        // On the scrim too: the second press of a double press closes nothing.
        await expect(sheets, met).toHaveCount(1)
        await expect(sheets).toBeVisible()
        if (words === 'Set it up')
          // Its one button would set this device up and close the sheet.
          await expect(
            sheets.getByRole('button', { name: 'Back to your tip' })
          ).toBeVisible()
      }
      // Still so after the sheet's own checks.
      expect(sends()).toBe(1)
      if (down !== 'the scrim') return

      // The same place again, well past the time of a double press. On a phone
      // the panel can have come to rest over it: then no scrim is there.
      const scrim = await page.evaluate(({ x, y }) => {
        const at = document.elementFromPoint(x, y)
        return at !== null && at === at.closest('dialog')
      }, place)
      console.log(
        `a later press on the scrim: ${scrim}, ${info.project.name}, ${words}, ${again} ms`
      )
      if (!scrim) return
      await pointAtPlace(page, place)
      for (let step = 0; step < 15; step++) await page.clock.runFor(100)
      // The reader is back at the bar, with the usual button.
      await expect(sheets).toHaveCount(0)
      await expect(tipButton(page)).toHaveAccessibleName(/^Tip Tomás/)
      expect(sends()).toBe(1)
      expect((await server(page)).requests).toBe(0)
    })

// More than this device's approval has left. The wallet's new approval sends
// no tip: the tip is the reader's next press, on the same line, of the same
// amount. An account a wallet funds.
for (const how of ['a pointer', 'the keyboard'] as const)
  test(`a tip above what the approval has left, by ${how}: a new approval, 11 seconds with nothing sent, then one press is one tip`, async ({
    page,
  }) => {
    test.skip(
      how === 'the keyboard' && touch(page),
      'a phone has no keyboard for this'
    )
    const sends = countSends(page)
    await page.clock.install()
    await open(page, '&pay=failed&code=TAB_OVER_KEY_LIMIT')
    await tapLine(page, 'person next to')
    const line = page.locator('mark.qt-mark[data-state="chosen"]')
    await expect(line).toHaveText(LINES.gate)
    const dock = page.locator('.qt-read__dock')
    const takes = async (target: Locator) => {
      if (how === 'a pointer') return press(page, target)
      await target.focus()
      await page.keyboard.press('Enter')
    }
    await press(page, dock.getByText('$2', { exact: true }))
    await expect(tipButton(page)).toHaveAccessibleName('Tip this line $2')
    await tipTakesAPress(page)
    await takes(tipButton(page))
    const way = dock.getByRole('button', { name: 'Set it up' })
    await expect(way).toBeVisible()
    await expect(dock.locator('.qt-tip__note')).toHaveText(
      '$2 is above your limit. You were not charged.'
    )
    expect(sends()).toBe(1)
    await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 100)
    await takes(way)
    const sheet = page.getByRole('dialog', { name: 'Quick tips' })
    await expect(sheet).toBeVisible()
    expect(
      JSON.parse(
        (await sheet
          .locator('[data-fixture="quick-tips"]')
          .getAttribute('data-props'))!
      )
    ).toMatchObject({
      need: { cents: 200 },
      verb: 'renew',
      limitReached: true,
    })
    // Past the time in which a new sheet takes no pointer's press.
    await page.waitForTimeout(SETTLE_MS + 100)
    await takes(sheet.getByRole('button', { name: 'Back to your tip' }))
    await expect(sheet).toBeHidden()

    for (let second = 0; second < 11; second++) await page.clock.runFor(1_000)
    expect(sends()).toBe(1)
    expect((await server(page)).requests).toBe(0)
    await expect(line).toHaveText(LINES.gate)
    await expect(tipButton(page)).toHaveAccessibleName('Tip this line $2')

    await takes(tipButton(page))
    await expect(receiptIn(page)).toBeVisible()
    for (let second = 0; second < 5; second++) await page.clock.runFor(1_000)
    expect(sends()).toBe(2)
    expect((await server(page)).accepted).toMatchObject([
      { cents: 200, target: { passage: { text: LINES.gate } } },
    ])
  })

test('a tip above what the approval has left, and the sheet closed with no approval: the amounts take a press again, and nothing is sent', async ({
  page,
}) => {
  const sends = countSends(page)
  await page.clock.install()
  await open(page, '&pay=failed&code=TAB_OVER_KEY_LIMIT')
  const dock = page.locator('.qt-read__dock')
  await tipTakesAPress(page)
  await press(page, tipButton(page))
  const way = dock.getByRole('button', { name: 'Set it up' })
  await expect(way).toBeVisible()
  await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 100)
  await press(page, way)
  const sheet = page.getByRole('dialog', { name: 'Quick tips' })
  await expect(sheet).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  for (let second = 0; second < 11; second++) await page.clock.runFor(1_000)
  expect(sends()).toBe(1)
  await press(page, dock.getByText('$2', { exact: true }))
  await expect(tipButton(page)).toHaveAccessibleName(/\$2$/)
  expect(sends()).toBe(1)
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
 * height, and the button takes no press. */
async function offStaysSteady(page: Page) {
  const dock = page.locator('.qt-read__dock')
  const off = dock.locator('[data-row="stopped"]')
  const height = async () => Math.round((await dock.boundingBox())!.height)
  const before = await height()
  await tapLine(page, 'person next to')
  await expect(dock.getByRole('button', { name: /^Keep/ })).toBeVisible()
  await expect(off).toBeVisible()
  await expect(tipButton(page)).toHaveAttribute('aria-disabled', 'true')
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
      // A cut hides a line or part of one. One pixel is rounding: three
      // lines of 18.75 px stand in a box of 56 px.
      cut: el.scrollHeight - el.clientHeight > 1,
    }
  })
  const shortWords = [TIP_FINAL_REFUSAL_SHORT, PRICE_PAUSE_WORDS]
  if (shortWords.includes((await off.textContent()) ?? ''))
    expect(lines).toBeLessThanOrEqual(2)
  expect(cut).toBe(false)
}

test('the price pause found on load: why, on its own row; the button says the pause and takes no press', async ({
  page,
}) => {
  await open(page, '&pay=price-paused')
  const dock = page.locator('.qt-read__dock')
  // Nothing about sending before a press; beside the balance figure, the
  // price it is drawn at, in Balance's words. The figure is the caption,
  // a part that loads once the reader is signed in: here, this reader has
  // a balance.
  const off = dock.locator('[data-row="stopped"]')
  await expect(dock.locator('.qt-balance-caption')).toHaveCount(1)
  await expect(off).toHaveText(`${PRICE_PAUSE_WORDS} ${PRICE_PAUSE_FIGURE}`)
  await expect(off).not.toContainText('Nothing was sent')
  const button = tipButton(page)
  await expect(button).toHaveAccessibleName('Tipping is paused')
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
  await expect(tipButton(page)).toHaveAccessibleName('Tipping is paused')
  await offStaysSteady(page)
})

test('a failure with a code of no known meaning is being checked: no Try again, no "not charged", lines still free', async ({
  page,
}) => {
  await open(page, '&pay=failed-unknown')
  await press(page, tipButton(page))
  const dock = page.locator('.qt-read__dock')
  await expect(dock).toContainText('Checking this tip')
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
  await linesLoaded(page)
  // The middle of the article: a place is kept between 3% and 95% read. The
  // scroll is the reader's own: with no input before it, the page takes it for
  // the browser's where the font lays the text out again at that moment.
  await page.evaluate(() => dispatchEvent(new WheelEvent('wheel')))
  await pointAt(page, 'Ten to the school')
  await placeHeld(page)
  const before = await page.evaluate(() => window.scrollY)
  expect(before).toBeGreaterThan(400)
  const was = await offFromReadingLine(page)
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
  // The saved sentence is at the reading line (a third down) as it was,
  // whatever the text above it does.
  await backAtPlace(page, was)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(400)
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(1)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
})

/** A finger that rests on the page while it loads: a few px, no reading. */
async function nudge(page: Page) {
  const { width, height } = page.viewportSize()!
  const at = () => page.evaluate(() => window.scrollY)
  const from = await at()
  await page.mouse.move(width / 2, height / 2)
  await page.mouse.wheel(0, 6)
  await expect.poll(at).toBeGreaterThan(from)
  await scrollQuiet(page)
  expect(await at()).toBeLessThan(from + 20)
}

/** Opens the article with its lines still loading, and reads one page on. */
async function readOnBeforeLines(page: Page, query = '') {
  await open(page, `&hold-lines${query}`)
  await page.waitForFunction(
    () => typeof window.mountReadFixtureLines === 'function'
  )
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await page.keyboard.press('PageDown')
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(0)
  await scrollQuiet(page)
  return page.evaluate(() => window.scrollY)
}
/** When the place was saved, and how much was read; null with no place. */
const savedPlace = (page: Page) =>
  page.evaluate(() => {
    const [place] = JSON.parse(
      localStorage.getItem('quilltip:reading-position:v2') ?? '[]'
    ) as { updatedAt: number; percent: number }[]
    return place ? { when: place.updatedAt, read: place.percent } : null
  })

const textHeight = (page: Page) =>
  page.evaluate(
    () => document.getElementById('read-body')!.getBoundingClientRect().height
  )

/** Waits until the text keeps its height, and gives it. */
async function textAtRest(page: Page) {
  let height = 0
  await expect
    .poll(
      async () => {
        const last = height
        height = await textHeight(page)
        return height === last
      },
      { intervals: [300] }
    )
    .toBe(true)
  return height
}

// Find in page, Tab to a link further down, a click on the scroll bar's track:
// one jump, and no wheel, finger or scroll key before it.
test('a jump that no input told of is kept as the place, on a page at rest', async ({
  page,
}) => {
  await open(page)
  await linesLoaded(page)
  const height = await textAtRest(page)
  expect(await savedPlace(page)).toBeNull()
  await pointAt(page, 'Ten to the school')
  await settled(page)
  expect(
    Math.abs((await textHeight(page)) - height),
    'the text was at rest as the page jumped'
  ).toBeLessThanOrEqual(1)
  await placeHeld(page)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(400)
  expect(await offFromReadingLine(page)).toBeLessThan(60)
})

// The same jump in the frame where the text takes a little other room, as a
// font or a picture that comes late does to it. The jump is far longer than
// that room, so it is the reader's.
test('Tab to a link further down is kept as the place, where the text takes other room in that frame', async ({
  page,
}) => {
  await open(page)
  await linesLoaded(page)
  const height = await textAtRest(page)
  expect(await savedPlace(page)).toBeNull()
  const link = externalLink(page)
  // The text is the stop before its first link.
  await page
    .locator('#read-body')
    .evaluate((text) => text.focus({ preventScroll: true }))
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await link.evaluate((stop) => {
    stop.addEventListener(
      'focus',
      () => {
        document.querySelector<HTMLElement>(
          '#read-body > p'
        )!.style.paddingBottom = '12px'
      },
      { once: true }
    )
    addEventListener(
      'scroll',
      () => {
        const text = document.getElementById('read-body')!
        text.dataset.jumpedAt = String(text.getBoundingClientRect().height)
      },
      { once: true }
    )
  })
  await page.keyboard.press(tabKey(page))
  await expect(link).toBeFocused()
  await settled(page)
  const jumpedAt = await page
    .locator('#read-body')
    .evaluate((text) => Number(text.dataset.jumpedAt))
  expect(
    Math.round(jumpedAt - height),
    'the text took its new room before the page said that it had jumped'
  ).toBe(12)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(400)
  await placeHeld(page)
  const was = await offFromReadingLine(page)
  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await backAtPlace(page, was)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(400)
})

test('a reader who scrolls before the lines load, and no more, comes back to that place', async ({
  page,
}) => {
  const left = await readOnBeforeLines(page)
  expect(await savedPlace(page)).toBeNull()
  await page.evaluate(() => window.mountReadFixtureLines!())
  await expect.poll(() => savedPlace(page)).not.toBeNull()
  expect(await page.evaluate(() => window.scrollY)).toBe(left)
  const was = await offFromReadingLine(page)
  await open(page)
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(1)
  await backAtPlace(page, was)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
})

test('a returning reader who scrolls before the lines load stays where they are, and keeps the old place until they scroll again', async ({
  page,
}) => {
  await open(page)
  await linesLoaded(page)
  await asTheReader(page)
  await pointAt(page, 'Read about the ledger tradition')
  await placeHeld(page)
  const old = (await savedPlace(page))!
  await page.context().clearCookies()
  const now = await readOnBeforeLines(page)
  await page.evaluate(() => window.mountReadFixtureLines!())
  await linesLoaded(page)
  await scrollQuiet(page)
  expect(await page.evaluate(() => window.scrollY)).toBe(now)
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(0)
  expect(await savedPlace(page)).toEqual(old)
  // Reading on from here is the new place.
  await page.keyboard.press('ArrowDown')
  await expect
    .poll(async () => (await savedPlace(page))!.when)
    .toBeGreaterThan(old.when)
  expect((await savedPlace(page))!.read).toBeLessThan(old.read)
})

/** Whether these words of the text are on the screen, whole. */
const wordsInView = (page: Page, words: string) =>
  page.evaluate((needle) => {
    const body = document.getElementById('read-body')!
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(needle)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + needle.length)
      const { top, bottom } = range.getBoundingClientRect()
      return top >= 0 && bottom <= innerHeight
    }
    throw new Error(`"${needle}" is not in the text`)
  }, words)

test('an address that names words opens at them for a reader with a place, and the place stays kept', async ({
  page,
}) => {
  await open(page)
  await linesLoaded(page)
  await page.evaluate(() => dispatchEvent(new WheelEvent('wheel')))
  await pointAt(page, 'Read about the ledger tradition')
  await placeHeld(page)
  const old = (await savedPlace(page))!
  // As a browser's own "Copy link to highlight" makes it: the page is not told
  // of this part of its address. The text is there before the page's code, as
  // the server sends it, and the browser goes to the words.
  await open(
    page,
    `&hold-lines&words=1#:~:text=${encodeURIComponent(LINES.quote)}`
  )
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(AT_TOP_PX)
  await scrollQuiet(page)
  const at = await page.evaluate(() => window.scrollY)
  expect(await wordsInView(page, LINES.quote)).toBe(true)
  await page.evaluate(() => window.mountReadFixtureLines!())
  await linesLoaded(page)
  await scrollQuiet(page)
  expect(await page.evaluate(() => window.scrollY)).toBe(at)
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(0)
  expect(await savedPlace(page)).toEqual(old)
  // With no words in the address, the reader goes back to the place.
  await open(page)
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(1)
  expect(await wordsInView(page, LINES.quote)).toBe(false)
})

test('a returning reader who only nudges the page before the lines load still goes to their place', async ({
  page,
}) => {
  await open(page)
  await linesLoaded(page)
  await asTheReader(page)
  await pointAt(page, 'Read about the ledger tradition')
  await placeHeld(page)
  const old = (await savedPlace(page))!
  const was = await offFromReadingLine(page)
  await open(page, '&hold-lines')
  await page.waitForFunction(
    () => typeof window.mountReadFixtureLines === 'function'
  )
  await nudge(page)
  await page.evaluate(() => window.mountReadFixtureLines!())
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(1)
  await backAtPlace(page, was)
  await placeHeld(page)
  expect(Math.abs((await savedPlace(page))!.read - old.read)).toBeLessThan(0.1)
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
  await linesLoaded(page)
  // Midway down: the link's paragraph, as a reader reaches it.
  await asTheReader(page)
  await pointAt(page, 'Read about the ledger tradition')
  await placeHeld(page)
  const before = await page.evaluate(() => window.scrollY)
  expect(before).toBeGreaterThan(400)
  const was = await offFromReadingLine(page)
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
  await backAtPlace(page, was)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(400)
  // Back is a return, not a choice: nothing chosen, nothing sent.
  await expect(chosenTick(page)).toHaveCount(0)
  expect((await server(page)).requests).toBe(0)
})

test('a page shown again from the back-forward cache keeps the reader where they were', async ({
  page,
}) => {
  await open(page)
  await linesLoaded(page)
  await asTheReader(page)
  await pointAt(page, 'Read about the ledger tradition')
  await placeHeld(page)
  const place = () =>
    page.evaluate(() => ({
      scroll: window.scrollY,
      saved: localStorage.getItem('quilltip:reading-position:v2'),
    }))
  const before = await place()
  // The suite's engines never keep the article in the cache, so the event
  // the cache sends is fired here.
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
  const row = (await page.locator('.qt-read__top').boundingBox())!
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
    await expect(link.locator('.qt-tip__amount')).toBeVisible()
    // The words are cut only when the button has no room left for them,
    // whatever the font's width: the free space goes to the words.
    const words = await link.evaluate((button) => {
      const words = button.querySelector<HTMLElement>('.qt-tip__words')!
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
    const balance = (await page.locator('.qt-read__top').boundingBox())!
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
  await expect(receiptIn(page)).toBeVisible()
  // The receipt carries it, and the next load shows it again.
  await expect(receiptIn(page)).toContainText(
    'Practice money on testnet, no cash value.'
  )
  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await expect(barButton(page)).toBeVisible()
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
  await expect(receiptIn(page)).toBeVisible()
  // The receipt carries it, and the bar under it is out of sight: the
  // screen says it once.
  await expect(receiptIn(page)).toContainText('on testnet')
  await expect(line).toBeHidden()
  await expect(page.getByText(/testnet/).filter({ visible: true })).toHaveCount(
    1
  )
  // Let go: the bar says it again.
  await page.keyboard.press('Escape')
  await tapLine(page, 'rarely remembers')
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
          // Words in a line of text reach further than they are drawn.
          const reach = getComputedStyle(el, '::before')
          const more = (edge: string) =>
            reach.position === 'absolute' ? -parseFloat(edge) || 0 : 0
          return {
            name: el.textContent || el.getAttribute('aria-label'),
            w: r.width + more(reach.left) + more(reach.right),
            h: r.height + more(reach.top) + more(reach.bottom),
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

test('the line tipped is the line pressed, even if another is tapped while sending', async ({
  page,
}) => {
  await open(page)
  await page.request.post(`/api/hold?run=${run}`)
  await tapLine(page, 'person next to')
  await press(page, tipButton(page))
  const status = barButton(page)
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
  await expect(receiptIn(page)).toBeVisible()
  const { accepted } = await server(page)
  expect(accepted.map((tip) => tip.target.passage?.text)).toEqual([LINES.gate])
  // The mark is on the line the server booked, and the receipt shares it. The mark is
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
  await expect(shareLine(receiptIn(page))).toBeVisible()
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
  await expect(receiptIn(page)).toBeVisible()
  await page.waitForTimeout(500)
  expect((await server(page)).requests).toBe(1)

  // Held Enter on a tip: the key repeats while its receipt takes focus.
  await page.keyboard.press('Escape')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await pastTheResult(page)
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

test('a double tap on Tip sends one tip, and its second tap opens nothing', async ({
  page,
}) => {
  test.skip(!touch(page), 'Touch taps on the phone')
  await open(page)
  await expect(tipButton(page)).not.toHaveAttribute('data-early-tip')
  await settled(page)
  const box = (await tipButton(page).boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.touchscreen.tap(x, y)
  await page.waitForTimeout(120)
  await page.touchscreen.tap(x, y)
  await expect(receiptIn(page)).toBeVisible()
  await page.waitForTimeout(600)
  await expect(receiptIn(page)).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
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
  const cursor = page.locator('mark.qt-read__cursor')
  // The code that reads the keys comes after the page: a key before it only
  // scrolls.
  await expect(async () => {
    await page.keyboard.press('ArrowDown')
    await expect(cursor).toBeVisible({ timeout: 1000 })
  }).toPass()
  await expect(cursor).toHaveText(LINES.opening)
  await page.keyboard.press('ArrowDown')
  await expect(cursor).toHaveText(LINES.green)
  await page.keyboard.press('Enter')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  expect((await server(page)).requests).toBe(0)
  await page.keyboard.press('Escape')
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
})

test("a shared line's Keep and Share are reached with Tab alone, and Share gets the focus back", async ({
  page,
}) => {
  test.skip(touch(page), 'Keyboard on the desktop projects')
  await open(page, '&shared=line')
  const dock = page.locator('.qt-read__dock')
  const keep = dock.getByRole('button', { name: 'Keep this line' })
  const share = dock.getByRole('button', { name: 'Share', exact: true })
  await expect(share).toBeVisible()
  // Safari on a Mac stops only at a button that says it is a stop. Another
  // engine can stop at every button, so the page is asked as well.
  await expect(keep).toHaveAttribute('tabindex', '0')
  await expect(share).toHaveAttribute('tabindex', '0')
  await page.locator('#read-body').focus()
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    if (await keep.evaluate((el) => el === document.activeElement)) break
  }
  await expect(keep).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(share).toBeFocused()
  await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Share this line' })
  await expect(sheet).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(share).toBeFocused()
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.quote
  )
})

test('kept lines come back on open, and ?highlight= lands on one with nothing chosen', async ({
  page,
}) => {
  await open(page, '&kept=1&highlight=hk1')
  const kept = page.locator('mark.qt-mark[data-state="kept"]')
  await expect(kept).toHaveText(LINES.quote)
  // A mark drawn again between the look and the measure is off the page,
  // and measures 0.
  await expect
    .poll(() =>
      kept.evaluate((el) => {
        if (!el.isConnected) return 'drawn again'
        const { top } = el.getBoundingClientRect()
        return top > 0 && top < innerHeight * 0.6 ? 'in view' : `top ${top}`
      })
    )
    .toBe('in view')
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(1)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  // Choosing the kept line shows it as kept; Keep would not add it again.
  await tapLine(page, 'rarely remembers')
  await expect(page.locator('.qt-read__dock .qt-keep')).toHaveAttribute(
    'aria-pressed',
    'true'
  )
})

test('?highlight= marks the kept line, and leaves a reader who already read on where they are', async ({
  page,
}) => {
  await open(page)
  await linesLoaded(page)
  await asTheReader(page)
  await pointAt(page, 'Read about the ledger tradition')
  await placeHeld(page)
  const old = await savedPlace(page)
  const now = await readOnBeforeLines(page, '&kept=1&highlight=hk1')
  await page.evaluate(() => window.mountReadFixtureLines!())
  await expect(page.locator('mark.qt-mark[data-state="kept"]')).toHaveText(
    LINES.quote
  )
  await expect(page.locator('.qt-read__tick[data-kind="place"]')).toHaveCount(1)
  await scrollQuiet(page)
  expect(await page.evaluate(() => window.scrollY)).toBe(now)
  // Their older place in the article is kept too.
  expect(await savedPlace(page)).toEqual(old)
})

/** From here on the fonts wait until the answer is called, and the text takes
 * them whenever they come: always after the page has placed its line. With
 * `taken` false it keeps the font it was first drawn in, as it does live. */
async function holdFonts(page: Page, taken = true): Promise<() => void> {
  let send = () => {}
  const held = new Promise<void>((resolve) => (send = resolve))
  await page.route('**/fonts/**', async (route) => {
    await held
    await route.continue()
  })
  if (taken)
    await page.route('**/*.css', async (route) => {
      const response = await route.fetch()
      const css = await response.text()
      await route.fulfill({
        response,
        body: css.replaceAll('font-display: optional', 'font-display: swap'),
      })
    })
  return () => send()
}

for (const [reader, does] of [
  ['still', 'keeps the kept line at the reading line'],
  ['nudged', 'keeps it there for a reader who only nudged the page'],
  ['scrolled', 'does not take back a reader who has scrolled'],
] as const)
  test(`?highlight=, a late reading font ${does}`, async ({ page }) => {
    test.skip(
      !touch(page),
      'On a wide page this text breaks alike in both fonts'
    )
    const send = await holdFonts(page)
    await page.goto(`${ARTICLE_PATH}?run=${run}&kept=1&highlight=hk1`, {
      waitUntil: 'commit',
    })
    const kept = page.locator('mark.qt-mark[data-state="kept"]')
    await expect(kept).toHaveText(LINES.quote)
    const off = () =>
      kept.evaluate((el) =>
        Math.abs(el.getBoundingClientRect().top - window.innerHeight / 3)
      )
    const tall = () =>
      page.evaluate(
        () =>
          document.getElementById('read-body')!.getBoundingClientRect().height
      )
    await expect.poll(off).toBeLessThanOrEqual(4)
    if (reader === 'nudged') await nudge(page)
    if (reader === 'scrolled') {
      await page.keyboard.press('PageDown')
      await scrollQuiet(page)
      expect(await off()).toBeGreaterThan(200)
    }
    const early = await tall()
    send()
    await expect.poll(tall).not.toBe(early)
    if (reader !== 'scrolled') await expect.poll(off).toBeLessThanOrEqual(4)
    await scrollQuiet(page)
    if (reader === 'scrolled') expect(await off()).toBeGreaterThan(200)
    else expect(await off()).toBeLessThanOrEqual(4)
    // The tick goes with its line.
    const tick = page.locator('.qt-read__tick[data-kind="place"]')
    await expect(tick).toHaveCount(1)
    const beside = async () =>
      Math.abs(
        (await tick.evaluate((el) => el.getBoundingClientRect().top)) -
          (await kept.evaluate((el) => el.getBoundingClientRect().top))
      )
    if (reader !== 'scrolled') expect(await beside()).toBeLessThanOrEqual(8)
  })

test('?highlight=, fonts that change nothing leave a nudged page where it is', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit',
    'WebKit does not wait for a font that it will not use'
  )
  const send = await holdFonts(page, false)
  await page.goto(`${ARTICLE_PATH}?run=${run}&kept=1&highlight=hk1`, {
    waitUntil: 'commit',
  })
  const kept = page.locator('mark.qt-mark[data-state="kept"]')
  await expect(kept).toHaveText(LINES.quote)
  const top = () => kept.evaluate((el) => el.getBoundingClientRect().top)
  await expect
    .poll(async () => Math.abs((await top()) - page.viewportSize()!.height / 3))
    .toBeLessThanOrEqual(4)
  await nudge(page)
  const there = await top()
  // The page still waits for its fonts here, and lands no more after them.
  expect(await page.evaluate(() => document.fonts.status)).toBe('loading')
  send()
  await page.evaluate(() => document.fonts.ready.then(() => {}))
  await scrollQuiet(page)
  expect(Math.abs((await top()) - there)).toBeLessThanOrEqual(1)
})

for (const only of ['touched', 'nudged'])
  test(`?highlight= still lands on the kept line for a reader who only ${only} the page`, async ({
    page,
  }) => {
    await open(page, '&hold-lines&kept=1&highlight=hk1')
    await page.waitForFunction(
      () => typeof window.mountReadFixtureLines === 'function'
    )
    // A tap that scrolls nothing, on the headline, and a key alone.
    const title = page.getByRole('heading', { level: 1, name: TITLE })
    await press(page, title)
    await page.keyboard.press('Shift')
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    if (only === 'nudged') await nudge(page)
    await page.evaluate(() => window.mountReadFixtureLines!())
    const kept = page.locator('mark.qt-mark[data-state="kept"]')
    await expect(kept).toHaveText(LINES.quote)
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThan(100)
    await scrollQuiet(page)
    const top = await kept.evaluate((el) => el.getBoundingClientRect().top)
    expect(top).toBeGreaterThan(0)
    expect(top).toBeLessThan(page.viewportSize()!.height * 0.6)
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

// Practice money again, where the server offers it to a passkey account on
// this phone: one press in the bar's slot, no sheet and no other page, and
// the tip button comes back for the line the reader chose.
const SPENT_PASSKEY = '&pay=no-balance&holds=practice&acct=passkey'
const refillButton = (page: Page) =>
  page
    .locator('.qt-read__dock')
    .getByRole('button', { name: 'Get practice money', exact: true })
const refillLine = (page: Page) =>
  page.locator('.qt-read__dock .qt-read__control .qt-read__dock-line')
/** The offer each ask was for. */
const refillAsks = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { refillAsks: string[] }).refillAsks
  )
/** The server's next offer; null: it offers none. */
const setOffer = (page: Page, next: string | null) =>
  page.evaluate(
    (next) =>
      (
        window as unknown as { setOffer: (next: string | null) => void }
      ).setOffer(next),
    next
  )

test('a passkey account gets practice money again in the bar and tips the same line', async ({
  page,
}) => {
  await open(page, `${SPENT_PASSKEY}&refill=ok`)
  const dock = page.locator('.qt-read__dock')
  await tapLine(page, 'person next to')
  await expect(refillButton(page)).toBeVisible()
  await expect(dock.getByRole('button', { name: /Add money/ })).toHaveCount(0)
  await expect(refillLine(page)).toHaveCount(0)
  await refillButton(page).focus()
  await page.keyboard.press('Enter')
  // The same slot, the same line, the amount it had: nothing to find again.
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await expect(tipButton(page)).toBeFocused()
  await expect(refillButton(page)).toHaveCount(0)
  expect(await refillAsks(page)).toEqual(['offer-1'])
  expect(page.url()).toContain(ARTICLE_PATH)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // And the tip goes through from it, once the button takes a press.
  await tipTakesAPress(page)
  await page.keyboard.press('Enter')
  await expect(receiptIn(page).getByRole('heading')).toBeVisible()
  expect((await server(page)).accepted).toHaveLength(1)
})

test('a second press while practice money is asked for sends nothing', async ({
  page,
}) => {
  await open(page, `${SPENT_PASSKEY}&refill=slow`)
  const button = refillButton(page)
  await button.focus()
  await page.keyboard.press('Enter')
  // The same button, busy, and focus stays on it.
  await expect(button).toHaveAttribute('aria-busy', 'true')
  await expect(button).toBeFocused()
  await button.click({ force: true })
  // Safari on a Mac takes the focus off a button that a mouse presses.
  await button.focus()
  await page.keyboard.press('Enter')
  expect(await refillAsks(page)).toEqual(['offer-1'])
  await page.evaluate(() =>
    (window as unknown as { answerRefill: () => void }).answerRefill()
  )
  await expect(tipButton(page)).toBeFocused()
  expect(await refillAsks(page)).toEqual(['offer-1'])
})

for (const [font, wideFont] of FONTS)
  test(`each answer that is not the money is one line in the slot, whole at 320 px in ${font}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    for (const [answer, words] of [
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
      [
        'PRACTICE_REFILL_CHANGED',
        'Something changed first, so this press added nothing.',
      ],
      [
        'PRACTICE_INDEX_WAITING',
        'Waiting for Stellar testnet to confirm your last practice money.',
      ],
      [
        'PRACTICE_RATE_LIMITED',
        'Too many requests for practice money right now.',
      ],
      ['PRACTICE_PAUSED', 'Practice money is not available right now.'],
      [
        'PRACTICE_PRICE_UNAVAILABLE',
        'No dollar price right now, so practice money is paused.',
      ],
      ['SIGN_IN_AGAIN', 'Sign in again to get practice money.'],
      ['none', 'No answer came. Check your connection and try again.'],
      ['late', 'Your practice money is on its way.'],
    ] as const) {
      await open(page, `${SPENT_PASSKEY}&refill=${answer}`)
      if (wideFont) await setInAWideFont(page)
      await refillButton(page).focus()
      await page.keyboard.press('Enter')
      const line = refillLine(page)
      await expect(line, answer).toHaveText(words)
      // Focus that was on the button is on the line now, never on the page.
      await expect(line, answer).toBeFocused()
      await expect(refillButton(page)).toHaveCount(0)
      // The two-line box holds the whole sentence. Every sentence is
      // measured, so one run names each that does not fit.
      expect
        .soft(
          await line.evaluate((el) => el.scrollHeight - el.clientHeight),
          `${answer}: "${words}" is cut at 320 px in ${font}`
        )
        .toBeLessThanOrEqual(1)
      expect(await refillAsks(page)).toEqual(['offer-1'])
    }
  })

test('a refusal that can pass gives the press back; one that cannot stays a line', async ({
  page,
}) => {
  await page.clock.install()
  await open(page, `${SPENT_PASSKEY}&refill=PRACTICE_RATE_LIMITED`)
  await refillButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(refillLine(page)).toBeFocused()
  await page.clock.fastForward(8000)
  await expect(refillButton(page)).toBeFocused()
  await expect(refillLine(page)).toHaveCount(0)

  await open(page, `${SPENT_PASSKEY}&refill=PRACTICE_TODAY_USED`)
  await refillButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(refillLine(page)).toBeFocused()
  await page.clock.fastForward(60_000)
  await expect(refillLine(page)).toHaveText(
    'You have had today’s practice money.'
  )
  await expect(refillButton(page)).toHaveCount(0)

  // The server has no session, and this browser still shows the signed-in
  // bar: the line is never left with no control. The press comes back, and
  // a press asks again.
  await open(page, `${SPENT_PASSKEY}&refill=SIGN_IN_AGAIN`)
  await refillButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(refillLine(page)).toHaveText(
    'Sign in again to get practice money.'
  )
  await page.clock.fastForward(8000)
  await expect(refillButton(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(refillLine(page)).toHaveText(
    'Sign in again to get practice money.'
  )
  expect(await refillAsks(page)).toHaveLength(2)
})

test('practice money on its way turns into the tip button when it lands', async ({
  page,
}) => {
  await open(page, `${SPENT_PASSKEY}&refill=late`)
  await tapLine(page, 'person next to')
  await refillButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(refillLine(page)).toHaveText(
    'Your practice money is on its way.'
  )
  await expect(refillLine(page)).toBeFocused()
  await page.evaluate(() =>
    (window as unknown as { landRefill: () => void }).landRefill()
  )
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await expect(tipButton(page)).toBeFocused()
  expect(await refillAsks(page)).toEqual(['offer-1'])
})

// The tip button takes the place of another control by itself, at a moment
// the reader did not choose. A press meant for that control sends no tip,
// at once or late in the hold; after it, one press sends one.
const SWAPS: readonly {
  what: string
  query: string
  /** Up to the control that stands before the tip button. */
  before: (page: Page) => Promise<Locator>
  /** What brings the tip button, with no press on the page. */
  land: string
}[] = [
  {
    what: 'practice money that lands while it is asked for',
    query: `${SPENT_PASSKEY}&refill=slow`,
    before: async (page) => {
      await refillButton(page).focus()
      await page.keyboard.press('Enter')
      await expect(refillButton(page)).toHaveAttribute('aria-busy', 'true')
      return refillButton(page)
    },
    land: 'answerRefill',
  },
  {
    what: 'practice money on its way that lands',
    query: `${SPENT_PASSKEY}&refill=late`,
    before: async (page) => {
      await refillButton(page).focus()
      await page.keyboard.press('Enter')
      await expect(refillLine(page)).toBeFocused()
      return refillLine(page)
    },
    land: 'landRefill',
  },
  {
    what: 'money that arrives with the add-money sheet closed',
    query: '&pay=no-balance',
    before: async (page) => {
      const add = page
        .locator('.qt-read__dock')
        .getByRole('button', { name: 'Add money to tip $1' })
      await add.focus()
      return add
    },
    land: '__moneyArrives',
  },
  {
    what: 'a set-up finished in another tab',
    query: '&pay=device',
    before: async (page) => {
      const setUp = page
        .locator('.qt-read__dock')
        .getByRole('button', { name: 'Set up to tip $1' })
      await setUp.focus()
      return setUp
    },
    land: '__setUpElsewhere',
  },
]
for (const { what, query, before, land } of SWAPS)
  for (const by of ['a tap', 'a key'] as const)
    test(`${what}: ${by} meant for the control before the tip button sends no tip`, async ({
      page,
    }) => {
      await page.clock.install()
      await open(page, query)
      const old = await before(page)
      await expect(old).toBeFocused()
      await settled(page)
      const box = (await old.boundingBox())!
      const again = async () => {
        if (by === 'a key') {
          await expect(tipButton(page)).toBeFocused()
          await page.keyboard.press('Enter')
          await page.keyboard.press('Space')
          return
        }
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        if (touch(page)) await page.touchscreen.tap(x, y)
        else await page.mouse.click(x, y)
      }
      // The page's clock stands, so each press is at its own time in the
      // hold on any machine.
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
      await page.evaluate(
        (land) => (window as unknown as Record<string, () => void>)[land]!(),
        land
      )
      await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
      const now = (await tipButton(page).boundingBox())!
      // The old control's middle is on the tip button now.
      expect(now.x).toBeLessThan(box.x + box.width / 2)
      expect(now.x + now.width).toBeGreaterThan(box.x + box.width / 2)
      expect(now.y).toBeLessThan(box.y + box.height / 2)
      expect(now.y + now.height).toBeGreaterThan(box.y + box.height / 2)
      await again()
      await page.clock.runFor(SELF_CLOSE_HOLD_MS - 100)
      await again()
      await expect(tipButton(page)).not.toHaveAttribute('aria-busy', 'true')
      // The tap that the hold took and the next are one gesture for 400 ms.
      await page.clock.runFor(100 + 400)
      expect((await server(page)).requests).toBe(0)
      // The hold is over: one press, one tip.
      await page.clock.resume()
      if (by === 'a key') await page.keyboard.press('Enter')
      else await press(page, tipButton(page))
      await expect(receiptIn(page).getByRole('heading')).toBeVisible()
      expect((await server(page)).accepted).toHaveLength(1)
    })

// The second press of a double tap is judged by when it went down: it can
// stay down past the end of the 400 ms.
for (const by of ['a pointer', 'Space'] as const)
  test(`a tap that the hold took, then ${by} down 300 ms after it and up at 440: no tip`, async ({
    page,
  }) => {
    const { query, before, land } = SWAPS.find(
      (swap) => swap.land === '__moneyArrives'
    )!
    await page.clock.install()
    await open(page, query)
    await expect(await before(page)).toBeFocused()
    await settled(page)
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
    await page.evaluate(
      (land) => (window as unknown as Record<string, () => void>)[land]!(),
      land
    )
    await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
    const box = (await tipButton(page).boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    // The hold takes this one, 100 ms before its end.
    await page.clock.runFor(SELF_CLOSE_HOLD_MS - 100)
    if (by === 'Space') {
      await expect(tipButton(page)).toBeFocused()
      await page.keyboard.press('Space')
    } else if (touch(page)) await page.touchscreen.tap(x, y)
    else await page.mouse.click(x, y)
    await page.clock.runFor(300)
    if (by === 'Space') await page.keyboard.down('Space')
    else {
      await page.mouse.move(x, y)
      await page.mouse.down()
    }
    await page.clock.runFor(140)
    if (by === 'Space') await page.keyboard.up('Space')
    else await page.mouse.up()
    await expect(tipButton(page)).not.toHaveAttribute('aria-busy', 'true')
    await page.clock.runFor(500)
    expect((await server(page)).requests).toBe(0)
    // One press after it is one tip.
    await page.clock.resume()
    if (by === 'Space') await page.keyboard.press('Enter')
    else await press(page, tipButton(page))
    await expect(receiptIn(page).getByRole('heading')).toBeVisible()
    expect((await server(page)).accepted).toHaveLength(1)
  })

test('a press made in that second sends no tip when a busy page handles it later; one made after it sends one', async ({
  page,
}) => {
  // Every click, when it was made and when the page came to it: noted before
  // the page's own guards see it.
  await page.addInitScript(() => {
    const clicks: { made: number; handled: number }[] = []
    Object.assign(window, { __clicks: clicks })
    addEventListener(
      'click',
      (event) =>
        clicks.push({ made: event.timeStamp, handled: performance.now() }),
      true
    )
  })
  /** A press on the tip button while the page is busy for `ms`; `first` runs
   * right before. When the page became busy, and the press. */
  const pressWhileBusy = async (ms: number, first?: '__moneyArrives') => {
    const dock = page.locator('.qt-read__dock')
    const box = (await dock
      .getByRole('button', { name: /to tip \$1$|^Tip Tomás/ })
      .boundingBox())!
    await page.evaluate(
      async ([ms, first]) => {
        const w = window as unknown as Record<string, unknown>
        ;(w.__clicks as object[]).length = 0
        if (first) (w[first] as () => void)()
        while (
          !document.querySelector(
            '.qt-read__dock [data-when="held"] .qt-tip__button'
          )
        )
          await new Promise(requestAnimationFrame)
        setTimeout(() => {
          const from = (w.__busyFrom = performance.now())
          while (performance.now() < from + ms);
        }, 30)
      },
      [ms, first] as const
    )
    await page.waitForTimeout(60)
    // Playwright's tap in WebKit is made only when the page comes to it.
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    if (touch(page) && !isWebKit(page)) await page.touchscreen.tap(x, y)
    else await page.mouse.click(x, y)
    return page.evaluate(() => {
      const w = window as unknown as {
        __clicks: { made: number; handled: number }[]
        __busyFrom: number
      }
      return { from: w.__busyFrom, ...w.__clicks[0]! }
    })
  }
  const LATE = 300
  // A machine so slow that the press comes after the second is asked again.
  let held = false
  for (let go = 0; go < 4 && !held; go++) {
    await open(page, '&pay=no-balance')
    await expect(
      page
        .locator('.qt-read__dock')
        .getByRole('button', { name: 'Add money to tip $1' })
    ).toBeVisible()
    await settled(page)
    const press = await pressWhileBusy(
      SELF_CLOSE_HOLD_MS + LATE,
      '__moneyArrives'
    )
    held =
      press.made < press.from + SELF_CLOSE_HOLD_MS - LATE &&
      press.handled >= press.from + SELF_CLOSE_HOLD_MS
  }
  expect(held, 'made in the second, handled after it').toBe(true)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(tipButton(page)).not.toHaveAttribute('aria-busy', 'true')
  expect((await server(page)).requests).toBe(0)
  const later = await pressWhileBusy(700)
  expect(later.handled - later.made).toBeGreaterThan(100)
  await expect(receiptIn(page).getByRole('heading')).toBeVisible()
  expect((await server(page)).accepted).toHaveLength(1)
})

test('the tip button and the amounts that came by themselves take no press for a second; the line takes one at once', async ({
  page,
}) => {
  const amount = page.locator('.qt-read__dock').getByText('$2', { exact: true })
  await page.clock.install()
  await open(page, '&pay=no-balance')
  await expect(
    page
      .locator('.qt-read__dock')
      .getByRole('button', { name: 'Add money to tip $1' })
  ).toBeVisible()
  // The page's clock stands, and with it the time of each press: the second
  // goes on only by `runFor`, on any machine.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await moneyArrives(page)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  // A line is the reader's own choice.
  await tapLine(page, 'person next to')
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  // The amounts came with the money, beside a button that had none.
  await press(page, amount)
  // A press that sends nothing draws no ink over the line.
  const ink = page.locator('#read-body .qt-line-motion')
  await press(page, tipButton(page))
  await page.waitForTimeout(400)
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await expect(ink).toHaveCount(0)
  // 100 ms before the end of the second, and 100 ms after it.
  await page.clock.runFor(SELF_CLOSE_HOLD_MS - 100)
  await press(page, amount)
  await page.waitForTimeout(400)
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
  await page.clock.runFor(200)
  await press(page, amount)
  await expect(tipButton(page)).toHaveAccessibleName('Tip this line $2')
  await page.waitForTimeout(400)
  await expect(ink).toHaveCount(0)
  expect((await server(page)).requests).toBe(0)
  // One that sends draws it.
  await page.request.post(`/api/hold?run=${run}`)
  await page.clock.resume()
  await press(page, tipButton(page))
  await expect(ink).toHaveCount(1)
})

test('the tip button a page opens with takes a press at once', async ({
  page,
}) => {
  // The page's own clock stands from its start: a hold would not end.
  await page.addInitScript(() => {
    performance.now = () => 1
  })
  await open(page)
  await press(page, tipButton(page))
  await expect(receiptIn(page)).toBeVisible()
  expect((await server(page)).accepted).toHaveLength(1)
})

test('focus the reader moved away is not taken back when practice money lands', async ({
  page,
}) => {
  await open(page, `${SPENT_PASSKEY}&refill=slow`)
  await refillButton(page).click()
  const title = page.getByRole('heading', { level: 1, name: TITLE })
  await title.evaluate((el: HTMLElement) => {
    el.tabIndex = -1
    el.focus()
  })
  await page.evaluate(() =>
    (window as unknown as { answerRefill: () => void }).answerRefill()
  )
  await expect(tipButton(page)).toBeVisible()
  await expect(title).toBeFocused()
})

test('an answer stays in the slot when the offer goes, and asks for nothing more', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.clock.install()
  for (const [answer, words] of [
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
    [
      'PRACTICE_REFILL_CHANGED',
      'Something changed first, so this press added nothing.',
    ],
    ['PRACTICE_RATE_LIMITED', 'No practice money was added.'],
    ['PRACTICE_PAUSED', 'No practice money was added.'],
    ['PRACTICE_PRICE_UNAVAILABLE', 'No practice money was added.'],
    ['SIGN_IN_AGAIN', 'No practice money was added.'],
    ['none', 'No answer came.'],
  ] as const) {
    await open(page, `${SPENT_PASSKEY}&refill=${answer}`)
    await refillButton(page).focus()
    await page.keyboard.press('Enter')
    const line = refillLine(page)
    await expect(line, answer).toBeFocused()
    await setOffer(page, null)
    await expect(line, answer).toHaveText(words)
    await expect(line, answer).toBeFocused()
    // No press comes back for an offer that is not there.
    await page.clock.fastForward(8000)
    await expect(line, answer).toHaveText(words)
    await expect(refillButton(page), answer).toHaveCount(0)
    expect(await refillAsks(page), answer).toEqual(['offer-1'])
  }
})

test('a press for an offer that changed gives the new one back in the slot', async ({
  page,
}) => {
  await page.clock.install()
  await open(page, `${SPENT_PASSKEY}&refill=PRACTICE_REFILL_CHANGED`)
  await refillButton(page).focus()
  await page.keyboard.press('Enter')
  const line = refillLine(page)
  await expect(line).toHaveText(
    'Something changed first, so this press added nothing.'
  )
  // The balance still shows the old offer: the press stays away.
  await page.clock.fastForward(60_000)
  await expect(line).toHaveText(
    'Something changed first, so this press added nothing.'
  )
  await setOffer(page, 'offer-2')
  await expect(line).toHaveText(
    'Something changed first, so this press added nothing.'
  )
  await page.clock.fastForward(8000)
  await expect(refillButton(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(line).toHaveText(
    'Something changed first, so this press added nothing.'
  )
  expect(await refillAsks(page)).toEqual(['offer-1', 'offer-2'])
})

test('where the server offers no more practice money, the bar says only the account’s line', async ({
  page,
}) => {
  const dock = page.locator('.qt-read__dock')
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    for (const [state, words] of [
      [
        SPENT_PASSKEY,
        'Your practice money is spent. Adding your own money comes later.',
      ],
      [
        '&pay=needs-funds&holds=practice&acct=passkey',
        'Adding your own money comes later.',
      ],
    ] as const) {
      const at = `${state} at ${width}`
      await open(page, state)
      await expect(refillLine(page), at).toHaveText(words)
      await expect(refillButton(page), at).toHaveCount(0)
      await expect(
        dock.locator('.qt-read__control').getByRole('button'),
        at
      ).toHaveCount(0)
      expect(await refillAsks(page), at).toEqual([])
    }
    // An offer that ends while the reader is on its button: the line takes
    // the slot and the focus, and names no refill.
    await open(page, `${SPENT_PASSKEY}&refill=ok`)
    await refillButton(page).focus()
    await expect(refillButton(page)).toBeFocused()
    await setOffer(page, null)
    await expect(refillLine(page)).toHaveText(
      'Your practice money is spent. Adding your own money comes later.'
    )
    await expect(refillLine(page)).toBeFocused()
    await expect(refillButton(page)).toHaveCount(0)
  }
})

test('practice money again is offered only where a press can get it', async ({
  page,
}) => {
  const dock = page.locator('.qt-read__dock')
  // This browser's keys are not read, so a key it may hold is not replaced:
  // the line, as before.
  await open(page, `${SPENT_PASSKEY}&practiceKey=unread&refill=ok`)
  await expect(refillLine(page)).toHaveText(
    'Your practice money is spent. Adding your own money comes later.'
  )
  await expect(refillButton(page)).toHaveCount(0)
  // A wallet account adds its own money.
  await open(page, '&pay=no-balance&refill=ok')
  await expect(
    dock.getByRole('button', { name: 'Add money to tip $1' })
  ).toBeVisible()
  await expect(refillButton(page)).toHaveCount(0)
  // A few cents left, short of every amount: the press is offered.
  await open(page, '&pay=needs-funds&holds=practice&acct=passkey&refill=ok')
  const caption = dock.locator('.qt-balance-caption')
  await expect(caption).toContainText('$0.40')
  await refillButton(page).click()
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  // A whole gift added to the cents left, not a top-up to one gift.
  await expect(caption).toContainText('$5.40')
})

test('a tip this phone’s practice key cannot send after a refill is refused in plain words, and nothing more is asked', async ({
  page,
}) => {
  // The grant raised the account's newest key, which is not this phone's:
  // the money is in the balance, and the server refuses this phone's tip.
  await open(
    page,
    '&pay=needs-funds&holds=practice&acct=passkey&refill=ok&afterRefill=TAB_GIFT_TOPPING_UP'
  )
  const dock = page.locator('.qt-read__dock')
  const caption = dock.locator('.qt-balance-caption')
  await refillButton(page).click()
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(caption).toContainText('$5.40')
  await tipTakesAPress(page)
  await press(page, tipButton(page))
  const note = page.locator('.qt-tip__note').filter({
    hasText: 'This tip can’t be sent with practice money right now.',
  })
  await expect(note).toBeVisible()
  await expect(note).toContainText('You were not charged.')
  await expect(dock).not.toContainText(/topped up|tomorrow/i)
  // Nothing was sent, the money is as it was, and one grant was asked for.
  expect((await server(page)).accepted).toHaveLength(0)
  await expect(caption).toContainText('$5.40')
  expect(await refillAsks(page)).toEqual(['offer-1'])
  // Leaving it asks for no second grant and no new key: no press for
  // either comes back. The press is taken: its button and the note go.
  const keep = dock.getByRole('button', { name: 'Keep reading' })
  await pastTheResult(page)
  await press(page, keep)
  await expect(keep).toHaveCount(0)
  await expect(note).toHaveCount(0)
  await expect(refillButton(page)).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await refillAsks(page)).toEqual(['offer-1'])
  expect((await server(page)).accepted).toHaveLength(0)
  await expect(caption).toContainText('$5.40')
})

/** A sentence as it is drawn: its rows, whether any box from it to the bar
 * cuts it, and whether all of it is on the screen. */
const sentenceDrawn = (at: Locator, sentence: string) =>
  at.evaluate((el, sentence) => {
    const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let text = words.nextNode()
    while (text && !text.textContent!.includes(sentence))
      text = words.nextNode()
    if (!text) return { rows: 0, cut: true, onScreen: false }
    const range = document.createRange()
    const start = text.textContent!.indexOf(sentence)
    range.setStart(text, start)
    range.setEnd(text, start + sentence.length)
    const rects = [...range.getClientRects()].filter((r) => r.width > 0)
    let cut = false
    for (
      let box: Element | null = el;
      box && !box.matches('.qt-read__dock');
      box = box.parentElement
    )
      if (
        getComputedStyle(box).overflow !== 'visible' &&
        (box.scrollHeight > box.clientHeight + 1 ||
          box.scrollWidth > box.clientWidth + 1)
      )
        cut = true
    return {
      rows: new Set(rects.map((r) => Math.round(r.top))).size,
      cut,
      onScreen: rects.every(
        (r) =>
          r.top >= 0 &&
          r.bottom <= innerHeight &&
          r.left >= 0 &&
          r.right <= innerWidth
      ),
    }
  }, sentence)

const CANNOT_SEND = 'This tip can’t be sent with practice money right now.'
const REFILLED_CANNOT_SEND =
  '&pay=needs-funds&holds=practice&acct=passkey&refill=ok&afterRefill=TAB_GIFT_TOPPING_UP'

for (const [font, wideFont] of FONTS)
  test(`at 320 in ${font} a practice tip this phone cannot send is refused whole, in at most two rows, with the way on in view`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await open(page, REFILLED_CANNOT_SEND)
    if (wideFont) await setInAWideFont(page)
    await refillButton(page).click()
    await tipTakesAPress(page)
    await press(page, tipButton(page))
    const note = page.locator('.qt-tip__note', { hasText: CANNOT_SEND })
    await expect(note).toBeVisible()
    const said = await sentenceDrawn(note, CANNOT_SEND)
    expect(said).toMatchObject({ cut: false, onScreen: true })
    expect(said.rows).toBeLessThanOrEqual(2)
    await expect(
      page
        .locator('.qt-read__dock')
        .getByRole('button', { name: 'Keep reading' })
    ).toBeInViewport({ ratio: 1 })
  })

for (const [width, height] of [
  [195, 422],
  [201, 357],
  [201, 377],
] as const) {
  test(`at 200% page zoom, ${width} by ${height}: a practice tip this phone cannot send is refused whole, with the way on in view`, async ({
    page,
  }) => {
    test.skip(!touch(page), 'Phone sizes on the touch projects')
    await page.setViewportSize({ width, height })
    await pageZoom(page, 2)
    await open(page, REFILLED_CANNOT_SEND)
    await press(page, refillButton(page))
    await tipTakesAPress(page)
    await press(page, tipButton(page))
    const note = page.locator('.qt-tip__note', { hasText: CANNOT_SEND })
    await expect(note).toBeVisible()
    expect(await sentenceDrawn(note, CANNOT_SEND)).toMatchObject({
      cut: false,
      onScreen: true,
    })
    await expect(
      page
        .locator('.qt-read__dock')
        .getByRole('button', { name: 'Keep reading' })
    ).toBeInViewport({ ratio: 1 })
  })

  for (const by of ['a key', 'a tap'] as const)
    test(`at 200% page zoom, ${width} by ${height}: practice money asked for by ${by} lands with the tip button on the screen`, async ({
      page,
    }) => {
      test.skip(!touch(page), 'Phone sizes on the touch projects')
      await page.setViewportSize({ width, height })
      await pageZoom(page, 2)
      await open(page, `${SPENT_PASSKEY}&refill=slow`)
      const dock = page.locator('.qt-read__dock')
      const tall = () =>
        dock.evaluate((node) => (node as HTMLElement).offsetHeight)
      // Its height with the press, once the balance is known.
      await expect(refillButton(page)).toBeVisible()
      const before = await tall()
      if (by === 'a key') {
        await refillButton(page).focus()
        await page.keyboard.press('Enter')
      } else await press(page, refillButton(page))
      await expect(refillButton(page)).toHaveAttribute('aria-busy', 'true')
      await expect(refillButton(page)).toBeInViewport({ ratio: 1 })
      await page.evaluate(() =>
        (window as unknown as { answerRefill: () => void }).answerRefill()
      )
      await expect(tipButton(page)).toBeVisible()
      if (by === 'a key') await expect(tipButton(page)).toBeFocused()
      // The amounts come back with the money, so the bar is taller. It
      // decides where it sits in the frame that draws it so.
      await expect.poll(tall).toBeGreaterThan(before)
      await page.evaluate(
        () =>
          new Promise((drawn) =>
            requestAnimationFrame(() => requestAnimationFrame(drawn))
          )
      )
      await expect(dock).not.toHaveAttribute('data-in-flow')
      await expect(tipButton(page)).toBeInViewport({ ratio: 1 })
    })

  test(`at 200% page zoom, ${width} by ${height}: focus goes from the practice money press to its answer, and to the account’s line when the offer ends, on the screen`, async ({
    page,
  }) => {
    test.skip(!touch(page), 'Phone sizes on the touch projects')
    await page.setViewportSize({ width, height })
    await pageZoom(page, 2)
    await open(page, `${SPENT_PASSKEY}&refill=PRACTICE_TODAY_USED`)
    await refillButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(refillLine(page)).toBeFocused()
    await expect(refillLine(page)).toBeInViewport({ ratio: 1 })
    await setOffer(page, null)
    await expect(refillLine(page)).toBeFocused()
    // An offer that ends under the reader's focus: the account's line.
    await open(page, `${SPENT_PASSKEY}&refill=ok`)
    await refillButton(page).focus()
    await setOffer(page, null)
    await expect(refillLine(page)).toBeFocused()
    await expect(refillLine(page)).toBeInViewport({ ratio: 1 })
  })
}

/** The key check does not answer, so a press on the set-up waits for it. */
async function holdKeyCheck(page: Page) {
  await page.addInitScript(() => {
    crypto.subtle.generateKey = (() =>
      new Promise(() => {})) as typeof crypto.subtle.generateKey
  })
}

for (const [view, width, height] of [
  ['320 by 568 and 200% text', 320, 568],
  ['200% page zoom, 195 by 422', 195, 422],
] as const)
  for (const [name, query] of [
    ['Get practice money', `${SPENT_PASSKEY}&refill=slow`],
    ['Set up to tip $1', '&pay=device'],
  ] as const)
    test(`at ${view}, "${name}" keeps its words and the bar its height while it waits, beside a round mark`, async ({
      page,
    }) => {
      test.skip(!touch(page), 'Phone sizes on the touch projects')
      await page.setViewportSize({ width, height })
      if (width === 320) await textSize(page, 200)
      else await pageZoom(page, 2)
      if (name !== 'Get practice money') await holdKeyCheck(page)
      await open(page, query)
      const dock = page.locator('.qt-read__dock')
      const button = dock.getByRole('button', { name })
      await expect(button).toBeVisible()
      const tall = () =>
        dock.evaluate((node) => (node as HTMLElement).offsetHeight)
      const lines = () =>
        button.evaluate((node) => {
          const range = document.createRange()
          range.selectNodeContents(node.querySelector('.qt-button__label')!)
          const tops = [...range.getClientRects()].map((r) => Math.round(r.top))
          return new Set(tops).size
        })
      const before = { tall: await tall(), lines: await lines() }
      await press(page, button)
      await expect(button).toHaveAttribute('aria-busy', 'true')
      expect({ tall: await tall(), lines: await lines() }).toEqual(before)
      // Its own box, not the one it turns in.
      const mark = await button.evaluate((node) => {
        const spinner = node.querySelector<HTMLElement>('.qt-spinner')!
        const box = node.getBoundingClientRect()
        const end =
          box.left + node.clientLeft + spinner.offsetLeft + spinner.offsetWidth
        const range = document.createRange()
        range.selectNodeContents(node.querySelector('.qt-button__label')!)
        const words = [...range.getClientRects()].map((r) => r.left)
        return {
          round: spinner.offsetWidth === spinner.offsetHeight,
          inside: spinner.offsetLeft >= 0,
          clearOfWords: end <= Math.min(...words),
        }
      })
      expect(mark).toEqual({ round: true, inside: true, clearOfWords: true })
    })

for (const [way, query] of [
  ['added', '&pay=no-balance'],
  ['given', `${SPENT_PASSKEY}&refill=slow`],
] as const)
  test(`at 320 by 568 and 200% text, money ${way} from the bar leaves the chosen words above it, with the tip button on the screen`, async ({
    page,
  }) => {
    test.skip(!touch(page), 'Phone sizes on the touch projects')
    await page.setViewportSize({ width: 320, height: 568 })
    await textSize(page, 200)
    await open(page, query)
    const dock = page.locator('.qt-read__dock')
    // A sentence that fits above the taller bar, near the bar: the page has to
    // move it up as the bar grows. (One taller than that room shows its start.)
    const { y } = await pointAt(page, 'peso for', { scroll: false })
    await page.evaluate((by) => window.scrollBy(0, by), y - 300)
    await settled(page)
    await tapLine(page, 'peso for', { scroll: false })
    // A highlight paints the sentence, so no element is it. The move comes a
    // moment after the bar grows: the two are read together, until it is done.
    const wordsAbove = async () => {
      await settled(page)
      const room = () =>
        page.evaluate(() => {
          const line = 'A peso for the bus.'
          const walker = document.createTreeWalker(
            document.getElementById('read-body')!,
            NodeFilter.SHOW_TEXT
          )
          while (walker.nextNode()) {
            const text = walker.currentNode as Text
            const at = text.data.indexOf(line)
            if (at < 0) continue
            const range = document.createRange()
            range.setStart(text, at)
            range.setEnd(text, at + line.length)
            const { top, bottom } = range.getBoundingClientRect()
            const bar = document.querySelector('.qt-read__dock')!
            return {
              onScreen: top >= 0,
              aboveBar: bottom <= bar.getBoundingClientRect().top,
            }
          }
          throw new Error('The sentence is not in the body')
        })
      await expect.poll(room).toEqual({ onScreen: true, aboveBar: true })
    }
    await wordsAbove()
    if (way === 'added') {
      const add = dock.getByRole('button', { name: 'Add money to tip $1' })
      await press(page, add)
      const sheet = page.getByRole('dialog')
      await expect(sheet).toBeVisible()
      await moneyArrives(page)
      await press(page, sheet.getByRole('button', { name: 'Close' }))
      await expect(sheet).toHaveCount(0)
    } else {
      await expect(refillButton(page)).toBeVisible()
      await press(page, refillButton(page))
      await expect(refillButton(page)).toHaveAttribute('aria-busy', 'true')
      await wordsAbove()
      await page.evaluate(() =>
        (window as unknown as { answerRefill: () => void }).answerRefill()
      )
    }
    await expect(tipButton(page)).toHaveAccessibleName('Tip this line $1')
    await expect(tipButton(page)).toBeInViewport({ ratio: 1 })
    await expect(dock).not.toHaveAttribute('data-in-flow')
    await wordsAbove()
  })

test('at 320 by 568 and 200% text, an offer of practice money that ends does not move the bar', async ({
  page,
}) => {
  test.skip(!touch(page), 'Phone sizes on the touch projects')
  await page.setViewportSize({ width: 320, height: 568 })
  await textSize(page, 200)
  await open(page, `${SPENT_PASSKEY}&refill=ok`)
  const dock = page.locator('.qt-read__dock')
  const tall = () => dock.evaluate((node) => (node as HTMLElement).offsetHeight)
  await expect(refillButton(page)).toBeVisible()
  const before = await tall()
  await setOffer(page, null)
  await expect(refillButton(page)).toHaveCount(0)
  await expect(refillLine(page)).toBeVisible()
  // Two lines of words in the place of a button on two lines.
  expect(Math.abs((await tall()) - before)).toBeLessThanOrEqual(4)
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

test('the payout wallet alone cannot open the writer card', async ({
  page,
}) => {
  await arriveLive(
    page,
    { articleId: ARTICLE._id, age: 1000 },
    '&pay=own-article'
  )
  await expect(page).not.toHaveURL(/[?&]live=/)
  await expect(arrival(page)).toHaveCount(0)
})

test('the author arrives once: the slot runs, and Done, Escape and a reload end it', async ({
  page,
}) => {
  await arriveLive(
    page,
    { articleId: ARTICLE._id, age: 1_000 },
    '&pay=own-article&acct=writer'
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
    '&pay=own-article&acct=writer'
  )
  await expect(arrival(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(arrival(page)).toHaveCount(0)

  // A reload runs nothing again: the parameter and the token are gone.
  await arriveLive(
    page,
    { articleId: ARTICLE._id, age: 1_000 },
    '&pay=own-article&acct=writer'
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
    await arriveLive(page, token, '&pay=own-article&acct=writer')
    await expect(page).not.toHaveURL(/[?&]live=/)
    await expect(arrival(page)).toHaveCount(0)
  }
})

// --- The money layer's answers before a press ---------------------------

/** The balance, opened: a sheet on a phone, the side panel on a desktop. */
const balanceOpen = (page: Page) =>
  page.getByRole('dialog').or(page.locator('aside.qt-pocket-panel:visible'))

/** The money the reader was short of arrives (./fixtures/read/payments.ts). */
const moneyArrives = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __moneyArrives: () => void }).__moneyArrives()
  )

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

// The amounts' row comes with the money, and takes the bar past half of
// these views (a phone upright at 200% page zoom): it goes to the
// article's end there for a reader who had money from the start.
for (const height of [357, 377])
  for (const by of ['a touch', 'a key'] as const)
    test(`at 201x${height}, money that arrives after ${by} on the bar's button leaves the bar where the reader is, until they read on`, async ({
      page,
    }) => {
      test.skip(!touch(page), 'Phone sizes on the touch projects')
      await page.setViewportSize({ width: 201, height })
      await open(page, '&pay=no-balance')
      const dock = page.locator('.qt-read__dock')
      const add = dock.getByRole('button', { name: 'Add money to tip $1' })
      await expect(add).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-docked', '')
      await page.evaluate(() => window.scrollTo(0, 600))
      await expect(dock).not.toHaveAttribute('data-in-flow')
      if (by === 'a key') {
        await add.focus()
        await page.keyboard.press('Enter')
      } else await press(page, add)
      const sheet = page.getByRole('dialog')
      await expect(sheet).toBeVisible()
      await moneyArrives(page)
      if (by === 'a key') await page.keyboard.press('Escape')
      else await press(page, sheet.getByRole('button', { name: 'Close' }))
      await expect(sheet).toHaveCount(0)
      const tip = tipButton(page)
      await expect(tip).toHaveAccessibleName('Tip Tomás $1')
      await settled(page)
      await expect(tip).toBeInViewport({ ratio: 1 })
      await expect(dock).not.toHaveAttribute('data-in-flow')
      if (by === 'a key') {
        // The bar holds the reader's focus: it goes nowhere until that
        // leaves.
        await expect(tip).toBeFocused()
        await page.evaluate(() => window.scrollBy(0, innerHeight * 2))
        await settled(page)
        await expect(tip).toBeInViewport({ ratio: 1 })
        await page.evaluate(() =>
          (document.activeElement as HTMLElement).blur()
        )
      } else {
        // A little reading on, then more than a screen of it.
        await page.evaluate(() => window.scrollBy(0, innerHeight / 2))
        await settled(page)
        await expect(tip).toBeInViewport({ ratio: 1 })
        await page.evaluate(() => window.scrollBy(0, innerHeight))
      }
      await expect(dock).toHaveAttribute('data-in-flow', '')
    })

test('at 201x357, money that arrives with no press on the bar places it as for any reader with money', async ({
  page,
}) => {
  test.skip(!touch(page), 'Phone sizes on the touch projects')
  await page.setViewportSize({ width: 201, height: 357 })
  await open(page, '&pay=no-balance')
  const dock = page.locator('.qt-read__dock')
  await expect(
    dock.getByRole('button', { name: 'Add money to tip $1' })
  ).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-docked', '')
  await expect(dock).not.toHaveAttribute('data-in-flow')
  await moneyArrives(page)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  await expect(dock).toHaveAttribute('data-in-flow', '')
})

for (const [view, width, height, scale] of [
  ['a 390-point phone at 200% page zoom', 195, 422, 100],
  ['a 402-point phone at 200% page zoom', 201, 357, 100],
  ['a 320-point phone', 320, 568, 100],
  ['a 320-point phone at 200% text', 320, 568, 200],
  ['a 390-point phone at 200% text', 390, 664, 200],
] as const)
  test(`${view}: "Add money to tip $1" stands in the bar in full, and the bar keeps to half of the screen`, async ({
    page,
  }) => {
    test.skip(!touch(page), 'Phone sizes on the touch projects')
    await page.setViewportSize({ width, height })
    await textSize(page, scale)
    await open(page, '&pay=no-balance')
    const add = page
      .locator('.qt-read__dock')
      .getByRole('button', { name: 'Add money to tip $1' })
    await expect(add).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-docked', '')
    const { dock } = await dockBoxes(page, add)
    // Every word is drawn inside the button, none cut and none broken.
    const words = await add.evaluate((button) => {
      const label = button.querySelector('.qt-button__label')!
      const range = document.createRange()
      range.selectNodeContents(label)
      const drawn = range.getBoundingClientRect()
      const box = button.getBoundingClientRect()
      return {
        cut:
          getComputedStyle(label).textOverflow === 'ellipsis' &&
          label.scrollWidth > label.clientWidth,
        inside:
          drawn.left >= box.left &&
          drawn.right <= box.right &&
          drawn.top >= box.top &&
          drawn.bottom <= box.bottom,
      }
    })
    expect(words).toEqual({ cut: false, inside: true })
    expect(dock.height).toBeLessThanOrEqual(height / 2)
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
  await expect(receiptIn(page)).toBeVisible()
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
  // Its reach: words in a line of text, pressable past their edges.
  const reach = await inBalance.evaluate((el) => {
    const { width, height } = getComputedStyle(el, '::before')
    return [width, height].map(parseFloat)
  })
  for (const side of reach) expect(side).toBeGreaterThanOrEqual(44)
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
  await expect(dock).toContainText('Checking this tip', { timeout: 6000 })
  await expect(inBalance).toBeVisible()
  expect(await height()).toBe(idle)
  await page.request.post(`/api/release?run=${run}`)
  await expect(dock).toContainText('Sent')
  await expect(inBalance).toHaveCount(0)
  expect(await height()).toBe(idle)
})

for (const [font, wide] of FONTS)
  test(`a tip still not known after a reload, in ${font}: the earlier-tip row takes the balance's place, and goes when the tip is answered`, async ({
    page,
  }) => {
    await page.request.post(`/api/hold?run=${run}`)
    await open(page)
    if (wide) await setInAWideFont(page)
    const dock = page.locator('.qt-read__dock')
    const height = async () => Math.round((await dock.boundingBox())!.height)
    const idle = await height()
    await press(page, tipButton(page))
    await expect(dock).toContainText('Sending')
    // Another page view: this bar pressed nothing, so the tip is an earlier one.
    await page.reload()
    if (wide) await setInAWideFont(page)
    const row = dock.locator('[data-row="earlier"]')
    await expect(row).toBeVisible()
    // The whole row is the way to Balance.
    const toBalance = row.getByRole('button', {
      name: 'Checking 1 earlier tip',
    })
    await expect(toBalance).toBeVisible()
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
    stored.account = 'u1'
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

test('a signed-out Keep whose Keep and Share do not load after sign-in: the failure is said once, the keep never lands on another line, and its own line gets it once', async ({
  page,
}) => {
  await open(page, '&pay=signed-out')
  await tapLine(page, 'rarely remembers')
  await press(page, page.locator('.qt-read__dock').locator('.qt-keep'))
  await expect(page).toHaveURL(/\/(login|signin)\?returnTo=/)
  await signedIn(page)
  // Back on the article, with the part's file failing every load.
  await open(page, '&line-acts=fail')
  const failed = page.getByText('This did not load.', { exact: true })
  // Its retries while the line is drawn (500, 2000 and 5000 ms), then said.
  await expect(failed).toHaveCount(1, { timeout: 15_000 })
  const mutations = async () =>
    (await (await page.request.get(`/api/mutations?run=${run}`)).json()) as {
      name: string
      args: { text?: string }
    }[]
  expect(await mutations()).toEqual([])
  // Another line is chosen while the file still fails, then the file can
  // come (the drawn part tries again after 500 ms): that line has Keep,
  // unpressed and ready, and the earlier keep is not made under it.
  await tapLine(page, 'person next to')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toContainText(
    'person next to'
  )
  await releaseLineActs(page)
  const keep = actsRow(page).getByRole('button', { name: 'Keep this line' })
  await expect(keep).toBeVisible()
  await expect(keep).toHaveAttribute('aria-pressed', 'false')
  await expect(keep).not.toHaveAttribute('aria-busy', 'true')
  await page.waitForTimeout(500)
  expect(await mutations()).toEqual([])
  // Back on the line the reader asked to keep: kept there, once.
  await tapLine(page, 'rarely remembers')
  await expect(
    actsRow(page).getByRole('button', { name: 'Keep this line' })
  ).toHaveAttribute('aria-pressed', 'true')
  await expect
    .poll(async () => (await mutations()).map((m) => [m.name, m.args.text]))
    .toEqual([['highlights:createHighlight', LINES.quote]])
  await page.waitForTimeout(500)
  expect(await mutations()).toHaveLength(1)
  // Said once: no second word for the same failure.
  expect(await failed.count()).toBeLessThanOrEqual(1)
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
  // A chosen line keeps it, beside Keep and Share.
  await tapLine(page, 'person next to')
  const open_ = page.getByRole('button', {
    name: 'about 18 dollars 40 ready to tip. Open balance',
  })
  await expect(open_).toBeVisible()
  await press(page, open_)
  await expect(balanceOpen(page).first()).toBeVisible()
})

// The caption is a part the bar loads once the reader is signed in. Until it
// is here the note's line is empty: its arrival must move nothing.
for (const [name, scale, line] of [
  ['at the default text size', 100, false],
  ['with a line chosen', 100, true],
  ['at 200% text', 200, false],
] as const) {
  test(`the balance caption arriving late moves nothing, ${name}: the dock's height and place, and the text`, async ({
    page,
  }) => {
    test.skip(!touch(page), 'The dock shows the caption below 1024 px')
    if (scale !== 100) await textSize(page, scale)
    await open(page)
    // With a line chosen, its Keep and Share share the row: measured once
    // they are here.
    if (line) {
      await tapLine(page, 'person next to')
      await expect(page.locator('.qt-read__dock .qt-keep')).toBeVisible()
    }
    const caption = page.locator('.qt-read__dock .qt-balance-caption')
    await expect(caption).toBeVisible()
    /** Where the dock, its rows and the text are, in CSS pixels. */
    const places = () =>
      page.evaluate(() => {
        const box = (selector: string) => {
          const node = document.querySelector(selector)
          if (!node) return null
          const { top, height, left, width } = node.getBoundingClientRect()
          return { top, height, left, width }
        }
        return {
          scroll: window.scrollY,
          dock: box('.qt-read__dock'),
          top: box('.qt-read__dock .qt-read__top'),
          testnet: box('.qt-read__dock .qt-read__testnet-first'),
          control: box('.qt-read__dock .qt-tip__button'),
          text: box('#s-2-0'),
          title: box('h1'),
        }
      })
    const arrived = await places()
    // Before the code is here: the line drawn empty, the caption not laid
    // out.
    await page.addStyleTag({
      content: '.qt-balance-caption { display: none !important; }',
    })
    await expect(caption).toBeHidden()
    const before = await places()
    expect(before).toEqual(arrived)
    expect(arrived.dock?.height).toBeGreaterThan(0)
    expect(arrived.testnet?.height).toBeGreaterThan(0)
  })
}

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
  await expect(receiptIn(page)).toBeVisible()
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
  await expect(barButton(page)).toHaveText(/Tip Tomás\s*\$1/)
  expect((await server(page)).requests).toBe(0)
  await loadMoneyLayer(page)
  await expect(receiptIn(page)).toBeVisible()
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
  const box = (await barButton(page).boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  if (touch(page)) await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)
  await loadMoneyLayer(page)
  await expect(receiptIn(page)).toBeVisible()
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
  await expect(receiptIn(page)).toBeVisible()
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

// The money layer comes, fails or breaks while the reader's focus is on the
// bar: it stays there, on the one control that now stands in the place.
/** Every button and link that a reader sees in the bar's place. */
const inPlace = (page: Page) =>
  page
    .locator('.qt-read__dock [data-focus-slot]')
    .locator('a, button')
    .filter({ visible: true })
/** One control stands in the place, by this name, and it has the focus. */
async function onlyControlHasFocus(page: Page, name: RegExp) {
  await expect(inPlace(page)).toHaveAccessibleName(name)
  await expect(inPlace(page)).toBeFocused()
}
const focusInPlace = (page: Page) =>
  page.evaluate(
    () => !!document.activeElement?.closest('.qt-read__dock [data-focus-slot]')
  )

test('the money layer replaces the button that has the focus: it is on the new one', async ({
  page,
}) => {
  await open(page, '&pay=no-balance&tipbar=hold')
  await tipButton(page).focus()
  await onlyControlHasFocus(page, /^Tip Tomás \$1$/)
  await loadMoneyLayer(page)
  await onlyControlHasFocus(page, /^Add money to tip/)
  await expect(tipButton(page)).toHaveCount(0)
})

test('the money layer does not load, and loads when tried again: the focus stays on the bar', async ({
  page,
}) => {
  await open(page, '&pay=no-balance&tipbar=hold-fail')
  await tipButton(page).focus()
  await page.evaluate(() => window.loadReadFixtureTip!())
  await onlyControlHasFocus(page, /^Try again$/)
  await page.keyboard.press('Enter')
  await liveIn(page)
  await onlyControlHasFocus(page, /^Add money to tip/)
  expect((await server(page)).requests).toBe(0)
})

test('the money layer breaks, and comes back when tried again: the focus stays on the bar', async ({
  page,
}) => {
  await open(page, '&pay=no-balance&tipbar=breaks')
  await liveIn(page)
  await inPlace(page).focus()
  await onlyControlHasFocus(page, /^Add money to tip/)
  await page.evaluate(() => window.breakReadFixtureTip!())
  await onlyControlHasFocus(page, /^Try again$/)
  // The article is as it was.
  await expect(page.locator('#read-body')).toContainText(LINES.opening)
  await page.keyboard.press('Enter')
  await liveIn(page)
  await onlyControlHasFocus(page, /^Add money to tip/)
})

for (const by of ['a key', 'a press'] as const)
  for (const [then, query] of [
    ['comes', 'hold'],
    ['does not load', 'hold-fail'],
  ] as const)
    test(`focus that the reader moved off the bar by ${by} is not taken back when the money layer ${then}`, async ({
      page,
    }) => {
      await open(page, `&pay=no-balance&tipbar=${query}`)
      await tipButton(page).focus()
      if (by === 'a key')
        await expect(async () => {
          await page.keyboard.press(`Shift+${tabKey(page)}`)
          expect(await focusInPlace(page)).toBe(false)
        }).toPass({ timeout: 10_000 })
      else {
        await press(page, page.getByRole('heading', { level: 1, name: TITLE }))
        expect(await focusInPlace(page)).toBe(false)
      }
      const there = await page.evaluateHandle(() => document.activeElement)
      await page.evaluate(() => window.loadReadFixtureTip!())
      await expect(inPlace(page)).toHaveAccessibleName(
        query === 'hold' ? /^Add money to tip/ : /^Try again$/
      )
      // Past the frame that a late move would need.
      await page.waitForTimeout(200)
      expect(
        await there.evaluate((node) => node === document.activeElement)
      ).toBe(true)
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
  await expect(receiptIn(page)).toBeVisible()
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
  await expect(receiptIn(page)).toBeVisible()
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
  // The second tap of a double tap was for $0.10 too: it sends nothing.
  await press(page, missed)
  await page.waitForTimeout(SELF_CLOSE_HOLD_MS)
  expect((await server(page)).requests).toBe(0)
  // A press now states $1 and sends $1.
  await press(page, missed)
  await expect(receiptIn(page)).toBeVisible()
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
  await expect(receiptIn(page)).toBeVisible()
  const { accepted } = await server(page)
  expect(accepted).toHaveLength(1)
  expect(accepted[0]!.target.passage).toBeUndefined()
  // The receipt stands until the reader puts it away; then lines may change
  // again, and the resumed line is chosen. Nothing more is sent.
  await page.waitForTimeout(500)
  await expect(receiptIn(page)).toBeVisible()
  await page.keyboard.press('Escape')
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
  await expect(receiptIn(page)).toBeVisible()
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
  await expect(page.locator('.qt-read__dock .qt-keep')).toBeVisible()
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
  await expect(page.locator('.qt-read__dock .qt-keep')).toBeVisible()
  // The page moves two frames after the choice, and slides: on a busy
  // machine that is later than Keep. Wait until the line is clear of the
  // bar, then until the page is still.
  const gap = () =>
    page.evaluate(() => {
      const bar = document
        .querySelector('.qt-read__dock')!
        .getBoundingClientRect()
      const mark = document.querySelector('mark.qt-mark[data-state="chosen"]')!
      const rects = [...mark.getClientRects()]
      return bar.top - Math.max(...rects.map((r) => r.bottom))
    })
  await expect.poll(gap).toBeGreaterThanOrEqual(0)
  await settled(page)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(low)
  expect(await gap()).toBeGreaterThanOrEqual(0)
  expect(await gap()).toBeLessThan(40)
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
  // Past the time in which a new sheet takes no pointer's press.
  await page.waitForTimeout(SETTLE_MS + 100)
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
  await tipTakesAPress(page)
  await press(page, tipButton(page))
  await expect(receiptIn(page)).toBeVisible()
  expect((await server(page)).accepted).toHaveLength(1)
})

test('back from sign-in, the line is chosen again where the reader left it', async ({
  page,
}) => {
  await open(page, '&pay=signed-out&offer=high')
  await linesLoaded(page)
  await asTheReader(page)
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
  // The line comes back to where it was. Its place is set a few frames after
  // its mark, so a page that stands still for a moment can still be on its
  // way: wait for the place itself.
  const moved = async () => Math.abs((await lineTop()) - before.top)
  await expect.poll(moved, { message: `y ${before.y}` }).toBeLessThanOrEqual(2)
  // And it stays: the reader's saved place does not move the page.
  await scrollQuiet(page)
  expect(await moved(), `y ${before.y}`).toBeLessThanOrEqual(2)
  expect((await server(page)).requests).toBe(0)
})

for (const [reader, does] of [
  ['still', 'leaves the line where the reader left it'],
  ['nudged', 'brings back the line of a reader who only nudged the page'],
  ['scrolled', 'does not take back a reader who has scrolled'],
] as const)
  test(`back from sign-in, a late reading font ${does}`, async ({ page }) => {
    const scrolled = reader === 'scrolled'
    test.skip(
      !touch(page),
      'On a wide page this text breaks alike in both fonts'
    )
    await open(page, '&pay=signed-out&offer=high')
    await linesLoaded(page)
    await asTheReader(page)
    await tapLine(page, 'person next to')
    await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
      LINES.gate
    )
    await placeHeld(page)
    const line = () =>
      page.evaluate(() => ({
        top: document
          .querySelector('mark.qt-mark[data-state="chosen"]')!
          .getBoundingClientRect().top,
        text: document.getElementById('read-body')!.getBoundingClientRect()
          .height,
      }))
    const before = await line()
    await press(
      page,
      page
        .locator('.qt-read__dock')
        .getByRole('link', { name: 'Tip this line $1', exact: true })
    )
    await expect(page).toHaveURL(/\/(login|signin)\?returnTo=/)
    await signedIn(page)
    const send = await holdFonts(page)
    await page.goto(`${ARTICLE_PATH}?run=${run}`, { waitUntil: 'commit' })
    await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
      LINES.gate
    )
    const moved = async () => Math.abs((await line()).top - before.top)
    await expect.poll(moved).toBeLessThanOrEqual(2)
    if (scrolled) {
      await page.keyboard.press('PageDown')
      await scrollQuiet(page)
      expect(await moved()).toBeGreaterThan(200)
    }
    if (reader === 'nudged') await nudge(page)
    const early = await line()
    // The fonts come, and the text breaks into other lines.
    send()
    await expect.poll(async () => (await line()).text).not.toBe(early.text)
    if (!scrolled) await expect.poll(moved).toBeLessThanOrEqual(2)
    await scrollQuiet(page)
    if (scrolled) expect(await moved()).toBeGreaterThan(200)
    else expect(await moved()).toBeLessThanOrEqual(2)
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

for (const only of ['touched', 'nudged'])
  test(`back from sign-in, a reader who only ${only} the page before the lines arrived is brought back to their line`, async ({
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
    const title = page.getByRole('heading', { level: 1, name: TITLE })
    await expect(title).toBeVisible()
    await page.waitForFunction(
      () => typeof window.mountReadFixtureLines === 'function'
    )
    // A tap that scrolls nothing.
    await press(page, title)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    if (only === 'nudged') await nudge(page)
    await page.evaluate(() => window.mountReadFixtureLines!())
    const chosen = page.locator('mark.qt-mark[data-state="chosen"]')
    await expect(chosen).toHaveText(LINES.gate, { timeout: 5000 })
    await scrollQuiet(page)
    // In view, clear of the bar at the foot.
    const line = (await chosen.boundingBox())!
    const bar = (await page.locator('.qt-read__dock').boundingBox())!
    expect(line.y).toBeGreaterThan(0)
    expect(line.y + line.height).toBeLessThan(bar.y)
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
  await expect(receiptIn(page)).toBeVisible()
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

test('a tipped line chosen again shows its chosen tick, not the check', async ({
  page,
}) => {
  await open(page)
  await tapLine(page, 'kept a ledger')
  await press(page, tipButton(page))
  await expect(receiptIn(page)).toBeVisible()
  // The glyph: the check's own box takes no size.
  const check = page.locator('#read-body .qt-mark__check > *').first()
  await expect(check).toBeVisible()
  await receiptAtRest(page)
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
  const status = barButton(page)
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
  await expect(receiptIn(page)).toBeVisible()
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
  await expect(page.locator('.qt-tip__note')).toBeVisible()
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

/** The bar is closed as a reader sees it: the line is in view, and nothing
 * in view says Tip, as a button or as a link. */
async function expectTippingClosed(page: Page) {
  const dock = page.locator('.qt-read__dock')
  await expect(
    dock.getByText('Tipping is not available now.').filter({ visible: true })
  ).toHaveCount(1)
  await expect(
    dock.locator('a, button').filter({ visible: true, hasText: /^Tip\b/ })
  ).toHaveCount(0)
}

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
  await expectTippingClosed(page)
  // Lines can still be chosen and read.
  await tapLine(page, 'person next to')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate
  )
  await expectTippingClosed(page)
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

// A paused backend (#663): a live read it refuses is asked again on its own,
// so the page comes back after the resume with no reload.

/** How long a read drawn anew waits for its answer in the fixture
 * (`backend=paused`), with a margin. */
const LATE_ANSWER_MS = 500

/** Marks this document, so a reload would show as a new one. */
const markDocument = (page: Page) =>
  page.evaluate(() => {
    ;(window as unknown as { __samePage?: boolean }).__samePage = true
  })
const sameDocument = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __samePage?: boolean }).__samePage === true
  )
const resumeBackend = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { backend: { resume: () => void } }).backend.resume()
  )
const pauseBackend = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { backend: { pause: () => void } }).backend.pause()
  )

test('a paused backend closes tipping, and tipping opens again after the resume with no reload', async ({
  page,
}) => {
  await open(page, '&backend=paused')
  await markDocument(page)
  const dock = page.locator('.qt-read__dock')
  await expectTippingClosed(page)
  await expect(page.locator('#read-body')).toContainText(LINES.opening)
  // From now on, note whether tipping ever shows as open while paused: the
  // read asked again first has no answer, and that must not open it.
  await page.evaluate(() => {
    const w = window as unknown as { __opened?: boolean }
    w.__opened = false
    const dock = document.querySelector('.qt-read__dock')!
    const look = () => {
      if (!dock.textContent?.includes('Tipping is not available now.'))
        w.__opened = true
    }
    new MutationObserver(look).observe(dock, {
      subtree: true,
      childList: true,
      characterData: true,
    })
  })
  const asks = () =>
    page.evaluate(() =>
      (
        window as unknown as { backend: { asks: (name: string) => number } }
      ).backend.asks('articles:getArticleVersion')
    )
  // The first ask again (after 5 s) is refused too.
  await expect.poll(asks, { timeout: 10_000 }).toBeGreaterThanOrEqual(2)
  await page.waitForTimeout(200)
  await expect(dock).toContainText('Tipping is not available now.')
  expect(
    await page.evaluate(
      () => (window as unknown as { __opened?: boolean }).__opened
    )
  ).toBe(false)
  await resumeBackend(page)
  // The next ask (10 s after the last) answers: tipping opens.
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1', {
    timeout: 15_000,
  })
  await expect(dock).not.toContainText('Tipping is not available now.')
  // A second pause on the same page starts from the first rest again: the
  // read is asked after 5 s, not after twice the last rest (20 s).
  await pauseBackend(page)
  await expectTippingClosed(page)
  await resumeBackend(page)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1', {
    timeout: 9_000,
  })
  expect(await sameDocument(page)).toBe(true)
  expect((await server(page)).requests).toBe(0)
})

test('signed out, a paused backend closes the bar in view: the line, and no link to tip', async ({
  page,
}) => {
  await open(page, '&pay=signed-out&backend=paused')
  await markDocument(page)
  await expectTippingClosed(page)
  // With a line chosen too.
  await tapLine(page, 'person next to')
  await expect(page.locator('mark.qt-mark[data-state="chosen"]')).toHaveText(
    LINES.gate
  )
  await expectTippingClosed(page)
  await resumeBackend(page)
  // The read asked again answers: the link to tip is back, with no reload.
  await expect(
    page.locator('.qt-read__dock a.qt-read__signin').filter({ visible: true })
  ).toHaveCount(1, { timeout: 15_000 })
  await expect(
    page
      .locator('.qt-read__dock')
      .getByText('Tipping is not available now.')
      .filter({ visible: true })
  ).toHaveCount(0)
  expect(await sameDocument(page)).toBe(true)
})

test('a paused backend on the app error screen: the outage words, then the page again after the resume with no reload', async ({
  page,
}) => {
  await page.route(VIDEO_HOST, (route) => route.abort())
  await page.goto(`${ARTICLE_PATH}?run=${run}&backend=paused&route=unguarded`)
  const notice = page.locator('.qt-notice')
  const heading = unavailableHeading({ noun: 'This page' })
  await expect(notice).toContainText(heading)
  await expect(notice).toContainText(UNAVAILABLE_DETAIL)
  await expect(page.getByText('This page did not load')).toHaveCount(0)
  const title = page.getByRole('heading', { level: 1, name: TITLE })
  await expect(title).toHaveCount(0)
  await markDocument(page)
  // Still paused when the screen asks again on its own (after 5 s): the
  // words stay.
  await page.waitForTimeout(5_500)
  await expect(notice).toContainText(heading)
  await expect(title).toHaveCount(0)
  await resumeBackend(page)
  // The next try comes 10 s after the last (the rest doubles).
  await expect(title).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(LATE_ANSWER_MS)
  await expect(page.locator('#read-body')).toContainText(LINES.opening)
  await expect(page.getByText(heading)).toHaveCount(0)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Tomás $1')
  expect(await sameDocument(page)).toBe(true)
})

/** Opens the page as the server sends it, with its script held back until
 * `release` is called: the dock's tip button is there, React is not. On the
 * page's real clock (`arrive=real`, fixtures/read/pageShown.ts): a press in
 * the page's first moments is not a tip (components/read/pageShown.ts), so
 * a case about a press before the scripts makes it after `pastTheLimit`. */
async function openBeforeScripts(
  page: Page,
  clock: 'real' | 'fixture' = 'real'
) {
  let release!: () => void
  const gate = new Promise<void>((done) => (release = done))
  await page.route(VIDEO_HOST, (route) => route.abort())
  await page.route(/\/[^/?]+\.js(\?|$)/, async (route) => {
    await gate
    await route.continue()
  })
  // A module script runs before DOMContentLoaded, so held back it holds
  // that event too: wait for the navigation only.
  await page.goto(`${ARTICLE_PATH}?run=${run}&early=1&arrive=${clock}`, {
    waitUntil: 'commit',
  })
  const button = page.locator('.qt-tip__button[data-early-tip]')
  await expect(button).toBeVisible()
  /** The page has been up for longer than a press that comes with it. */
  const pastTheLimit = () => page.waitForTimeout(WITH_PAGE_MS + 100)
  // A real press at the button, with no wait for animation frames: WebKit
  // gives none while the page's script is held back.
  const tap = async () => {
    const box = (await button.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  return { button, release, tap, pastTheLimit }
}

test('a tip pressed before the page scripts run is held, looks taken, and is sent once', async ({
  page,
}) => {
  // WebKit here records no first paint while the page script is held back
  // (the paint record appears only after the script runs), so there every
  // press before the scripts comes with the page: the next case.
  test.skip(isWebKit(page), 'No first paint on record before the scripts')
  const { button, release, tap, pastTheLimit } = await openBeforeScripts(page)
  await pastTheLimit()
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

test('a tip pressed before the scripts, in the first moments of the page, is not sent, the bar says so, and the next press is the tip', async ({
  page,
}) => {
  const { release, tap, pastTheLimit } = await openBeforeScripts(page)
  // With the page: the second press of the gesture that opened it, say.
  await tap()
  release()
  await expect(page.locator('.qt-read__dock')).toContainText('Nothing sent', {
    timeout: 8000,
  })
  await expect(page.locator('.qt-read__said')).toHaveText(
    'Nothing was sent. Tap to tip again.'
  )
  // Not kept for later either.
  await pastTheLimit()
  expect((await server(page)).requests).toBe(0)
  // The button takes the next press: one press, one tip. (It reads
  // "Nothing sent. Tap to tip $1" until then.)
  await page
    .locator('.qt-read__dock .qt-tip__button')
    .filter({ visible: true })
    .click()
  await expect
    .poll(async () => (await server(page)).accepted.length, { timeout: 8000 })
    .toBe(1)
  await page.waitForTimeout(500)
  expect((await server(page)).accepted).toHaveLength(1)
})

test('a tip pressed before the scripts, with the scripts later than its limit, is not sent and the bar says so', async ({
  page,
}) => {
  const { release, tap, pastTheLimit } = await openBeforeScripts(page)
  await pastTheLimit()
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
  const { button, release, tap, pastTheLimit } = await openBeforeScripts(page)
  // The server's page stated $2; by the time the bar is ready it states $1.
  await button.evaluate((b) => b.setAttribute('data-early-tip', '200'))
  await pastTheLimit()
  await tap()
  release()
  await expect(page.locator('.qt-read__dock')).toContainText('Nothing sent', {
    timeout: 8000,
  })
  expect((await server(page)).accepted).toHaveLength(0)
})

test("the writer's page has its tip bar at once, and keeps it through a slow sign-in", async ({
  page,
}) => {
  await page.goto(`${ARTICLE_PATH}?run=${run}&page=writer&auth=delay-2500`)
  const bar = page.locator('.qt-read__dock')
  const button = bar.locator('button.qt-tip__button')
  await expect(button).toBeVisible()
  await button.evaluate((el) => Object.assign(el, { first: true }))
  await expect(page.getByRole('button', { name: /^Follow/ })).toBeVisible()
  expect(await button.evaluate((el) => 'first' in el)).toBe(true)
  await expect(page.getByRole('button', { name: 'Edit profile' })).toHaveCount(
    0
  )
})

test("a writer's own page offers them no tip, not even before the sign-in stands", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const seen: string[] = []
    Object.assign(window, { seen })
    new MutationObserver(() => {
      if (document.querySelector('.qt-read__dock')) seen.push('bar')
    }).observe(document, { childList: true, subtree: true })
  })
  await page.goto(
    `${ARTICLE_PATH}?run=${run}&page=writer&follow=own&auth=delay-1500`
  )
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Edit profile' })).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Lines readers tipped' })
  ).toBeVisible()
  await expect(page.getByRole('button', { name: /^Follow/ })).toHaveCount(0)
  expect(
    await page.evaluate(() => (window as unknown as { seen: string[] }).seen)
  ).toEqual([])
})

// The first tab has an unanswered payment. The other tab can see it at
// the press, but the answer arrives before it loads its payment code.
// The fixture retries *its own* outbox on load, so give each tab a run
// of its own and mirror the pending request under the shared key.
// With no recorded first paint WebKit can count the page as new when
// the module starts. Repeat before hydration with the fixture clock too:
// the press then stands or falls on the pending request alone.
for (const when of [
  'before hydration',
  'after hydration',
  'before hydration with the fixture clock',
]) {
  test(`a press in a second tab ${when} cannot repeat an unfinished tip`, async ({
    page,
    context,
  }) => {
    const otherRun = `${run}-first`
    const first = await context.newPage()
    const totals = async () => {
      const both = await Promise.all([server(first, otherRun), server(page)])
      return {
        requests: both.map((s) => s.requests),
        accepted: both.map((s) => s.accepted.map((entry) => entry.cents)),
      }
    }
    await open(first, '&arrive=real', otherRun)
    await liveIn(first)
    await first.waitForTimeout(WITH_PAGE_MS + 200)
    await first.request.post(`/api/hold?run=${otherRun}`)
    const [outgoing] = await Promise.all([
      first.waitForRequest(
        (r) =>
          r.method() === 'POST' && new URL(r.url()).pathname === '/api/tips',
        { timeout: 8_000 }
      ),
      press(first, tipButton(first)),
    ])
    const { requestId, cents } = outgoing.postDataJSON()
    expect(cents).toBe(100)
    await expect
      .poll(async () => (await server(first, otherRun)).requests)
      .toBe(1)
    const entry: OutboxEntry = {
      userId: 'u1',
      pressedFor: 'u1|fixture-session',
      load: 'first-tab',
      requestId,
      amountCents: cents,
      articleId: ARTICLE._id,
      passage: null,
      createdAt: Date.now(),
      estimate: '1',
      meta: { articleTitle: TITLE, writerName: 'Tomás', href: ARTICLE_PATH },
    }
    await first.evaluate(
      ({ key, entry }) => localStorage.setItem(key, JSON.stringify([entry])),
      { key: OUTBOX_KEY, entry }
    )
    await first.waitForTimeout(1_100)

    const clock = when.includes('fixture') ? 'fixture' : 'real'
    const early =
      when === 'after hydration' ? null : await openBeforeScripts(page, clock)
    if (!early) await open(page, '&tipbar=hold&arrive=real')
    await page.bringToFront()
    if (early) await early.pastTheLimit()
    else await page.waitForTimeout(WITH_PAGE_MS + 200)
    // Same origin, different documents. Nothing on this page has been
    // told how the request ended.
    expect(
      await page.evaluate((key) => localStorage.getItem(key), OUTBOX_KEY)
    ).toContain(requestId)
    if (early) {
      await early.tap()
      await expect(early.button).toHaveAttribute('data-early-taken', '')
    } else {
      await press(page, tipButton(page))
      await expect(taken(page)).toHaveCount(1)
    }
    expect(await totals()).toEqual({ requests: [1, 0], accepted: [[], []] })

    await first.request.post(`/api/release?run=${otherRun}`)
    await expect
      .poll(async () => (await server(first, otherRun)).accepted.length)
      .toBe(1)
    await first.evaluate((key) => localStorage.removeItem(key), OUTBOX_KEY)
    // WebKit can show this page the other tab's change a moment late.
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), OUTBOX_KEY))
      .toBeNull()
    if (early) early.release()
    else await loadMoneyLayer(page)

    // Wait for a refusal or an unexpected second request. The control
    // on the earlier build must catch the second request at this point.
    await expect
      .poll(
        async () =>
          (await server(page)).requests > 0 ||
          (await barButton(page).filter({ hasText: 'No new tip' }).count()) > 0
      )
      .toBeTruthy()
    expect(await totals()).toEqual({ requests: [1, 0], accepted: [[100], []] })
    // The first tab's tip went through: the words do not say "Nothing sent".
    await expect(barButton(page)).toHaveText('No new tip. Tap to tip $1')
    await expect(page.locator('.qt-read__dock .qt-read__said')).toHaveText(
      'No new tip was sent. An earlier tip may have gone through. Tap to tip again.'
    )
    // Even where the page counted as new at hydration, it is now old
    // enough to accept a new press.
    await page.waitForTimeout(WITH_PAGE_MS + 200)
    await expect(barButton(page)).toHaveText('No new tip. Tap to tip $1')
    await press(page, barButton(page))
    await expect
      .poll(totals)
      .toEqual({ requests: [1, 1], accepted: [[100], [100]] })
    await page.waitForTimeout(500)
    expect(await totals()).toEqual({
      requests: [1, 1],
      accepted: [[100], [100]],
    })
  })
}

// A first tip of this reader is saved, not sent, and this browser keeps a
// record of it. The page as the server sends it still has its tip button. Its
// press was made before the page could say so. The saved tip is sent, and its
// record goes, before the page's script is here: the press is no other tip.
// The fixture's clock, as above: else WebKit counts the press as one that came
// with the page. With another reader's record the same press is one tip.
for (const theirs of [true, false])
  test(`a press before hydration while a first tip of ${
    theirs
      ? 'this reader is saved, sent before the script is here: no tip, and the next press is one'
      : 'another reader is saved: one tip'
  }`, async ({ page }) => {
    // In the page alone: WebKit gives the frame of a video that was not loaded
    // the page's own storage, and the record would come back with it.
    await page.addInitScript(
      ({ key, record }) => {
        if (window.top === window)
          localStorage.setItem(key, JSON.stringify(record))
      },
      {
        key: FIRST_TIP_RECORD,
        record: {
          id: 'saved-before',
          articleId: ARTICLE._id,
          at: Date.now() - 60_000,
          user: theirs ? 'u1' : 'u2',
          amount: { cents: 100, display: '$1.00', short: '$1' },
          passage: null,
          about: { amount: '$1', writer: 'Tomás', title: TITLE },
          saved: { endsAt: Date.now() + 86_400_000, path: ARTICLE_PATH },
        },
      }
    )
    const { button, release, tap, pastTheLimit } = await openBeforeScripts(
      page,
      'fixture'
    )
    await pastTheLimit()
    await tap()
    await expect(button).toHaveAttribute('data-early-taken', '')
    await page.evaluate((key) => localStorage.removeItem(key), FIRST_TIP_RECORD)
    release()
    const accepted = async () =>
      (await server(page)).accepted.map((entry) => entry.cents)
    if (theirs) {
      // A refusal, or a request that nobody meant.
      await expect
        .poll(
          async () =>
            (await server(page)).requests > 0 ||
            (await barButton(page).filter({ hasText: 'No new tip' }).count()) >
              0
        )
        .toBeTruthy()
      expect((await server(page)).requests).toBe(0)
      await expect(barButton(page)).toHaveText('No new tip. Tap to tip $1')
      await expect(page.locator('.qt-read__dock .qt-read__said')).toHaveText(
        'No new tip was sent. An earlier tip may have gone through. Tap to tip again.'
      )
      await liveIn(page)
      await page.waitForTimeout(WITH_PAGE_MS + 200)
      expect((await server(page)).requests).toBe(0)
      // Gone as this press begins, in the page and in every frame that has
      // its storage: only a press beside a record is no tip.
      expect(
        await page.evaluate((key) => {
          const frames = [...document.querySelectorAll('iframe')]
          return [window, ...frames.map((frame) => frame.contentWindow)].map(
            (of) => {
              try {
                return of?.localStorage.getItem(key) ?? null
              } catch {
                // Another site's frame.
                return null
              }
            }
          )
        }, FIRST_TIP_RECORD)
      ).not.toContainEqual(expect.any(String))
      await press(page, barButton(page))
    }
    await expect.poll(accepted, { timeout: 8000 }).toEqual([100])
    await page.waitForTimeout(500)
    expect(await accepted()).toEqual([100])
    expect((await server(page)).requests).toBe(1)
  })

// A tip of this reader has no answer yet in another tab. The reader holds
// the ready button here while that tip gets its answer there. They have not
// seen that end, so the press is not a tip: the bar says that no new tip
// was sent, and the next press is one. With no other tip standing, the
// same held press is one tip.
for (const how of ['a pointer', 'Space'] as const)
  for (const stands of [true, false])
    test(`${how} held on the ready button while ${
      stands
        ? 'a tip of this reader gets its answer in another tab: no tip, and the next press is one'
        : 'no other tip stands: one tip'
    }`, async ({ page, context }) => {
      const first = await context.newPage()
      await open(first, '', `${run}-first`)
      await open(page, '&arrive=real')
      await liveIn(page)
      await page.bringToFront()
      await page.waitForTimeout(WITH_PAGE_MS + 200)
      const entry: OutboxEntry = {
        userId: 'u1',
        pressedFor: 'u1|fixture-session',
        load: 'first-tab',
        requestId: 'held-in-the-other-tab',
        amountCents: 100,
        articleId: ARTICLE._id,
        passage: null,
        createdAt: Date.now(),
        estimate: '1',
        meta: { articleTitle: TITLE, writerName: 'Tomás', href: ARTICLE_PATH },
      }
      if (stands)
        await first.evaluate(
          ({ key, entry }) =>
            localStorage.setItem(key, JSON.stringify([entry])),
          { key: OUTBOX_KEY, entry }
        )
      // What this page reads of the other tab's tips. WebKit can show a
      // page the other tab's change a moment late.
      const stored = () =>
        page.evaluate((key) => localStorage.getItem(key), OUTBOX_KEY)
      if (stands) await expect.poll(stored).toContain(entry.requestId)
      const button = tipButton(page)
      await expect(button).toBeVisible()
      await settled(page)
      const box = (await button.boundingBox())!
      if (how === 'Space') {
        await button.focus()
        await page.keyboard.down('Space')
      } else {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.down()
      }
      await page.waitForTimeout(150)
      // The other tab's tip has its answer: its entry is gone.
      if (stands) {
        await first.evaluate((key) => localStorage.removeItem(key), OUTBOX_KEY)
        await expect.poll(stored).toBeNull()
      }
      await page.waitForTimeout(150)
      if (how === 'Space') await page.keyboard.up('Space')
      else await page.mouse.up()
      const requests = async () => (await server(page)).requests
      if (!stands) {
        await expect.poll(requests).toBe(1)
        await page.waitForTimeout(500)
        expect(await server(page)).toMatchObject({
          requests: 1,
          accepted: [{ cents: 100 }],
        })
        return
      }
      await expect(barButton(page)).toHaveText('No new tip. Tap to tip $1')
      await page.waitForTimeout(700)
      expect(await requests()).toBe(0)
      await press(page, barButton(page))
      await expect.poll(requests).toBe(1)
      await page.waitForTimeout(500)
      expect(await server(page)).toMatchObject({
        requests: 1,
        accepted: [{ cents: 100 }],
      })
    })
