import { expect, type Page } from '@playwright/test'
import { setReadingFace } from './wideFont'

/** A text whose letters reach below the box that clips it. */
export type CutTail = {
  text: string
  box: string
  /** How much of the letters' lower edge is cut, in CSS pixels. */
  cut: number
}

/** A cut below this is not seen: under a third of a pixel at 3x. */
const SEEN_PX = 0.1

/**
 * Every visible text whose "g", "j", "p", "q" or "y" loses its tail to a box
 * that clips (`overflow: hidden` or `clip`). A box is as tall as its lines,
 * and at a tight line height the letters are taller than their line. The
 * letters' own ink is read from the font on a canvas, so the answer does not
 * depend on which font the machine has. With `anyText`, a text without such a
 * letter counts too, as if it had one.
 */
export async function cutLetterTails(
  page: Page,
  { anyText = false } = {}
): Promise<CutTail[]> {
  return page.evaluate(
    ({ anyText, seen }) => {
      const ctx = document.createElement('canvas').getContext('2d')!
      const found = new Map<string, CutTail>()
      const texts = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT
      )
      for (let node = texts.nextNode(); node; node = texts.nextNode()) {
        const text = node.textContent!.trim()
        const el = node.parentElement
        if (!text || !el || !(anyText || /[gjpqy]/.test(text))) continue
        const style = getComputedStyle(el)
        if (style.visibility !== 'visible' || !el.checkVisibility()) continue
        const range = document.createRange()
        range.selectNodeContents(node)
        const lines = [...range.getClientRects()].filter((r) => r.width > 1)
        if (lines.length === 0) continue
        const set = (scale: number) => {
          ctx.font = `${style.fontStyle} ${style.fontWeight} ${scale * parseFloat(style.fontSize)}px ${style.fontFamily}`
          return ctx.measureText('gjpqy')
        }
        // Drawn ten times as large: one engine rounds ink to whole pixels.
        const tail = set(10).actualBoundingBoxDescent / 10
        const font = set(1)
        const up = font.fontBoundingBoxAscent
        const tall = up + font.fontBoundingBoxDescent
        const baseline = (r: DOMRect) => r.top + (r.height - tall) / 2 + up
        for (
          let box: Element | null = el;
          box && box !== document.body;
          box = box.parentElement
        ) {
          const own = getComputedStyle(box)
          // Hidden on purpose, for a screen reader only.
          if (own.clipPath !== 'none') break
          // A line half out of a scrolling box can be scrolled into it.
          if (own.overflowY === 'auto' || own.overflowY === 'scroll') break
          if (own.overflowY === 'visible') continue
          const rect = box.getBoundingClientRect()
          const edge = rect.bottom - parseFloat(own.borderBottomWidth)
          // A line past the box is left out on purpose.
          const last = lines.map(baseline).filter((y) => y < edge)
          if (rect.width <= 1 || last.length === 0) break
          const cut = Math.max(...last) + tail - edge
          if (cut > seen) {
            const name = box.getAttribute('class') || box.tagName
            const key = `${name} ${style.fontSize}`
            if (!found.has(key)) {
              found.set(key, {
                text: text.slice(0, 40),
                box: name,
                cut: Math.round(cut * 100) / 100,
              })
            }
            break
          }
        }
      }
      return [...found.values()]
    },
    { anyText, seen: SEEN_PX }
  )
}

/**
 * No text on the page loses a tail, with Literata loaded: a fixture page has
 * no next/font, and another serif's letters may end inside their line.
 */
export async function expectWholeLetters(page: Page) {
  const face = 'literata-latin-normal.woff2'
  await page.route(`**/fonts/${face}`, (route) =>
    route.fulfill({ path: `system/fonts/${face}` })
  )
  await setReadingFace(page)
  expect(await cutLetterTails(page, { anyText: true })).toEqual([])
}
