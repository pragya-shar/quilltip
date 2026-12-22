import { expect, type Locator, type Page } from '@playwright/test'

/** Verdana, or DejaVu Sans on a system without it: the interface in a font
 * much wider than Arial, as some systems draw it. */
export const setInAWideFont = async (page: Page) => {
  const wide = "Verdana, 'DejaVu Sans'"
  await page.addStyleTag({
    content: `:root { --qt-font-ui: ${wide} !important; }`,
  })
  const ratio = await page.evaluate((wide) => {
    const context = document.createElement('canvas').getContext('2d')!
    const widthIn = (font: string) => {
      context.font = `600 100px ${font}`
      return context.measureText('More from a writer').width
    }
    return widthIn(wide) / widthIn("Arial, 'Liberation Sans'")
  }, wide)
  expect(
    ratio,
    'No wide font here. Install Verdana or DejaVu Sans.'
  ).toBeGreaterThan(1.15)
}

/** Both fonts a layout must hold in, with whether it is the wide one. */
export const FONTS = [
  ['its usual font', false],
  ['a wide font', true],
] as const

/** The words in an element that are broken, or run out of its box. */
export const notWhole = (root: Locator) =>
  root.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const bad: string[] = []
    while (texts.nextNode())
      for (const word of texts.currentNode.textContent!.matchAll(/\S+/g)) {
        const range = document.createRange()
        range.setStart(texts.currentNode, word.index)
        range.setEnd(texts.currentNode, word.index + word[0].length)
        const lines = [...range.getClientRects()]
        const inside = lines.every(
          ({ left, right, top, bottom }) =>
            left >= box.left - 0.5 &&
            right <= box.right + 0.5 &&
            top >= box.top - 0.5 &&
            bottom <= box.bottom + 0.5
        )
        if (lines.length !== 1 || !inside) bad.push(word[0])
      }
    return bad
  })

/** Words no person sees: they are for a screen reader, in a box one pixel
 * wide, so they always count as cut. */
const SCREEN_READER_ONLY = '.qt-visually-hidden'

/** The name and the article's title in a row of activity are one line each
 * and end in an ellipsis by design. The row opens the whole of both. Their
 * boxes still have to stay on the page. */
const CUT_BY_DESIGN = '.qt-activity__link, .qt-activity__about'

/** A line of the article itself: a word there has any length, and a long one
 * may take two lines. It still may not be cut. */
const QUOTED = '.qt-pocket__quote'

/** An amount in dollars. It is drawn in parts, so a line can end between two
 * of them and leave each part whole. */
const AMOUNT = '.qt-money__digits'

/** What a person presses or types in. */
const CONTROLS = 'button, a, input, select, textarea, [role="switch"]'

/**
 * The words in a part of the page that a person cannot read whole: past the
 * edge of the page, outside their own button, cut by a box that hides what
 * does not fit, or broken inside. Then the amounts on more than one line, and
 * the controls that run past the edge of the page. The page hides what is past
 * its edge, so the page's own width never tells.
 *
 * Name the product's part to look in (`.qt-pocket`, `.qt-add`). The buttons a
 * test page adds for itself are outside those parts, and stay out of the count.
 */
