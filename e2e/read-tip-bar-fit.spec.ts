import { expect, test, type Page } from '@playwright/test'
import { ARTICLE_PATH, TITLE } from './fixtures/read/article'

// The tip bar fits the screen at large text (system/components/money.css):
// on the article, at phone sizes, at 100% and 200% text, in each kind of
// phase. The names change only the idle button, so the other phases run
// with one name. Text is set as the read suite sets it: the root font size.

// The last size is a 390-point phone at 200% page zoom.
const SIZES = [
  { width: 320, height: 568, text: 100 },
  { width: 320, height: 568, text: 200 },
  { width: 360, height: 800, text: 100 },
  { width: 360, height: 800, text: 200 },
  { width: 375, height: 812, text: 200 },
  { width: 390, height: 844, text: 100 },
  { width: 390, height: 844, text: 200 },
  { width: 195, height: 422, text: 100 },
]

/** The narrowest phone at 200% text, in a font as wide as some readers'
 * systems have. */
const IN_A_WIDE_FONT = { width: 320, height: 568, text: 200, wide: true }

/** The widest screen on which the chip's sides are narrower than 12 and 8
 * px: less than any phone's, so a px there is two or more of its own. */
const ZOOMED = 212

let run = ''
test.beforeEach(({}, info) => {
  test.skip(!info.project.use.hasTouch, 'Phone sizes on the touch projects')
  run = `${info.project.name}-${info.testId}-${Date.now()}`
})

async function open(page: Page, query = '') {
  // A still spinner: its box is measured, and a turning one's grows.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route(/^https:\/\/www\.youtube-nocookie\.com\//, (route) =>
    route.abort()
  )
  await page.goto(`${ARTICLE_PATH}?run=${run}${query}`)
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

async function resize(page: Page, width: number, height: number, text: number) {
  await page.setViewportSize({ width, height })
  await page.evaluate((text) => {
    document.documentElement.style.fontSize = `${text}%`
  }, text)
  await atRest(page)
}

/** Nothing in the dock moves, and the page does not scroll, for 300 ms:
 * WebKit gives a new root font size to the text some 200 ms late. */
async function atRest(page: Page) {
  let last = ''
  let held = 0
  await expect
    .poll(
      async () => {
        const now = await page.evaluate(() =>
          JSON.stringify([
            scrollY,
            [...document.querySelectorAll('.qt-read__dock *')].map((node) => {
              const { x, y, width, height } = node.getBoundingClientRect()
              return [x, y, width, height]
            }),
          ])
        )
        held = now === last ? held + 1 : 0
        last = now
        return held
      },
      { intervals: [100] }
    )
    .toBeGreaterThanOrEqual(3)
}

type Control = {
  name: string
  left: number
  right: number
  top: number
  bottom: number
  /** What a finger at its centre reaches is the control. */
  hit: boolean
}

/** The bar's controls, each brought to the middle of the screen as far as
 * the page scrolls, and then measured against the screen. */
function controls(page: Page, selector = '.qt-tip__bar > *') {
  return page
    .locator(`.qt-read__dock :is(${selector})`)
    .evaluateAll((nodes): Control[] =>
      nodes.map((node) => {
        node.scrollIntoView({ block: 'center', behavior: 'instant' })
        const { left, right, top, bottom } = node.getBoundingClientRect()
        const under = document.elementFromPoint(
          (left + right) / 2,
          (top + bottom) / 2
        )
        return {
          name: node.textContent!.trim(),
          left,
          right,
          top,
          bottom,
          hit: node.contains(under),
        }
      })
    )
}

/** The row the bar has, the button's parts, and where the bar's parts are
 * to each other: all in one frame. */
