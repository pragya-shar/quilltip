import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import {
  AVATARS,
  OTHER_CONVEX_IMAGE,
  REBUILT_EMBED,
  STORED_EMBED,
  OWN_IMAGE,
  OWN_ORIGIN,
  UNSPLASH_IMAGE,
} from './fixtures/article-images/article'
import { isAllowedImageSource } from '../lib/security/imageSources'

/**
 * Article images load only from this deployment's file storage and the
 * listed hosts (#615). One article holds an own-storage image, an Unsplash
 * image and an image from another Convex deployment: the first two render
 * and the third does not, in the reading page HTML before scripts, and in
 * Write's Read it and Write's editor after scripts load. The page carries
 * the app's own policy header.
 *
 * The renderer check is the control and the policy header the second layer,
 * so each is shown alone: with no header (a response that did not pass the
 * proxy) the renderers emit nothing for the outside host, and with the
 * renderer check switched off the header alone blocks the load. A control
 * run with both off shows the outside image does load, so the checks can see
 * a load.
 *
 *   bun run test:e2e:fixtures --suite article-images
 *
 * or by hand:
 *
 *   bun e2e/fixtures/article-images/server.mjs
 *   ARTICLE_IMAGES_FIXTURES=1 QUILLTIP_E2E_FIXTURES=1 bunx playwright test --config e2e/fixtures/article-images/playwright.config.ts
 */
test.skip(
  process.env.ARTICLE_IMAGES_FIXTURES !== '1',
  'Runs against the article image fixture server'
)

const jpeg = readFileSync(
  path.join(__dirname, '../public/images/quilltip-cover.jpg')
)

/** Serves the outside hosts locally and records any request to the other one. */
async function watch(page: Page) {
  const otherRequests: string[] = []
  const policyErrors: string[] = []
  const frameRequests: string[] = []
  const stockRequests: string[] = []
  // Video frames load an empty page here; record which addresses are asked.
  await page.route(/^https:\/\/(www\.)?youtube(-nocookie)?\.com\//, (route) => {
    frameRequests.push(route.request().url())
    return route.fulfill({ body: '<!doctype html>', contentType: 'text/html' })
  })
  await page.route('https://images.unsplash.com/**', (route) => {
    stockRequests.push(route.request().url())
    return route.fulfill({ body: jpeg, contentType: 'image/jpeg' })
  })
  await page.route('https://someone-else-456.convex.cloud/**', (route) => {
    otherRequests.push(route.request().url())
    return route.fulfill({ body: jpeg, contentType: 'image/jpeg' })
  })
  await page.addInitScript(() => {
    const store = window as unknown as { __violations: string[] }
    store.__violations = []
    document.addEventListener('securitypolicyviolation', (event) => {
      store.__violations.push(`${event.effectiveDirective} ${event.blockedURI}`)
    })
  })
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /Content Security Policy/i.test(message.text())
    )
      policyErrors.push(message.text())
  })
  return { otherRequests, policyErrors, frameRequests, stockRequests }
}

/** The images of one reader, each scrolled into view until it has loaded. */
async function shownImages(page: Page, reader: string) {
  const images = page.locator(`[data-reader="${reader}"] img`)
  const sources: (string | null)[] = []
  for (let i = 0; i < (await images.count()); i += 1) {
    const image = images.nth(i)
    await image.scrollIntoViewIfNeeded()
    await expect
      .poll(() =>
        image.evaluate(
          (img: HTMLImageElement) => img.complete && img.naturalWidth > 0
        )
      )
      .toBe(true)
    sources.push(await image.getAttribute('src'))
  }
  return sources
}

/** Where the article shows: the reading page HTML, then Write's Read it
 * and Write's editor, which render once scripts load. */
const READERS = ['server', 'readit', 'writer'] as const
const SCRIPTED = ['readit', 'writer'] as const

/** Pastes HTML at the end of Write's editor, as the clipboard would. */
async function pasteHtml(page: Page, html: string) {
  const editor = page.locator('[data-reader="writer"] .ProseMirror')
  await editor.evaluate((el: HTMLElement) => el.focus())
  await page.keyboard.press('ControlOrMeta+End')
  await editor.evaluate((el: HTMLElement, value: string) => {
    const data = new DataTransfer()
    data.setData('text/html', value)
    el.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      })
    )
  }, html)
}

async function noSideScroll(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true)
}

