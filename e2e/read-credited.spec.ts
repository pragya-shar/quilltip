import { expect, test, type Page } from '@playwright/test'
import { ARTICLE_PATH, TITLE } from './fixtures/read/article'
import { LIBRARY_TEXTS } from '../lib/library/texts'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
import { FONTS, setInAWideFont } from './helpers/wideFont'

// A text Quilltip put up itself (`?credit=`, e2e/fixtures/read/page.tsx):
// one in the public domain, or one written to test the site. Who wrote it
// and who takes the tips are two names, and a reader sees both: the author
// at the text, Quilltip on the button that sends money.

const AUTHOR = 'Joseph Conrad'

let run = ''
test.beforeEach(({}, info) => {
  run = `${info.project.name}-${info.testId}-${Date.now()}`
})

async function open(page: Page, query: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route(/^https:\/\/www\.youtube-nocookie\.com\//, (route) =>
    route.abort()
  )
  await page.goto(`${ARTICLE_PATH}?run=${run}${query}`)
  await expect(page.locator('.qt-read__dock')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

const dock = (page: Page) => page.locator('.qt-read__dock')
const tipButton = (page: Page) => dock(page).locator('button.qt-tip__button')

/** The size of the screen and of the text, once nothing in the dock moves. */
async function resize(page: Page, width: number, height: number, text: number) {
  await page.setViewportSize({ width, height })
  await page.evaluate((text) => {
    document.documentElement.style.fontSize = `${text}%`
  }, text)
  let last = ''
  let held = 0
  await expect
    .poll(
      async () => {
        const now = await page.evaluate(() =>
          JSON.stringify(
            [...document.querySelectorAll('.qt-read__dock *')].map((node) => {
              const { x, y, width, height } = node.getBoundingClientRect()
              return [x, y, width, height]
            })
          )
        )
        held = now === last ? held + 1 : 0
        last = now
        return held
      },
      { intervals: [100] }
    )
    .toBeGreaterThanOrEqual(3)
}

/** The words of `selector` that a reader does not see whole: out of the
 * screen at a side, or cut by their own box. */
const cutWords = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const cut: string[] = []
    for (const root of document.querySelectorAll(selector)) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const own = node.parentElement!
        if (!node.textContent!.trim() || !own.checkVisibility()) continue
        if (own.closest('.qt-visually-hidden')) continue
        const range = document.createRange()
        range.selectNodeContents(node)
        const { left, right } = range.getBoundingClientRect()
        let edge = { left: 0, right: innerWidth }
        for (
          let box: Element | null = own;
          box && root.contains(box);
          box = box.parentElement
        )
          if (getComputedStyle(box).overflowX !== 'visible') {
            const { left, right } = box.getBoundingClientRect()
            edge = {
              left: Math.max(edge.left, left),
              right: Math.min(edge.right, right),
            }
          }
        if (left < edge.left - 1 || right > edge.right + 1)
          cut.push(node.textContent!.trim())
      }
    }
    return cut
  }, selector)

test('a text in the public domain says who wrote it, where it is from and who takes the tips', async ({
  page,
}) => {
  await open(page, '&credit=library')
  const byline = page.locator('.qt-read__byline')
  await expect(byline).toContainText(AUTHOR)
  await expect(byline).toContainText('1906')
  await expect(
    byline.getByRole('link', { name: 'Quilltip Library' })
  ).toHaveAttribute('href', '/library')
  // The author has no page here.
  await expect(byline.getByRole('link', { name: AUTHOR })).toHaveCount(0)
  await expect(page.locator('.qt-read__credit')).toHaveText(
    /^This text is in the public domain\. Tips go to Quilltip, not to the author\. Shortened by Quilltip\. Source: Project Gutenberg/
  )
  const end = page.locator('.qt-read__end')
  await expect(end).toContainText(AUTHOR)
  await expect(
    end.getByRole('link', { name: 'Read more from the Quilltip Library' })
  ).toHaveAttribute('href', '/library')
  await expect(page.getByRole('button', { name: /^Follow/ })).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('Tomás')
})