function layout(page: Page) {
  return page.locator('.qt-read__dock .qt-tip').evaluate((tip) => {
    const box = (node: Element | Range) => {
      const { left, right, top, bottom, width } = node.getBoundingClientRect()
      return { left, right, top, bottom, width }
    }
    /** Words as drawn, and the width they take uncut. */
    const text = (node: Element) => ({
      shown: node.clientWidth,
      whole: node.scrollWidth,
    })
    /** It draws nothing outside its box. */
    const clips = (node: Element) =>
      getComputedStyle(node).overflowX === 'hidden'
    const button = tip.querySelector<HTMLElement>('.qt-tip__button')!
    const first = button.querySelector('.qt-tip__first')!
    // Every word as drawn, cut or not.
    const words = document.createRange()
    words.selectNodeContents(first.parentElement!)
    const amount = button.querySelector('.qt-tip__amount')
    const style = getComputedStyle(button)
    const before = button.previousElementSibling
    const after = button.nextElementSibling
    const balances = button.querySelector('.qt-tip__projected > span')
    const nib = button.querySelector('.qt-tip__nib')!
    const rest = button.querySelector('.qt-tip__rest > span')
    // The second word, from its first letter.
    const second = document.createRange()
    if (rest) {
      second.setStart(rest.firstChild!, 1)
      second.setEnd(rest.firstChild!, 2)
    }
    return {
      room: box(tip),
      button: box(button),
      amount: amount && box(amount),
      /** The room the mark has, and where it is. */
      nib: { ...box(nib), clips: clips(nib) },
      mark: box(nib.firstElementChild!),
      sides: [style.paddingLeft, style.paddingRight].map(parseFloat),
      first: box(first),
      words: box(words),
      rest: rest && {
        ...text(rest),
        clips: clips(rest),
        ending: getComputedStyle(rest).textOverflow,
        left: second.getBoundingClientRect().left,
      },
      /** The first word and the amount, whole. */
      least:
        parseFloat(style.paddingLeft) +
        parseFloat(style.paddingRight) +
        parseFloat(style.borderLeftWidth) * 2 +
        box(first).width +
        (amount
          ? parseFloat(getComputedStyle(amount.parentElement!).columnGap) +
            box(amount).width
          : 0),
      before: before && box(before),
      after: after && box(after),
      balances: balances && box(balances),
      gap: parseFloat(getComputedStyle(button.parentElement!).columnGap),
    }
  })
}

function expectOnScreen(seen: Control[], width: number, height: number) {
  for (const { name, left, right, top, bottom, hit } of seen) {
    expect(left, `${name}: its left edge`).toBeGreaterThanOrEqual(0)
    expect(right, `${name}: its right edge`).toBeLessThanOrEqual(width)
    expect(top, `${name}: its top edge`).toBeGreaterThanOrEqual(0)
    expect(bottom, `${name}: its bottom edge`).toBeLessThanOrEqual(height)
    expect(hit, `${name}: a press at its centre`).toBe(true)
  }
}

function expectTargets(seen: Control[], least: number) {
  for (const { name, left, right, top, bottom } of seen) {
    expect(right - left, `${name}: its width`).toBeGreaterThanOrEqual(least)
    expect(bottom - top, `${name}: its height`).toBeGreaterThanOrEqual(least)
  }
}

const inFlow = (page: Page) =>
  page
    .locator('.qt-read__dock')
    .evaluate((dock) => dock.hasAttribute('data-in-flow'))

const tipButton = (page: Page) => page.locator('.qt-read__dock .qt-tip__button')

/** The controls as read, and as heard: null for a status, which is heard
 * as it is read. */
