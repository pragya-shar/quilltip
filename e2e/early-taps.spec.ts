import { expect, test, type Page, type Request } from '@playwright/test'
import { holdPageScripts, reactAttached } from './helpers/held-page-scripts'

/**
 * A press made right after the first paint, before the page scripts run, is
 * answered: the sign-in form (/signin) holds the submit and sends it once
 * the scripts run.
 *
 * The page's script chunks are held back until the test releases them, so
 * every press here happens before React attaches its handlers. Run against a
 * production build (`bun run test:e2e:early-taps`), in Chromium and WebKit.
 */

const EMAIL = 'early-tap@example.invalid'
const PASSWORD = 'Early-tap-1234'

/** Answers the Convex connection locally and records what the page sends. */
async function recordConvexMessages(page: Page): Promise<string[]> {
  const sent: string[] = []
  await page.routeWebSocket(/\/api\/[^/]+\/sync$/, (socket) => {
    socket.onMessage((message) => sent.push(String(message)))
  })
  return sent
}

const signInMessages = (sent: string[]) =>
  sent.filter((message) => message.includes('"auth:signIn"'))

test.describe('sign-in before the page scripts run', () => {
  const form = (page: Page) => page.locator('form[data-early-submit]')
  const submit = (page: Page) => form(page).locator('button[type="submit"]')

  test('a submit is held with visible feedback, then sent once', async ({
    page,
  }) => {
    const requests: Request[] = []
    page.on('request', (request) => requests.push(request))
    const sent = await recordConvexMessages(page)
    const release = await holdPageScripts(page)
    await page.goto('/signin?returnTo=%2Fshelf', {
      waitUntil: 'domcontentloaded',
    })

    await expect(submit(page)).toHaveText('Sign in', { useInnerText: true })
    expect(await reactAttached(page, 'form[data-early-submit]')).toBe(false)

    await page.getByLabel('Email', { exact: true }).fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await submit(page).click()

    // Answered in the next frame, while the scripts are still held.
    await expect(submit(page)).toHaveText('One moment…', {
      timeout: 1000,
      useInnerText: true,
    })
    await expect(form(page)).toHaveAttribute('data-held-submit', '')
    await page.waitForTimeout(500)
    expect(await reactAttached(page, 'form[data-early-submit]')).toBe(false)
    expect(signInMessages(sent)).toEqual([])

    release()
    await expect
      .poll(() => signInMessages(sent).length, { timeout: 15_000 })
      .toBe(1)
    const [message] = signInMessages(sent)
    expect(message).toContain(EMAIL)
    // Still pending: the local stand-in never answers. Nothing is sent twice.
    await expect(submit(page)).toHaveAttribute('aria-busy', 'true')
    await expect(submit(page)).toBeDisabled()
    await expect(form(page)).not.toHaveAttribute('data-held-submit')
    await page.waitForTimeout(1500)
    expect(signInMessages(sent)).toHaveLength(1)

    // No native form post, and the password never reached a URL or an HTTP
    // request: it went only over the Convex connection.
    expect(new URL(page.url()).pathname).toBe('/signin')
    for (const request of requests) {
      expect(request.url()).not.toContain(PASSWORD)
      expect(request.postData() ?? '').not.toContain(PASSWORD)
      if (request.isNavigationRequest())
        expect(request.method(), request.url()).toBe('GET')
    }
  })

  test('a held submit survives React rendering the page again', async ({
    page,
  }) => {
    const sent = await recordConvexMessages(page)
    const release = await holdPageScripts(page)
    await page.goto('/signin', { waitUntil: 'domcontentloaded' })
    await page.getByLabel('Email', { exact: true }).fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await submit(page).click()
    await expect(submit(page)).toHaveText('One moment…', {
      timeout: 1000,
      useInnerText: true,
    })
    // React renders the page again when the server HTML does not match, as
    // it sometimes does under load. Taking the held form out forces that.
    await form(page).evaluate((element) => element.remove())

    release()
    await expect
      .poll(() => signInMessages(sent).length, { timeout: 15_000 })
      .toBe(1)
    expect(signInMessages(sent)[0]).toContain(EMAIL)
    await page.waitForTimeout(1500)
    expect(signInMessages(sent)).toHaveLength(1)
  })

  test('a submit with empty fields shows the same errors once the scripts run', async ({
    page,
  }) => {
    const sent = await recordConvexMessages(page)
    const release = await holdPageScripts(page)
    await page.goto('/signin', { waitUntil: 'domcontentloaded' })
    await submit(page).click()
    await expect(submit(page)).toHaveText('One moment…', {
      timeout: 1000,
      useInnerText: true,
    })

    release()
    await expect(page.getByLabel('Email', { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true'
    )
    await expect(submit(page)).toHaveText('Sign in', { useInnerText: true })
    expect(signInMessages(sent)).toEqual([])
  })

  test('a create-account submit keeps the password out of the URL', async ({
    page,
  }) => {
    const requests: Request[] = []
    page.on('request', (request) => requests.push(request))
    const sent = await recordConvexMessages(page)
    const release = await holdPageScripts(page)
    await page.goto('/signin?mode=create', { waitUntil: 'domcontentloaded' })
    await page.getByLabel('Email', { exact: true }).fill(EMAIL)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await submit(page).click()
    await expect(submit(page)).toHaveText('One moment…', {
      timeout: 1000,
      useInnerText: true,
    })

    release()
    await expect
      .poll(() => signInMessages(sent).length, { timeout: 15_000 })
      .toBe(1)
    expect(signInMessages(sent)[0]).toContain('"signUp"')
    expect(new URL(page.url()).pathname).toBe('/signin')
    for (const request of requests) {
      expect(request.url()).not.toContain(PASSWORD)
      expect(request.postData() ?? '').not.toContain(PASSWORD)
    }
  })
})

/**
 * A surface that changes its own address in place (shell/address.ts, used by
 * Write once a draft has its name) stays on the same page view, and the
 * router follows the new address: `usePathname()` reads it.
 *
 * Run on the real Next.js router, in a production build
 * (`bun run test:e2e:early-taps`), in Chromium and WebKit. The Write fixture
 * suite has its own stand-in router and cannot show this.
 *
 * The path the router gives its readers is read from React's tree: the
 * value of the context `usePathname()` reads, the closest one to the editor
 * that holds a path. A test-only read; nothing in the app exposes it.
 */

const routerPath = (page: Page) =>
  page.evaluate(() => {
    const node = document.querySelector('.qt-write__editor')
    if (!node) return null
    const key = Object.keys(node).find((name) =>
      name.startsWith('__reactFiber$')
    )
    if (!key) return null
    type Fiber = {
      type?: { $$typeof?: symbol } | null
      memoizedProps?: { value?: unknown } | null
      return: Fiber | null
    }
    const context = Symbol.for('react.context')
    let fiber = (node as unknown as Record<string, Fiber>)[key] ?? null
    while (fiber) {
      const value = fiber.memoizedProps?.value
      if (
        fiber.type?.$$typeof === context &&
        typeof value === 'string' &&
        value.startsWith('/')
      )
        return value
      fiber = fiber.return
    }
    return null
  })

test.describe('an address changed in place', () => {
  test('the router follows the new draft address, with no new page and no request', async ({
    page,
  }) => {
    await page.goto('/write', { waitUntil: 'load' })
    const start = page.getByRole('link', { name: 'New article' }).first()
    await expect(start).toBeVisible({ timeout: 20_000 })

    // A mark on this document: a full page load would drop it.
    await page.evaluate(() => {
      ;(window as unknown as { __sameDocument: boolean }).__sameDocument = true
    })
    const requests: string[] = []
    page.on('request', (request) => requests.push(request.url()))

    // The router moves to /write/new in the page; the editor then renames
    // its address to the draft's own name, /write/l-<uuid>.
    await start.click()
    await expect(page.getByRole('textbox', { name: 'Article' })).toBeVisible({
      timeout: 20_000,
    })
    await page.waitForURL(/\/write\/l-[0-9a-f-]{36}$/)
    const renamed = new URL(page.url()).pathname

    await expect.poll(() => routerPath(page)).toBe(renamed)
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __sameDocument?: boolean }).__sameDocument ??
          false
      )
    ).toBe(true)
    // The router asked nothing for the new name: no refetch, no new page.
    expect(requests.filter((url) => url.includes(renamed))).toEqual([])

    // The editor still takes typing at the new address.
    const body = page.getByRole('textbox', { name: 'Article' })
    await body.click()
    await page.keyboard.type('Still here.')
    await expect(body).toHaveText('Still here.')
    expect(new URL(page.url()).pathname).toBe(renamed)
  })
})
