import type { Locator, Page } from '@playwright/test'

/**
 * The words in `root` that a reader does not get whole: broken between two
 * letters at the end of a line, or drawn past a side of the screen. A break
 * after a hyphen is usual, so each part of a hyphenated word counts alone.
 */
export const brokenWords = (root: Locator): Promise<string[]> =>
  root.evaluate((element) => {
    const found: string[] = []
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let text = texts.nextNode(); text; text = texts.nextNode())
      for (const { index, 0: word } of (text.nodeValue ?? '').matchAll(
        /[^\s-]+-?/g
      )) {
        const range = document.createRange()
        range.setStart(text, index)
        range.setEnd(text, index + word.length)
        const parts = [...range.getClientRects()].filter((part) => part.width)
        const [first] = parts
        if (!first) continue
        // Lines set close together overlap, so their tops are compared.
        const twoLines = parts.some(
          (part) => Math.abs(part.top - first.top) > first.height / 2
        )
        const pastTheSide = parts.some(
          (part) =>
            part.left < -0.5 ||
            part.right > document.documentElement.clientWidth + 0.5
        )
        if (twoLines || pastTheSide) found.push(word)
      }
    return found
  })

/** The size a reader sets for text in the browser, as a share of the usual. */
export const setTextSize = (page: Page, percent: number) =>
  page.evaluate((size) => {
    document.documentElement.style.fontSize = size
  }, `${percent}%`)