const phases: {
  name: string
  query: string
  press?: boolean
  waits?: boolean
  offline?: boolean
  controls: (string | RegExp)[]
  heard: (string | null)[]
}[] = [
  {
    name: 'idle, a usual name',
    query: '',
    controls: ['$1', 'Tip Tomás $1'],
    heard: ['Change amount, 1 dollar', 'Tip Tomás $1'],
  },
  {
    name: 'idle, a name of 50 letters',
    query: '&writer=fifty',
    controls: ['$1', 'Tip Wolfgangalexandrovic $1'],
    heard: ['Change amount, 1 dollar', 'Tip Wolfgangalexandrovic $1'],
  },
  {
    name: 'idle, an Arabic name',
    query: '&writer=arabic',
    controls: ['$1', 'Tip عبدالرحمن $1'],
    heard: ['Change amount, 1 dollar', 'Tip عبدالرحمن $1'],
  },
  {
    name: 'idle, a name of one letter',
    query: '&writer=one',
    controls: ['$1', 'Tip Q $1'],
    heard: ['Change amount, 1 dollar', 'Tip Q $1'],
  },
  {
    name: 'held, with Cancel',
    query: '&pay=hold',
    press: true,
    controls: [
      'Cancel',
      /^Sending \$1\.00 to Tomás Reyes\. Cancel stops it\./,
      '+$1',
    ],
    heard: ['Cancel', null, 'Add $1'],
  },
  {
    name: 'sending',
    query: '',
    press: true,
    waits: true,
    controls: ['Sending $1.00'],
    heard: [null],
  },
  {
    name: 'sent',
    query: '&pay=sent-stays',
    press: true,
    controls: ['Sent $1.00 to Tomás Reyes'],
    heard: [null],
  },
  {
    name: 'being checked',
    query: '&pay=failed-unknown',
    press: true,
    controls: ['Checking your tip $1.00'],
    heard: [null],
  },
  {
    name: 'offline',
    query: '',
    press: true,
    offline: true,
    controls: ['Offline. You can tip when you reconnect.'],
    heard: ['Offline. You can tip when you reconnect.'],
  },
  {
    name: 'not available',
    query: '&pay=unavailable',
    controls: ['Tipping is not available now'],
    heard: ['Tipping is not available now'],
  },
  {
    name: 'refused for good',
    query: '&pay=failed-final',
    press: true,
    controls: ['Keep reading'],
    heard: ['Keep reading'],
  },
  {
    name: 'not sent',
    query: '&pay=failed',
    press: true,
    controls: ['$1', 'Try again $1', 'Not now'],
    heard: ['Change amount, 1 dollar', 'Try again: tip $1', 'Not now'],
  },
  {
    name: 'not confirmed',
    query: '&pay=unconfirmed',
    press: true,
    controls: ['$1', 'Open Balance', 'Tip $1 again'],
    heard: ['Change amount, 1 dollar', 'Open Balance', 'Tip $1 again'],
  },
]