for (const width of [375, 1440]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } })

    test('the reading page HTML shows the own-storage and Unsplash images and not the other', async ({
      page,
    }) => {
      const seen = await watch(page)
      await page.goto('/?js=0')
      expect(await shownImages(page, 'server')).toEqual([
        OWN_IMAGE,
        UNSPLASH_IMAGE,
      ])
      // The refused image leaves nothing behind: no element, no address.
      await expect(
        page.locator('[data-reader="server"] [src*="someone-else-456"]')
      ).toHaveCount(0)
      await expect(page.locator('[data-reader="server"]')).toContainText(
        'After the images.'
      )
      await noSideScroll(page)
      expect(seen.otherRequests).toEqual([])
      expect(seen.policyErrors).toEqual([])
    })

    test('after scripts load, Read it and the editor show the same two images and not the other', async ({
      page,
    }) => {
      const seen = await watch(page)
      await page.goto('/')
      for (const reader of SCRIPTED) {
        await expect(
          page.locator(`[data-reader="${reader}"] img`),
          reader
        ).toHaveCount(2)
      }
      for (const reader of READERS) {
        expect(await shownImages(page, reader), reader).toEqual([
          OWN_IMAGE,
          UNSPLASH_IMAGE,
        ])
      }
      // The writer sees that a picture is missing, in its place, with no
      // address.
      const refused = page.locator('[data-reader="writer"] [data-refused]')
      await expect(refused).toHaveCount(1)
      await expect(refused).toHaveText('Picture not shown')
      await noSideScroll(page)
      expect(seen.otherRequests).toEqual([])
      expect(seen.policyErrors).toEqual([])
    })

    test('without the policy header, no renderer emits the outside image', async ({
      page,
    }) => {
      const seen = await watch(page)
      // The server HTML, as sent: every src in it is on the allowlist.
      const raw = await page.request.get('/?js=0&csp=0')
      expect(raw.headers()['content-security-policy']).toBeUndefined()
      const sources = [
        ...(await raw.text()).matchAll(/<img[^>]*\ssrc="([^"]*)"/g),
      ].map((match) => match[1]!.replaceAll('&amp;', '&'))
      expect(sources).toEqual([OWN_IMAGE, UNSPLASH_IMAGE])
      expect(
        sources.filter((src) => !isAllowedImageSource(src, OWN_ORIGIN))
      ).toEqual([])
      // Every reader after scripts load, still without the header.
      const response = await page.goto('/?csp=0')
      expect(response?.headers()['content-security-policy']).toBeUndefined()
      for (const reader of SCRIPTED) {
        await expect(
          page.locator(`[data-reader="${reader}"] img`),
          reader
        ).toHaveCount(2)
      }
      for (const reader of READERS) {
        await expect(
          page.locator(`[data-reader="${reader}"] [src*="someone-else-456"]`),
          reader
        ).toHaveCount(0)
        expect(await shownImages(page, reader), reader).toEqual([
          OWN_IMAGE,
          UNSPLASH_IMAGE,
        ])
      }
      expect(seen.otherRequests).toEqual([])
    })

    test("with the reader's checks off, the policy header alone blocks the outside image", async ({
      page,
    }) => {
      const seen = await watch(page)
      const response = await page.goto('/?renderer=off')
      expect(response?.headers()['content-security-policy']).toContain(
        'img-src'
      )
      // The editor checks a picture in its own node, which the fixture does
      // not switch off: it still shows none.
      await expect(
        page.locator(`[data-reader="writer"] img[src="${OTHER_CONVEX_IMAGE}"]`)
      ).toHaveCount(0)
      for (const reader of ['server', 'readit']) {
        // The renderer emits the outside image: only the header stands.
        const outside = page.locator(
          `[data-reader="${reader}"] img[src="${OTHER_CONVEX_IMAGE}"]`
        )
        await expect(outside, reader).toHaveCount(1)
        await outside.scrollIntoViewIfNeeded()
        await expect
          .poll(
            () =>
              outside.evaluate(
                (img: HTMLImageElement) =>
                  img.complete && img.naturalWidth === 0
              ),
            { message: reader }
          )
          .toBe(true)
      }
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as { __violations: string[] }).__violations
          )
        )
        .toContain(`img-src ${OTHER_CONVEX_IMAGE}`)
      expect(seen.otherRequests).toEqual([])
    })

    test('control: with both layers off, the outside image loads', async ({
      page,
    }) => {
      const seen = await watch(page)
      await page.goto('/?renderer=off&csp=0&js=0')
      const outside = page.locator(
        `[data-reader="server"] img[src="${OTHER_CONVEX_IMAGE}"]`
      )
      await outside.scrollIntoViewIfNeeded()
      await expect
        .poll(() =>
          outside.evaluate(
            (img: HTMLImageElement) => img.complete && img.naturalWidth > 0
          )
        )
        .toBe(true)
      expect(seen.otherRequests).toEqual([OTHER_CONVEX_IMAGE])
    })

    // Profile photos (#633): the same two layers, through UserAvatar.
    const photo = (page: Page, kind: string) =>
      page.locator(`[data-avatar="${kind}"] img`)

    test('profile photos: an upload shows; a stock-host photo and the other show initials in the same box', async ({
      page,
    }) => {
      const seen = await watch(page)
      await page.goto('/')
      await expect(photo(page, 'own')).toHaveCount(1)
      // Profile photos are uploads: a listed stock host shows initials too.
      await expect(photo(page, 'unsplash')).toHaveCount(0)
      await expect(page.locator('[data-avatar="unsplash"]')).toHaveText('W')
      await expect(photo(page, 'other')).toHaveCount(0)
      await expect(page.locator('[data-avatar="other"]')).toHaveText('W')
      expect(seen.stockRequests).not.toContain(AVATARS.unsplash)
      const box = (kind: string) =>
        page.locator(`[data-avatar="${kind}"] > span`).boundingBox()
      const [own, other] = [await box('own'), await box('other')]
      expect(other?.width).toBe(own?.width)
      expect(other?.height).toBe(own?.height)
      expect(seen.otherRequests).toEqual([])
      expect(seen.policyErrors).toEqual([])
    })

    test('profile photos without the policy header: the other is neither shown nor requested', async ({
      page,
    }) => {
      const seen = await watch(page)
      await page.goto('/?csp=0')
      await expect(photo(page, 'own')).toHaveCount(1)
      await expect(photo(page, 'other')).toHaveCount(0)
      await expect(page.locator('[data-avatar="other"]')).toHaveText('W')
      expect(seen.otherRequests).toEqual([])
    })

    test('profile photos with the renderer check off: the policy header alone blocks the other', async ({
      page,
    }) => {
      const seen = await watch(page)
      await page.goto('/?renderer=off')
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as { __violations: string[] }).__violations
          )
        )
        .toContain(`img-src ${AVATARS.other}`)
      await expect(photo(page, 'other')).toHaveCount(0)
      await expect(page.locator('[data-avatar="other"]')).toHaveText('W')
      expect(seen.otherRequests).toEqual([])
    })

    test('control: with both layers off, the other profile photo loads', async ({
      page,
    }) => {
      const seen = await watch(page)
      await page.goto('/?renderer=off&csp=0')
      await expect(photo(page, 'other')).toHaveCount(1)
      expect(seen.otherRequests).toContain(AVATARS.other)
    })

    // Video embeds (#633): the frame is built from the id, never stored.
    test('the reader builds the video frame from its id on the no-cookie host, and the editor shows a labelled block', async ({
      page,
    }) => {
      const seen = await watch(page)
      const raw = await (await page.request.get('/?js=0')).text()
      expect(raw).not.toContain(STORED_EMBED.replaceAll('&', '&amp;'))
      expect(raw).not.toContain('list=')
      expect(raw).not.toContain('videoseries')
      await page.goto('/')
      for (const reader of SCRIPTED) {
        await expect(
          page.locator(`[data-reader="${reader}"] img`),
          reader
        ).toHaveCount(2)
      }
      for (const reader of ['server', 'readit']) {
        // One frame: the playlist gets none.
        const frames = page.locator(`[data-reader="${reader}"] iframe`)
        await expect(frames, reader).toHaveCount(1)
        await expect(frames, reader).toHaveAttribute('src', REBUILT_EMBED)
      }
      // Read it sizes the player as the reading page does: the column's
      // width, whatever the screen.
      const body = await page
        .locator('[data-reader="readit"] .qt-write__read-body')
        .boundingBox()
      const player = await page
        .locator('[data-reader="readit"] iframe')
        .boundingBox()
      expect(player!.width).toBeLessThanOrEqual(body!.width + 0.5)
      // No player while writing: a block naming the address a reader gets.
      const writer = page.locator('[data-reader="writer"]')
      await expect(writer.locator('iframe')).toHaveCount(0)
      await expect(
        writer.locator(`[data-video][data-src="${REBUILT_EMBED}"]`)
      ).toHaveCount(1)
      await expect(writer.locator('[data-video][data-src=""]')).toHaveCount(1)
      await expect.poll(() => seen.frameRequests.length).toBeGreaterThan(0)
      expect(
        seen.frameRequests.filter((url) => !url.startsWith(REBUILT_EMBED))
      ).toEqual([])
      expect(seen.policyErrors).toEqual([])
    })

    test('a pasted picture from another host is neither shown nor requested in the editor', async ({
      page,
    }) => {
      const seen = await watch(page)
      await page.goto('/')
      const writer = page.locator('[data-reader="writer"]')
      await expect(writer.locator('img')).toHaveCount(2)
      await pasteHtml(
        page,
        `<p>Pasted words.</p><img src="${OTHER_CONVEX_IMAGE}" alt="Pasted">`
      )
      await expect(writer).toContainText('Pasted words.')
      await expect(writer.locator('[src*="someone-else-456"]')).toHaveCount(0)
      await expect(writer.locator('img')).toHaveCount(2)
      expect(seen.otherRequests).toEqual([])
      expect(seen.policyErrors).toEqual([])
    })

    test('a pasted player keeps only the address rebuilt from its id', async ({
      page,
    }) => {
      const seen = await watch(page)
      await page.goto('/')
      const writer = page.locator('[data-reader="writer"]')
      const rebuilt = writer.locator(
        `[data-video][data-src="${REBUILT_EMBED}"]`
      )
      await expect(rebuilt).toHaveCount(1)
      await pasteHtml(
        page,
        `<div data-youtube-video=""><iframe src="${STORED_EMBED}"></iframe></div>`
      )
      await expect(rebuilt).toHaveCount(2)
      await expect(writer.locator('iframe')).toHaveCount(0)
      expect(await writer.innerHTML()).not.toContain('autoplay')
      // The editor loads no player: the only frames are the reader's.
      expect(
        seen.frameRequests.filter((url) => !url.startsWith(REBUILT_EMBED))
      ).toEqual([])
    })
  })
}
