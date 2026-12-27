/**
 * Browser verification for the `/privacy#analytics` choice buttons at large
 * text (200% root font size) in both the usual and a wide UI font at 320, 375,
 * and 390 px, plus `/search` prompt omission with post-consent counting.
 *
 * Run against an already-built `NEXT_PUBLIC_ANALYTICS_ENABLED=true` production
 * `.next` build with the local fixture backend and local `/api/analytics`
 * route interception (zero external network calls):
 *
 *   PERF_CONVEX_PORT=4639 bun scripts/beta/analytics-choice-fit.ts
 *
 * Set `ANALYTICS_PIC_DIR=/path/to/private/dir` to also save the 5 requested
 * `/privacy` screenshots (390 px 100%/200% light/dark and 320 px 200% light).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium, type Page } from '@playwright/test'
import { startFixtureBackend } from '../perf/fixture-backend'
import { launchProductionApp } from '../perf/production-app'

const CONVEX_PORT = Number(process.env.PERF_CONVEX_PORT ?? 4639)
const PIC_DIR = process.env.ANALYTICS_PIC_DIR ?? ''
const WIDE_FONT = "Verdana, 'DejaVu Sans'"

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`)
}

async function setWideFont(page: Page) {
  await page.addStyleTag({
    content: `:root { --qt-font-ui: ${WIDE_FONT} !important; }`,
  })
  const ratio = await page.evaluate((wide) => {
    const ctx = document.createElement('canvas').getContext('2d')!
    const widthOf = (font: string) => {
      ctx.font = `600 100px ${font}`
      return ctx.measureText('Turn analytics off').width
    }
    return widthOf(wide) / widthOf("Arial, 'Liberation Sans'")
  }, WIDE_FONT)
  assert(
    ratio > 1.15,
    `Wide font ratio ${ratio.toFixed(2)} <= 1.15; install Verdana or DejaVu Sans.`
  )
}

async function checkChoiceFit(
  page: Page,
  width: number,
  fontLabel: string,
  useWide: boolean
) {
  await page.setViewportSize({ width, height: 844 })
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  if (useWide) await setWideFont(page)
  await page.waitForTimeout(200)

  const check = await page.evaluate(() => {
    const section = document.querySelector('#analytics')
    const status = document.querySelector(
      '#analytics .qt-resource__analytics p[role="status"]'
    )
    const actions = document.querySelector('#analytics .qt-resource__actions')
    if (!section || !status || !actions) {
      return { ok: false as const, reason: 'missing #analytics elements' }
    }
    const pageRight = window.innerWidth
    const sectionRect = section.getBoundingClientRect()
    const actionsRect = actions.getBoundingClientRect()
    const statusRect = status.getBoundingClientRect()
    const actionsStyle = getComputedStyle(actions)
    const buttons = [...actions.querySelectorAll('button')]

    const badWords: string[] = []
    const walker = document.createTreeWalker(actions, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const text = node.textContent ?? ''
      const parentEl = node.parentElement
      const parentBox = parentEl?.closest('button')?.getBoundingClientRect()
      for (const match of text.matchAll(/\S+/g)) {
        const range = document.createRange()
        range.setStart(node, match.index)
        range.setEnd(node, match.index + match[0].length)
        const rects = [...range.getClientRects()]
        const wholeWord = rects.length === 1
        const insidePage = rects.every(
          (r) => r.left >= -0.5 && r.right <= pageRight + 0.5
        )
        const insideSection = rects.every(
          (r) =>
            r.left >= sectionRect.left - 0.5 &&
            r.right <= sectionRect.right + 0.5
        )
        const insideButton =
          !parentBox ||
          rects.every(
            (r) =>
              r.left >= parentBox.left - 0.5 &&
              r.right <= parentBox.right + 0.5 &&
              r.top >= parentBox.top - 0.5 &&
              r.bottom <= parentBox.bottom + 0.5
          )
        if (!wholeWord || !insidePage || !insideSection || !insideButton) {
          badWords.push(match[0])
        }
      }
    }

    const buttonBoxes = buttons.map((btn) => {
      const r = btn.getBoundingClientRect()
      const s = getComputedStyle(btn)
      return {
        label: (btn.textContent ?? '').trim(),
        left: Math.round(r.left * 10) / 10,
        right: Math.round(r.right * 10) / 10,
        top: Math.round(r.top * 10) / 10,
        bottom: Math.round(r.bottom * 10) / 10,
        height: Math.round(r.height),
        insidePage: r.left >= -0.5 && r.right <= pageRight + 0.5,
        insideColumn:
          r.left >= actionsRect.left - 0.5 &&
          r.right <= actionsRect.right + 0.5,
        fontFamily: s.fontFamily,
        whiteSpace: s.whiteSpace,
      }
    })

    const uiFontToken = getComputedStyle(document.documentElement)
      .getPropertyValue('--qt-font-ui')
      .trim()

    return {
      ok: true as const,
      pageRight,
      scrollWidth: document.documentElement.scrollWidth,
      gapBelowStatusPx:
        Math.round((actionsRect.top - statusRect.bottom) * 10) / 10,
      actionsMarginTop: actionsStyle.marginTop,
      actionsFontFamily: actionsStyle.fontFamily,
      uiFontToken,
      badWords,
      buttonBoxes,
    }
  })

  if (!check.ok) {
    throw new Error(
      `ASSERTION FAILED: ${width}px ${fontLabel}: ${check.reason}`
    )
  }
  assert(
    check.badWords.length === 0,
    `${width}px ${fontLabel}: clipped or broken words: ${JSON.stringify(check.badWords)}`
  )
  assert(
    check.buttonBoxes.length === 2,
    `${width}px ${fontLabel}: expected 2 buttons, got ${check.buttonBoxes.length}`
  )
  for (const box of check.buttonBoxes) {
    assert(
      box.insidePage && box.insideColumn,
      `${width}px ${fontLabel}: button "${box.label}" overflows: ${JSON.stringify(box)}`
    )
    assert(
      box.fontFamily === check.actionsFontFamily,
      `${width}px ${fontLabel}: button "${box.label}" font "${box.fontFamily}" !== actions font "${check.actionsFontFamily}"`
    )
    assert(
      !box.fontFamily.toLowerCase().includes('georgia') &&
        !box.fontFamily.toLowerCase().includes('newsreader') &&
        !box.fontFamily.toLowerCase().includes('iowan') &&
        !/(?:^|[,\s])serif(?:$|[,\s])/i.test(box.fontFamily),
      `${width}px ${fontLabel}: button "${box.label}" uses reading serif font "${box.fontFamily}"`
    )
  }
  assert(
    check.gapBelowStatusPx >= 10,
    `${width}px ${fontLabel}: status-to-button gap ${check.gapBelowStatusPx}px < 10px`
  )
  console.log(
    JSON.stringify({
      check: 'privacy-choice-fit',
      width,
      font: fontLabel,
      gapBelowStatusPx: check.gapBelowStatusPx,
      scrollWidth: check.scrollWidth,
      badWords: check.badWords.length,
      buttons: check.buttonBoxes.map((b) => ({
        label: b.label,
        right: b.right,
        height: b.height,
        insidePage: b.insidePage,
        insideColumn: b.insideColumn,
      })),
    })
  )
}

async function main() {
  if (PIC_DIR) mkdirSync(PIC_DIR, { recursive: true })
  const backend = startFixtureBackend(CONVEX_PORT)
  let app: Awaited<ReturnType<typeof launchProductionApp>> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined

  try {
    app = await launchProductionApp({
      backend,
      env: {
        NEXT_PUBLIC_CONVEX_URL: `http://127.0.0.1:${CONVEX_PORT}`,
        NEXT_PUBLIC_ANALYTICS_ENABLED: 'true',
        ANALYTICS_REGION: 'eu',
        ANALYTICS_POSTHOG_KEY: 'phc_fixture_local_only',
      },
    })
    // A browser that says it is automated counts as a refusal, so say nothing.
    browser = await chromium.launch({
      args: ['--disable-blink-features=AutomationControlled'],
    })

    // 1. Word and button-box fit at 320, 375, and 390 px, 200% text, usual and wide font.
    for (const width of [320, 375, 390] as const) {
      for (const [fontLabel, useWide] of [
        ['usual', false],
        ['wide', true],
      ] as const) {
        const ctx = await browser.newContext({
          viewport: { width, height: 844 },
          colorScheme: 'light',
          reducedMotion: 'reduce',
        })
        const page = await ctx.newPage()
        await page.route('**/api/analytics', (route) =>
          route.fulfill({ status: 204 })
        )
        await page.goto(`${app.baseUrl}/privacy#analytics`, {
          waitUntil: 'networkidle',
        })
        await page.waitForSelector('#analytics .qt-resource__actions button', {
          timeout: 15_000,
        })
        await checkChoiceFit(page, width, fontLabel, useWide)
        await ctx.close()
      }
    }

    // 2. Capture the 5 requested /privacy screenshots if ANALYTICS_PIC_DIR is set.
    if (PIC_DIR) {
      const shots: {
        width: number
        theme: 'light' | 'dark'
        textScale: 100 | 200
      }[] = [
        { width: 390, theme: 'light', textScale: 100 },
        { width: 390, theme: 'light', textScale: 200 },
        { width: 390, theme: 'dark', textScale: 100 },
        { width: 390, theme: 'dark', textScale: 200 },
        { width: 320, theme: 'light', textScale: 200 },
      ]
      const summary: unknown[] = []
      for (const shot of shots) {
        const ctx = await browser.newContext({
          viewport: { width: shot.width, height: 844 },
          colorScheme: shot.theme,
          reducedMotion: 'reduce',
        })
        const page = await ctx.newPage()
        await page.route('**/api/analytics', (route) =>
          route.fulfill({ status: 204 })
        )
        await page.goto(`${app.baseUrl}/privacy#analytics`, {
          waitUntil: 'networkidle',
        })
        await page.waitForSelector('#analytics .qt-resource__actions button', {
          timeout: 15_000,
        })
        if (shot.textScale === 200) {
          await page.addStyleTag({
            content: 'html { font-size: 200% !important; }',
          })
          await page.waitForTimeout(250)
        }
        const metrics = await page.evaluate(() => {
          const section = document.querySelector('#analytics')!
          const status = document.querySelector(
            '#analytics .qt-resource__analytics p[role="status"]'
          )!
          const actions = document.querySelector(
            '#analytics .qt-resource__actions'
          )!
          const buttons = [...actions.querySelectorAll('button')].map((b) => {
            const r = b.getBoundingClientRect()
            return {
              label: (b.textContent ?? '').trim(),
              right: Math.round(r.right * 10) / 10,
              height: Math.round(r.height),
              insidePage: r.left >= -0.5 && r.right <= window.innerWidth + 0.5,
            }
          })
          return {
            sectionHeightPx: Math.round(section.getBoundingClientRect().height),
            gapBelowStatusPx:
              Math.round(
                (actions.getBoundingClientRect().top -
                  status.getBoundingClientRect().bottom) *
                  10
              ) / 10,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            buttons,
          }
        })
        const file = `privacy-${shot.width}-${shot.theme}-${shot.textScale}-before.png`
        await page.screenshot({
          path: path.join(PIC_DIR, file),
          fullPage: true,
        })
        summary.push({ file, ...shot, ...metrics })
        console.log(JSON.stringify({ file, ...shot, ...metrics }))
        await ctx.close()
      }
      writeFileSync(
        path.join(PIC_DIR, 'summary.json'),
        JSON.stringify(summary, null, 2)
      )
    }

    // 3. /search: no prompt before choice; counts /search after Allow elsewhere.
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        colorScheme: 'light',
        reducedMotion: 'reduce',
      })
      const page = await ctx.newPage()
      const bodies: string[] = []
      await page.route('**/api/analytics', (route) => {
        const req = route.request()
        if (req.method() === 'POST') bodies.push(req.postData() ?? '')
        return route.fulfill({ status: 204 })
      })

      await page.goto(`${app.baseUrl}/search`, { waitUntil: 'networkidle' })
      await page.waitForTimeout(500)
      assert(
        (await page.locator('.qt-analytics-consent').count()) === 0,
        '/search rendered consent prompt before choice'
      )
      assert(bodies.length === 0, `/search sent before choice: ${bodies}`)

      // Grant consent on Today, then visit /search?q=secret -> no prompt, 1 $pageview for '/search'.
      await page.goto(`${app.baseUrl}/`, { waitUntil: 'networkidle' })
      await page.waitForSelector('.qt-analytics-consent', { timeout: 10_000 })
      await page.getByRole('button', { name: 'Allow' }).click()
      await page.waitForTimeout(400)
      const beforeSearch = bodies.length

      await page.goto(`${app.baseUrl}/search?q=secret`, {
        waitUntil: 'networkidle',
      })
      await page.waitForTimeout(500)
      assert(
        (await page.locator('.qt-analytics-consent').count()) === 0,
        '/search rendered consent prompt after Allow'
      )
      const searchBodies = bodies.slice(beforeSearch)
      assert(
        searchBodies.some(
          (b) => b.includes('"$pageview"') && b.includes('"path":"/search"')
        ),
        `Expected /search $pageview after Allow, got ${JSON.stringify(searchBodies)}`
      )
      assert(
        !searchBodies.join('').includes('secret'),
        `Search query leaked into analytics payload: ${JSON.stringify(searchBodies)}`
      )
      console.log(
        JSON.stringify({
          check: 'search-no-prompt-and-count',
          promptBefore: 0,
          promptAfter: 0,
          searchPageViews: searchBodies.filter((b) => b.includes('"$pageview"'))
            .length,
        })
      )
      await ctx.close()
    }

    console.log('ANALYTICS_CHOICE_FIT_PASS')
  } finally {
    await browser?.close()
    app?.kill()
    backend.closeAllConnections()
    backend.close()
  }
}

await main()