for (const phase of phases)
  test(`the tip bar fits a phone at 100% and 200% text: ${phase.name}`, async ({
    page,
  }) => {
    if (phase.waits) await page.request.post(`/api/hold?run=${run}`)
    await open(page, phase.query)
    if (phase.offline) {
      // The bar's code is here, so the press is its own.
      await expect(tipButton(page)).not.toHaveAttribute('data-early-tip')
      await page.waitForLoadState('networkidle')
      await page.context().setOffline(true)
    }
    if (phase.press) await tipButton(page).tap()
    const parts = page.locator('.qt-read__dock .qt-tip__bar > *')
    await expect(parts).toHaveText(phase.controls)
    // The end of a tip is read from its status, which has the focus.
    if (phase.name === 'sent') await expect(tipButton(page)).toBeFocused()

    for (const { width, height, text, wide } of [
      ...SIZES.map((size) => ({ ...size, wide: false })),
      IN_A_WIDE_FONT,
    ])
      await test.step(`${width} by ${height}, ${text}% text${wide ? ', a wide font' : ''}`, async () => {
        if (wide) await setInAWideFont(page)
        await resize(page, width, height, text)
        const seen = await controls(page)
        expectOnScreen(seen, width, height)
        expectTargets(seen, width <= ZOOMED ? 24 : 44)
        // Cut or not, each control is heard with every word.
        for (const [i, name] of phase.heard.entries())
          if (name !== null)
            await expect(parts.nth(i)).toHaveAccessibleName(name)
        expect(
          await page.evaluate(() => {
            const { scrollWidth, clientWidth } = document.documentElement
            return scrollWidth - clientWidth
          }),
          'the page scrolls sideways'
        ).toBeLessThanOrEqual(0)

        const { room, button, amount, first, rest, before, after, ...at } =
          await layout(page)
        // Within the dock's own row, so clear of the screen's edge, and at
        // its right end.
        for (const part of [before, button, after])
          if (part) {
            expect(part.left).toBeGreaterThanOrEqual(room.left - 0.5)
            expect(part.right).toBeLessThanOrEqual(room.right + 0.5)
          }
        const beside = after && after.top < button.bottom ? after : null
        expect((beside ?? button).right).toBeCloseTo(room.right, 0)
        // The first word and the amount are whole, and so are the balances
        // a held tip shows.
        for (const part of [first, amount, at.balances])
          if (part) {
            expect(part.left).toBeGreaterThanOrEqual(button.left)
            expect(part.right).toBeLessThanOrEqual(button.right)
          }
        if (amount && amount.top < first.bottom - 1)
          expect(first.right).toBeLessThanOrEqual(amount.left)
        // The mark is whole or not there, and it is there while any of the
        // words it gives way after are.
        const marked = at.mark.right > at.nib.left
        if (marked) {
          expect(at.mark.left).toBeGreaterThanOrEqual(at.nib.left)
          expect(first.left - at.mark.right).toBeGreaterThanOrEqual(
            at.gap / 2 - 0.5
          )
          expect(at.mark.top).toBeGreaterThanOrEqual(button.top)
          expect(at.mark.bottom).toBeLessThanOrEqual(button.bottom)
        } else expect(at.nib.clips).toBe(true)
        // "Try again" and "Open Balance" are the ones whose words stay and
        // whose mark goes.
        const wordsStay = ['not sent', 'not confirmed'].includes(phase.name)
        if (rest?.shown && !wordsStay) expect(marked).toBe(true)
        if (wordsStay && marked)
          expect(rest!.whole).toBeLessThanOrEqual(rest!.shown)
        // Offline, the words take all the lines they need, between the
        // sides; they break only where the mark has left them all the room.
        if (phase.offline) {
          const [left, right] = at.sides
          expect(at.words.left).toBeGreaterThanOrEqual(button.left + left!)
          expect(at.words.right).toBeLessThanOrEqual(
            button.right - right! + 0.5
          )
          if (wide) expect(at.nib.width).toBeCloseTo(0, 0)
          expect(at.words.top).toBeGreaterThanOrEqual(button.top)
          expect(at.words.bottom).toBeLessThanOrEqual(button.bottom)
          return
        }
        // The sides never go below 20 and 24 px, or 11 px under page zoom;
        // those of these two are 16 px on the narrower phones.
        const sides =
          width < 320
            ? [11, 11]
            : wordsStay && width < 375
              ? [16, 16]
              : [20, 24]
        for (const [i, least] of sides.entries())
          expect(at.sides[i]).toBeGreaterThanOrEqual(least)
        if (wordsStay && width < 375) expect(at.sides).toEqual(sides)
        // The button leaves the row only when the least of it does not fit
        // beside what comes before it.
        const needed = phase.name.startsWith('held') ? button.width : at.least
        const oneRow =
          !before || before.width + at.gap + needed <= room.width + 0.5
        if (before && oneRow)
          expect(before.right + at.gap).toBeCloseTo(button.left, 0)
        if (before && !oneRow) {
          expect(before.bottom).toBeLessThanOrEqual(button.top)
          expect(before.right).toBeCloseTo(room.right, 0)
        }
        // The other words are cut only in a full row, and a button with all
        // its words is no wider than they are.
        const start = before && oneRow ? before.left : button.left
        if (rest) expect(rest.left - first.right).toBeGreaterThan(2)
        if (rest && rest.whole > rest.shown) {
          expect(start).toBeCloseTo(room.left, 0)
          expect(rest.clips).toBe(true)
          expect(rest.ending).toBe('ellipsis')
        } else if (!at.balances)
          expect(button.width).toBeLessThanOrEqual(
            at.least + at.nib.width + (rest?.whole ?? 0) + 1
          )
        // How much room the words take is the font's: an idle bar is in one
        // row and the dock at the foot of the screen, or it is in two and
        // the dock, taller than half the screen, in the page's flow.
        if (before && !phase.press) expect(await inFlow(page)).toBe(!oneRow)
      })
  })

const ARIAL_WORDS = 13088

/** How wide "Tip Tomás $1" is in the bar's font at 2048 px: there each
 * letter is a whole number of px wide, however a system rounds it at the
 * size of the words. */
const wordsAt2048 = (page: Page) =>
  page.evaluate(() => {
    const node = document.createElement('span')
    node.textContent = 'Tip Tomás $1'
    node.style.cssText =
      'position: absolute; white-space: pre; font: var(--qt-weight-ui-strong) 2048px var(--qt-font-ui); font-kerning: none'
    document.body.append(node)
    const { width } = node.getBoundingClientRect()
    node.remove()
    return width
  })

/** Verdana, or DejaVu Sans on a system without it: both much wider than
 * Arial. */
async function setInAWideFont(page: Page) {
  await page.addStyleTag({
    content: `:root { --qt-font-ui: Verdana, 'DejaVu Sans' !important; }`,
  })
  expect(
    await wordsAt2048(page),
    'No wide font here. Install Verdana or DejaVu Sans.'
  ).toBeGreaterThan(ARIAL_WORDS * 1.15)
}

/** A font of known widths, so a near thing on one system is not a fault on
 * another: Arial, or the one a system without it has with the same widths
 * (Liberation Sans). */
