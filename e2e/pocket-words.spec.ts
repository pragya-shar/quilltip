import { expect, test, type Locator, type Page } from '@playwright/test'
import { markSheet, signInBecomes } from './helpers/signInOfASheet'

// The writer's sheet "Words readers tipped" (components/pocket/sheets/
// TippedWords.tsx): what each sentence earned, the way to the words, and the
// thanks, on the Pocket fixture's tips (e2e/fixtures/pocket/tippedWords.ts).
// Real input only.

const SHEET = '/pocket?role=writer&open=tipped-words'
const FARE = 'Nobody waved. That was the fare.'

const sheetOf = (page: Page) =>
  page.getByRole('dialog', { name: 'Words readers tipped' })
const lineOf = (page: Page, words: string | RegExp, nth = 0) =>
  sheetOf(page).locator('.qt-words__line').filter({ hasText: words }).nth(nth)
const press = (target: Locator) =>
  test.info().project.use.hasTouch ? target.tap() : target.click()

async function open(page: Page, query = '') {
  await page.goto(`${SHEET}${query}`)
  await expect(sheetOf(page)).toBeVisible()
  await expect(sheetOf(page).locator('[aria-busy]')).toHaveCount(0)
  // The sheet has moved in: a place measured before that is not its own.
  await sheetOf(page).evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished))
  )
}

/** Each line as it is drawn: its words, how many tips, what they came to in
 * short, and while it is open every figure. */
const drawn = (scope: Locator) =>
  scope.locator('.qt-words__line').evaluateAll((lines) =>
    lines.map((line) => {
      const text = (el: Element | null | undefined) =>
        (el as HTMLElement | null)?.innerText.replace(/\s+/g, ' ').trim() ?? ''
      const came = line.querySelector('.qt-words__came')
      return [
        text(line.querySelector('.qt-words__words, .qt-words__whole')).slice(
          0,
          20
        ),
        text(line.querySelector('.qt-words__count')),
        ...(came
          ? [
              `${text(came.querySelector('.qt-money__digits'))} ${text(came.lastElementChild)}`.trim(),
            ]
          : []),
        ...[...line.querySelectorAll('.qt-words__figures > div')].map(
          (figure) =>
            [
              text(figure.querySelector('dt')),
              text(figure.querySelector('.qt-money__digits')),
              text(figure.querySelector('.qt-words__exact')),
            ].join(' ')
        ),
      ]
    })
  )

test('the words and how many tips lead, and a figure stands there only for one state', async ({
  page,
}) => {
  await open(page)
  const sheet = sheetOf(page)
  await expect(sheet.locator('h3')).toHaveText([
    'What the ferry cost',
    'The ledger my grandmother kept',
    /رسائل من الميناء/,
  ])
  expect(await drawn(sheet)).toEqual([
    ['Nobody waved. That w', '3 tips', 'Arrived, paid to you, on its way'],
    ['By the third winter ', '1 tip', '$0.975 Arrived'],
    ['Nobody waved. That w', '1 tip', '$0.04875 Arrived or paid out'],
    ['The whole article', '1 tip', '$0.00975 Paid to you'],
    ['She wrote the debts ', '1 tip', 'Waiting for balance'],
    ['The whole article', '1 tip', 'Arrived, waiting for balance'],
    ['كتبت لك من الميناء، ', '1 tip', '$1.95 Paid to you'],
  ])
  await expect(sheet).toContainText('Only you see this.')
  await expect(sheet).toContainText('Not listed: tips sent straight from')
  await expect(sheet).toContainText('Stellar testnet')
  await expect(sheet).not.toContainText(/supporter|\btop\b|rank|available/i)
})

