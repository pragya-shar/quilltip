import { expect, test, type Browser, type Page } from '@playwright/test'
import { ARTICLE_PATH } from './fixtures/read/article'

// The article's cover and its smaller copy (components/read/CoverImage.tsx):
// a phone held upright takes the copy, every wider screen the full cover,
// whatever the pixel density, with and without scripts, and each asks for one
// file. The cases set their own screen, so they run in one project of each
// engine.

let run = ''
test.beforeEach(({}, info) => {
  test.skip(!info.project.use.hasTouch, 'One project of each engine')
  run = `${info.project.name}-${info.testId}-${Date.now()}`
})

type Look = { width: number; density?: number; scripts?: boolean }
/** A new reader, with nothing kept from another case. */
async function reader(
  browser: Browser,
  { width, density = 1, scripts = true }: Look,
  height = 800
) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: { width, height },
    // A page that asks for the device's width gets the screen's.
    screen: { width, height },
    deviceScaleFactor: density,
    javaScriptEnabled: scripts,
  })
  return context.newPage()
}
/** The covers the server was asked for, and the referrer it was given. */
const asked = async (page: Page, key: string) => {
  const answer = await page.request.get(`/api/covers?run=${key}`)
  return (await answer.json()) as { name: string; referer: string | null }[]
}
const cover = (page: Page) => page.locator('.qt-read__cover img')
const drawn = (page: Page) =>
  cover(page).evaluate((img: HTMLImageElement) => ({
    file: img.currentSrc.split('/').pop(),
    whole: img.complete && img.naturalWidth > 0,
  }))

const WIDTHS = [
  [320, 'small.png'],
  [390, 'small.png'],
  [480, 'small.png'],
  [481, 'full.png'],
  [844, 'full.png'],
  [1280, 'full.png'],
] as const

for (const scripts of [true, false])
  for (const density of [1, 3])
    test(`the page as the server sends it, at ${density}x, ${scripts ? 'with' : 'without'} scripts: a phone takes the smaller cover, a wider screen the full one`, async ({
      browser,
    }) => {
      for (const [width, file] of WIDTHS)
        await test.step(`${width} px`, async () => {
          const key = `${run}-${width}`
          const page = await reader(browser, { width, density, scripts })
          await page.goto(`/cover?run=${key}`, { waitUntil: 'load' })
          await expect.poll(() => drawn(page)).toEqual({ file, whole: true })
          // Once, for the page and what its head asks for ahead of it.
          expect(await asked(page, key)).toEqual([
            { name: file, referer: null },
          ])
          await page.context().close()
        })
    })

// The first load of an article: in the browser, React makes the image without
// an address (components/read/CoverFile.tsx) and takes over the server's.
test('React takes over the page the server sent: the image stays, with its address, and is asked for once', async ({
  browser,
}) => {
  for (const [width, file, key] of [
    [390, 'small.png', `${run}-390`],
    // The full cover is still on its way when React comes.
    [1280, 'full.png', `${run}-late`],
  ] as const)
    await test.step(`${width} px`, async () => {
      const page = await reader(browser, { width })
      await page.goto(`/cover?run=${key}&react=yes`, { waitUntil: 'commit' })
      await page.waitForFunction(() => window.takeover?.done)
      await expect.poll(() => drawn(page)).toEqual({ file, whole: true })
      const image = await cover(page).evaluate((img) => ({
        address: img.getAttribute('src'),
        servers: img === window.takeover.image,
        errors: window.takeover.errors,
      }))
      expect(image).toEqual({
        address: `/images/cover/${key}/full.png`,
        servers: true,
        errors: [],
      })
      expect(await asked(page, key)).toEqual([{ name: file, referer: null }])
      await page.context().close()
    })
})

test('a cover without a copy is drawn on every screen, as before', async ({
  browser,
}) => {
  for (const width of [390, 1280]) {
    const key = `${run}-${width}`
    const page = await reader(browser, { width })
    await page.goto(`/cover?run=${key}&small=no`, { waitUntil: 'load' })
    await expect
      .poll(() => drawn(page))
      .toEqual({ file: 'full.png', whole: true })
    expect(await asked(page, key)).toEqual([
      { name: 'full.png', referer: null },
    ])
    await expect(page.locator('picture, source')).toHaveCount(0)
    await page.context().close()
  }
})

test('the article takes the smaller cover on a phone, edge to edge, and the full one on a wide screen', async ({
  browser,
}) => {
  for (const [width, file] of [
    [390, 'small.png'],
    [1280, 'full.png'],
  ] as const) {
    const key = `${run}-${width}`
    const page = await reader(browser, { width, density: 3 })
    await page.route(/youtube/, (route) => route.abort())
    await page.goto(`${ARTICLE_PATH}?run=${key}&cover=yes`)
    await expect.poll(() => drawn(page)).toEqual({ file, whole: true })
    // Once, also where scripts make the page, as here and in an article
    // opened inside the app: they make the image before the picture around
    // it, and WebKit asked for the full cover then too.
    expect(await asked(page, key)).toEqual([{ name: file, referer: null }])
    // The picture is no taller than what is drawn in it.
    const boxes = await page.evaluate(() => {
      const figure = document.querySelector('.qt-read__cover')!
      const height = (el: Element) => el.getBoundingClientRect().height
      return {
        figure: height(figure),
        image: height(figure.querySelector('img')!),
        width: figure.getBoundingClientRect().width,
      }
    })
    expect(boxes.figure).toBeCloseTo(boxes.image, 1)
    if (width === 390) expect(boxes.width).toBeCloseTo(390, 0)
    await page.context().close()
  }
})

test('a phone turned while the article is open: the cover is never blank, and the words move once', async ({
  browser,
}) => {
  // The full cover takes 1.5 seconds to come.
  const key = `${run}-late`
  const page = await reader(browser, { width: 390 }, 844)
  await page.route(/youtube/, (route) => route.abort())
  await page.goto(`${ARTICLE_PATH}?run=${key}&cover=yes`)
  await expect
    .poll(() => drawn(page))
    .toEqual({ file: 'small.png', whole: true })
  await page.setViewportSize({ width: 844, height: 390 })
  // The place of the words after it, in the page, and the cover's own middle.
  const look = async () => {
    const at = await page.evaluate(() => {
      const top = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect().top + scrollY
      const {
        left,
        width,
        top: y,
      } = document.querySelector('.qt-read__cover img')!.getBoundingClientRect()
      return {
        words: Math.round(top('.qt-read__body')),
        x: left + width / 2,
        y: y + scrollY,
      }
    })
    const picture = await page.screenshot({
      fullPage: true,
      clip: { x: at.x - 4, y: at.y + 20, width: 8, height: 8 },
    })
    const colour = await page.evaluate(async (base64) => {
      const image = new Image()
      image.src = `data:image/png;base64,${base64}`
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0, 1, 1)
      const [red, , blue] = context.getImageData(0, 0, 1, 1).data
      return red! > 150 && blue! < 80
        ? 'small'
        : blue! > 150 && red! < 80
          ? 'full'
          : 'neither'
    }, picture.toString('base64'))
    return { words: at.words, colour }
  }
  const seen: Awaited<ReturnType<typeof look>>[] = []
  await expect
    .poll(async () => {
      seen.push(await look())
      return seen.at(-1)!.colour
    })
    .toBe('full')
  expect(seen.map(({ colour }) => colour)).toContain('small')
  expect(seen.map(({ colour }) => colour)).not.toContain('neither')
  expect(new Set(seen.map(({ words }) => words)).size).toBe(1)
  await page.context().close()
})
