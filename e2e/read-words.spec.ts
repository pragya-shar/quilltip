import { expect, test, type Page } from '@playwright/test'
import { sentenceSearch } from '../convex/lib/searchSentence'
import { canonicalText } from '../lib/passages/sentences'
import { textVersion, wordsAnchor } from '../lib/passages/textVersion'
import {
  ARTICLE_PATH,
  CONTENT,
  LINES,
  TITLE,
  WORDS,
  WORDS_CONTENT,
} from './fixtures/read/article'

// The words a writer was tipped for: the way to their list under their own
// article (components/read/PassageHeat.tsx), and the address that opens the
// article at them (`#w-{version}-{start}-{end}`, components/read/landWords.ts).
// On the read fixture; the version and the offsets are counted here from the
// article’s document, as the server counts them. Real input, but for the
// selection of a whole paragraph.

const VIDEO_HOST = /^https:\/\/www\.youtube-nocookie\.com\//

async function open(page: Page, query = '') {
  await page.route(VIDEO_HOST, (route) => route.abort())
  await page.goto(`${ARTICLE_PATH}?run=words${query}`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

/** The address of `words` in a document: the one at `nth`. */
function address(words: string, content: object = CONTENT, nth = 0) {
  const { text } = canonicalText(content)
  let startOffset = -1
  for (let n = 0; n <= nth; n++)
    startOffset = text.indexOf(words, startOffset + 1)
  expect(startOffset, words).toBeGreaterThanOrEqual(0)
  return `#${wordsAnchor({
    version: textVersion(text),
    startOffset,
    endOffset: startOffset + words.length,
  })}`
}

/** The lines are there: the browser's first visit is written down. */
const linesLoaded = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain('qt_opened=')

/** Waits until the page has not scrolled for a while. */
const scrollQuiet = (page: Page, quietMs = 500) =>
  page.evaluate(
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

const scrolledTo = (page: Page) => page.evaluate(() => window.scrollY)

/** The marked words, and where they begin in the text; null with no mark. */
const marked = (page: Page) =>
  page.evaluate(() => {
    const range = [...(CSS.highlights.get('qt-read-words') ?? [])][0] as
      | Range
      | undefined
    if (!range) return null
    const body = document.getElementById('read-body')!
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    let seen = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest('figcaption, [data-read-skip]')) continue
      if (node === range.startContainer)
        return { words: range.toString(), start: seen + range.startOffset }
      seen += node.textContent!.length
    }
    return { words: range.toString(), start: -1 }
  })

/** The room the words have: the header above them and the tip bar below. */
const room = (page: Page) =>
  page.evaluate(() => {
    const range = [...CSS.highlights.get('qt-read-words')!][0] as Range
    const rect = range.getBoundingClientRect()
    const header = document
      .querySelector('.qt-pushed__header:not([data-hidden])')
      ?.getBoundingClientRect()
    const bar = document.querySelector('.qt-read__dock')!
    return {
      above: rect.top - (header?.bottom ?? 0),
      below:
        (bar.hasAttribute('data-in-flow')
          ? innerHeight
          : bar.getBoundingClientRect().top) - rect.bottom,
    }
  })

const nothingChosen = async (page: Page) => {
  await expect(
    page.locator('mark.qt-mark, .qt-read__tick[data-kind="chosen"]')
  ).toHaveCount(0)
  await expect(
    page.locator('.qt-read__dock').getByRole('button', { name: /^Tip/ })
  ).toHaveAccessibleName('Tip Tomás $1')
}

/** The article's own writer, whose bar tips nobody. */
const WRITER = '&acct=writer'
const section = (page: Page) =>
  page.getByRole('region', { name: 'Words readers tipped' })

for (const { name, words, nth = 0 } of [
  { name: 'in a paragraph', words: LINES.bus },
  { name: 'in a list', words: LINES.item },
  { name: 'in a heading', words: WORDS.heading },
  { name: 'across a hard break', words: WORDS.acrossBreak },
  { name: 'beside a picture', words: 'She wrote in pencil' },
  { name: 'in right-to-left text', words: WORDS.rtl },
  { name: 'that stand twice, the first', words: WORDS.twice },
  { name: 'that stand twice, the second', words: WORDS.twice, nth: 1 },
])
  test(`an address opens the article at its words, ${name}, with nothing chosen`, async ({
    page,
  }) => {
    const hash = address(words, WORDS_CONTENT, nth)
    await open(page, `&body=words${hash}`)
    await linesLoaded(page)
    await scrollQuiet(page)
    expect(await marked(page)).toEqual({
      words,
      start: Number(hash.split('-')[2]),
    })
    const { above, below } = await room(page)
    expect(above).toBeGreaterThanOrEqual(0)
    expect(below).toBeGreaterThanOrEqual(0)
    await nothingChosen(page)
  })

test('an address for another text, outside the text, or for half a character opens the article at its top', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const { text } = canonicalText(WORDS_CONTENT)
  const version = textVersion(text)
  const ship = text.indexOf('🚢')
  const accent = text.indexOf('\u0301')
  for (const hash of [
    // The text before its edit.
    address(LINES.late, CONTENT),
    `#w-${version}-${text.length - 4}-${text.length + 1}`,
    `#w-${version}-${ship - 4}-${ship + 1}`,
    `#w-${version}-${ship + 1}-${ship + 4}`,
    `#w-${version}-${accent}-${accent + 4}`,
    `#w-${version}-9-4`,
    '#w-',
  ]) {
    await open(page, `&body=words${hash}`)
    await linesLoaded(page)
    await scrollQuiet(page)
    expect(await scrolledTo(page), hash).toBeLessThanOrEqual(2)
    expect(await marked(page), hash).toBeNull()
    await nothingChosen(page)
  }
  expect(errors).toEqual([])
})