test('a text written to test the site says so', async ({ page }) => {
  await open(page, '&credit=sample')
  await expect(page.locator('.qt-read__byline')).toContainText(
    'Quilltip sample'
  )
  await expect(page.locator('.qt-read__byline')).toContainText(
    'Written to test Quilltip'
  )
  await expect(page.locator('.qt-read__credit')).toHaveText(
    'Tips go to Quilltip.'
  )
  await expect(page.locator('body')).not.toContainText('Tomás')
})

for (const { width, height, text, wide } of [
  { width: 390, height: 844, text: 100 },
  { width: 320, height: 568, text: 100 },
  { width: 320, height: 568, text: 200 },
  { width: 320, height: 568, text: 200, wide: true },
] as { width: number; height: number; text: number; wide?: boolean }[])
  test(`under a text older than its book stands where it was printed first, and nobody can choose it as a line, ${width} by ${height} at ${text}%${wide ? ' in a wide font' : ''}`, async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'Phone sizes on the touch projects')
    await open(page, '&credit=earlier')
    if (wide) await setInAWideFont(page)
    await resize(page, width, height, text)
    await expect(page.locator('.qt-read__byline')).toContainText('1757')
    const print = page.getByText(
      'First printed in Poor Richard’s almanac for 1758, on sale in October 1757.',
      { exact: true }
    )
    const last = page.locator('#read-body > :last-child')
    const chosen = page.locator('mark.qt-mark[data-state="chosen"]')
    await print.evaluate((line) => line.scrollIntoView({ block: 'center' }))
    expect(await cutWords(page, 'article > .qt-read__credit')).toEqual([])
    const [before, line, name] = await Promise.all(
      [last, print, page.locator('.qt-read__end-name')].map((part) =>
        part.boundingBox()
      )
    )
    expect(line!.y).toBeGreaterThanOrEqual(before!.y + before!.height)
    expect(name!.y).toBeGreaterThanOrEqual(line!.y + line!.height)
    // A tap on its words, and on the words of the text above it.
    await print.tap({ position: { x: 24, y: 8 } })
    await page.waitForTimeout(400)
    await expect(chosen).toHaveCount(0)
    await last.evaluate((line) => line.scrollIntoView({ block: 'center' }))
    await last.tap({ position: { x: 24, y: 8 } })
    await expect(chosen).not.toHaveCount(0)
    await expect(print).toBeVisible()
  })

const nextRows = (page: Page) => page.locator('.qt-read__next-item')

test('under a text of the Library the next one stands first, by its author', async ({
  page,
}) => {
  for (const [text, next] of [
    [LIBRARY_TEXTS[0]!, LIBRARY_TEXTS[1]!],
    [LIBRARY_TEXTS.at(-1)!, LIBRARY_TEXTS[0]!],
  ] as const) {
    await open(page, `&text=${text.slug}`)
    await expect(nextRows(page)).toHaveCount(2)
    const row = nextRows(page).first()
    await expect(row).toContainText(next.title)
    await expect(row).toContainText(`${next.author} · ${next.year}`)
    await expect(
      row.getByRole('link', { name: `Read more: ${next.title}`, exact: true })
    ).toHaveAttribute('href', `/${next.handle}/${next.slug}`)
    await expect(nextRows(page).last()).toContainText('The last keeper')
  }
})

test('no other article leads to a text of the Library', async ({ page }) => {
  for (const query of ['', '&credit=sample']) {
    await open(page, query)
    await expect(nextRows(page)).toHaveCount(1)
    await expect(nextRows(page)).toContainText('The last keeper')
  }
})