test('an open line has every state by itself, exactly, and closes to its short row', async ({
  page,
}) => {
  await open(page)
  const sheet = sheetOf(page)
  const presses = sheet.locator('.qt-words__press')
  const closed = await drawn(sheet)
  await expect(presses).toHaveCount(closed.length)
  for (let nth = 0; nth < closed.length; nth++) {
    await press(presses.nth(nth))
    await expect(presses.nth(nth)).toHaveAttribute('aria-expanded', 'true')
  }
  expect(await drawn(sheet)).toEqual([
    [
      'Nobody waved. That w',
      '3 tips',
      'Arrived $0.24375 0.975 test XLM',
      'Paid to you $0.0975 0.39 test XLM',
      'On its way $0.0975 0.39 test XLM',
    ],
    ['By the third winter ', '1 tip', 'Arrived $0.975 3.9 test XLM'],
    [
      'Nobody waved. That w',
      '1 tip',
      'Arrived or paid out $0.04875 0.195 test XLM',
    ],
    ['The whole article', '1 tip', 'Paid to you $0.00975 0.039 test XLM'],
    [
      'She wrote the debts ',
      '1 tip',
      'Waiting for balance $0.4875 1.95 test XLM',
    ],
    [
      'The whole article',
      '1 tip',
      'Arrived $0.39 1.56 test XLM',
      'Waiting for balance $0.585 2.34 test XLM',
    ],
    ['كتبت لك من الميناء، ', '1 tip', 'Paid to you $1.95 7.8 test XLM'],
  ])
  for (let nth = 0; nth < closed.length; nth++) await press(presses.nth(nth))
  expect(await drawn(sheet)).toEqual(closed)
})

test('two lines with the same words each say which place they are', async ({
  page,
}) => {
  await open(page)
  const where = sheetOf(page).locator('.qt-words__where')
  await expect(where).toHaveText([
    'After “…and the ramp came down on the stones.”',
    'After “…the night they brought my father home.”',
  ])
  await expect(lineOf(page, FARE, 0).locator('.qt-words__where')).toHaveCount(1)
  await expect(lineOf(page, FARE, 1).locator('.qt-words__where')).toHaveCount(1)
  // Tipped before an edit, the place is not guessed, and it is said once.
  await open(page, '&tipped-place=twice')
  const older = lineOf(page, FARE, 1)
  const unknown =
    'These words stand in more than one place in the article now. Which one was tipped is not known.'
  await expect(older.locator('.qt-words__where')).toHaveText(unknown)
  await press(older.locator('.qt-words__press'))
  await expect(older.locator('.qt-words__place')).toHaveText('Read more')
  await expect(older.getByText(unknown)).toHaveCount(1)
})

test('an open line says where its words are now, and only twin lines are asked for before', async ({
  page,
}) => {
  await open(page)
  const asked = () =>
    page.evaluate(() =>
      [
        ...new Set((window as unknown as { wordsAsked: string[] }).wordsAsked),
      ].sort()
    )
  // The two lines with the same words, to tell them apart.
  expect(await asked()).toEqual(['words-1', 'words-6'])
  const place = async (line: Locator, words: string | null) => {
    await press(line.locator('.qt-words__press'))
    await expect(line.locator('.qt-words__press')).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    const said = line.locator('.qt-words__place')
    if (words === null) await expect(said).toHaveCount(0)
    else await expect(said).toHaveText(words)
    return said
  }
  const fare = await place(
    lineOf(page, FARE),
    'Show these words in the article'
  )
  await expect(fare.getByRole('link')).toHaveAttribute(
    'href',
    '/article#w-1abc-420-452'
  )
  expect(await asked()).toEqual(['words-1', 'words-6'])
  await place(
    lineOf(page, 'By the third winter'),
    'The text around these words may have changed since this tip. Read more'
  )
  const gone = await place(
    lineOf(page, 'She wrote the debts'),
    'These words are not in the article now. Read more'
  )
  await expect(gone.getByRole('link')).toHaveAttribute('href', '/elsewhere')
  await place(lineOf(page, 'The whole article', 1), 'Read more')
  await place(
    lineOf(page, 'The whole article', 0),
    'This article is not published now.'
  )
  expect(await asked()).toEqual([
    'words-1',
    'words-2',
    'words-4',
    'words-6',
    'words-8',
    'words-9',
  ])
})