test('the mark goes at the next tap, key or selection, and stays while the page scrolls', async ({
  page,
}) => {
  const hash = address(LINES.late)
  const tap = async () => {
    // Beside the text: a tap on it would choose a line as well.
    const box = (await page.locator('#read-body').boundingBox())!
    await page.mouse.click(box.x + box.width / 2, 300)
  }
  const select = () =>
    page.evaluate(() =>
      getSelection()!.selectAllChildren(document.querySelector('#read-body p')!)
    )
  for (const [way, act] of [
    ['a tap', tap],
    ['a key', () => page.keyboard.press('Shift')],
    ['a selection', select],
  ] as const) {
    await page.goto('about:blank')
    await open(page, hash)
    await expect.poll(() => marked(page), way).not.toBeNull()
    await page.mouse.wheel(0, 40)
    await scrollQuiet(page, 200)
    expect((await marked(page))?.words, way).toBe(LINES.late)
    await act()
    await expect.poll(() => marked(page), way).toBeNull()
  }
})

for (const way of ['a reload', 'Back'] as const)
  test(`after ${way}, a reader who read on is where they were, with no mark`, async ({
    page,
  }) => {
    // Both loads in one font, so one scroll is one place.
    await page.route(/\.woff2/, (route) => route.abort())
    await open(page, address(LINES.quote))
    await expect.poll(() => marked(page)).not.toBeNull()
    await scrollQuiet(page)
    const landed = await scrolledTo(page)
    expect(landed).toBeGreaterThan(100)
    await page.keyboard.press('PageDown')
    await scrollQuiet(page)
    const was = await scrolledTo(page)
    expect(was).toBeGreaterThan(landed + 100)
    if (way === 'Back') {
      await page.route('https://example.org/**', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<h1>Elsewhere</h1>' })
      )
      await page.goto('https://example.org/')
      await page.goBack()
    } else await page.reload()
    await linesLoaded(page)
    await scrollQuiet(page, 900)
    expect(Math.abs((await scrolledTo(page)) - was)).toBeLessThan(4)
    expect(await marked(page)).toBeNull()
  })

test('a reader who scrolls before the lines are there is not moved', async ({
  page,
}) => {
  await open(page, `&hold-lines${address(LINES.late)}`)
  await page.waitForFunction(
    () => typeof window.mountReadFixtureLines === 'function'
  )
  await page.locator('#read-body').hover()
  await page.mouse.wheel(0, 300)
  await scrollQuiet(page)
  const was = await scrolledTo(page)
  expect(was).toBeGreaterThan(100)
  await page.evaluate(() => window.mountReadFixtureLines!())
  await linesLoaded(page)
  await scrollQuiet(page)
  expect(Math.abs((await scrolledTo(page)) - was)).toBeLessThan(4)
  expect((await marked(page))?.words).toBe(LINES.late)
})

