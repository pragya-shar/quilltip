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
 * A surface that changes its own address in place (shell/renameAddress.ts, used by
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

const routerPath = (page: Page, from = '.qt-write__editor') =>
  page.evaluate((from) => {
    const node = document.querySelector(from)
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
  }, from)

/**
 * Holds the success of every IndexedDB open until `releaseStore(page)`, so
 * the editor's draft store, and with it the draft's first rename, waits.
 * `__storeAsked` lists the databases asked for meanwhile.
 */
async function holdStore(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __storeHeld: boolean
      __storeAsked: string[]
      __releaseStore: () => void
    }
    w.__storeHeld = true
    w.__storeAsked = []
    const held: (() => void)[] = []
    w.__releaseStore = () => {
      w.__storeHeld = false
      for (const replay of held.splice(0)) replay()
    }
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (
      this: IDBFactory,
      ...args: [string, number?]
    ) {
      const request = open.apply(this, args)
      w.__storeAsked.push(args[0])
      let replayed = false
      request.addEventListener('success', (event) => {
        if (replayed || !w.__storeHeld) return
        event.stopImmediatePropagation()
        held.push(() => {
          replayed = true
          request.dispatchEvent(new Event('success'))
        })
      })
      return request
    }
  })
}

const releaseStore = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __releaseStore: () => void }).__releaseStore()
  )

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

    // Focus stays where the editor put it, in the title, and typing goes
    // there with no click: the rename moved neither focus nor the caret.
    const title = page.getByRole('textbox', { name: 'Title' })
    await expect(title).toBeFocused()
    await page.keyboard.type('Still here')
    await expect(title).toHaveValue('Still here')
    expect(new URL(page.url()).pathname).toBe(renamed)
  })

  test('Back, Forward and a reload after the rename keep the router on the address bar', async ({
    page,
  }) => {
    await page.goto('/write', { waitUntil: 'load' })
    await page.getByRole('link', { name: 'New article' }).first().click()
    await page.waitForURL(/\/write\/l-[0-9a-f-]{36}$/)
    const renamed = new URL(page.url()).pathname
    await expect.poll(() => routerPath(page)).toBe(renamed)
    const title = page.getByRole('textbox', { name: 'Title' })
    await expect(title).toBeFocused()
    await page.keyboard.type('Kept')

    await page.goBack()
    await expect(page).toHaveURL(/\/write$/)
    await expect.poll(() => routerPath(page, '#content')).toBe('/write')

    await page.goForward()
    await expect(page).toHaveURL(new RegExp(`${renamed}$`))
    await expect.poll(() => routerPath(page)).toBe(renamed)
    await expect(title).toHaveValue('Kept', { timeout: 10_000 })

    await page.reload({ waitUntil: 'load' })
    expect(new URL(page.url()).pathname).toBe(renamed)
    await expect(title).toHaveValue('Kept', { timeout: 20_000 })
    await expect.poll(() => routerPath(page)).toBe(renamed)
  })

  test('a sheet open over the editor stays open through the rename, with its history entry', async ({
    page,
  }) => {
    await holdStore(page)
    await page.goto('/write/new', { waitUntil: 'load' })
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Sign in' })
      .click()
    const sheet = page.locator('dialog[open]')
    await expect(sheet).toHaveCount(1)
    const depth = () =>
      page.evaluate(
        () => (window.history.state as { qtModal?: number } | null)?.qtModal
      )
    expect(await depth()).toBe(1)
    // A sheet's own control is no navigation: renames still happen.
    await releaseStore(page)
    await page.waitForURL(/\/write\/l-[0-9a-f-]{36}$/)
    const renamed = new URL(page.url()).pathname
    await expect.poll(() => routerPath(page, '#content')).toBe(renamed)
    await expect(sheet).toHaveCount(1)
    expect(await depth()).toBe(1)

    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    expect(new URL(page.url()).pathname).toBe(renamed)
    await expect.poll(() => routerPath(page)).toBe(renamed)
  })
})

test.describe('an address changed in place while the person leaves', () => {
  test('a rename during a navigation that is still loading does not cancel it', async ({
    page,
  }) => {
    // The shelf answers only when the test says so: the tap stays pending.
    let answer!: () => void
    const answered = new Promise<void>((resolve) => (answer = resolve))
    await page.route(
      (url) => url.pathname === '/shelf',
      async (route) => {
        await answered
        await route.continue().catch(() => {})
      }
    )
    await holdStore(page)
    await page.goto('/write/new', { waitUntil: 'load' })
    const shelf = page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Shelf' })
    await expect(shelf).toBeVisible({ timeout: 20_000 })
    // The editor began to open its draft before the tap (a tap before
    // that opens nothing: the person is leaving).
    await page.waitForFunction(() =>
      (window as unknown as { __storeAsked: string[] }).__storeAsked.includes(
        'quilltip-drafts'
      )
    )

    await shelf.click()
    // The draft store opens while the shelf loads: the editor opens, and
    // with it the rename to the draft's own name is asked for.
    await releaseStore(page)
    await expect(page.getByRole('textbox', { name: 'Title' })).toBeVisible({
      timeout: 10_000,
    })
    answer()

    await expect(page).toHaveURL(/\/shelf$/, { timeout: 10_000 })
    await expect.poll(() => routerPath(page, '#content')).toBe('/shelf')
  })

  test('a navigation that Back cancels on the same page leaves the draft its own address', async ({
    page,
  }) => {
    // The terms answer only at the end: the tap stays pending.
    let answer!: () => void
    const answered = new Promise<void>((resolve) => (answer = resolve))
    await page.route(
      (url) => url.pathname === '/terms',
      async (route) => {
        await answered
        await route.continue().catch(() => {})
      }
    )
    await holdStore(page)
    await page.goto('/write/new', { waitUntil: 'load' })
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Sign in' })
      .click()
    const sheet = page.getByRole('dialog', { name: 'Sign in to Quilltip' })
    await expect(sheet).toBeVisible()
    await sheet.getByRole('link', { name: 'Terms' }).click()
    // The editor opens while the terms load: its rename waits.
    await releaseStore(page)
    const title = page.getByRole('textbox', { name: 'Title' })
    await expect(title).toBeAttached({ timeout: 10_000 })
    expect(new URL(page.url()).pathname).toBe('/write/new')

    // Back closes the sheet on this same page; the router restores the page
    // and drops the pending navigation. The rename is made now.
    await page.goBack()
    await expect(sheet).toBeHidden()
    await page.waitForURL(/\/write\/l-[0-9a-f-]{36}$/)
    const renamed = new URL(page.url()).pathname
    await expect.poll(() => routerPath(page)).toBe(renamed)

    await title.click()
    await page.keyboard.type('Mine')
    await expect(title).toHaveValue('Mine')
    answer()
    // A reload opens the typed draft, not an empty one.
    await page.reload({ waitUntil: 'load' })
    // The hold is installed on every load: let the reloaded store open.
    await releaseStore(page)
    expect(new URL(page.url()).pathname).toBe(renamed)
    await expect(title).toHaveValue('Mine', { timeout: 20_000 })
  })
})
