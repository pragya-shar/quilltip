import { expect, test, type Page } from '@playwright/test'
import { create } from 'qrcode'
import sharp from 'sharp'
import { FIXTURE_WRITER } from '../scripts/perf/convex-fixture'
import { qrMatrix, qrPath } from '../system/components/qrMatrix'
import { cutLetterTails } from './helpers/letterTails'

const path = `/${FIXTURE_WRITER}`
const name = 'Fixture Writer'
const long = {
  path: '/fixture-writer-long',
  name: 'Alexandria Montgomery Fitzwilliam de la Cruz Montgomery Hall',
}
const arabic = { path: '/fixture-writer-arabic', name: 'ليلى أحمد منصور' }
const markPath = '/images/quilltip-mark.png'
const linkButton = (page: Page) =>
  page.getByRole('button', { name: 'Share', exact: true })
const sheet = (page: Page, writer = name) =>
  page.getByRole('dialog', { name: writer })
const code = (page: Page, writer = name) =>
  sheet(page, writer).getByRole('img', { name: `QR code for ${writer}'s page` })
const toasts = (page: Page) => page.locator('.qt-toasts').getByRole('status')

async function openSheet(page: Page, writer = name) {
  const opener = linkButton(page)
  await opener.focus()
  await page.keyboard.press('Enter')
  await expect(sheet(page, writer)).toBeVisible()
}

async function open(page: Page, writer = { path, name }) {
  await page.goto(`${writer.path}?source=fixture#writer-name`)
  await openSheet(page, writer.name)
  await expect(code(page, writer.name)).toBeVisible()
  return new URL(writer.path, page.url())
}

type Action = { type: 'share'; data: ShareData } | { type: 'copy'; url: string }