test('the mark keeps its words while the reader’s kept line is drawn over the text', async ({
  page,
}) => {
  await open(page, `&kept=1${address(`than it used to. ${LINES.quote}`)}`)
  await expect(page.locator('mark.qt-mark[data-state="kept"]')).toHaveCount(1)
  await expect
    .poll(async () => (await marked(page))?.words)
    .toBe(`than it used to. ${LINES.quote}`)
})

test('a browser that cannot draw the mark lands all the same', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    Object.defineProperty(CSS, 'highlights', { value: undefined })
    Object.defineProperty(window, 'Highlight', { value: undefined })
  })
  await open(page, address(LINES.quote))
  await linesLoaded(page)
  await scrollQuiet(page)
  const line = page.locator('#read-body blockquote')
  await expect(line).toBeInViewport()
  expect(await scrolledTo(page)).toBeGreaterThan(100)
  await nothingChosen(page)
  expect(errors).toEqual([])
})

test('at 200% text on a small phone the words are clear of the header', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.addInitScript(() => {
    const larger = () => {
      if (document.documentElement)
        document.documentElement.style.fontSize = '200%'
      else requestAnimationFrame(larger)
    }
    larger()
  })
  await open(page, address(LINES.item))
  await expect.poll(() => marked(page)).not.toBeNull()
  await scrollQuiet(page)
  expect(
    await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).fontSize)
    )
  ).toBe(32)
  const { above } = await room(page)
  expect(above).toBeGreaterThanOrEqual(0)
  expect(above).toBeLessThan(300)
})

test('only the article’s own writer has the way to the tipped words', async ({
  page,
}) => {
  for (const reader of ['', '&pay=signed-out&acct=writer']) {
    await open(page, reader)
    await linesLoaded(page)
    await scrollQuiet(page)
    await expect(section(page)).toHaveCount(0)
  }
  await open(page, WRITER)
  await expect(section(page)).toContainText('Only you see this.')
  await expect(section(page)).toContainText('Stellar testnet')
  const button = section(page).getByRole('button', { name: 'See the words' })
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  // The list is read when it is opened, not on the visit.
  expect(await page.evaluate(() => window.wordsAsked)).toEqual([])
})

test('with no tip there is no button, a failed newest tip still has one, and a failed read says so', async ({
  page,
}) => {
  const button = section(page).getByRole('button', { name: 'See the words' })
  await open(page, `${WRITER}&words=none`)
  await expect(section(page)).toContainText('When a reader tips a sentence')
  await expect(button).toHaveCount(0)
  await open(page, `${WRITER}&words=failed`)
  await expect(button).toHaveCount(1)
  await open(page, `${WRITER}&words=unavailable`)
  // A read that fails is asked again after one and after three seconds.
  await expect(
    page.getByText('The words readers tipped cannot be shown now.')
  ).toBeVisible({ timeout: 15_000 })
  await expect(section(page)).toHaveCount(0)
})