async function setInArial(page: Page) {
  await page.addStyleTag({
    content: ':root { --qt-font-ui: Arial !important; }',
  })
  const words = await wordsAt2048(page)
  expect(
    Math.abs(words - ARIAL_WORDS),
    `No font with the widths of Arial Bold here: "Tip Tomás $1" is ${words} px wide at 2048 px, not ${ARIAL_WORDS}. Install Arial or Liberation Sans.`
  ).toBeLessThanOrEqual(0.5)
}

test('in Arial, a held tip is in one row on a phone, and on a narrower one its status is as it was', async ({
  page,
}) => {
  await open(page, '&pay=hold')
  await setInArial(page)
  await tipButton(page).tap()
  await expect(page.locator('.qt-read__dock .qt-tip__bar > *')).toHaveCount(3)
  await resize(page, 390, 844, 100)
  const { room, button, before, after, gap, first, balances } =
    await layout(page)
  expect(before!.left).toBeGreaterThanOrEqual(room.left)
  expect(before!.right + gap).toBeCloseTo(button.left, 0)
  expect(button.right + gap).toBeCloseTo(after!.left, 0)
  expect(balances!.top - first.bottom).toBeGreaterThanOrEqual(gap - 0.5)
  // With no room for three, one takes a row; the status keeps its two lines.
  await resize(page, 360, 800, 100)
  const narrower = (await layout(page)).button
  expect(narrower.width).toBeCloseTo(button.width, 0)
  expect(narrower.bottom - narrower.top).toBeCloseTo(
    button.bottom - button.top,
    0
  )
})

for (const { query, controls: texts, name } of [
  {
    query: '&pay=failed',
    controls: ['$1', 'Try again $1', 'Not now'],
    name: 'Try again: tip $1',
  },
  {
    query: '&pay=unconfirmed',
    controls: ['$1', 'Open Balance', 'Tip $1 again'],
    name: 'Open Balance',
  },
])
  test(`in Arial, "${texts[1]}" is whole on a phone, and the mark is there where it fits too`, async ({
    page,
  }) => {
    await open(page, query)
    await setInArial(page)
    await tipButton(page).tap()
    const parts = page.locator('.qt-read__dock .qt-tip__bar > *')
    await expect(parts).toHaveText(texts)
    for (const { width, sides, mark } of [
      { width: 360, sides: [16, 16], mark: false },
      { width: 374, sides: [16, 16], mark: false },
      { width: 375, sides: [20, 24], mark: false },
      { width: 390, sides: [20, 24], mark: false },
      { width: 399, sides: [20, 24], mark: false },
      { width: 400, sides: [20, 24], mark: true },
    ])
      await test.step(`${width} px wide`, async () => {
        await resize(page, width, 800, 100)
        const seen = await controls(page)
        expectOnScreen(seen, width, 800)
        expectTargets(seen, 44)
        const at = await layout(page)
        const { room, button, amount, first, rest, before, after, gap } = at
        expect(rest!.whole).toBeLessThanOrEqual(rest!.shown)
        for (const part of [first, at.words, amount])
          if (part) {
            expect(part.left).toBeGreaterThanOrEqual(button.left + sides[0]!)
            expect(part.right).toBeLessThanOrEqual(
              button.right - sides[1]! + 0.5
            )
          }
        if (amount) expect(at.words.right).toBeLessThan(amount.left)
        expect(at.sides).toEqual(sides)
        expect(at.mark.right > at.nib.left).toBe(mark)
        // All three controls are in one row.
        expect(before!.left).toBeGreaterThanOrEqual(room.left - 0.5)
        expect(before!.right + gap).toBeCloseTo(button.left, 0)
        expect(button.right + gap).toBeCloseTo(after!.left, 0)
        await expect(tipButton(page)).toHaveAccessibleName(name)
      })
    // At large text the mark is not there on the widest phone either.
    await resize(page, 430, 932, 200)
    const large = await layout(page)
    expect(large.mark.right > large.nib.left).toBe(false)
  })

test('in Arial, the amount and the button share a row with 8 px to spare', async ({
  page,
}) => {
  await open(page)
  await setInArial(page)
  for (const { width, height, text } of SIZES)
    // The one size where they do not fit in a row.
    if (width !== 320 || text !== 200)
      await test.step(`${width} by ${height}, ${text}% text`, async () => {
        await resize(page, width, height, text)
        const { room, button, before, gap, least } = await layout(page)
        expect(room.width - before!.width - gap - least).toBeGreaterThanOrEqual(
          8
        )
        expect(before!.right + gap).toBeCloseTo(button.left, 0)
        expect(await inFlow(page)).toBe(false)
      })
})