async function stub(
  page: Page,
  native: 'ok' | 'cancel' | 'refuse' | 'absent' | 'pending',
  canCopy = true,
  realSelection = false
) {
  await page.addInitScript(
    ({ native, canCopy, realSelection }) => {
      const actions: Action[] = []
      Object.assign(window, { writerShareActions: actions })
      Object.defineProperties(navigator, {
        share: {
          value:
            native === 'absent'
              ? undefined
              : async (data: ShareData) => {
                  actions.push({ type: 'share', data })
                  if (native === 'pending')
                    return new Promise<void>((resolve, reject) => {
                      Object.assign(window, {
                        answerWriterShare: (error?: string) =>
                          error
                            ? reject(new DOMException('', error))
                            : resolve(),
                      })
                    })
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
      if (!realSelection)
        Object.defineProperty(document, 'execCommand', { value: () => false })
    },
    { native, canCopy, realSelection }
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
    sheet(page).locator('.qt-modal__actions').getByRole('button')
  ).toHaveCount(1)
  await expect(sheet(page).locator('.qt-modal__panel')).toHaveCSS(
    'transform',
    'none'
  )
  const layout = await sheet(page)
    .locator('.qt-modal__panel')
    .evaluate((panel) => {
      const body = panel.querySelector('.qt-modal__body')!
      const rows = body.querySelector('.qt-writer-share')!.children
      const button = panel.querySelector('.qt-modal__actions button')!
      const rects = [...rows, button].map((row) => row.getBoundingClientRect())
      const action = rects.at(-1)!
      return {
        code: rects[0]!.width,
        ordered: rects.every(
          (rect, index) => !index || rect.top >= rects[index - 1]!.bottom
        ),
        scroll: body.scrollHeight - body.clientHeight,
        hit: button.contains(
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
  await expect(code(page).locator('image')).toHaveAttribute('opacity', '1')
  const matrix = qrMatrix(create, url.href, true)
  expect(
    (await code(page).locator('path').getAttribute('d')) ===
      qrPath(matrix.modules, matrix.mark)
  ).toBe(true)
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

for (const writer of [long, arabic]) {
  for (const zoom of [100, 200]) {
    const direction = writer === arabic ? 'rtl' : 'ltr'
    test(`a ${direction === 'rtl' ? 'right-to-left' : 'long'} name keeps the code in view at ${zoom}% text`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 375, height: 667 })
      await stub(page, 'absent')
      await page.addInitScript((zoom) => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.style.fontSize = `${zoom}%`
        })
      }, zoom)
      await open(page, writer)
      const dialog = sheet(page, writer.name)
      await expect(
        dialog.getByRole('heading', { name: writer.name })
      ).toHaveCSS('direction', direction)
      await expect(dialog.locator('.qt-writer-share__name')).toHaveCSS(
        'direction',
        direction
      )
      await expect(dialog.locator('.qt-writer-share__address')).toHaveCSS(
        'direction',
        'ltr'
      )
      await expect(
        dialog
          .locator('.qt-modal__actions')
          .getByRole('button', { name: 'Copy link' })
      ).toBeFocused()
      await expect(dialog.locator('.qt-modal__panel')).toHaveCSS(
        'transform',
        'none'
      )
      const body = dialog.locator('.qt-modal__body')
      const box = await code(page, writer.name).boundingBox()
      const clip = await body.boundingBox()
      expect(await body.evaluate((element) => element.scrollTop)).toBe(0)
      expect(box!.height).toBeGreaterThanOrEqual(176)
      expect(box!.y).toBeGreaterThanOrEqual(clip!.y)
      expect(box!.y + box!.height).toBeLessThanOrEqual(
        clip!.y + clip!.height + 1
      )
    })
  }
}

test('cancelling system share keeps the code open without copying', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await stub(page, 'pending')
  await open(page)
  const button = sheet(page).getByRole('button', { name: 'Share link' })
  await button.press('Enter')
  await expect(button).toHaveAttribute('aria-busy', 'true')
  await page.evaluate(async () => {
    Reflect.get(window, 'answerWriterShare')('AbortError')
    await new Promise(requestAnimationFrame)
  })
  await expect(button).toBeEnabled()
  await expect(button).toBeFocused()
  await expect(toasts(page)).toBeEmpty()
  await page.keyboard.press('Enter')
  await expect
    .poll(async () => (await actions(page))?.map(({ type }) => type))
    .toEqual(['share', 'share'])
  await expect(button).toHaveAttribute('aria-busy', 'true')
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

test('copy selects the address inside the dialog and restores button focus', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Native copy event inspection uses Chromium'
  )
  await stub(page, 'absent', false, true)
  await page.addInitScript(() => {
    const evidence = { target: '', text: '', restored: false }
    Object.assign(window, { clipboardEvidence: evidence })
    document.addEventListener('copy', (event) => {
      const area = event.target
      if (!(area instanceof HTMLTextAreaElement)) return
      evidence.target = area.closest('dialog')?.getAttribute('data-kind') ?? ''
      evidence.text = area.value.slice(area.selectionStart, area.selectionEnd)
    })
    document.addEventListener('focusin', (event) => {
      if (
        evidence.text &&
        event.target instanceof HTMLButtonElement &&
        event.target.closest('.qt-modal__actions')
      )
        evidence.restored = true
    })
  })
  const url = await open(page)
  await page.keyboard.press('Enter')
  await expect(sheet(page)).toBeHidden()
  await expect(toasts(page)).toHaveText('Link copied')
  expect(
    await page.evaluate(() => Reflect.get(window, 'clipboardEvidence'))
  ).toEqual({
    target: 'sheet',
    text: url.href,
    restored: true,
  })
})

test('native share can finish after the clipboard deadline', async ({
  page,
}) => {
  await page.clock.install()
  await stub(page, 'pending')
  await open(page)
  const button = sheet(page).getByRole('button', { name: 'Share link' })
  await button.press('Enter')
  await expect(button).toHaveAttribute('aria-busy', 'true')
  await page.clock.fastForward(60_000)
  await expect(button).toHaveAttribute('aria-busy', 'true')
  await expect(toasts(page)).toBeEmpty()
  await page.keyboard.press('Enter')
  expect(await actions(page)).toHaveLength(1)
  await page.evaluate(() => Reflect.get(window, 'answerWriterShare')())
  await expect(sheet(page)).toBeHidden()
  await expect(linkButton(page)).toBeFocused()
  await expect(toasts(page)).toBeEmpty()
})

test('an old native refusal cannot copy or close a reopened sheet', async ({
  page,
}) => {
  await stub(page, 'pending')
  await open(page)
  const button = sheet(page).getByRole('button', { name: 'Share link' })
  await button.press('Enter')
  await expect(button).toHaveAttribute('aria-busy', 'true')
  await page.keyboard.press('Escape')
  await expect(sheet(page)).toBeHidden()
  await openSheet(page)
  await expect(button).toBeFocused()
  await page.evaluate(async () => {
    Reflect.get(window, 'answerWriterShare')('NotAllowedError')
    await new Promise(requestAnimationFrame)
  })
  await expect(sheet(page)).toBeVisible()
  await expect(toasts(page)).toBeEmpty()
  expect((await actions(page))?.map(({ type }) => type)).toEqual(['share'])
})

test('the code is square and retains dark ink on light paper in forced colors', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Forced colors are available in Chromium'
  )
  await stub(page, 'absent')
  await page.emulateMedia({ colorScheme: 'dark' })
  await open(page)
  const symbol = code(page)
  const card = sheet(page).locator('.qt-qr-card')
  const before = await symbol.evaluate(
    (element) => getComputedStyle(element).fill
  )
  const paper = await card.evaluate(
    (element) => getComputedStyle(element).backgroundColor
  )
  await page.emulateMedia({ forcedColors: 'active' })
  await expect(symbol.locator('path')).toHaveCSS('fill', before)
  await expect(symbol.locator('rect').first()).toHaveCSS('fill', paper)
  await expect(symbol).toHaveCSS('border-top-left-radius', '0px')
  await expect(card).not.toHaveCSS('border-top-left-radius', '0px')
  // One read for both boxes: the sheet can still be moving.
  const { outer, inner } = await card.evaluate(
    (element, other) => {
      const box = (one: Element) => {
        const { x, y, width, height } = one.getBoundingClientRect()
        return { x, y, width, height }
      }
      return { outer: box(element), inner: box(other!) }
    },
    await symbol.elementHandle()
  )
  expect(inner.width).toBeCloseTo(inner.height, 0)
  expect(inner.x - outer.x).toBeGreaterThan(0)
  expect(inner.y - outer.y).toBeGreaterThan(0)
})