test('a writer thanks one supporter from the line, once, by the same button as in Balance', async ({
  page,
}) => {
  await open(page)
  const line = lineOf(page, FARE)
  await press(line.locator('.qt-words__press'))
  const rows = line.locator('.qt-pocket__rows > li')
  await expect(rows).toHaveCount(3)
  // Each says where its money is, as the figures over it do.
  await expect(rows.locator('.qt-activity__status')).toHaveText([
    'On its way',
    'Arrived',
    'Paid to you',
  ])
  await expect(
    rows.nth(1).getByRole('button', { name: /open receipt$/ })
  ).toHaveAccessibleName(/^A reader, Arrived, plus /)
  const say = rows.nth(1).getByRole('button', { name: /^Say thanks/ })
  await expect(say).toHaveAccessibleName('Say thanks for the tip of 25 cents')
  await press(say)
  await expect(rows.nth(1).getByRole('button', { name: /^Say/ })).toHaveCount(0)
  await expect(rows.nth(1)).toContainText('Thanked')
  expect(
    await page.evaluate(
      () => (window as unknown as { thanksSaid: string[] }).thanksSaid
    )
  ).toEqual(['words-3'])
  await expect(line.getByRole('button', { name: /^Say thanks/ })).toHaveCount(2)
  await expect(line).toContainText('A reader')
})

test('a tip that arrives moves nothing under the writer’s finger', async ({
  page,
}) => {
  await open(page)
  const target = lineOf(page, FARE).locator('.qt-words__press')
  const before = (await target.boundingBox())!
  const order = (await drawn(sheetOf(page))).map(([words]) => words)
  await page.evaluate(() =>
    (window as unknown as { arriveWords: () => void }).arriveWords()
  )
  const sea = lineOf(page, 'كتبت لك')
  await expect(sea).toContainText('2 tips')
  await expect(sea).toContainText('Paid to you, on its way')
  expect((await target.boundingBox())!.y).toBe(before.y)
  expect((await drawn(sheetOf(page))).map(([words]) => words)).toEqual(order)
})

test('while older tips are not read, each line says of how many it is, and they come on a press', async ({
  page,
}) => {
  await open(page, '&tipped-page=4')
  const sheet = sheetOf(page)
  await expect(lineOf(page, FARE)).toContainText('2 tips among your newest 4')
  // What is read so far is the least it can be, and never drawn as all of it.
  const read = lineOf(page, 'By the third winter')
  await expect(read.locator('.qt-words__came')).toHaveText(
    /^At least.*\$0\.975.*Arrived$/
  )
  await press(read.locator('.qt-words__press'))
  await expect(read.locator('dt')).toHaveText('Arrived, at least')
  await press(read.locator('.qt-words__press'))
  const older = sheet.getByRole('button', { name: 'Show older tips' })
  await older.focus()
  await page.keyboard.press('Enter')
  await expect(lineOf(page, FARE)).toContainText('3 tips among your newest 8')
  await expect(older).toBeFocused()
  await page.keyboard.press('Enter')
  const end = sheet.getByText('That is all of them.')
  await expect(end).toBeFocused()
  await expect(older).toHaveCount(0)
  await expect(lineOf(page, FARE)).toContainText('3 tips')
  await expect(sheet).not.toContainText(/your newest|at least/i)
  await expect(read.locator('.qt-words__came')).toHaveText(/^\$0\.975/)
})

test('with nothing to list, the sheet says so and names what it leaves out', async ({
  page,
}) => {
  const sheet = sheetOf(page)
  await open(page, '&tipped=none')
  await expect(sheet).toContainText('No tips are listed here yet.')
  await expect(sheet).toContainText('Not listed: tips sent straight from')
  await expect(sheet.getByRole('button', { name: /older/ })).toHaveCount(0)
  await open(page, '&tipped=dropped')
  await expect(sheet).toContainText(
    'None of your newest tips can be listed here.'
  )
  await press(sheet.getByRole('button', { name: 'Show older tips' }))
  await expect(sheet.locator('.qt-words__line')).toHaveCount(7)
})

test('one article’s words stand in the order of its text, with tips on the whole of it last', async ({
  page,
}) => {
  await open(page, '&of=article-ferry')
  expect((await drawn(sheetOf(page))).map(([words]) => words)).toEqual([
    'By the third winter ',
    'Nobody waved. That w',
    'Nobody waved. That w',
    'The whole article',
  ])
  await expect(sheetOf(page)).not.toContainText('The ledger my grandmother')
})

