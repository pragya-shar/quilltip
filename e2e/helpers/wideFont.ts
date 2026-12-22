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
 * and end in an ellipsis by design. The row opens the whole of both. */
const CUT_BY_DESIGN = '.qt-activity__link, .qt-activity__about'

/**
 * The words in a part of the page that a person cannot read whole: past the
 * edge of the page, outside their own button, cut by a box that hides what
 * does not fit, or broken inside. The page hides what is past its edge, so
 * the page's own width never tells.
 *
 * Name the product's part to look in (`.qt-pocket`, `.qt-add`). The buttons a
 * test page adds for itself are outside those parts, and stay out of the count.
 */
export const unreadableWords = (part: Locator) =>
  part.evaluate(
    (root, [screenReaderOnly, cutByDesign]) => {
      const page = document.documentElement.clientWidth
      const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      const bad: string[] = []
      while (texts.nextNode()) {
        const text = texts.currentNode
        const parent = text.parentElement!
        if (!parent.checkVisibility() || parent.closest(screenReaderOnly))
          continue
        if (parent.closest(cutByDesign)) continue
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
          else if (lines.length !== 1) bad.push(`${word[0]} (broken)`)
        }
      }
      return bad
    },
    [SCREEN_READER_ONLY, CUT_BY_DESIGN] as const
  )
