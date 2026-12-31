import { expect, test, type Page } from '@playwright/test'
import type { Visibility } from '../../lib/auth/privateView'
import { unreadableWords } from './wideFont'

const top = (page: Page) => page.locator('dialog[open]').last()

/** Marks everything in the open sheet's body, to find it again anywhere in
 * the document, and says what the sheet holds. */
export const markSheet = (page: Page) =>
  top(page).evaluate((dialog) => {
    const body = dialog.querySelector('.qt-modal__body')!
    const parts = [...body.querySelectorAll<HTMLElement>('*')].filter(
      (part) => part.style.display !== 'contents'
    )
    for (const part of parts) part.setAttribute('data-was-in-the-sheet', '')
    return { parts: parts.length, text: body.textContent ?? '' }
  })

/** Changes what the page knows of its reader's sign-in, and reads the
 * document in the same task: as the browser is about to draw it. */
export const signInBecomes = (page: Page, ...views: Visibility[]) =>
  page.evaluate((views) => {
    const dialog = [...document.querySelectorAll('dialog')].at(-1)!
    for (const view of views) window.__signIn(view)
    const at = document.activeElement
    return {
      left: document.querySelectorAll('[data-was-in-the-sheet]').length,
      text: dialog.querySelector('.qt-modal__body')?.textContent ?? '',
      title: dialog.querySelector('[data-modal-title]')?.textContent ?? '',
      checked: !!dialog.querySelector('[data-sheet-checked]'),
      focusInside: dialog.contains(at),
    }
  }, views)

/** Where the focus is once a sheet has gone: on something of the page. */
export const focusOnThePage = (page: Page) =>
  page.evaluate(() => {
    const at = document.activeElement
    return !!at && at !== document.body && !at.closest('dialog, [inert]')
  })

/**
 * The open sheet of an account while its sign-in is checked, when it still
 * stands, and when it has ended (shell/sheets/sheetOwner.ts). `title`: what
 * the sheet is called while its reader is not known.
 */
export async function goesWithItsReader(page: Page, title: string) {
  const sheet = top(page)
  const was = await markSheet(page)
  expect(was.text).not.toBe('')
  expect(was.parts).toBeGreaterThan(0)

  const nothing = { left: 0, text: '', title, checked: true }
  expect(await signInBecomes(page, 'checking')).toEqual({
    ...nothing,
    focusInside: true,
  })
  // The page's short messages are drawn into the open sheet too.
  await expect(
    sheet.locator('[data-sheet-checked]').getByRole('status')
  ).toHaveText('Checking your sign-in.')
  await expect(sheet.getByRole('button')).toHaveCount(1)
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeVisible()
  await whole(page)

  // It still stands: the same sheet, as it was left.
  const back = await signInBecomes(page, 'current')
  expect(back).toMatchObject({
    left: was.parts,
    text: was.text,
    checked: false,
    focusInside: true,
  })

  // It has ended, after one more check: not there for one moment.
  expect(await signInBecomes(page, 'checking')).toMatchObject(nothing)
  expect(await signInBecomes(page, 'signed-out')).toMatchObject(nothing)
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect(page.locator('[data-was-in-the-sheet]')).toHaveCount(0)
  expect(await focusOnThePage(page)).toBe(true)
}

/** Each word of the sheet is whole, here and, once for each browser, at 320 px
 * with double text. */
async function whole(page: Page) {
  expect(await unreadableWords(top(page))).toEqual([])
  if (!test.info().project.name.endsWith('-390')) return
  const size = page.viewportSize()!
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%'
  })
  expect(await unreadableWords(top(page)), '320 px, 200%').toEqual([])
  const close = top(page).getByRole('button', { name: 'Close' })
  await expect(close).toBeInViewport({ ratio: 1 })
  await page.evaluate(() => {
    document.documentElement.style.fontSize = ''
  })
  await page.setViewportSize(size)
}