for (const { width, height } of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
])
  for (const text of [100, 200])
    for (const [font, wide] of FONTS)
      test(`the next text of the Library is whole, ${width} by ${height} at ${text}% in ${font}`, async ({
        page,
      }, info) => {
        test.skip(!info.project.use.hasTouch, 'Phone sizes, touch projects')
        await open(page, `&text=${LIBRARY_TEXTS[0]!.slug}`)
        if (wide) await setInAWideFont(page)
        await resize(page, width, height, text)
        const row = nextRows(page).first()
        await row.evaluate((node) => node.scrollIntoView({ block: 'center' }))
        expect(await cutWords(page, '.qt-read__next')).toEqual([])
        const parts = await row
          .locator('.qt-read__next-title, .qt-read__next-by, a')
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const { top, bottom } = node.getBoundingClientRect()
              return { top, bottom }
            })
          )
        expect(parts).toHaveLength(3)
        for (const at of [1, 2])
          expect(parts[at]!.top).toBeGreaterThanOrEqual(
            parts[at - 1]!.bottom - 0.5
          )
        const link = row.getByRole('link')
        await expect(link).toHaveAccessibleName(
          `Read more: ${LIBRARY_TEXTS[1]!.title}`
        )
        expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      })

test('a shared line of it is sent on with its author, and never as on Quilltip', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const shared: ShareData[] = []
    Object.assign(window, { shared })
    Object.defineProperties(navigator, {
      canShare: { value: () => true },
      share: { value: async (data: ShareData) => void shared.push(data) },
    })
  })
  await open(page, '&credit=library&shared=line')
  await dock(page).getByRole('button', { name: 'Share', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Share this line' })
  await expect(sheet.locator('figcaption')).toHaveText(`${AUTHOR} · ${TITLE}`)
  await sheet.getByRole('button', { name: 'Share', exact: true }).click()
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { shared: ShareData[] }).shared.map(
          ({ text }) => text
        )
      )
    )
    .toEqual([
      expect.stringMatching(
        new RegExp(`^“.+” ${AUTHOR}, Quilltip Library$`, 's')
      ),
    ])
})

test('the page of an account Quilltip made says that it is not a person, and nobody can follow it', async ({
  page,
}) => {
  await open(page, '&page=writer&sample=yes')
  await expect(page.locator('.qt-writer__sample')).toHaveText(
    'Sample account. Quilltip made it to test the site. It is not a person.'
  )
  await expect(page.getByRole('button', { name: /^Follow/ })).toHaveCount(0)
})

test('after a tip for a line of it, the bar and the receipt name Quilltip', async ({
  page,
}) => {
  await open(page, '&credit=library&shared=line')
  await expect(dock(page)).toContainText(`By ${AUTHOR}`)
  await expect(tipButton(page)).toHaveAccessibleName('Tip Quilltip $1')
  await tipButton(page).click()
  const receipt = page.locator('.qt-receipt')
  await expect(receipt).toContainText('Sent $1 to Quilltip')
  await expect(receipt).toContainText('All of it goes to Quilltip.')
  await expect(dock(page)).not.toContainText('Tip this line')
})

