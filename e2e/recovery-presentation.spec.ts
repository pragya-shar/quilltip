import { test, expect, expectConsoleErrors } from './helpers/consoleGuard'
import { brokenWords, setTextSize } from './helpers/wholeWords'

/**
 * The console errors each fixture state causes on purpose, by exact text:
 * React's log of the error a boundary caught, and the boundary's own log
 * (components/error/ErrorBoundary.tsx). Each test must log its own and no
 * other (e2e/helpers/consoleGuard.ts).
 */
const caught = (name: string) => [
  new RegExp(`^Error: Controlled ${name} failure\\n\\s+at `),
  new RegExp(
    `^ErrorBoundary caught: Error: Controlled ${name} failure\\n\\s+at `
  ),
]
/** app/error.tsx's log of the route failure it shows. */
const ROUTE_ERROR = /^Route error: Error: Controlled route failure\n\s+at /

// Run `bun e2e/fixtures/recovery/server.mjs`, then RECOVERY_FIXTURES=1.
test.describe('Failure recovery and route loading', () => {
  test.skip(
    process.env.RECOVERY_FIXTURES !== '1',
    'Requires isolated recovery fixtures'
  )
  test.use({ baseURL: 'http://127.0.0.1:4175' })

  // As in the NFT presentation suite, no request may fail either.
  const failedRequests: string[] = []
  test.beforeEach(({ page }) => {
    failedRequests.length = 0
    page.on('requestfailed', (request) => failedRequests.push(request.url()))
  })
  test.afterEach(() => {
    expect(failedRequests, 'failed requests').toEqual([])
  })

  test.describe(() => {
    test.use(
      expectConsoleErrors(
        ...caught('Article body'),
        ...caught('Article details')
      )
    )
    test('reader sections recover independently without replacing healthy content', async ({
      page,
    }) => {
      await page.goto('/')
      await expect(
        page.getByText('Healthy content stays visible.')
      ).toBeVisible()
      const body = page
        .getByRole('alert')
        .filter({ hasText: 'Unable to display this article.' })
      const details = page
        .getByRole('alert')
        .filter({ hasText: 'Unable to load this panel.' })
      await body.getByRole('button', { name: 'Try again' }).click()
      await expect(page.getByText('Article body recovered')).toBeVisible()
      await expect(details).toBeVisible()
      await details.getByRole('button', { name: 'Try again' }).click()
      await expect(page.getByText('Article details recovered')).toBeVisible()
      await expect(
        page.getByText('Healthy content stays visible.')
      ).toBeVisible()
    })
  })

  for (const state of ['route', 'wallet']) {
    test.describe(() => {
      test.use(
        state === 'route'
          ? expectConsoleErrors(...caught('Page'), ROUTE_ERROR)
          : expectConsoleErrors(...caught('Wallet'))
      )
      test(`${state} fallback retains recovery and navigation`, async ({
        page,
      }) => {
        await page.goto(`/?state=${state}`)
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        await expect(
          page.getByRole('link', { name: 'Go home' })
        ).toHaveAttribute('href', '/')
        if (state === 'wallet')
          await expect(
            page.getByRole('link', { name: 'Browse articles' })
          ).toHaveAttribute('href', '/articles')
        await page.getByRole('button', { name: 'Try again' }).click()
        await expect(
          page.getByText(`${state === 'route' ? 'Page' : 'Wallet'} recovered`)
        ).toBeVisible()
      })
    })
  }

  for (const [state, errors] of [
    ['route', [...caught('Page'), ROUTE_ERROR]],
    ['wallet', caught('Wallet')],
    ['sections', [...caught('Article body'), ...caught('Article details')]],
  ] as const) {
    test.describe(() => {
      test.use(expectConsoleErrors(...errors))
      test(`${state}: at 320px with 200% text every word is whole and the page keeps to the screen`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 320, height: 640 })
        await page.goto(`/?state=${state}`)
        const failures = page.locator('.failure-page, .failure-section')
        await expect(failures).toHaveCount(state === 'sections' ? 2 : 1)
        await setTextSize(page, 200)
        for (const failure of await failures.all()) {
          await expect(failure.locator('.failure-action')).toHaveCSS(
            'font-size',
            '28px'
          )
          expect(await brokenWords(failure)).toEqual([])
        }
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth
          )
        ).toBeLessThanOrEqual(0)
      })
    })
  }

  test('loading announces once, respects reduced motion and resolves', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/?state=loading')
    await expect(
      page.getByRole('status', { name: 'Loading page' })
    ).toBeVisible()
    await expect(page.locator('.route-loading-mark')).toHaveCSS(
      'animation-name',
      'none'
    )
    await expect(page.getByRole('navigation')).toHaveCount(0)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true)
    await expect(page.getByText('Page loaded')).toBeVisible({ timeout: 15000 })
    await expect(page.getByRole('status')).toHaveCount(0)
  })

  test.describe(() => {
    test.use(expectConsoleErrors(...caught('Wallet')))
    test('mobile fallback fits and exposes keyboard focus', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 640 })
      await page.goto('/?state=wallet')
      await expect(
        page.getByRole('button', { name: 'Try again' })
      ).toBeVisible()
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth
        )
      ).toBe(true)
      await page.keyboard.press('Tab')
      await expect(
        page.getByRole('button', { name: 'Try again' })
      ).toBeFocused()
      await expect(page.getByRole('button', { name: 'Try again' })).toHaveCSS(
        'outline-style',
        'solid'
      )
    })
  })
})