test('tips for words that are not known stand by themselves, not under the whole article', async ({
  page,
}) => {
  await open(page, '&of=article-ferry&tipped=unknown')
  const sheet = sheetOf(page)
  expect((await drawn(sheet)).slice(-2)).toEqual([
    ['The whole article', '1 tip', '$0.00975 Paid to you'],
    ['Words not known', '2 tips', '$0.585 Arrived'],
  ])
  const line = lineOf(page, 'Words not known')
  await press(line.locator('.qt-words__press'))
  await expect(line.locator('.qt-words__place')).toHaveText(
    'Quilltip cannot look for these words in this article. Read more'
  )
  await expect(line.locator('.qt-pocket__rows > li')).toHaveCount(2)
  await expect(line).not.toContainText('The whole article')
})

test('at 320 px and 200% text nothing is cut and every control has room', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.addInitScript(() => {
    const larger = () => {
      if (document.documentElement)
        document.documentElement.style.fontSize = '200%'
      else requestAnimationFrame(larger)
    }
    larger()
  })
  await open(page)
  await press(lineOf(page, FARE).locator('.qt-words__press'))
  await expect(lineOf(page, FARE).getByRole('link')).toBeVisible()
  const faults = await sheetOf(page).evaluate((sheet) => {
    const found: string[] = []
    const name = (el: Element) =>
      `${el.className} ${(el.textContent ?? '').slice(0, 30)}`
    if (parseFloat(getComputedStyle(document.documentElement).fontSize) !== 32)
      found.push('the text is not larger')
    const body = sheet.querySelector('.qt-modal__body')!
    const { left, right } = body.getBoundingClientRect()
    if (body.scrollWidth > body.clientWidth) found.push('scrolls sideways')
    for (const el of body.querySelectorAll(
      'dt, dd, dd > *, p, p > *, button, a'
    )) {
      const box = el.getBoundingClientRect()
      if (!box.width || el.closest('.qt-visually-hidden, [hidden]')) continue
      if (box.left < left - 1 || box.right > right + 1)
        found.push(`outside: ${name(el)}`)
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth)
        found.push(`cut: ${name(el)}`)
      // The whole row of a tip opens its receipt.
      const target = (
        el.matches('.qt-activity__link') ? el.closest('.qt-activity')! : el
      ).getBoundingClientRect()
      if (
        el.matches('button, a') &&
        !el.closest('p') &&
        (target.height < 44 || target.width < 44)
      )
        found.push(`small: ${name(el)} ${target.width}x${target.height}`)
    }
    // No figure lies over another.
    const figures = [
      ...body.querySelectorAll(
        'dd > *, dt, .qt-words__count, .qt-words__came > *'
      ),
    ].map((el) => ({ el, box: el.getBoundingClientRect() }))
    for (const [i, a] of figures.entries())
      for (const b of figures.slice(i + 1))
        if (
          a.box.width &&
          b.box.width &&
          Math.min(a.box.right, b.box.right) -
            Math.max(a.box.left, b.box.left) >
            1 &&
          Math.min(a.box.bottom, b.box.bottom) -
            Math.max(a.box.top, b.box.top) >
            1
        )
          found.push(`over: ${name(a.el)} / ${name(b.el)}`)
    return found
  })
  expect(faults).toEqual([])
})

test('by keys a line opens and closes with the focus on it', async ({
  page,
}) => {
  await open(page)
  const line = lineOf(page, FARE)
  const button = line.locator('.qt-words__press')
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  await expect(button).toBeFocused()
  await expect(line.getByRole('link')).toBeVisible()
  await page.keyboard.press('Space')
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await expect(line.locator('.qt-words__open')).toBeHidden()
  await expect(button).toBeFocused()
})