// The button is the place where money leaves, so who takes it is whole
// there, at every size a phone has and with every kind of amount.
for (const { width, height, text, wide } of [
  { width: 320, height: 568, text: 100 },
  { width: 320, height: 568, text: 100, wide: true },
  { width: 344, height: 882, text: 100, wide: true },
  { width: 360, height: 800, text: 100 },
  { width: 375, height: 667, text: 100 },
  { width: 390, height: 844, text: 100 },
  { width: 390, height: 844, text: 100, wide: true },
  { width: 430, height: 932, text: 100, wide: true },
  { width: 320, height: 568, text: 200 },
  { width: 390, height: 844, text: 200 },
  { width: 390, height: 844, text: 200, wide: true },
] as { width: number; height: number; text: number; wide?: boolean }[])
  test(`the tip button says "Tip Quilltip" whole, ${width} by ${height} at ${text}%${wide ? ' in a wide font' : ''}`, async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'Phone sizes on the touch projects')
    await open(page, '&credit=library&shared=line')
    // The room is measured in letters as wide as a phone's own. A machine
    // with no such font of its own draws wider ones.
    if (wide) await setInAWideFont(page)
    else
      await page.addStyleTag({
        content:
          ":root { --qt-font-ui: Arial, 'Liberation Sans', sans-serif !important }",
      })
    await resize(page, width, height, text)
    const amounts = dock(page).locator('.qt-tip__picks label')
    for (const picks of [
      ['$1', '$2', '$5'],
      ['$0.25', '$0.50', '$1'],
    ]) {
      if (picks[0] === '$0.25')
        await page.evaluate(() =>
          (
            window as unknown as { __leavesToSpend: (cents: number) => void }
          ).__leavesToSpend(100)
        )
      await expect(amounts).toHaveText(picks)
      // Amounts that came by themselves take no press for a second.
      if (picks[0] === '$0.25')
        await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 100)
      for (const chosen of picks) {
        await amounts.filter({ hasText: chosen }).tap()
        await expect(tipButton(page)).toHaveAccessibleName(
          `Tip Quilltip ${chosen}`
        )
        await resize(page, width, height, text)
        expect(await cutWords(page, '.qt-read__dock .qt-tip')).toEqual([])
        const { button, first, amount } = await tipButton(page).evaluate(
          (button) => {
            const side = (node: Element) => {
              const { left, right } = node.getBoundingClientRect()
              return { left, right }
            }
            return {
              button: side(button),
              first: side(button.querySelector('.qt-tip__first')!),
              amount: side(button.querySelector('.qt-tip__amount')!),
            }
          }
        )
        // With room at both ends of the button.
        expect(first.left - button.left).toBeGreaterThan(6)
        expect(button.right - amount.right).toBeGreaterThan(6)
      }
    }
    const { height: bar } = (await dock(page).boundingBox())!
    expect(bar).toBeLessThanOrEqual(height / 2)
  })

// Signed out, the first tip's button names an amount too.
for (const { width, height, text, wide } of [
  { width: 320, height: 568, text: 100, wide: true },
  { width: 320, height: 568, text: 200 },
  { width: 320, height: 568, text: 200, wide: true },
  { width: 390, height: 844, text: 200, wide: true },
] as { width: number; height: number; text: number; wide?: boolean }[])
  test(`signed out, the tip button says "Tip Quilltip" whole, ${width} by ${height} at ${text}%${wide ? ' in a wide font' : ''}`, async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'Phone sizes on the touch projects')
    await open(page, '&credit=library&shared=line&pay=signed-out')
    if (wide) await setInAWideFont(page)
    await resize(page, width, height, text)
    const button = dock(page)
      .locator('.qt-tip__button')
      .filter({ visible: true })
    await expect(button).toHaveText('Tip Quilltip $0.10')
    expect(await cutWords(page, '.qt-read__dock .qt-tip__button')).toEqual([])
  })

for (const { width, height, text, wide } of [
  { width: 320, height: 568, text: 100 },
  { width: 320, height: 568, text: 200 },
  { width: 320, height: 568, text: 200, wide: true },
  { width: 390, height: 844, text: 200 },
] as { width: number; height: number; text: number; wide?: boolean }[])
  test(`every word about who wrote it and who is paid is on the page, ${width} by ${height} at ${text}%${wide ? ' in a wide font' : ''}`, async ({
    page,
  }, info) => {
    test.skip(!info.project.use.hasTouch, 'Phone sizes on the touch projects')
    for (const [query, places] of [
      ['&credit=library', '.qt-read__byline, .qt-read__credit, .qt-read__end'],
      ['&credit=long', '.qt-read__byline, .qt-read__credit, .qt-read__end'],
      ['&credit=sample', '.qt-read__byline, .qt-read__credit, .qt-read__end'],
      ['&page=writer&sample=yes', '.qt-writer__sample'],
    ] as const) {
      await open(page, query)
      if (wide) await setInAWideFont(page)
      await resize(page, width, height, text)
      expect(await page.locator(places).count(), query).toBeGreaterThan(0)
      expect(await cutWords(page, places), query).toEqual([])
    }
  })