test('under page zoom the sides narrow in steps, and both controls keep their height', async ({
  page,
}) => {
  await open(page)
  const heights = (seen: Control[]) =>
    seen.map(({ top, bottom }) => bottom - top)
  await resize(page, 390, 844, 100)
  const usual = heights(await controls(page))
  expect(usual).toHaveLength(2)
  for (const { width, amount, tip } of [
    { width: 213, amount: [12, 8], tip: 17 },
    { width: 212, amount: [12, 8], tip: 16 },
    { width: 211, amount: [11, 8], tip: 15 },
    { width: 208, amount: [8, 5], tip: 12 },
    { width: 207, amount: [8, 5], tip: 11 },
    { width: 206, amount: [8, 5], tip: 11 },
    { width: 195, amount: [8, 5], tip: 11 },
    { width: 160, amount: [8, 5], tip: 11 },
  ])
    await test.step(`${width} px wide`, async () => {
      await resize(page, width, 422, 100)
      const seen = await controls(page)
      expectOnScreen(seen, width, 422)
      expectTargets(seen, width <= ZOOMED ? 24 : 44)
      expect(heights(seen)).toEqual(usual)
      const sides = await page
        .locator('.qt-read__dock .qt-tip__bar > *')
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const { paddingInlineStart, paddingInlineEnd } =
              getComputedStyle(node)
            return [paddingInlineStart, paddingInlineEnd].map(parseFloat)
          })
        )
      expect(sides).toEqual([amount, [tip, tip]])
    })
})

test('a tip bar in two rows: toasts and the last line clear the dock, and the amounts open on the screen', async ({
  page,
}) => {
  await open(page)
  // Tall enough that the dock stays pinned at the foot of the screen.
  await resize(page, 320, 1200, 200)
  const chip = page.locator('.qt-read__dock .qt-tip__chip')
  const dock = page.locator('.qt-read__dock')
  await expect(page.locator('html')).toHaveAttribute('data-docked', '')
  await expect(dock).not.toHaveAttribute('data-in-flow')
  const rows = async () => ({
    chip: (await chip.boundingBox())!,
    button: (await tipButton(page).boundingBox())!,
    dock: (await dock.boundingBox())!,
  })
  const at = await rows()
  expect(at.chip.y + at.chip.height).toBeLessThanOrEqual(at.button.y)
  // Toasts stand on the dock's new height: the foot of their region is 24 px
  // above the dock's top edge, within the px the height is rounded to.
  await expect
    .poll(async () => {
      const toasts = (await page.locator('.qt-toasts').boundingBox())!
      const over = (await rows()).dock.y - toasts.y - toasts.height
      return over >= 24 && over <= 26
    })
    .toBe(true)

  await page.evaluate(() =>
    scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })
  )
  await atRest(page)
  const lastLine = (await page
    .locator('#read-body > :last-child')
    .boundingBox())!
  expect(lastLine.y + lastLine.height).toBeLessThanOrEqual(
    (await rows()).dock.y
  )

  for (const height of [1200, 568])
    await test.step(`the amounts at ${height} px`, async () => {
      await resize(page, 320, height, 200)
      await chip.tap()
      const tray = page.locator('.qt-read__dock .qt-tray')
      await expect(tray.getByRole('radio')).toHaveCount(5)
      await atRest(page)
      const box = (await tray.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(320)
      expectOnScreen(
        await controls(page, '.qt-tray :is([role="radio"], input)'),
        320,
        height
      )
      await chip.tap()
      await expect(tray).toHaveCount(0)
    })

  // A press takes the amount's row away from above the button, never the
  // button from under the finger.
  await resize(page, 320, 1200, 200)
  await page.request.post(`/api/hold?run=${run}`)
  const pressed = (await rows()).button
  await tipButton(page).tap()
  await expect(chip).toHaveCount(0)
  await atRest(page)
  const sending = (await tipButton(page).boundingBox())!
  expect(sending.y).toBeCloseTo(pressed.y, 0)
  expect(sending.x + sending.width).toBeCloseTo(pressed.x + pressed.width, 0)
  expect(sending.height).toBeCloseTo(pressed.height, 0)
})
