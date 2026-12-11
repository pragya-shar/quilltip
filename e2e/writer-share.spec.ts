import { expect, test, type Page } from '@playwright/test'
import { FIXTURE_WRITER } from '../scripts/perf/convex-fixture'

const path = `/${FIXTURE_WRITER}`
const name = 'Fixture Writer'
const linkButton = (page: Page) =>
  page.getByRole('button', { name: 'Share', exact: true })
const sheet = (page: Page) => page.getByRole('dialog', { name })
const code = (page: Page) =>
  sheet(page).getByRole('img', { name: `QR code for ${name}'s page` })
const toasts = (page: Page) => page.locator('.qt-toasts').getByRole('status')

async function open(page: Page) {
  await page.goto(`${path}?source=fixture#writer-name`)
  const opener = linkButton(page)
  await opener.focus()
  await page.keyboard.press('Enter')
  await expect(sheet(page)).toBeVisible()
  await expect(code(page)).toBeVisible()
  return new URL(path, page.url())
}

type Action = { type: 'share'; data: ShareData } | { type: 'copy'; url: string }

async function stub(
  page: Page,
  native: 'ok' | 'cancel' | 'refuse' | 'absent',
  canCopy = true
) {
  await page.addInitScript(
    ({ native, canCopy }) => {
      const actions: Action[] = []
      Object.assign(window, { writerShareActions: actions })
      Object.defineProperties(navigator, {
        share: {
          value:
            native === 'absent'
              ? undefined
              : async (data: ShareData) => {
                  actions.push({ type: 'share', data })
                  if (native !== 'ok')
                    throw new DOMException(
                      '',
                      native === 'cancel' ? 'AbortError' : 'NotAllowedError'
                    )
                },
        },
        clipboard: {
          value: {
            writeText: async (url: string) => {
              actions.push({ type: 'copy', url })
              if (!canCopy) throw new DOMException('', 'NotAllowedError')
            },
          },
        },
      })
      Object.defineProperty(document, 'execCommand', { value: () => false })
    },
    { native, canCopy }
  )
}

function actions(page: Page) {
  return page.evaluate(
    () =>
      (window as Window & { writerShareActions?: Action[] }).writerShareActions
  )
}

test('opens the code and returns focus to Share after sharing', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await stub(page, 'ok')
  const url = await open(page)
  const button = sheet(page).getByRole('button', { name: 'Share link' })
  await expect(button).toBeFocused()
  await expect(sheet(page).getByRole('heading', { name })).toHaveCount(1)
  await expect(sheet(page).locator('.qt-writer-share__address')).toHaveText(
    `${url.host}${path}`
  )
  await expect(
    sheet(page).locator('.qt-writer-share').getByRole('button')
  ).toHaveCount(1)
  await expect(sheet(page).locator('.qt-modal__panel')).toHaveCSS(
    'transform',
    'none'
  )
  const layout = await sheet(page)
    .locator('.qt-modal__body')
    .evaluate((body) => {
      const rows = body.querySelector('.qt-writer-share')!.children
      const rects = Array.from(rows, (row) => row.getBoundingClientRect())
      const action = rects.at(-1)!
      return {
        code: rects[0]!.width,
        ordered: rects.every(
          (rect, index) => !index || rect.top >= rects[index - 1]!.bottom
        ),
        scroll: body.scrollHeight - body.clientHeight,
        hit: rows[rows.length - 1]!.contains(
          document.elementFromPoint(
            action.x + action.width / 2,
            action.y + action.height / 2
          )
        ),
      }
    })
  expect(layout.code).toBeGreaterThanOrEqual(176)
  expect(layout.scroll).toBeLessThanOrEqual(1)
  expect(layout.ordered && layout.hit).toBe(true)
  await page.keyboard.press('Enter')
  await expect(sheet(page)).toBeHidden()
  await expect(linkButton(page)).toBeFocused()
  expect(await actions(page)).toEqual([
    { type: 'share', data: { title: name, url: url.href } },
  ])
})

test('copy closes the code and confirms the address', async ({ page }) => {
  await stub(page, 'absent')
  const url = await open(page)
  const button = sheet(page).getByRole('button', { name: 'Copy link' })
  await expect(button).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(sheet(page)).toBeHidden()
  await expect(toasts(page)).toHaveText('Link copied')
  await expect(linkButton(page)).toBeFocused()
  expect(await actions(page)).toEqual([{ type: 'copy', url: url.href }])
})

test('the complete code stays in view at twice the text size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await stub(page, 'absent')
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = '200%'
    })
  })
  await open(page)
  await expect(sheet(page).locator('.qt-modal__panel')).toHaveCSS(
    'transform',
    'none'
  )
  const box = await code(page).boundingBox()
  const clip = await sheet(page).locator('.qt-modal__body').boundingBox()
  expect(box!.height).toBeGreaterThanOrEqual(176)
  expect(box!.y).toBeGreaterThanOrEqual(clip!.y)
  expect(box!.y + box!.height).toBeLessThanOrEqual(clip!.y + clip!.height + 1)
})

test('cancelling system share keeps the code open without copying', async ({
  page,
}) => {
  await stub(page, 'cancel')
  await open(page)
  const button = sheet(page).getByRole('button', { name: 'Share link' })
  await button.press('Enter')
  await expect
    .poll(async () => (await actions(page))?.map(({ type }) => type))
    .toEqual(['share'])
  await expect(button).toBeEnabled()
  await expect(sheet(page)).toBeVisible()
  await expect(toasts(page)).toBeEmpty()
})

test('a refused system share and copy offer the address by hand', async ({
  page,
}) => {
  await stub(page, 'refuse', false)
  const url = await open(page)
  await sheet(page).getByRole('button', { name: 'Share link' }).press('Enter')
  await expect(toasts(page)).toHaveText(url.href)
  await expect(sheet(page)).toBeVisible()
  expect(await actions(page)).toEqual([
    { type: 'share', data: { title: name, url: url.href } },
    { type: 'copy', url: url.href },
  ])
})