test('a missing mark leaves the whole unmarked matrix visible', async ({
  page,
}) => {
  await stub(page, 'absent')
  await page.route(`**${markPath}`, (route) => route.abort())
  const failed = page.waitForEvent('requestfailed', {
    predicate: (request) => new URL(request.url()).pathname === markPath,
  })
  const url = await open(page)
  await failed
  await expect(code(page).locator('image')).toHaveAttribute('opacity', '0')
  await expect(code(page).locator('rect')).toHaveCount(1)
  const matrix = qrMatrix(create, url.href, false)
  expect(
    (await code(page).locator('path').getAttribute('d')) ===
      qrPath(matrix.modules)
  ).toBe(true)
})

test('the unmarked matrix stays visible until the artwork loads', async ({
  page,
}) => {
  await stub(page, 'absent')
  const art = Promise.withResolvers<void>()
  await page.route(`**${markPath}`, async (route) => {
    await art.promise
    await route.continue()
  })
  const url = await open(page)
  const symbol = code(page)
  try {
    await expect(symbol.locator('image')).toHaveAttribute('opacity', '0')
    const { modules } = qrMatrix(create, url.href, false)
    expect(
      (await symbol.locator('path').getAttribute('d')) === qrPath(modules)
    ).toBe(true)
  } finally {
    art.resolve()
  }
  await expect(symbol.locator('image')).toHaveAttribute('opacity', '1')
})

