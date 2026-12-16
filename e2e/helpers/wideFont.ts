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