// Whoever presses twice on the button that opens a sheet meets its scrim with
// the second press. Between the two the page can ask again whether the sign-in
// still stands. The sheet is covered then: for that check, and until its own
// list has answered again (shell/sheets/useKeptAnswer.ts). The second press
// closes nothing and opens nothing, and the sheet comes back with the same
// lines. The place that a line names is asked for again, as at the first time.
for (const [covered, views, why] of [
  ['while the sign-in is checked', ['checking'], 'Checking your sign-in.'],
  ['until its list has answered again', ['checking', 'current'], 'Loading.'],
] as const)
  test(`a double press on the button that opens the sheet, covered ${covered}, leaves it open and as it was`, async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto('/pocket?scenario=ready&role=writer&tipped-read=held')
    const opener = page.getByRole('button', { name: 'Words readers tipped' })
    await expect(opener).toBeVisible()
    // High on the page, where a covered sheet leaves its scrim free at every
    // width: it is short, at the foot of a phone or in the middle.
    await opener.evaluate((button) => {
      button.closest<HTMLElement>('.qt-page')!.style.paddingBottom = '150vh'
      button.style.scrollMarginTop = '6rem'
      button.scrollIntoView({ block: 'start', behavior: 'instant' })
    })
    const sheet = sheetOf(page)
    const dialogs = page.locator('dialog[open]')
    // Once before, so that its code is there and it opens at once.
    await press(opener)
    await expect(sheet.locator('.qt-words__line')).not.toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialogs).toHaveCount(0)

    // From here the page's clock stands, and each press is at its own time.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 2_000)
    const now = () => page.evaluate(() => performance.now())
    const box = (await opener.boundingBox())!
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    const pressThere = () =>
      test.info().project.use.hasTouch
        ? page.touchscreen.tap(x, y)
        : page.mouse.click(x, y)
    const onTheScrim = () =>
      page.evaluate(
        ([x, y]) => {
          const at = document.elementFromPoint(x!, y!)
          return at !== null && at === at.closest('dialog')
        },
        [x, y]
      )

    await pressThere()
    const pressed = await now()
    // Whole, with the place that each of its twin lines asks for.
    const places = sheet.locator('.qt-words__where:not([aria-busy])')
    const placed = () =>
      expect(async () => {
        await page.clock.runFor(5)
        expect(await places.count()).toBe(2)
      }).toPass({ intervals: [20], timeout: 15_000 })
    await placed()
    // What stands in a place line is drawn anew with its next answer.
    const inPlaces = await places.locator('*').count()
    const was = await markSheet(page)
    const away = {
      left: 0,
      text: '',
      title: 'Words readers tipped',
      checked: true,
      focusInside: true,
    }
    expect(await signInBecomes(page, ...views)).toEqual(away)
    // Still a double press by its time, and the sheet lies over the button.
    const again = 450 - ((await now()) - pressed)
    expect(again).toBeGreaterThan(0)
    await page.clock.runFor(again)
    expect(await onTheScrim()).toBe(true)
    await pressThere()
    for (let step = 0; step < 15; step++) {
      await page.clock.runFor(100)
      expect(await dialogs.count()).toBe(1)
      expect(await page.locator('[data-was-in-the-sheet]').count()).toBe(0)
      expect(await sheet.locator('[data-sheet-checked]').count()).toBe(1)
    }

    // The sign-in still stands and the list answers: the same sheet. Covered
    // for more than a second by now, it says why (shell/sheets/CheckedBody.tsx).
    expect(await signInBecomes(page, 'current')).toEqual({ ...away, text: why })
    await page.evaluate(() =>
      (window as unknown as { answerWords: () => void }).answerWords()
    )
    await expect(sheet.locator('[data-sheet-checked]')).toHaveCount(0)
    await placed()
    await expect(page.locator('[data-was-in-the-sheet]')).toHaveCount(
      was.parts - inPlaces
    )
    expect(await sheet.locator('.qt-modal__body').textContent()).toBe(was.text)

    // A press of its own there does close it, covered or not.
    await signInBecomes(page, ...views)
    await page.clock.runFor(1_000)
    expect(await onTheScrim()).toBe(true)
    await pressThere()
    await page.clock.runFor(1_000)
    await expect(dialogs).toHaveCount(0)
  })
