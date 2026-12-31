import { expect, test, type Locator, type Page } from '@playwright/test'

/**
 * For a button that comes by itself in the open sheet (it takes a
 * placeholder's place, or its words change under the reader): the moment
 * the sheet's primary first carries `words`, and each press after that
 * moment, both on the page's own clock. A pointer's press is timed by its
 * pointerup and a key's by its keydown, as the page's hold reads a click.
 */
export async function watchPrimary(page: Page, words: string) {
  await page.evaluate((words) => {
    const seen = { came: null as number | null, presses: [] as number[] }
    Object.assign(window, { __primary: seen })
    const look = () => {
      if (seen.came !== null) return
      const primary = document.querySelector<HTMLElement>(
        'dialog[open] button[data-variant="primary"]'
      )
      if (primary?.innerText.includes(words)) seen.came = performance.now()
    }
    new MutationObserver(look).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    })
    look()
    for (const type of ['pointerup', 'keydown'] as const)
      addEventListener(
        type,
        (event) => {
          if (seen.came !== null) seen.presses.push(event.timeStamp - seen.came)
        },
        { capture: true }
      )
  }, words)
}

/** How long ago the watched button came, and when each press after it came. */
export const sinceItCame = (page: Page) =>
  page.evaluate(() => {
    const { came, presses } = (
      window as unknown as {
        __primary: { came: number | null; presses: number[] }
      }
    ).__primary
    return {
      now: came === null ? null : performance.now() - came,
      presses,
    }
  })

/** Waits for the watched button, then until `ms` after it came. */
export async function untilAfterItCame(page: Page, ms: number) {
  await expect
    .poll(async () => (await sinceItCame(page)).now, { intervals: [20] })
    .not.toBeNull()
  const { now } = await sinceItCame(page)
  await page.waitForTimeout(Math.max(0, ms - now!))
}

/** The middle of `button`, pressed there with the project's pointer and no
 * wait of Playwright's own: a tap where the project has touch. */
export async function pointAt(page: Page, button: Locator) {
  const box = (await button.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  return () =>
    test.info().project.use.hasTouch
      ? page.touchscreen.tap(x, y)
      : page.mouse.click(x, y)
}

/** How long a button that came by itself takes no press, and a little more. */
export const SEEN_FIRST_MS = 1_100

/** A reader saw `button` come before the press: it is there, then a second
 * passes. The press is the caller's, with the pointer its case uses. */
export async function seenFirst(page: Page, button: Locator) {
  await expect(button).toBeVisible()
  await page.waitForTimeout(SEEN_FIRST_MS)
}
