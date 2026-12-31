import { expect, type Locator, type Page } from '@playwright/test'
import { SELF_CLOSE_HOLD_MS } from '../../system/pressGuard'

// Real taps on the article and its tip bar, for the suites that open the
// article fixture (e2e/fixtures/read) on a phone.

/** The host of the article's embedded player: never reached from a suite.
 * Once the player's frame has started, the page's load event waits for it. */
export const VIDEO_HOST = /^https:\/\/www\.youtube-nocookie\.com\//

/** A system that draws the interface in a wide font draws it so from the
 * first frame, before the bar is placed (setInAWideFont, once the page is
 * there, adds the same rule and checks the font is wide). */
export const wideFromTheStart = (page: Page) =>
  page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style')
      style.textContent =
        ":root { --qt-font-ui: Verdana, 'DejaVu Sans' !important; }"
      document.head.append(style)
    })
  })

/** The box of `target` once it is visible and still. */
export async function stillBox(page: Page, target: Locator) {
  let box: Awaited<ReturnType<Locator['boundingBox']>> = null
  await expect
    .poll(async () => {
      if (!(await target.isVisible())) return false
      const first = await target.boundingBox()
      await page.waitForTimeout(80)
      box = await target.boundingBox()
      return (
        first !== null &&
        box !== null &&
        first.x === box.x &&
        first.y === box.y &&
        first.width === box.width &&
        first.height === box.height
      )
    })
    .toBe(true)
  return box!
}

/** A finger tap at the middle of `target`, once it is visible and still. */
export async function tap(page: Page, target: Locator) {
  const { x, y, width, height } = await stillBox(page, target)
  await page.touchscreen.tap(x + width / 2, y + height / 2)
}

/** A tap on the middle of a line of the body. */
export async function tapLine(page: Page, needle: string) {
  const point = async () =>
    page.evaluate((needle) => {
      const body = document.getElementById('read-body')!
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(needle)
        if (at < 0) continue
        const range = document.createRange()
        const middle = at + Math.floor(needle.length / 2)
        range.setStart(node, middle)
        range.setEnd(node, middle + 1)
        const rect = range.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      }
      throw new Error(`Not in the body: ${needle}`)
    }, needle)
  await page.evaluate((needle) => {
    const body = document.getElementById('read-body')!
    const el = [...body.querySelectorAll('p')].find((p) =>
      p.textContent?.includes(needle)
    )
    el?.scrollIntoView({ block: 'center', behavior: 'instant' })
  }, needle)
  await page.waitForTimeout(300)
  // At large text the paragraph is taller than the view: the line itself is
  // then brought to the middle of the room between the header and the bar.
  await page.evaluate(
    (y) => {
      const bar = document.querySelector('.qt-read__dock')
      const header = document.querySelector(
        '.qt-pushed__header:not([data-hidden])'
      )
      const head = Math.max(0, header?.getBoundingClientRect().bottom ?? 0)
      const foot = Math.min(
        innerHeight,
        bar?.getBoundingClientRect().top ?? innerHeight
      )
      if (y < head || y > foot)
        window.scrollBy({ top: y - (head + foot) / 2, behavior: 'instant' })
    },
    (await point()).y
  )
  const { x, y } = await point()
  await page.touchscreen.tap(x, y)
}

/** A tap on a row in the choice of wallets, or on the help under the wallets.
 * For a second after the press that opened the list, a tap on the place of the
 * bar's button does nothing there (components/read/sheets/secondTap.ts), and
 * the font decides which row lies on that place. A row that has just come takes
 * no pointer's press for less than that. This tap comes after both, as one of a
 * reader who has seen the list. */
export async function tapWallet(page: Page, row: Locator) {
  await expect(row).toBeVisible()
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => setTimeout(done, 0))
      )
  )
  await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 50)
  await tap(page, row)
}