test.describe('the centre of the QR', () => {
  test.use({ deviceScaleFactor: 2, viewport: { width: 375, height: 667 } })

  test('the transparent mark leaves a paper border on all four sides', async ({
    page,
  }) => {
    await stub(page, 'absent')
    const images: string[] = []
    page.on('request', (request) => {
      if (request.resourceType() === 'image')
        images.push(new URL(request.url()).pathname)
    })
    const url = await open(page, {
      path: '/fixture-writer-with-long-handle',
      name,
    })
    const symbol = code(page)
    const image = symbol.locator('image')
    await expect(image).toHaveAttribute('href', markPath)
    await expect(image).toHaveAttribute('opacity', '1')
    expect(images).toContain(markPath)
    expect(images).not.toContain('/images/quilltip-logo.png')
    await expect(symbol).toHaveAttribute('viewBox', '0 0 45 45')
    await expect(sheet(page).locator('.qt-modal__panel')).toHaveCSS(
      'transform',
      'none'
    )
    const bounds = (await symbol.boundingBox())!
    const modulePitch = (bounds.width * 2) / 45
    expect(bounds.width).toBeGreaterThan(250)
    expect(Number.isInteger(modulePitch)).toBe(false)
    const left = Math.floor(bounds.x)
    const top = Math.floor(bounds.y)
    const clip = {
      x: left,
      y: top,
      width: Math.ceil(bounds.x + bounds.width) - left,
      height: Math.ceil(bounds.y + bounds.height) - top,
    }
    const shot = await page.screenshot({ clip })
    const { data, info } = await sharp(shot)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    // Rasterize a reference ring as unit paths in a second capture. Both
    // engines snap fractional module edges, so coordinates alone cannot
    // identify which side of a module owns a boundary pixel.
    await symbol.evaluate((svg: SVGSVGElement) => {
      const art = svg.querySelector('image')!
      const x = art.x.baseVal.value
      const y = art.y.baseVal.value
      const units = art.width.baseVal.value
      const range = Array.from({ length: units }, (_, index) => index)
      const ring = [
        [-1, ...range, units].map((i) => [x + i, y - 1]),
        range.map((i) => [x + units, y + i]),
        [-1, ...range, units].map((i) => [x + i, y + units]),
        range.map((i) => [x - 1, y + i]),
      ]
      for (const [i, edge] of ring.entries()) {
        const mask = document.createElementNS(svg.namespaceURI, 'path')
        mask.setAttribute(
          'd',
          edge.map(([col, row]) => `M${col} ${row}h1v1h-1z`).join('')
        )
        mask.setAttribute(
          'fill',
          ['#ff0000', '#00ff00', '#0000ff', '#ff00ff'][i]!
        )
        mask.setAttribute('shape-rendering', 'crispEdges')
        svg.append(mask)
      }
    })
    const mask = await sharp(await page.screenshot({ clip }))
      .removeAlpha()
      .raw()
      .toBuffer()
    expect(mask.length).toBe(data.length)
    const { modules, mark } = qrMatrix(create, url.href, true)
    if (!mark) throw new Error('Expected a marked symbol')
    const reference = []
    const limit = mark.start + mark.side
    for (let row = 0; row < modules.size; row++) {
      for (let col = 0; col < modules.size; col++) {
        const inside =
          row >= mark.start && row < limit && col >= mark.start && col < limit
        if (!inside && modules.get(row, col))
          reference.push(`M${col + 4} ${row + 4}h1v1h-1z`)
      }
    }
    await symbol.evaluate((svg, path) => {
      const [modules, ...mask] = svg.querySelectorAll('path')
      modules!.setAttribute('d', path)
      for (const edge of mask) edge.remove()
    }, reference.join(''))
    const wanted = await sharp(await page.screenshot({ clip }))
      .removeAlpha()
      .raw()
      .toBuffer()
    // The crop can start just outside the SVG. One module in still lands
    // well inside the four-module quiet zone at either scrollbar width.
    const inset = Math.floor(modulePitch)
    const paperOffset = (inset * info.width + inset) * info.channels
    const paper = data.subarray(paperOffset, paperOffset + info.channels)
    const directions = [0xff0000, 0x00ff00, 0x0000ff, 0xff00ff]
    const paperPixels = [0, 0, 0, 0]
    const differences = [0, 0, 0, 0]
    for (let offset = 0; offset < mask.length; offset += info.channels) {
      const edge = directions.indexOf(mask.readUIntBE(offset, 3))
      if (edge === -1) continue
      const pixel = data.subarray(offset, offset + info.channels)
      if (pixel.equals(paper)) paperPixels[edge]!++
      // Pixels at a fractional outside edge may share a sample with the
      // adjacent module. The reference draws that same outside edge.
      if (!pixel.equals(wanted.subarray(offset, offset + info.channels)))
        differences[edge]!++
    }
    // A module contributes its interior even if either edge gets rounded.
    const interior = Math.floor(modulePitch - 2)
    const shortEdge = mark.side - 2 * mark.margin
    expect(Math.min(...paperPixels)).toBeGreaterThan(shortEdge * interior ** 2)
    expect(differences).toEqual([0, 0, 0, 0])
  })
})