export const unreadableWords = (part: Locator) =>
  part.evaluate(
    (root, [screenReaderOnly, cutByDesign, quoted, amount, controls]) => {
      const page = document.documentElement.clientWidth
      const seen = (el: Element) =>
        el.checkVisibility() && !el.closest(screenReaderOnly)
      const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      const bad: string[] = []
      while (texts.nextNode()) {
        const text = texts.currentNode
        const parent = text.parentElement!
        if (!seen(parent) || parent.closest(cutByDesign)) continue
        // The boxes the words must stay in, with the page's own edges.
        const edges = [{ left: 0, right: page }]
        for (let el: Element | null = parent; el; el = el.parentElement) {
          if (
            el.matches('button, a') ||
            getComputedStyle(el).overflowX !== 'visible'
          )
            edges.push(el.getBoundingClientRect())
          if (el === root) break
        }
        // A line may end after the "…" of a shortened address.
        for (const word of text.textContent!.matchAll(/[^\s…]+…?|…/g)) {
          const range = document.createRange()
          range.setStart(text, word.index)
          range.setEnd(text, word.index + word[0].length)
          const lines = [...range.getClientRects()]
          const cut = lines.some(({ left, right }) =>
            edges.some((e) => left < e.left - 0.5 || right > e.right + 0.5)
          )
          if (cut) bad.push(`${word[0]} (cut)`)
          else if (lines.length !== 1 && !parent.closest(quoted))
            bad.push(`${word[0]} (broken)`)
        }
      }
      for (const el of root.querySelectorAll(amount))
        // Its parts follow each other to the right, but for a second line.
        if (
          seen(el) &&
          [...el.getClientRects()].some(
            ({ left }, i, all) => i > 0 && left < all[i - 1]!.right - 1
          )
        )
          bad.push(`${el.textContent} (broken)`)
      for (const el of root.querySelectorAll(`${controls}, ${cutByDesign}`)) {
        const { left, right } = el.getBoundingClientRect()
        if (seen(el) && (left < -0.5 || right > page + 0.5))
          bad.push(
            `${el.textContent!.trim() || el.getAttribute('aria-label') || el.tagName} (past the page)`
          )
      }
      return bad
    },
    [SCREEN_READER_ONLY, CUT_BY_DESIGN, QUOTED, AMOUNT, CONTROLS] as const
  )

/**
 * The views a sheet's head must hold in: a phone at 200% text, 320 to 390
 * wide, then Safari's Page Zoom at 200% on an iPhone 17 (201 by 357) and an
 * iPhone SE (188 by 277), where the text keeps its 100% size.
 */
export const SHEET_HEAD_VIEWS = [
  { width: 320, height: 844, text: 200 },
  { width: 360, height: 844, text: 200 },
  { width: 375, height: 844, text: 200 },
  { width: 390, height: 844, text: 200 },
  { width: 201, height: 357, text: 100 },
  { width: 188, height: 277, text: 100 },
] as const

/** Sets the browser's text size and the view, for one of SHEET_HEAD_VIEWS. */
export const showSheetHeadView = async (
  page: Page,
  { width, height, text }: (typeof SHEET_HEAD_VIEWS)[number]
) => {
  await page.evaluate((text) => {
    document.documentElement.style.fontSize = `${text}%`
  }, text)
  await page.setViewportSize({ width, height })
}

/**
 * What keeps an open sheet's head from reading whole: a word of its title
 * broken or cut, then a close button under 44 px, out of its corner, or over
 * a word of the title.
 */
export const sheetHeadFaults = async (sheet: Locator) => [
  ...(await unreadableWords(sheet.locator('.qt-modal__head'))),
  ...(await sheet.locator('.qt-modal__close').evaluate((close) => {
    const panel = close.closest('.qt-modal__panel')!
    const edge = panel.getBoundingClientRect()
    const box = close.getBoundingClientRect()
    const title = document.createRange()
    title.selectNodeContents(panel.querySelector('.qt-modal__title')!)
    const bad: string[] = []
    if (Math.min(box.width, box.height) < 44)
      bad.push(`Close (${box.width} by ${box.height} px)`)
    if (
      box.right > edge.right + 0.5 ||
      box.top < edge.top - 0.5 ||
      edge.right - box.right > 32 ||
      box.top - edge.top > 48
    )
      bad.push('Close (out of its corner)')
    if (
      [...title.getClientRects()].some(
        (line) =>
          line.width > 0 &&
          line.right > box.left + 0.5 &&
          line.left < box.right - 0.5 &&
          line.bottom > box.top + 0.5 &&
          line.top < box.bottom - 0.5
      )
    )
      bad.push('Close (over the title)')
    return bad
  })),
]