for (const keys of [false, true])
  test(`from their article the writer opens the words, goes to them, and Back returns${keys ? ', by keys only' : ''}`, async ({
    page,
  }) => {
    await open(page, WRITER)
    const button = section(page).getByRole('button', { name: 'See the words' })
    const press = async (name: string | RegExp, role: 'button' | 'link') => {
      const control = page.getByRole('dialog').getByRole(role, { name })
      if (!keys) return control.click()
      await control.focus()
      await page.keyboard.press('Enter')
    }
    await button.scrollIntoViewIfNeeded()
    if (keys) {
      await button.focus()
      await page.keyboard.press('Enter')
    } else await button.click()
    const sheet = page.getByRole('dialog', { name: 'Words readers tipped' })
    await expect(sheet).toBeVisible()
    expect(await page.evaluate(() => window.wordsAsked)).toEqual([25])
    // In the order of the text, each with what it earned.
    const lines = sheet.locator('.qt-words__line')
    await expect(lines).toHaveCount(2)
    await expect(lines.nth(0)).toContainText(LINES.green)
    await expect(lines.nth(0)).toContainText('$0.975')
    await expect(lines.nth(1)).toContainText(LINES.late)
    await expect(lines.nth(1)).toContainText('$0.0975')
    const was = await scrolledTo(page)
    expect(was).toBeGreaterThan(800)

    await press(LINES.green, 'button')
    await press('Show these words in the article', 'link')
    await expect(sheet).toBeHidden()
    await expect.poll(async () => (await marked(page))?.words).toBe(LINES.green)
    await scrollQuiet(page)
    const { above, below } = await room(page)
    expect(above).toBeGreaterThanOrEqual(0)
    expect(below).toBeGreaterThanOrEqual(0)
    expect(await scrolledTo(page)).toBeLessThan(was - 400)
    // The keys go on from the text, not from the button at its end.
    await expect(page.locator('#read-body')).toBeFocused()
    await expect(page).toHaveURL(new RegExp(`${address(LINES.green)}$`))

    await page.goBack()
    await scrollQuiet(page)
    await expect(page).not.toHaveURL(/#w-/)
    expect(Math.abs((await scrolledTo(page)) - was)).toBeLessThan(40)
    expect(await marked(page)).toBeNull()
  })

test('from one tipped line to another, Back twice returns to each place the writer was at', async ({
  page,
}) => {
  await open(page, WRITER)
  const see = section(page).getByRole('button', { name: 'See the words' })
  const sheet = page.getByRole('dialog', { name: 'Words readers tipped' })
  const left: number[] = []
  for (const line of [LINES.green, LINES.late]) {
    await see.scrollIntoViewIfNeeded()
    await scrollQuiet(page)
    left.push(await scrolledTo(page))
    await see.click()
    await sheet.getByRole('button', { name: line }).click()
    await sheet
      .getByRole('link', { name: 'Show these words in the article' })
      .click()
    await expect.poll(async () => (await marked(page))?.words).toBe(line)
    await scrollQuiet(page)
    expect(Math.abs((await scrolledTo(page)) - left.at(-1)!)).toBeGreaterThan(
      200
    )
  }
  for (const was of left.reverse()) {
    await page.goBack()
    await scrollQuiet(page)
    expect(Math.abs((await scrolledTo(page)) - was)).toBeLessThan(40)
  }
  await expect(page).not.toHaveURL(/#w-/)
})

/** What Compare passages opens, under the way to the words. */
const ranks = (page: Page) => page.locator('#passage-ranks')
const compare = (page: Page) =>
  section(page).getByRole('button', { name: 'Compare passages' })

test('the writer compares passages by amount and time range, and nothing is read before they ask', async ({
  page,
}) => {
  await open(page)
  await expect(compare(page)).toHaveCount(0)
  await open(page, WRITER)
  await expect(compare(page)).toHaveAttribute('aria-expanded', 'false')
  await expect(ranks(page)).toBeHidden()
  await scrollQuiet(page)
  expect(await page.evaluate(() => window.ranksAsked)).toEqual([])
  expect((await compare(page).boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await compare(page).focus()
  await page.keyboard.press('Enter')
  await expect(compare(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(compare(page)).toBeFocused()
  await expect(ranks(page)).toContainText('Stellar testnet, before the fee')
  const list = ranks(page).getByRole('list', { name: 'Top tipped passages' })
  const rows = list.getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('green cloth')
  await expect(rows.nth(0)).toContainText('2 tips')
  await expect(rows.nth(0)).toContainText('2 dollars 50')
  await expect(rows.nth(1)).toContainText('1 tip')
  await expect(ranks(page)).not.toContainText(/supporter|reader who|people/i)
  const widths = await list
    .locator('.qt-passage-ranks__track span')
    .evaluateAll((bars) => bars.map((bar) => (bar as HTMLElement).style.width))
  expect(widths).toEqual(['100%', '30%'])

  const month = ranks(page).getByRole('button', { name: '30 days' })
  await month.focus()
  await page.keyboard.press('Enter')
  await expect(month).toBeFocused()
  await expect(month).toHaveAttribute('aria-pressed', 'true')
  await expect(rows).toHaveCount(1)
  await ranks(page).getByRole('button', { name: '7 days' }).click()
  await expect(ranks(page)).toContainText('No passage tips in this period.')
  await expect(list).toHaveCount(0)
  expect(await page.evaluate(() => window.ranksAsked)).toEqual([
    'all',
    '30d',
    '7d',
  ])
  await compare(page).click()
  await expect(ranks(page)).toBeHidden()
  await expect(ranks(page)).toBeEmpty()
})

test('passages of more tips than one read counts are compared with lower bounds', async ({
  page,
}) => {
  await open(page, `${WRITER}&heat=partial`)
  await compare(page).click()
  await expect(ranks(page)).toContainText('At least 2,000')
  await expect(ranks(page)).toContainText('At least $1,383.25')
  await expect(ranks(page)).toContainText('At least 1,124 tips')
})

test('a passage time range refreshes as the hour changes', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-17T12:59:30Z') })
  await open(page, `${WRITER}&heat=rolling`)
  await compare(page).click()
  await ranks(page).getByRole('button', { name: '7 days' }).click()
  await expect(ranks(page).getByRole('listitem')).toHaveCount(1)
  await page.clock.fastForward(60_000)
  await expect(ranks(page)).toContainText('No passage tips in this period.')
})

test('passages that cannot be compared leave the way to the words', async ({
  page,
}) => {
  await open(page, `${WRITER}&heat=unavailable`)
  await compare(page).click()
  // Asked again after one and after three seconds.
  await expect(ranks(page)).toContainText(
    'The passages cannot be compared now.',
    { timeout: 15_000 }
  )
  await expect(
    section(page).getByRole('button', { name: 'See the words' })
  ).toBeVisible()
  await compare(page).click()
  await expect(ranks(page)).toBeHidden()
})

for (const [width, height] of [
  [390, 844],
  [320, 568],
] as const)
  test(`at ${width} and 200% text the compared passages stay inside the page and clear of the bar`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height })
    await page.addInitScript(() => {
      const larger = () => {
        if (document.documentElement)
          document.documentElement.style.fontSize = '200%'
        else requestAnimationFrame(larger)
      }
      larger()
    })
    await open(page, `${WRITER}&heat=partial`)
    await compare(page).click()
    const last = ranks(page).getByRole('listitem').last()
    await expect(last).toBeVisible()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth
      )
    ).toBeLessThanOrEqual(0)
    for (const part of [
      ranks(page).getByRole('button', { name: '7 days' }),
      last,
    ]) {
      await part.evaluate((el) =>
        el.scrollIntoView({ block: 'center', behavior: 'instant' })
      )
      await scrollQuiet(page)
      const box = (await part.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      expect(
        await part.evaluate((el) => {
          const { left, right, top, bottom } = el.getBoundingClientRect()
          const hit = document.elementFromPoint(
            (left + right) / 2,
            (top + bottom) / 2
          )
          return el.contains(hit)
        })
      ).toBe(true)
    }
  })

declare global {
  interface Window {
    wordsAsked: number[]
    ranksAsked: string[]
    mountReadFixtureLines?: () => void
  }
}

test('a link to the last words does not finish an article until the reader moves', async ({
  page,
}) => {
  const places = 'quilltip:reading-position:v2'
  const progress = 'quilltip:reading-progress:v1'
  await open(page)
  await linesLoaded(page)
  await page.keyboard.press('PageDown', { delay: 100 })
  await scrollQuiet(page)
  const saved = () =>
    page.evaluate(
      ([first, second]) => [
        localStorage.getItem(first!),
        localStorage.getItem(second!),
        document.cookie
          .split('; ')
          .find((line) => line.startsWith('qt_finished=')),
      ],
      [places, progress]
    )
  await expect.poll(async () => (await saved())[0]).toContain(TITLE)
  const before = await saved()
  await open(page, '&late=1' + address(LINES.late))
  await expect.poll(async () => (await marked(page))?.words).toBe(LINES.late)
  await scrollQuiet(page)
  expect(await saved()).toEqual(before)
  await page.keyboard.press('ArrowUp', { delay: 100 })
  await scrollQuiet(page)
  expect((await saved())[2]).toBe(before[2])
  await page.keyboard.press('PageUp', { delay: 100 })
  await scrollQuiet(page)
  await expect.poll(async () => (await saved())[0]).not.toBe(before[0])
  expect((await saved())[2]).toBe(before[2])
  await page.keyboard.press('Home')
  await scrollQuiet(page)
  await page.keyboard.press('End')
  await scrollQuiet(page)
  await expect.poll(async () => (await saved())[2]).toMatch(/^qt_finished=.+/)
})

test('a search match opens on the exact sentence without selecting it for payment', async ({
  page,
}) => {
  const hit = sentenceSearch('rarely remembers')({
    content: CONTENT,
    title: TITLE,
  })
  expect(hit?.first).toEqual(LINES.quote)
  expect(hit?.fragment).toEqual(address(LINES.quote))
  await open(page, hit!.fragment)
  await linesLoaded(page)
  await scrollQuiet(page)
  expect((await marked(page))?.words).toEqual(LINES.quote)
  const { above, below } = await room(page)
  expect(above).toBeGreaterThanOrEqual(0)
  expect(below).toBeGreaterThanOrEqual(0)
  await nothingChosen(page)
})