test('an unavailable encoder keeps Share usable and retries on the next open', async ({
  page,
}) => {
  await stub(page, 'absent')
  let encoderLoads = 0
  let unavailable = true
  await page.route(
    (url) =>
      url.pathname.startsWith('/_next/static/chunks/') &&
      url.pathname.endsWith('.js'),
    async (route) => {
      const response = await route.fetch()
      const source = await response.text()
      if (
        source.includes('"Invalid data"') &&
        source.includes('Invalid QR Code version')
      ) {
        encoderLoads++
        if (unavailable) return route.abort()
      }
      return route.fulfill({ response })
    }
  )
  await page.goto(path)
  expect(encoderLoads).toBe(0)
  await openSheet(page)
  await expect.poll(() => encoderLoads).toBeGreaterThan(0)
  await expect(sheet(page).locator('.qt-qr-card[role="status"]')).toHaveText(
    'QR code unavailable'
  )
  await sheet(page).getByRole('button', { name: 'Copy link' }).press('Enter')
  await expect(sheet(page)).toBeHidden()
  await expect(toasts(page)).toHaveText('Link copied')
  const beforeReopen = encoderLoads
  unavailable = false
  await openSheet(page)
  await expect(code(page)).toBeVisible()
  expect(encoderLoads).toBe(beforeReopen + 1)
})

for (const width of [390, 320])
  test(`Follow has its place from the first paint at ${width}, and asks a signed-out reader to sign in`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto(path)
    const slot = page.locator('.qt-writer__action')
    const first = (await slot.boundingBox())!
    const follow = page.getByRole('button', { name: `Follow ${name}` })
    await expect(follow).toBeVisible()
    // Same place and height, so nothing under it moves.
    const { y, height } = (await slot.boundingBox())!
    expect({ y, height }).toEqual({ y: first.y, height: first.height })
    expect((await follow.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth
      )
    ).toBeLessThanOrEqual(0)
    await follow.click()
    await expect(page.getByRole('dialog')).toBeVisible()
    // Nothing is followed by the press alone.
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    await expect(
      page.getByRole('button', { name: /^Following/, includeHidden: true })
    ).toHaveCount(0)
  })

test('no title on the page loses the tail of a letter', async ({ page }) => {
  await page.goto(path)
  await expect(page.locator('.qt-writer__article-title').first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  expect(await cutLetterTails(page, { anyText: true })).toEqual([])
})
