/**
 * Sign-in from a protected route (issue #575), against a local Convex
 * backend with real Convex Auth. Run with `bun run test:e2e:auth`
 * (scripts/auth-e2e/run.ts), which starts the backend and the app.
 *
 * Convex Auth's `signIn` resolves before the backend confirms the new token.
 * A slow confirmation sent the reader back to sign in. `slowAuthConfirmation`
 * holds the backend's messages after the client authenticates, so every run
 * meets that window instead of only some.
 *
 * Sign-in is /signin; the older pages' guards still link to /login, which
 * redirects there with only a safe `returnTo`.
 */
import { createSign } from 'crypto'
import {
  expect,
  type BrowserContext,
  type ConsoleMessage,
  type Locator,
  type Page,
  type WebSocketRoute,
} from '@playwright/test'
import { test } from './auth/test'
import {
  accountRow,
  addTwoSections,
  expectCurrentInView,
  expectKeyboardReachesEveryLink,
  expectMenuButtonWorks,
  pageOverflow,
} from './helpers/accountRow'
import { setInAWideFont, unreadableWords } from './helpers/wideFont'

import { ConvexHttpClient } from 'convex/browser'

import { api } from '../convex/_generated/api'
import { TOKEN_CONFIRMATION_TIMEOUT_MS } from '../lib/auth/sessionConfirmation'
import { CONFIRM_MS } from '../lib/auth/session'
import { AUTH_MESSAGES } from '../lib/auth/authErrors'

const CONVEX_URL = process.env.AUTH_E2E_CONVEX_URL
/** How long the backend's answer is held after the client authenticates. */
const CONFIRMATION_DELAY_MS = 2_000

/** Made by the runner on the local backend for this run. */
const account = {
  email: process.env.AUTH_E2E_EMAIL ?? '',
  password: process.env.AUTH_E2E_PASSWORD ?? '',
}

test.skip(
  !CONVEX_URL || !account.email,
  'Needs the local backend: bun run test:e2e:auth'
)

/**
 * Holds every backend message for CONFIRMATION_DELAY_MS after the client
 * sends a user token, in order. The sign-in itself is answered at once.
 */
async function slowAuthConfirmation(
  page: Page,
  /**
   * 'never' drops the backend's messages instead, so it never answers the
   * token; action results still pass, so the reader can sign in again.
   */
  hold: number | 'never' = CONFIRMATION_DELAY_MS
) {
  await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
    const server = ws.connectToServer()
    let holdUntil = 0
    let silent = false
    let delivered = Promise.resolve()
    ws.onMessage((message) => {
      if (typeof message === 'string' && message.includes('"Authenticate"')) {
        const parsed = JSON.parse(message) as { tokenType?: string }
        if (parsed.tokenType === 'User') {
          if (hold === 'never') silent = true
          else holdUntil = Date.now() + hold
        }
      }
      server.send(message)
    })
    server.onMessage((message) => {
      if (silent) {
        if (typeof message === 'string' && message.includes('"ActionResponse"'))
          ws.send(message)
        return
      }
      const wait = holdUntil - Date.now()
      delivered = delivered
        .then(() =>
          wait > 0 ? new Promise((r) => setTimeout(r, wait)) : undefined
        )
        .then(() => ws.send(message))
    })
  })
}

/** Records whether signed-in dashboard content ever entered the page. */
async function watchProtectedContent(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __sawProtected?: boolean }
    w.__sawProtected = false
    new MutationObserver(() => {
      if (document.querySelector('.account-stats:not([role="status"])')) {
        w.__sawProtected = true
      }
    }).observe(document, { childList: true, subtree: true })
  })
}

async function signIn(page: Page, password = account.password) {
  await page.getByLabel('Email').fill(account.email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

const loginUrl = (path: string) =>
  `/signin?returnTo=${encodeURIComponent(path)}`
const signInButton = (page: Page) =>
  page.getByRole('button', { name: 'Sign in', exact: true })

/** Stays on the path for the whole interval. */
async function staysOn(page: Page, path: string, ms: number) {
  const left: string[] = []
  const onNavigate = () => {
    const url = new URL(page.url())
    if (url.pathname + url.search !== path) left.push(url.pathname + url.search)
  }
  page.on('framenavigated', onNavigate)
  await page.waitForTimeout(ms)
  page.off('framenavigated', onNavigate)
  expect(left, `left ${path}`).toEqual([])
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(path)
}

const PROTECTED = [
  {
    path: '/dashboard/stats',
    signedIn: (page: Page) =>
      page.locator('.account-stats:not([role="status"])').getByRole('heading', {
        name: 'Stats',
        exact: true,
      }),
  },
]

for (const route of PROTECTED) {
  test(`a sign-in from ${route.path} reaches it and stays`, async ({
    page,
  }) => {
    await slowAuthConfirmation(page)
    await page.goto(route.path)
    await expect(page).toHaveURL(loginUrl(route.path))
    await signIn(page)
    await expect(route.signedIn(page)).toBeVisible({ timeout: 15_000 })
    await staysOn(page, route.path, CONFIRMATION_DELAY_MS + 1_000)
    await expect(route.signedIn(page)).toBeVisible()
  })
}

/** The desk once its rows are read; signed out it names sign-in at Publish. */
async function deskSettled(page: Page) {
  await expect(
    page.getByRole('heading', { name: 'Write', exact: true })
  ).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByLabel('Loading your drafts')).toHaveCount(0, {
    timeout: 15_000,
  })
  await expect(
    page.getByRole('link', { name: 'New article' }).first()
  ).toBeVisible()
}

test('a signed-out writer opens /write and stays on the desk', async ({
  page,
}) => {
  await page.goto('/write')
  await deskSettled(page)
  await expect(page.getByText('you sign in when you publish')).toBeVisible()
  await staysOn(page, '/write', 1_000)
})

test('a sign-in that returns to /write reaches the desk and stays', async ({
  page,
}) => {
  await slowAuthConfirmation(page)
  await page.goto(loginUrl('/write'))
  await signIn(page)
  await expect(page).toHaveURL('/write', { timeout: 15_000 })
  await deskSettled(page)
  await staysOn(page, '/write', CONFIRMATION_DELAY_MS + 1_000)
  await expect(page.getByText('you sign in when you publish')).toHaveCount(0)
})

test('a signed-out reader is sent to sign in and sees no dashboard', async ({
  page,
}) => {
  await watchProtectedContent(page)
  await page.goto('/dashboard/stats')
  await expect(page).toHaveURL(loginUrl('/dashboard/stats'))
  await expect(signInButton(page)).toBeVisible()
  expect(
    await page.evaluate(
      () => (window as unknown as { __sawProtected?: boolean }).__sawProtected
    )
  ).toBe(false)
})

/** Well within TOKEN_CONFIRMATION_TIMEOUT_MS: no wait for an answered token. */
const PROMPT_MS = 5_000

test('a stored token the backend rejects does not hold a signed-out reader', async ({
  page,
}) => {
  // No refresh token: Convex Auth keeps the rejected token in storage.
  const namespace = CONVEX_URL!.replace(/[^a-zA-Z0-9]/g, '')
  await page.addInitScript((key) => {
    localStorage.setItem(key, 'not-a-token-this-backend-issued')
  }, `__convexAuthJWT_${namespace}`)
  await watchProtectedContent(page)

  await page.goto('/dashboard/stats')
  await expect(page).toHaveURL(loginUrl('/dashboard/stats'), {
    timeout: PROMPT_MS,
  })

  // The public pages show the shell's bar now; its version of this check
  // is the next test, on Today.
  expect(
    await page.evaluate(
      () => (window as unknown as { __sawProtected?: boolean }).__sawProtected
    )
  ).toBe(false)
})

test('on Today, a stored token the backend rejects ends as the sign-in link', async ({
  page,
}) => {
  // The application shell's version of the test above, on `/`: the bar's
  // balance item reads Balance while a stored token is unconfirmed (the
  // pre-paint marker), and becomes the link to sign in once the backend
  // rejects it, with nothing of an account shown.
  const namespace = CONVEX_URL!.replace(/[^a-zA-Z0-9]/g, '')
  await page.addInitScript((key) => {
    localStorage.setItem(key, 'not-a-token-this-backend-issued')
  }, `__convexAuthJWT_${namespace}`)
  await page.addInitScript(() => {
    const w = window as unknown as { __sawAccount?: boolean }
    w.__sawAccount = false
    new MutationObserver(() => {
      const bar = document.querySelector('.qt-navbar__item[data-balance]')
      if (
        document.querySelector('a[aria-label^="Your draft:"]') ||
        (bar && /\$/.test(bar.textContent ?? ''))
      )
        w.__sawAccount = true
    }).observe(document, { childList: true, subtree: true })
  })

  // Every value the session marker takes, from the document's creation. A
  // local backend can reject the token before a read after the load runs,
  // so the first value comes from this record, never from the page later.
  await page.addInitScript(() => {
    const w = window as unknown as { __marker: (string | null)[] }
    w.__marker = []
    // The <html> element may not exist yet: watch the whole document.
    new MutationObserver((records) => {
      for (const record of records)
        if (record.target === document.documentElement)
          w.__marker.push(document.documentElement.getAttribute('data-session'))
    }).observe(document, {
      attributes: true,
      subtree: true,
      attributeFilter: ['data-session'],
    })
  })

  await page.goto('/', { waitUntil: 'domcontentloaded' })
  const nav = page.getByRole('navigation', { name: 'Main' })
  await expect(nav.getByRole('link', { name: 'Sign in' })).toBeVisible({
    timeout: PROMPT_MS,
  })
  const marker = await page.evaluate(
    () => (window as unknown as { __marker: (string | null)[] }).__marker
  )
  test.info().annotations.push({
    type: 'session marker',
    description: JSON.stringify(marker),
  })
  // The token is held, so the item started as Balance, not Sign in (the
  // pre-paint marker), and ended as Sign in once the backend rejected it.
  expect(marker[0]).toBe('held')
  expect(marker.at(-1)).toBeNull()
  expect(
    await page.evaluate(() =>
      document.documentElement.getAttribute('data-session')
    )
  ).toBeNull()
  expect(
    await page.evaluate(
      () => (window as unknown as { __sawAccount?: boolean }).__sawAccount
    )
  ).toBe(false)
})

test('a sign-in the backend never answers says so on the sign-in page', async ({
  page,
}) => {
  test.setTimeout(CONFIRM_MS * 2 + 45_000)
  await slowAuthConfirmation(page, 'never')
  await watchProtectedContent(page)
  await page.goto(loginUrl('/dashboard/stats'))
  await signIn(page)
  // Waits for the backend on the sign-in page, saying so, and never goes on
  // to the protected page with a token nobody confirmed.
  await expect(page.getByText('Checking your sign-in…')).toBeVisible()
  const started = Date.now()
  await expect(
    page.getByText('We couldn’t confirm whether you signed in.', {
      exact: false,
    })
  ).toBeVisible({ timeout: CONFIRM_MS + 10_000 })
  expect(Date.now() - started).toBeGreaterThan(CONFIRM_MS - 3_000)
  await expect(page).toHaveURL(loginUrl('/dashboard/stats'))
  // The link reloads the page without submitting the password. With no
  // one confirming the token there either, the protected page never shows.
  await page.evaluate(() => {
    ;(window as unknown as { __before?: boolean }).__before = true
  })
  const reload = page.getByRole('link', { name: 'Reload and check' })
  await expect(reload).toHaveAttribute('href', loginUrl('/dashboard/stats'))
  await reload.click()
  await expect
    .poll(
      () =>
        page
          .evaluate(
            () => (window as unknown as { __before?: boolean }).__before
          )
          .catch(() => true),
      { timeout: 15_000 }
    )
    .not.toBe(true)
  await page.waitForTimeout(3_000)
  expect(
    await page.evaluate(
      () => (window as unknown as { __sawProtected?: boolean }).__sawProtected
    )
  ).toBe(false)
})

test('a signed-in reader’s token names the pair the server answers for, and the balance shows', async ({
  page,
}) => {
  await page.goto(loginUrl('/pocket'))
  await signIn(page)
  await page.waitForURL((url) => url.pathname === '/pocket')

  // The token Convex Auth issued, under this deployment's key.
  const key = `__convexAuthJWT_${CONVEX_URL!.replace(/[^a-zA-Z0-9]/g, '')}`
  const token = await page.evaluate((k) => localStorage.getItem(k), key)
  expect(token, key).toBeTruthy()
  const sub = (
    JSON.parse(
      Buffer.from(token!.split('.')[1]!, 'base64url').toString('utf8')
    ) as { sub: unknown }
  ).sub
  // The pair the money layer binds figures to: the server's own answer.
  const client = new ConvexHttpClient(CONVEX_URL!)
  client.setAuth(token!)
  const session = await client.query(api.balance.session, {})
  expect(session?.sessionId).toBeTruthy()
  expect(sub).toBe(`${session!.userId}|${session!.sessionId}`)

  // A new account holds no balance: an exact zero, shown on /pocket.
  const main = page.getByRole('main')
  await expect(main.getByText('Ready to tip')).toBeVisible()
  await expect(main.getByText('$0.00').first()).toBeVisible()
  // On a page with the bar (/pocket is a pushed screen, with none), its
  // item opens the balance: it states a figure for an open balance only,
  // and never says "Sign in" to a signed-in reader.
  await page.goto('/shelf')
  await expect(
    page.locator('[data-balance]:visible').first()
  ).toHaveAccessibleName(/^Balance/)
})

test('a sign-in from a link with a fragment comes back to the same address and fragment (#839)', async ({
  page,
}) => {
  await page.goto('/pocket#pocket-activity-writer')
  const signInLink = page
    .locator('.qt-pocket:visible')
    .getByRole('link', { name: 'Sign in' })
  await expect(signInLink).toHaveAttribute(
    'href',
    /\?returnTo=%2Fpocket%23pocket-activity-writer$/
  )
  await signInLink.click()
  await expect(page).toHaveURL(loginUrl('/pocket#pocket-activity-writer'))
  await signIn(page)
  await expect(page).toHaveURL('/pocket#pocket-activity-writer', {
    timeout: 15_000,
  })
  await expect(page.getByRole('main').getByText('Ready to tip')).toBeVisible()
})

test('a wrong password shows the error on the form', async ({ page }) => {
  await page.goto('/dashboard/stats')
  await expect(page).toHaveURL(loginUrl('/dashboard/stats'))
  await signIn(page, `${account.password}x`)
  await expect(page.getByText(AUTH_MESSAGES.wrongPassword)).toBeVisible()
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused()
  await expect(page).toHaveURL(loginUrl('/dashboard/stats'))
})

test('a wrong password while the browser says it is offline: the server answered, so the form says the password is wrong', async ({
  page,
}) => {
  // The browser's connection flag turns false only once the server's
  // refusal has arrived, as when it goes stale with the network still up;
  // the connection and the answer are untouched.
  await page.addInitScript(() => {
    const w = window as { __refusalSeen?: boolean }
    const offline = (text: unknown) => {
      if (typeof text !== 'string' || !text.includes('INVALID_CREDENTIALS'))
        return
      w.__refusalSeen = true
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        get: () => false,
      })
    }
    // The Convex client hears its socket through `onmessage`.
    const slot = Object.getOwnPropertyDescriptor(
      WebSocket.prototype,
      'onmessage'
    )!
    Object.defineProperty(WebSocket.prototype, 'onmessage', {
      configurable: true,
      get() {
        return slot.get!.call(this)
      },
      set(handler: ((event: MessageEvent) => unknown) | null) {
        slot.set!.call(
          this,
          handler
            ? function (this: WebSocket, event: MessageEvent) {
                offline(event.data)
                return handler.call(this, event)
              }
            : null
        )
      },
    })
    // An action over HTTP, if the client sends it that way.
    const fetched = window.fetch.bind(window)
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const response = await fetched(...args)
      const url = String(args[0] instanceof Request ? args[0].url : args[0])
      if (url.includes('/api/action'))
        offline(
          await response
            .clone()
            .text()
            .catch(() => '')
        )
      return response
    }
  })
  await page.goto('/dashboard/stats')
  await expect(page).toHaveURL(loginUrl('/dashboard/stats'))
  await signIn(page, `${account.password}x`)
  await expect
    .poll(() =>
      page.evaluate(() => (window as { __refusalSeen?: boolean }).__refusalSeen)
    )
    .toBe(true)
  expect(await page.evaluate(() => navigator.onLine)).toBe(false)
  await expect(page.getByText(AUTH_MESSAGES.wrongPassword)).toBeVisible()
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused()
  await expect(page.getByText(AUTH_MESSAGES.network)).toHaveCount(0)
  await expect(page).toHaveURL(loginUrl('/dashboard/stats'))
})

/** Wallet choices kept in this browser (#562), by storage key. */
const walletKeys = (page: Page) =>
  page.evaluate(() =>
    Object.keys(localStorage)
      .filter(
        (key) =>
          key.startsWith('quilltip:wallet:v1:') ||
          key.startsWith('@StellarWalletsKit/')
      )
      .sort()
  )

for (const width of [375, 390, 412]) {
  test(`the account sections row fits a ${width} px screen (#635)`, async ({
    page,
    browserName,
  }) => {
    await page.setViewportSize({ width, height: 812 })
    await page.goto(loginUrl('/dashboard/stats'))
    await signIn(page)
    await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
    const row = accountRow(page)

    // Each section as it ships: no sideways page scroll, and the current
    // section's link fully in view on load.
    const hrefs = await row
      .getByRole('link')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href')!))
    expect(hrefs.length).toBeGreaterThan(0)
    for (const href of hrefs) {
      await page.goto(href)
      await expectCurrentInView(page)
      expect(await pageOverflow(page), href).toBeLessThanOrEqual(0)
    }

    // A move between sections inside the app: the row stays mounted and
    // shows the new current link. A script click, because Playwright's own
    // click scrolls the link into view first.
    await page.goto(hrefs[0]!)
    await expectCurrentInView(page)
    await row
      .getByRole('link')
      .last()
      .evaluate((link: HTMLElement) => link.click())
    await expect(page).toHaveURL(hrefs.at(-1)!)
    await expectCurrentInView(page)

    await expectKeyboardReachesEveryLink(page, browserName)
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0)
    await expectMenuButtonWorks(page)

    // Two more sections than ship today, added by the test only.
    await addTwoSections(page)
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0)
    expect(
      await row.evaluate((element) => element.scrollWidth > element.clientWidth)
    ).toBe(true)
    await expectKeyboardReachesEveryLink(page, browserName)
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0)
    await expectMenuButtonWorks(page)
  })
}

test('signing out from the dashboard lands on sign in and stays', async ({
  page,
}) => {
  await page.goto(loginUrl('/dashboard/stats'))
  await signIn(page)
  await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
  // A remembered wallet choice, as the wallet restore stores it.
  await page.evaluate(() => {
    localStorage.setItem(
      'quilltip:wallet:v1:k17returnpathreader',
      JSON.stringify({
        walletId: 'freighter',
        address: `G${'A'.repeat(55)}`,
      })
    )
    localStorage.setItem('@StellarWalletsKit/selectedModuleId', 'freighter')
  })
  // The wallet kit may start at any moment: it adds keys of its own and
  // drops a chosen wallet that is not installed (no wallet in CI). Only
  // Quilltip's own record must be there before sign-out.
  await expect
    .poll(() => walletKeys(page))
    .toEqual(expect.arrayContaining(['quilltip:wallet:v1:k17returnpathreader']))
  await page.getByRole('button', { name: 'Open navigation menu' }).click()
  await page
    .getByRole('dialog', { name: 'Find your way' })
    .getByRole('button', { name: 'Sign out', exact: true })
    .click()
  await expect(page).toHaveURL('/signin')
  await staysOn(page, '/signin', 2_000)
  await expect(signInButton(page)).toBeVisible()
  // Signed out, the browser keeps no wallet choice.
  await expect.poll(() => walletKeys(page)).toEqual([])
})

/**
 * Holds this page's sign-out call (Convex Auth's `auth:signOut` action) on
 * its way to the backend: for `ms`, or for good ('never', an unreachable
 * server). A page that leaves in the meantime closes the socket, so a held
 * call never arrives: the session it was to end stays on the server.
 */
async function holdSignOut(page: Page, hold: number | 'never') {
  await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((message) => {
      if (
        typeof message === 'string' &&
        message.includes('"udfPath":"auth:signOut"')
      ) {
        if (hold === 'never') return
        setTimeout(() => {
          try {
            server.send(message)
          } catch {
            // The page left and the socket closed: the call never arrives.
          }
        }, hold)
        return
      }
      server.send(message)
    })
    server.onMessage((message) => ws.send(message))
  })
}

/** Convex Auth's stored sign-in keys in this browser. */
const storedSession = (page: Page) =>
  page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith('__convexAuth'))
  )

async function signOutFromMenu(page: Page) {
  await page.getByRole('button', { name: 'Open navigation menu' }).click()
  await page
    .getByRole('dialog', { name: 'Find your way' })
    .getByRole('button', { name: 'Sign out', exact: true })
    .click()
}

/**
 * Watches the sign-out flow's chunk (shell/signOut/signOutFlow.tsx, the
 * one that holds "Sign out anyway") and aborts it while `blocked()`.
 * Returns whether it has arrived, and whether any chunk could not be
 * inspected: the test's own fetch of a chunk can be cut (a reset under
 * load), so it tries once more, and if that is cut too it lets the browser
 * fetch the chunk itself so the next page still loads. A blocked test then
 * fails on `uninspected`: the code it blocks may have slipped through.
 */
async function watchSignOutFlow(page: Page, blocked: () => boolean) {
  const seen = { arrived: false, uninspected: false }
  await page.route('**/_next/static/chunks/**', async (route) => {
    let response: Awaited<ReturnType<typeof route.fetch>> | null = null
    for (let attempt = 0; attempt < 2 && !response; attempt++) {
      try {
        response = await route.fetch()
      } catch {
        response = null
      }
    }
    if (!response) {
      seen.uninspected = true
      await route.continue().catch(() => {})
      return
    }
    const body = await response.text()
    if (body.includes('Sign out anyway')) {
      if (blocked()) return route.abort()
      seen.arrived = true
    }
    await route.fulfill({ response, body })
  })
  return seen
}

test.describe('Sign out on You never does nothing', () => {
  // The page can still be fetching chunks when a test ends. The watch then
  // reads a response that is gone, which must not fail a test that passed.
  test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

  test('with its code blocked, the press says so, Try again asks again, and it still signs out with the server', async ({
    page,
  }) => {
    const watch = await watchSignOutFlow(page, () => true)
    // Whether the page asked the server to end the session.
    let askedServer = false
    page.on('websocket', (socket) =>
      socket.on('framesent', ({ payload }) => {
        if (
          typeof payload === 'string' &&
          payload.includes('"udfPath":"auth:signOut"')
        )
          askedServer = true
      })
    )
    await page.goto(loginUrl('/you'))
    await signIn(page)
    await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible({
      timeout: 15_000,
    })
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page.getByText('Sign-out did not load.')).toBeVisible({
      timeout: 5_000,
    })
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByText('Sign-out did not load.')).toBeVisible({
      timeout: 5_000,
    })
    await page.getByRole('button', { name: 'Sign out on this device' }).click()
    await expect(page).toHaveURL('/signin', { timeout: 15_000 })
    // The server answered: signed out everywhere, so nothing says "here only".
    expect(askedServer).toBe(true)
    await expect(signInButton(page)).toBeVisible()
    await expect(page.getByText('Signed out on this device.')).toHaveCount(0)
    expect(await storedSession(page)).toEqual([])
    await page.reload()
    await staysOn(page, '/signin', 2_000)
    await expect(signInButton(page)).toBeVisible()
    expect(watch.uninspected, 'the watch could not inspect a chunk').toBe(false)
  })

  test('with its code blocked and the server held, it signs out on this device past the limit', async ({
    page,
  }) => {
    const watch = await watchSignOutFlow(page, () => true)
    await holdSignOut(page, 'never')
    await page.goto(loginUrl('/you'))
    await signIn(page)
    await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible({
      timeout: 15_000,
    })
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page.getByText('Sign-out did not load.')).toBeVisible({
      timeout: 5_000,
    })
    // On a wide page too, the notice stands under the button and does not
    // stretch it.
    const view = page.viewportSize()!
    await page.setViewportSize({ width: 1280, height: 800 })
    const signOutButton = await page
      .getByRole('button', { name: 'Sign out', exact: true })
      .boundingBox()
    const notice = await page
      .getByRole('alert')
      .filter({ hasText: 'Sign-out did not load.' })
      .boundingBox()
    expect(notice!.y).toBeGreaterThanOrEqual(
      signOutButton!.y + signOutButton!.height
    )
    expect(signOutButton!.height).toBeLessThan(60)
    await page.setViewportSize(view)
    await page.getByRole('button', { name: 'Sign out on this device' }).click()
    await expect(page).toHaveURL('/signin', { timeout: 15_000 })
    await expect(page.getByText('Signed out on this device.')).toBeVisible()
    expect(await storedSession(page)).toEqual([])
    await page.reload()
    await staysOn(page, '/signin', 2_000)
    await expect(signInButton(page)).toBeVisible()
    expect(watch.uninspected, 'the watch could not inspect a chunk').toBe(false)
  })

  test('You keeps the warning and retry when the browser silently keeps a stored credential', async ({
    page,
  }) => {
    await page.goto(loginUrl('/you'))
    await signIn(page)
    await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible({
      timeout: 15_000,
    })
    const original = await page.evaluateHandle(() => {
      const remove = Storage.prototype.removeItem
      Storage.prototype.removeItem = function (key: string) {
        if (key.startsWith('__convexAuthRefreshToken')) return
        return remove.call(this, key)
      }
      return remove
    })
    const button = page.getByRole('button', { name: 'Sign out', exact: true })
    await button.click()
    await expect(
      page.getByText('You may still be signed in on this device. Try again.')
    ).toBeVisible({ timeout: 15_000 })
    await expect(page).toHaveURL('/you')
    await expect(button).toBeEnabled()
    await page.evaluate((remove) => {
      Storage.prototype.removeItem = remove
    }, original)
    await button.click()
    await expect(page).toHaveURL('/', { timeout: 15_000 })
    expect(await storedSession(page)).toEqual([])
    await page.goto('/you')
    await expect(page.getByText('Sign in to see your account.')).toBeVisible()
  })

  test('offline, with its code warmed, the press signs out on this device', async ({
    page,
  }) => {
    const flow = await watchSignOutFlow(page, () => false)
    // Offline: no request reaches the server. WebKit's offline mode leaves
    // an open socket up, so the sign-out call is dropped there as well.
    await holdSignOut(page, 'never')
    await page.goto(loginUrl('/you'))
    await signIn(page)
    await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible({
      timeout: 15_000,
    })
    // Warmed once the page is idle, before any press.
    await expect.poll(() => flow.arrived, { timeout: 10_000 }).toBe(true)
    await page.context().setOffline(true)
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    // Past the server's limit (4 s) the stored sign-in is erased and the
    // page leaves for /signin, which cannot load while offline.
    await page.waitForTimeout(7_000)
    await page.context().setOffline(false)
    await page.goto('/signin')
    await expect(page.getByText('Signed out on this device.')).toBeVisible()
    await expect(signInButton(page)).toBeVisible()
    expect(await storedSession(page)).toEqual([])
    await staysOn(page, '/signin', 2_000)
  })

  // A saved first tip noted in this browser, as its press leaves it
  // (shell/signOut/savedTipNote.ts). This backend never saved it, so its own
  // answer is "none": the note goes, and nothing is said of a tip.
  const TIP_NOTE = 'quilltip:saved-tip:1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'
  const noteTip = (page: Page) =>
    page.evaluate(
      (key) =>
        localStorage.setItem(
          key,
          JSON.stringify({ ends: Date.now() + 7 * 24 * 3600_000 })
        ),
      TIP_NOTE
    )
  const tipNoted = (page: Page) =>
    page.evaluate((key) => localStorage.getItem(key), TIP_NOTE)

  test('offline with a saved tip: back online, the sign-in page has the server drop it, signed out', async ({
    page,
  }) => {
    const flow = await watchSignOutFlow(page, () => false)
    await holdSignOut(page, 'never')
    await page.goto(loginUrl('/you'))
    await signIn(page)
    await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible({
      timeout: 15_000,
    })
    await expect.poll(() => flow.arrived, { timeout: 10_000 }).toBe(true)
    await noteTip(page)
    await page.context().setOffline(true)
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await page.waitForTimeout(7_000)
    await page.context().setOffline(false)
    const answered = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        Boolean(response.request().postData()?.includes('savedTips:signedOut'))
    )
    await page.goto('/signin')
    const response = await answered
    expect(response.url()).toBe(`${CONVEX_URL}/api/mutation`)
    expect(response.request().headers().authorization).toBeUndefined()
    expect(await response.json()).toMatchObject({
      status: 'success',
      value: 'none',
    })
    await expect.poll(() => tipNoted(page)).toBeNull()
    await expect(
      page.getByText('Signed out on this device.', { exact: true })
    ).toBeVisible()
    await expect(page.getByText(/saved tip/)).toHaveCount(0)
    expect(await storedSession(page)).toEqual([])
  })

  test('with its code blocked and a saved tip, at 320 px and 200% text: it says when the tip is dropped, and it is', async ({
    page,
  }, info) => {
    const watch = await watchSignOutFlow(page, () => true)
    await holdSignOut(page, 'never')
    await page.goto(loginUrl('/you'))
    await signIn(page)
    await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible({
      timeout: 15_000,
    })
    await noteTip(page)
    const view = page.viewportSize()!
    await page.setViewportSize({ width: 320, height: 640 })
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    const notice = page
      .getByRole('alert')
      .filter({ hasText: 'Sign-out did not load.' })
    await expect(
      notice.getByText(
        'Your saved tip is dropped when you next open Quilltip here with a connection.'
      )
    ).toBeVisible({ timeout: 5_000 })
    await notice.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('notice.png') })
    expect(await unreadableWords(notice)).toEqual([])
    await setInAWideFont(page)
    expect(await unreadableWords(notice), 'in a wide font').toEqual([])
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0)
    // Under the button, which keeps its shape.
    const button = await page
      .getByRole('button', { name: 'Sign out', exact: true })
      .boundingBox()
    expect((await notice.boundingBox())!.y).toBeGreaterThanOrEqual(
      button!.y + button!.height
    )
    expect(button!.height).toBeLessThan(120)
    await page.evaluate(() => {
      document.documentElement.style.fontSize = ''
    })
    await page.setViewportSize(view)
    await page.getByRole('button', { name: 'Sign out on this device' }).click()
    await expect(page).toHaveURL('/signin', { timeout: 15_000 })
    await expect.poll(() => tipNoted(page)).toBeNull()
    await expect(
      page.getByText('Signed out on this device.', { exact: true })
    ).toBeVisible()
    expect(watch.uninspected, 'the watch could not inspect a chunk').toBe(false)
  })
})

test.describe('signing out from a legacy page ends the session first', () => {
  test('with the sign-out held 1 s on its way, lands on the sign-in form and a reload stays signed out', async ({
    page,
  }) => {
    await holdSignOut(page, 1_000)
    await page.goto(loginUrl('/dashboard/stats'))
    await signIn(page)
    await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
    await signOutFromMenu(page)
    await expect(page).toHaveURL('/signin', { timeout: 15_000 })
    await staysOn(page, '/signin', 2_000)
    await expect(signInButton(page)).toBeVisible()
    expect(await storedSession(page)).toEqual([])
    await page.reload()
    await staysOn(page, '/signin', 2_000)
    await expect(signInButton(page)).toBeVisible()
    // The server answered: no words about this device only.
    await expect(page.getByText('Signed out on this device.')).toHaveCount(0)
  })

  test('a failed local erase keeps the account visible and sign-out can be retried', async ({
    page,
  }) => {
    await holdSignOut(page, 'never')
    await page.goto(loginUrl('/dashboard/stats'))
    await signIn(page)
    await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
    const original = await page.evaluateHandle(() => {
      const remove = Storage.prototype.removeItem
      Storage.prototype.removeItem = function (key: string) {
        if (key.startsWith('__convexAuth'))
          throw new Error('Read-only sign-in storage')
        return remove.call(this, key)
      }
      return remove
    })
    await signOutFromMenu(page)
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: 'You may still be signed in on this device.' })
    ).toBeVisible({ timeout: 15_000 })
    await expect(page).toHaveURL('/dashboard/stats')
    expect((await storedSession(page)).length).toBeGreaterThan(0)
    await expect(page.getByText('Signed out on this device.')).toHaveCount(0)
    await page.evaluate((remove) => {
      Storage.prototype.removeItem = remove
    }, original)
    await signOutFromMenu(page)
    await expect(page).toHaveURL('/signin', { timeout: 15_000 })
    await expect(page.getByText('Signed out on this device.')).toBeVisible()
    expect(await storedSession(page)).toEqual([])
  })

  test('with the server unreachable, signs out on this device and says so', async ({
    page,
  }) => {
    await holdSignOut(page, 'never')
    await page.goto(loginUrl('/dashboard/stats'))
    await signIn(page)
    await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
    await signOutFromMenu(page)
    // Past the server's limit (SIGN_OUT_SERVER_LIMIT_MS, 4 s), never stuck.
    await expect(page).toHaveURL('/signin', { timeout: 15_000 })
    await expect(page.getByText('Signed out on this device.')).toBeVisible()
    await expect(signInButton(page)).toBeVisible()
    expect(await storedSession(page)).toEqual([])
    await page.reload()
    await staysOn(page, '/signin', 2_000)
    await expect(signInButton(page)).toBeVisible()
    // Said once.
    await expect(page.getByText('Signed out on this device.')).toHaveCount(0)
  })
  test('with the sign-in page slow to answer, the page asks for it once', async ({
    page,
  }) => {
    await holdSignOut(page, 'never')
    await page.goto(loginUrl('/dashboard/stats'))
    await signIn(page)
    await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
    // Every page load asked for from now on; the page is still there while
    // the first is under way, so anything else of it can ask for another.
    const loads: string[] = []
    await page.route('**/*', async (route) => {
      const request = route.request()
      if (!request.isNavigationRequest()) return route.fallback()
      loads.push(new URL(request.url()).pathname)
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      await route.continue().catch(() => {})
    })
    await signOutFromMenu(page)
    await expect(page).toHaveURL('/signin', { timeout: 15_000 })
    await expect(page.getByText('Signed out on this device.')).toBeVisible()
    expect(loads).toEqual(['/signin'])
  })
})

/*
 * A returning reader whose stored token has expired, with the refresh token
 * still stored. The runner passes this run's throwaway signing key, so the
 * copy is signed like a real token; only its expiry differs.
 *
 * These tests guard the refresh path of a returning reader. They do not
 * guard the #575 wait: on this path `useConvexAuth()` reports loading until
 * the refreshed token is confirmed, so they pass without that wait.
 */
const JWT_PRIVATE_KEY = process.env.AUTH_E2E_JWT_PRIVATE_KEY ?? ''
const jwtStorageKey = () =>
  `__convexAuthJWT_${CONVEX_URL!.replace(/[^a-zA-Z0-9]/g, '')}`

/** The runner keeps the PEM on one line; restore its line breaks. */
function pem(key: string): string {
  const body = key
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s+/g, '')
  return `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`
}

const claimsOf = (jwt: string) =>
  JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as {
    exp: number
  }

/**
 * The same claims, signed with the backend's key, expiring `expiresIn`
 * seconds from now (negative: already expired).
 */
function resigned(jwt: string, expiresIn: number, issuedAgo = 7200): string {
  const now = Math.floor(Date.now() / 1000)
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url')
  const head = encode({ alg: 'RS256' })
  const body = encode({
    ...claimsOf(jwt),
    iat: now - issuedAgo,
    exp: now + expiresIn,
  })
  const signature = createSign('RSA-SHA256')
    .update(`${head}.${body}`)
    .sign(pem(JWT_PRIVATE_KEY))
    .toString('base64url')
  return `${head}.${body}.${signature}`
}

/** Counts document loads per tab, so a reload loop shows. */
async function countLoads(context: BrowserContext) {
  await context.addInitScript(() => {
    const count = Number(sessionStorage.getItem('authE2eLoads') ?? '0')
    sessionStorage.setItem('authE2eLoads', String(count + 1))
  })
}
const loadsOf = (page: Page) =>
  page.evaluate(() => Number(sessionStorage.getItem('authE2eLoads')))
const storedToken = (page: Page) =>
  page.evaluate((key) => localStorage.getItem(key), jwtStorageKey())

/** Convex Auth's refresh: `auth:signIn` over HTTP with the refresh token. */
const isRefresh = (url: string, body: string | null) =>
  url.includes('/api/action') && (body ?? '').includes('refreshToken')

/** Counts refresh requests across every tab of the context. */
function countRefreshes(context: BrowserContext): () => number {
  let count = 0
  context.on('request', (request) => {
    if (isRefresh(request.url(), request.postData())) count++
  })
  return () => count
}

/** The backend's `AuthError` messages to this tab, by error text. */
function authErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('websocket', (ws) => {
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('"AuthError"'))
        return
      const message = JSON.parse(payload) as { type?: string; error?: string }
      if (message.type === 'AuthError') errors.push(message.error ?? '')
    })
  })
  return errors
}

/**
 * Signs in, then leaves a re-signed copy of the token in storage with the
 * refresh token, as a reader returning hours later has, and closes the tab.
 * It waits for the refresh that follows sign-in, so that refresh cannot
 * overwrite the copy.
 */
async function returningReader(
  context: BrowserContext,
  expiresIn = -3600
): Promise<string> {
  const page = await context.newPage()
  const firstRefresh = page.waitForResponse((response) =>
    isRefresh(response.url(), response.request().postData())
  )
  await page.goto(loginUrl('/dashboard/stats'))
  await signIn(page)
  await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
  await firstRefresh
  const token = await storedToken(page)
  expect(token).not.toBeNull()
  const copy = resigned(token!, expiresIn)
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), {
    key: jwtStorageKey(),
    value: copy,
  })
  await page.close()
  return copy
}

/** The backend's answer to an expired token. */
const EXPIRED_TOKEN_ERROR = 'Could not verify OIDC token claim'

/** Ends on the dashboard in one load, with a new, unexpired token. */
async function expectRefreshedInOneLoad(page: Page, expired: string) {
  await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({
    timeout: TOKEN_CONFIRMATION_TIMEOUT_MS,
  })
  await staysOn(page, '/dashboard/stats', 3_000)
  expect(await loadsOf(page)).toBe(1)
  const token = await storedToken(page)
  expect(token).not.toBeNull()
  // A boolean, so a failure prints no token in the job log.
  expect(token === expired, 'the expired token was replaced').toBe(false)
  expect(claimsOf(token!).exp).toBeGreaterThan(Date.now() / 1000)
}

test.describe('a returning reader with an expired token', () => {
  test.skip(
    !JWT_PRIVATE_KEY,
    'Needs the run signing key: bun run test:e2e:auth'
  )

  test('is refused by the backend, then refreshed in one load', async ({
    context,
  }) => {
    await countLoads(context)
    const expired = await returningReader(context)
    const page = await context.newPage()
    const errors = authErrors(page)
    await page.goto('/dashboard/stats')
    await expectRefreshedInOneLoad(page, expired)
    expect(errors.some((error) => error.includes(EXPIRED_TOKEN_ERROR))).toBe(
      true
    )
  })

  // Control: the same copy with an expiry ahead is accepted, so only the
  // expiry made the backend refuse the copy above.
  test('the same copy unexpired is accepted', async ({ context }) => {
    await countLoads(context)
    await returningReader(context, 3600)
    const page = await context.newPage()
    const errors = authErrors(page)
    await page.goto('/dashboard/stats')
    await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({
      timeout: TOKEN_CONFIRMATION_TIMEOUT_MS,
    })
    expect(await loadsOf(page)).toBe(1)
    expect(errors).toEqual([])
  })

  test('in two tabs loading at once, both stay signed in', async ({
    context,
  }) => {
    await countLoads(context)
    const expired = await returningReader(context)
    const refreshes = countRefreshes(context)
    const tabs = [await context.newPage(), await context.newPage()]
    await Promise.all(tabs.map((tab) => tab.goto('/dashboard/stats')))
    for (const tab of tabs) await expectRefreshedInOneLoad(tab, expired)
    // The client serialises the refresh with a browser lock. The second tab
    // skips its refresh only if the first tab's new token has already
    // reached it through storage, so one or two refreshes, and no loop.
    expect(refreshes()).toBeGreaterThanOrEqual(1)
    expect(refreshes()).toBeLessThanOrEqual(2)
    // The session survives: a reload is still signed in.
    await tabs[0]!.reload()
    await expect(PROTECTED[0]!.signedIn(tabs[0]!)).toBeVisible({
      timeout: TOKEN_CONFIRMATION_TIMEOUT_MS,
    })
  })

  test('an open tab past real token expiry stays unmarked while offline and re-authenticates the open socket when online', async ({
    context,
  }) => {
    test.setTimeout(60_000)
    await countLoads(context)
    await returningReader(context, 3600)
    const page = await context.newPage()

    const sentAuthTokens: string[] = []
    const sentAfterOnline: string[] = []
    const errorsAfterOnline: string[] = []
    let afterOnline = false
    page.on('websocket', (ws) => {
      ws.on('framesent', ({ payload }) => {
        if (typeof payload !== 'string' || !payload.includes('"Authenticate"'))
          return
        const message = JSON.parse(payload) as {
          type?: string
          value?: string
        }
        if (
          message.type === 'Authenticate' &&
          typeof message.value === 'string'
        ) {
          sentAuthTokens.push(message.value)
          if (afterOnline) sentAfterOnline.push(message.value)
        }
      })
      ws.on('framereceived', ({ payload }) => {
        if (typeof payload !== 'string' || !payload.includes('"AuthError"'))
          return
        const message = JSON.parse(payload) as {
          type?: string
          error?: string
        }
        if (message.type === 'AuthError' && afterOnline)
          errorsAfterOnline.push(message.error ?? '')
      })
    })

    let shortToken = ''
    let shortIssuedAt = 0
    let offline = false
    let abortsAfterOverdue = 0
    let lastAbortAt = 0
    await page.route('**/api/action', async (route) => {
      const request = route.request()
      if (!isRefresh(request.url(), request.postData())) return route.continue()
      if (offline) {
        const now = Date.now()
        if (shortIssuedAt > 0 && now >= shortIssuedAt + 10_000) {
          abortsAfterOverdue++
          lastAbortAt = now
        }
        return route.abort('failed')
      }
      if (!shortToken) {
        const response = await route.fetch()
        const json = (await response.json()) as {
          status?: string
          value?: { tokens?: { token?: string; refreshToken?: string } }
        }
        const realToken = json.value?.tokens?.token
        if (typeof realToken === 'string') {
          shortToken = resigned(realToken, 5, 0)
          shortIssuedAt = Date.now()
          json.value!.tokens!.token = shortToken
          offline = true
          return route.fulfill({ response, json })
        }
        return route.fulfill({ response })
      }
      return route.continue()
    })

    await page.goto('/dashboard/stats')
    await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
    await expect
      .poll(() => shortToken !== '' && sentAuthTokens.includes(shortToken), {
        timeout: 15_000,
      })
      .toBe(true)

    // Wait for shortToken (5 s lifetime) to genuinely expire on the local
    // backend and for sessionClock (exp + 10 s) to fire while offline.
    await expect(PROTECTED[0]!.signedIn(page)).toBeHidden({ timeout: 25_000 })
    await expect
      .poll(
        () =>
          abortsAfterOverdue >= 3 ||
          (abortsAfterOverdue >= 1 && Date.now() - lastAbortAt >= 2_500),
        { timeout: 12_000 }
      )
      .toBe(true)
    await page.waitForTimeout(150)

    // Network failure leaves quilltip:shell:signed-in intact (never 'retired').
    expect(
      await page.evaluate(() =>
        localStorage.getItem('quilltip:shell:signed-in')
      )
    ).toBe('1')
    await expect(PROTECTED[0]!.signedIn(page)).toBeHidden()

    // Reconnect: the open tab silently refreshes, pushes the new JWT onto the
    // open WebSocket via setAuth, and opens private views once confirmed.
    afterOnline = true
    offline = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
    expect(await loadsOf(page)).toBe(1)
    expect(
      await page.evaluate(() =>
        localStorage.getItem('quilltip:shell:signed-in')
      )
    ).toBe('1')
    expect(
      sentAfterOnline.some(
        (token) =>
          token !== shortToken && claimsOf(token).exp > Date.now() / 1000 + 60
      ),
      'open WebSocket sent Authenticate with the freshly refreshed token'
    ).toBe(true)
    expect(errorsAfterOnline).toEqual([])
    const finalToken = await storedToken(page)
    expect(finalToken).not.toBeNull()
    expect(finalToken === shortToken).toBe(false)
    expect(claimsOf(finalToken!).exp).toBeGreaterThan(Date.now() / 1000 + 60)
  })

  test('an open tab whose token expires during more than 20 s of network silence reconnects and opens private views in one load', async ({
    context,
  }) => {
    test.setTimeout(90_000)
    await countLoads(context)
    await returningReader(context, 3600)
    const page = await context.newPage()

    const sentAuthTokens: string[] = []
    const sentAfterOnline: string[] = []
    const errorsAfterOnline: string[] = []
    let socketCount = 0
    let cutUpToSocket = 0
    let blockRefresh = false
    let blackholeWs = false
    let afterOnline = false

    await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
      const id = ++socketCount
      const server = ws.connectToServer()
      // A socket active when the blackout begins stays permanently silent
      // (half-open), including its server-side close, so heardSocket's 20 s
      // silent-socket guard is what forces the fresh WebSocket after online.
      const isCut = () => blackholeWs || id <= cutUpToSocket
      ws.onMessage((message) => {
        if (isCut()) return
        if (typeof message === 'string' && message.includes('"Authenticate"')) {
          const parsed = JSON.parse(message) as {
            type?: string
            value?: string
          }
          if (
            parsed.type === 'Authenticate' &&
            typeof parsed.value === 'string'
          ) {
            sentAuthTokens.push(parsed.value)
            if (afterOnline) sentAfterOnline.push(parsed.value)
          }
        }
        server.send(message)
      })
      server.onMessage((message) => {
        if (isCut()) return
        if (
          afterOnline &&
          typeof message === 'string' &&
          message.includes('"AuthError"')
        ) {
          const parsed = JSON.parse(message) as {
            type?: string
            error?: string
          }
          if (parsed.type === 'AuthError')
            errorsAfterOnline.push(parsed.error ?? '')
        }
        ws.send(message)
      })
      server.onClose((code, reason) => {
        if (isCut()) return
        void ws.close({ code, reason })
      })
    })

    let shortToken = ''
    await page.route('**/api/action', async (route) => {
      const request = route.request()
      if (!isRefresh(request.url(), request.postData())) return route.continue()
      if (blockRefresh) return route.abort('failed')
      if (!shortToken) {
        const response = await route.fetch()
        const json = (await response.json()) as {
          status?: string
          value?: { tokens?: { token?: string; refreshToken?: string } }
        }
        const realToken = json.value?.tokens?.token
        if (typeof realToken === 'string') {
          shortToken = resigned(realToken, 5, 0)
          json.value!.tokens!.token = shortToken
          // Block any immediate proactive refresh before shortToken expires.
          blockRefresh = true
          return route.fulfill({ response, json })
        }
        return route.fulfill({ response })
      }
      return route.continue()
    })

    await page.goto('/dashboard/stats')
    await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
    await expect
      .poll(() => shortToken !== '' && sentAuthTokens.includes(shortToken), {
        timeout: 15_000,
      })
      .toBe(true)

    // Cut WebSocket frames and server closes for > 20 s (while refreshes stay
    // blocked) so shortToken expires AND heardSocket's 20 s silent-socket guard
    // triggers on a genuinely silent connection.
    blackholeWs = true
    cutUpToSocket = socketCount
    const offlineAt = Date.now()
    await expect(PROTECTED[0]!.signedIn(page)).toBeHidden({ timeout: 25_000 })
    const remainingSilenceMs = 21_500 - (Date.now() - offlineAt)
    if (remainingSilenceMs > 0) await page.waitForTimeout(remainingSilenceMs)

    expect(
      await page.evaluate(() =>
        localStorage.getItem('quilltip:shell:signed-in')
      )
    ).toBe('1')
    await expect(PROTECTED[0]!.signedIn(page)).toBeHidden()

    const socketsBeforeOnline = socketCount
    expect(
      socketsBeforeOnline,
      'silent socket stayed open throughout the > 20 s blackout'
    ).toBe(cutUpToSocket)
    afterOnline = true
    blockRefresh = false
    blackholeWs = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 20_000 })
    expect(await loadsOf(page)).toBe(1)
    expect(
      await page.evaluate(() =>
        localStorage.getItem('quilltip:shell:signed-in')
      )
    ).toBe('1')
    expect(
      socketCount,
      'silent socket over 20 s forced a fresh WebSocket reconnect'
    ).toBeGreaterThan(socketsBeforeOnline)
    expect(
      sentAfterOnline.some(
        (token) =>
          token !== shortToken && claimsOf(token).exp > Date.now() / 1000 + 60
      ),
      'freshly refreshed token reached the server'
    ).toBe(true)
    expect(errorsAfterOnline).toEqual([])
    const finalToken = await storedToken(page)
    expect(finalToken).not.toBeNull()
    expect(finalToken === shortToken).toBe(false)
    expect(claimsOf(finalToken!).exp).toBeGreaterThan(Date.now() / 1000 + 60)
  })

  test('an open tab whose socket closes while offline with an expired token recovers when online', async ({
    context,
  }) => {
    // When the WebSocket is already closed (`disconnected`) before `online`,
    // Convex's own `online` listener reconnects immediately and replays its
    // cached expired token in one `Authenticate` before the tab's HTTP token
    // refresh returns. The backend refuses that single stale `Authenticate`
    // with `AuthError`, and the client immediately re-authenticates with the
    // refreshed token without losing the session or reloading the page.
    //
    // Holding the post-online refresh until that stale `Authenticate` is
    // refused makes the ordering deterministic rather than timing-dependent,
    // while still asserting that at most one refusal happens, that it carried
    // only the old expired token, and that zero refusals happen after the
    // fresh token is sent.
    test.setTimeout(90_000)
    await countLoads(context)
    await returningReader(context, 3600)
    const page = await context.newPage()

    type AuthEvent =
      | { kind: 'auth'; socketId: number; token: string }
      | { kind: 'error'; socketId: number; error: string }

    const sentAuthTokens: string[] = []
    const sentAfterOnline: string[] = []
    const afterOnlineEvents: AuthEvent[] = []
    let socketCount = 0
    let cutUpToSocket = 0
    let offlineWs = false
    let blockRefresh = false
    let holdPostOnlineRefresh = false
    let afterOnline = false
    const firstConnection: {
      ws?: WebSocketRoute
      server?: ReturnType<WebSocketRoute['connectToServer']>
    } = {}
    const heldRefreshResolvers: (() => void)[] = []
    const releasePostOnlineRefresh = () => {
      holdPostOnlineRefresh = false
      while (heldRefreshResolvers.length > 0) heldRefreshResolvers.shift()!()
    }

    await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
      const id = ++socketCount
      // Any reconnect attempt while still offline fails immediately (no server
      // reachable) so the client stays disconnected until `online`.
      if (offlineWs) {
        void ws.close({ code: 1006 })
        return
      }
      const server = ws.connectToServer()
      if (!firstConnection.ws) {
        firstConnection.ws = ws
        firstConnection.server = server
      }
      const isCut = () => offlineWs || id <= cutUpToSocket
      ws.onMessage((message) => {
        if (isCut()) return
        if (typeof message === 'string' && message.includes('"Authenticate"')) {
          const parsed = JSON.parse(message) as {
            type?: string
            value?: string
          }
          if (
            parsed.type === 'Authenticate' &&
            typeof parsed.value === 'string'
          ) {
            sentAuthTokens.push(parsed.value)
            if (afterOnline) {
              sentAfterOnline.push(parsed.value)
              afterOnlineEvents.push({
                kind: 'auth',
                socketId: id,
                token: parsed.value,
              })
            }
          }
        }
        server.send(message)
      })
      server.onMessage((message) => {
        if (isCut()) return
        let releaseAfterForward = false
        if (
          afterOnline &&
          typeof message === 'string' &&
          message.includes('"AuthError"')
        ) {
          const parsed = JSON.parse(message) as {
            type?: string
            error?: string
          }
          if (parsed.type === 'AuthError') {
            afterOnlineEvents.push({
              kind: 'error',
              socketId: id,
              error: parsed.error ?? '',
            })
            releaseAfterForward = holdPostOnlineRefresh
          }
        }
        ws.send(message)
        if (releaseAfterForward) releasePostOnlineRefresh()
      })
      server.onClose((code, reason) => {
        // Hold server-initiated closes while offline so the test drops the
        // socket deterministically after shortToken expires.
        if (isCut()) return
        void ws.close({ code, reason })
      })
    })

    let shortToken = ''
    await page.route('**/api/action', async (route) => {
      const request = route.request()
      if (!isRefresh(request.url(), request.postData())) return route.continue()
      if (blockRefresh) return route.abort('failed')
      if (!shortToken) {
        const response = await route.fetch()
        const json = (await response.json()) as {
          status?: string
          value?: { tokens?: { token?: string; refreshToken?: string } }
        }
        const realToken = json.value?.tokens?.token
        if (typeof realToken === 'string') {
          shortToken = resigned(realToken, 5, 0)
          json.value!.tokens!.token = shortToken
          // Block any immediate proactive refresh before shortToken expires.
          blockRefresh = true
          return route.fulfill({ response, json })
        }
        return route.fulfill({ response })
      }
      if (holdPostOnlineRefresh) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            releasePostOnlineRefresh()
            resolve()
          }, 3_000)
          heldRefreshResolvers.push(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      return route.continue()
    })

    try {
      await page.goto('/dashboard/stats')
      await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({
        timeout: 15_000,
      })
      await expect
        .poll(() => shortToken !== '' && sentAuthTokens.includes(shortToken), {
          timeout: 15_000,
        })
        .toBe(true)

      // Go offline while shortToken expires and sessionClock masks private
      // views, then close the socket so Convex enters `disconnected` with a
      // scheduled reconnect before `online` fires.
      offlineWs = true
      cutUpToSocket = socketCount
      await expect(PROTECTED[0]!.signedIn(page)).toBeHidden({ timeout: 25_000 })

      let reconnectLogged = false
      const onConsole = (msg: ConsoleMessage) => {
        if (msg.text().includes('Attempting reconnect in'))
          reconnectLogged = true
      }
      page.on('console', onConsole)
      try {
        await firstConnection.ws!.close({ code: 1005 })
        void firstConnection.server?.close()
        await expect.poll(() => reconnectLogged, { timeout: 10_000 }).toBe(true)
      } finally {
        page.off('console', onConsole)
      }

      expect(
        await page.evaluate(() =>
          localStorage.getItem('quilltip:shell:signed-in')
        )
      ).toBe('1')
      await expect(PROTECTED[0]!.signedIn(page)).toBeHidden()

      const socketsBeforeOnline = socketCount
      afterOnline = true
      offlineWs = false
      blockRefresh = false
      holdPostOnlineRefresh = true
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({
        timeout: 20_000,
      })
      expect(await loadsOf(page)).toBe(1)
      expect(
        await page.evaluate(() =>
          localStorage.getItem('quilltip:shell:signed-in')
        )
      ).toBe('1')
      expect(
        socketCount,
        'closed offline socket opened a fresh WebSocket on online'
      ).toBeGreaterThan(socketsBeforeOnline)

      const isFreshToken = (token: string) =>
        token !== shortToken && claimsOf(token).exp > Date.now() / 1000 + 60
      const firstFreshIndex = afterOnlineEvents.findIndex(
        (event) => event.kind === 'auth' && isFreshToken(event.token)
      )
      expect(
        firstFreshIndex,
        'freshly refreshed token reached the server'
      ).toBeGreaterThanOrEqual(0)

      const errorIndices = afterOnlineEvents
        .map((event, index) => (event.kind === 'error' ? index : -1))
        .filter((index) => index >= 0)
      expect(
        errorIndices.length,
        'at most one Authenticate refused after online'
      ).toBeLessThanOrEqual(1)
      for (const index of errorIndices) {
        const err = afterOnlineEvents[index]!
        const authBeforeError = afterOnlineEvents
          .slice(0, index)
          .filter(
            (event): event is Extract<AuthEvent, { kind: 'auth' }> =>
              event.kind === 'auth' && event.socketId === err.socketId
          )
        // Booleans, so a failure prints no token in the job log.
        expect(
          authBeforeError.length === 1 &&
            authBeforeError[0]!.token === shortToken,
          'refused Authenticate carried only the old expired token'
        ).toBe(true)
      }
      const errorsAfterFresh = afterOnlineEvents
        .slice(firstFreshIndex + 1)
        .filter((event) => event.kind === 'error')
      expect(
        errorsAfterFresh,
        'no AuthError after the fresh token was sent'
      ).toEqual([])

      const finalToken = await storedToken(page)
      expect(finalToken).not.toBeNull()
      expect(finalToken === shortToken).toBe(false)
      expect(claimsOf(finalToken!).exp).toBeGreaterThan(Date.now() / 1000 + 60)
      expect(
        sentAfterOnline.includes(finalToken!),
        'the stored fresh token is the one that reached the server'
      ).toBe(true)
    } finally {
      releasePostOnlineRefresh()
    }
  })
})

// The token still has most of its hour, so the backend takes it. Only the
// request for a new one finds that the session is gone, which is why a page
// that starts with a stored token asks at once.
test('a session ended on another device is signed out on the next load', async ({
  page,
  context,
}) => {
  const refreshes = countRefreshes(context)
  await page.goto(loginUrl('/dashboard/stats'))
  await signIn(page)
  await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
  await expect.poll(refreshes).toBeGreaterThan(0)
  const token = await storedToken(page)
  expect(token).not.toBeNull()
  // The other device: the same session, signed out with the backend.
  const elsewhere = new ConvexHttpClient(CONVEX_URL!)
  elsewhere.setAuth(token!)
  await elsewhere.action(api.auth.signOut, {})
  await page.reload()
  await expect(signInButton(page)).toBeVisible({ timeout: PROMPT_MS })
  // The page may load itself again now that its session is gone: a read that
  // this load interrupts is made again.
  await expect
    .poll(() => storedToken(page).catch(() => 'read interrupted'))
    .toBeNull()
})

/** How long the sign-out's own load of /signin is held (#608). */
const SIGN_OUT_NAVIGATION_HOLD_MS = 3_000

test('a sign-out whose navigation is slow still lands on sign in without a return path', async ({
  page,
}) => {
  await page.goto(loginUrl('/dashboard/stats'))
  await signIn(page)
  await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
  // A full load of the dashboard, so nothing of the sign-in page is cached.
  await page.goto('/dashboard/stats')
  await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
  // The sign-out, once its own steps end, loads /signin. Hold that load, so
  // the dashboard's guard can run while it is pending: the guard must not
  // send the reader anywhere.
  let held = 0
  await page.route(
    (url) =>
      (url.pathname === '/login' || url.pathname === '/signin') &&
      !url.searchParams.has('returnTo'),
    async (route) => {
      const request = route.request()
      const navigation =
        request.headers()['rsc'] === '1' || request.isNavigationRequest()
      if (navigation && held === 0) {
        held++
        await new Promise((r) => setTimeout(r, SIGN_OUT_NAVIGATION_HOLD_MS))
      }
      await route.continue()
    }
  )
  // Every navigation the sign-out makes: none may carry a return path.
  const returns: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (
      (request.isNavigationRequest() || request.headers()['rsc'] === '1') &&
      url.searchParams.has('returnTo')
    )
      returns.push(`${url.pathname}${url.search}`)
  })
  await page.getByRole('button', { name: 'Open navigation menu' }).click()
  await page
    .getByRole('dialog', { name: 'Find your way' })
    .getByRole('button', { name: 'Sign out', exact: true })
    .click()
  // Until sign in loads, the page is covered: nothing signed in shows.
  await expect(page.getByRole('status', { name: 'Signing out' })).toBeVisible()
  await expect(page).toHaveURL('/signin', {
    timeout: SIGN_OUT_NAVIGATION_HOLD_MS + 10_000,
  })
  await staysOn(page, '/signin', 2_000)
  expect(held).toBe(1)
  expect(returns).toEqual([])
  await expect(signInButton(page)).toBeVisible()
})

test('a session ended in another tab keeps the return path', async ({
  context,
}) => {
  const page = await context.newPage()
  await page.goto(loginUrl('/dashboard/stats'))
  await signIn(page)
  await expect(PROTECTED[0]!.signedIn(page)).toBeVisible({ timeout: 15_000 })
  // This tab did not sign out: its guard keeps the reader's place.
  const other = await context.newPage()
  // Sign out in the dashboard's account menu, leaving the first tab open.
  await other.goto('/dashboard/stats')
  await expect(PROTECTED[0]!.signedIn(other)).toBeVisible()
  await other.getByRole('button', { name: 'Open navigation menu' }).click()
  await other
    .getByRole('dialog', { name: 'Find your way' })
    .getByRole('button', { name: 'Sign out', exact: true })
    .click()
  await expect(other).toHaveURL('/signin')
  await expect(page).toHaveURL(loginUrl('/dashboard/stats'), {
    timeout: PROMPT_MS,
  })
})

test('someone signed in who opens sign-in goes straight back', async ({
  page,
}) => {
  await page.goto(loginUrl('/shelf'))
  await signIn(page)
  await page.waitForURL((url) => url.pathname === '/shelf')
  await page.goto(loginUrl('/pocket'))
  await page.waitForURL((url) => url.pathname === '/pocket', {
    timeout: PROMPT_MS,
  })
  // Replaced: Back goes to the page before, not to the sign-in page.
  await page.goBack()
  await expect(page).toHaveURL('/shelf')
})

test('a return path that resolves to another site goes home instead', async ({
  page,
}) => {
  await page.goto(loginUrl('/shelf'))
  await signIn(page)
  await page.waitForURL((url) => url.pathname === '/shelf')
  const origin = new URL(page.url()).origin
  // Each resolves, once the browser removes its dot segments, to
  // "//evil.example": signed in, /signin would leave at once.
  for (const returnTo of [
    '/..//evil.example/x',
    '/%2e%2e//evil.example/x',
    '/a/..//evil.example',
    // A fragment changes none of that.
    '/..//evil.example/x#frag',
  ]) {
    await page.goto(loginUrl(returnTo))
    await page.waitForURL((url) => url.pathname === '/', {
      timeout: PROMPT_MS,
    })
    expect(new URL(page.url()).origin, returnTo).toBe(origin)
  }
})

test('a sign-in in another tab is picked up without a reload', async ({
  context,
}) => {
  const page = await context.newPage()
  await page.goto('/shelf')
  const item = page.locator('[data-balance]:visible').first()
  await expect(item).toHaveAccessibleName(/Sign in/)
  const other = await context.newPage()
  await other.goto(loginUrl('/shelf'))
  await signIn(other)
  await other.waitForURL((url) => url.pathname === '/shelf')
  await expect(item).toHaveAccessibleName(/^Balance/, { timeout: PROMPT_MS })
})

test('on the sign-in page, a stored token the backend rejects shows the form', async ({
  page,
}) => {
  const namespace = CONVEX_URL!.replace(/[^a-zA-Z0-9]/g, '')
  await page.addInitScript((key) => {
    localStorage.setItem(key, 'not-a-token-this-backend-issued')
  }, `__convexAuthJWT_${namespace}`)
  await page.goto(loginUrl('/pocket'))
  await expect(page.getByLabel('Email')).toBeVisible({ timeout: PROMPT_MS })
  await expect(page).toHaveURL(loginUrl('/pocket'))
})

test('You, signed out, signs in over the page and shows the account', async ({
  page,
}) => {
  await slowAuthConfirmation(page)
  // The older settings page redirects to You.
  await page.goto('/settings')
  await expect(page).toHaveURL('/you')
  await expect(page.getByText('Sign in to see your account.')).toBeVisible()
  await page.getByRole('link', { name: 'Sign in' }).click()
  const sheet = page.getByRole('dialog', { name: 'Sign in to Quilltip' })
  await sheet.getByLabel('Email').fill(account.email)
  await sheet.getByLabel('Password', { exact: true }).fill(account.password)
  await sheet.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(sheet).toBeHidden({ timeout: 15_000 })
  await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible()
  await staysOn(page, '/you', CONFIRMATION_DELAY_MS + 1_000)
})

test.describe('no page ever asks "Leave page?"', () => {
  /** Fails the test on any dialog: "Leave page?" is a dialog too. */
  const noDialogs = (page: Page) => {
    const seen: string[] = []
    page.on('dialog', (dialog) => {
      seen.push(`${dialog.type()}: ${dialog.message()}`)
      void dialog.dismiss().catch(() => {})
    })
    return seen
  }

  // The auth library asks "Leave page?" while it refreshes a token. The
  // sign-in page started signed out, so it keeps the token of the sign-in
  // and asks for no other. A page of the shell is reached inside the app,
  // with no unload at all; a legacy page is a full page load.
  for (const { back, legacy } of [
    { back: '/pocket', legacy: false },
    { back: '/dashboard/stats', legacy: true },
  ])
    test(`signing in on /signin and going back to ${back}, five times`, async ({
      browser,
    }) => {
      // Also measures how long /signin waits between the sign-in's answer
      // reaching the page and a full page load (a bound of 2 s; logged).
      const waits: number[] = []
      for (let run = 0; run < 5; run++) {
        const context = await browser.newContext()
        const page = await context.newPage()
        const seen = noDialogs(page)
        let answered = 0
        // What the page asks of the backend after the sign-in's answer, by
        // name: writes over the socket, and the auth library's token
        // refresh (an HTTP action), with its start and end; and when the
        // page itself unloads.
        const after: string[] = []
        const at = () => (answered ? `${Date.now() - answered} ms` : 'before')
        page.on('websocket', (socket) => {
          socket.on('framereceived', ({ payload }) => {
            if (
              !answered &&
              typeof payload === 'string' &&
              payload.includes('"ActionResponse"') &&
              payload.includes('"success":true')
            )
              answered = Date.now()
          })
          socket.on('framesent', ({ payload }) => {
            if (!answered || typeof payload !== 'string') return
            const write =
              /"type":"(Mutation|Action)".*?"udfPath":"([^"]+)"/.exec(payload)
            if (write) after.push(`${write[1]} ${write[2]} at ${at()}`)
          })
        })
        const isRefresh = (request: {
          url(): string
          postData(): string | null
        }) =>
          request.url().includes('/api/action') &&
          (request.postData() ?? '').includes('refreshToken')
        // Refreshes on the sign-in page itself (before it unloads), and
        // whether one was running when the full page load began.
        let unloaded = 0
        let running = 0
        let refreshed = 0
        let runningAtUnload = false
        page.on('request', (request) => {
          if (answered && !unloaded && isRefresh(request)) {
            running += 1
            refreshed += 1
            after.push(`token refresh started at ${at()}`)
          }
          if (
            !unloaded &&
            request.isNavigationRequest() &&
            new URL(request.url()).pathname === back
          ) {
            unloaded = Date.now()
            runningAtUnload = running > 0
            after.push(`full page load at ${at()}`)
          }
        })
        page.on('requestfinished', (request) => {
          if (answered && !unloaded && isRefresh(request)) {
            running -= 1
            after.push(`token refresh ended at ${at()}`)
          }
        })
        await page.goto(loginUrl(back))
        await signIn(page)
        await page.waitForURL((url) => url.pathname === back)
        await page.waitForTimeout(1_000)
        console.log(
          `${test.info().project.name} ${back} run ${run + 1}: ${after.join('; ')}`
        )
        expect(seen).toEqual([])
        expect(refreshed, 'refreshes on the page of the sign-in').toBe(0)
        if (legacy) {
          expect(unloaded, 'a full page load').toBeGreaterThan(0)
          expect(runningAtUnload, 'a refresh running at the unload').toBe(false)
          if (answered) waits.push(unloaded - answered)
        } else {
          expect(unloaded, 'no full page load').toBe(0)
        }
        await context.close()
      }
      if (legacy) {
        const sorted = [...waits].sort((a, b) => a - b)
        console.log(
          `sign-in answer to full page load (ms), ${test.info().project.name}: ${sorted.join(', ')}; median ${sorted[Math.floor(sorted.length / 2)]}, worst ${sorted.at(-1)}`
        )
        expect(waits.length).toBe(5)
      }
    })

  test('creating an account on /signin and going back', async ({ page }) => {
    const seen = noDialogs(page)
    await page.goto(
      `/signin?mode=create&returnTo=${encodeURIComponent('/pocket')}`
    )
    await page
      .getByLabel('Email')
      .fill(`new-${Date.now().toString(36)}@example.test`)
    await page
      .getByLabel('Password', { exact: true })
      .fill('a new passphrase for this run')
    await page.getByRole('button', { name: 'Create account' }).click()
    await page.waitForURL((url) => url.pathname === '/pocket')
    await page.waitForTimeout(1_000)
    expect(seen).toEqual([])
  })

  test('asking for a reset code and leaving the reset page', async ({
    page,
  }) => {
    const seen = noDialogs(page)
    await page.goto('/signin/reset')
    await page.getByLabel('Email', { exact: true }).fill(account.email)
    await page.getByRole('button', { name: 'Send a code' }).click()
    await page.waitForTimeout(500)
    await page.goto('/signin')
    await page.waitForTimeout(500)
    expect(seen).toEqual([])
  })
})

/**
 * Waits until nothing on the page is moving. The Publish sheet slides in
 * and moves again as its content changes, and a press made while it moves
 * can land beside the button, where it does nothing.
 */
const stillPage = (page: Page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Infinity
        )
        .map((animation) => animation.finished.catch(() => undefined))
    )
  )

/**
 * The sheet's way to the email sign-up: where passkeys can be made here
 * (this backend opens them), the passkey leads and email is "Use email
 * instead"; elsewhere it is Publish itself.
 */
async function emailPublish(sheet: Locator) {
  const email = sheet
    .getByRole('button', { name: 'Use email instead', exact: true })
    .or(sheet.getByRole('button', { name: 'Publish', exact: true }))
  await expect(email).toBeVisible()
  return email
}

test.describe('a newcomer publishes with one press, with real sign-up', () => {
  test('signed out: a name and a link, Publish, a new account: Published, with no second press', async ({
    page,
  }) => {
    const stamp = Date.now().toString(36)
    const handle = `noor_${stamp}`
    // The account's calls this page sends, by name (Convex's socket).
    const sent: string[] = []
    page.on('websocket', (socket) =>
      socket.on('framesent', ({ payload }) => {
        const text = typeof payload === 'string' ? payload : payload.toString()
        const name = /"udfPath":"([^"]+)"/.exec(text)?.[1]
        if (name) sent.push(name)
      })
    )
    // Write opens at /write/new and gives the draft its own address in
    // place; the press is kept with that address.
    await page.goto('/write/new')
    const body = page.locator('.ProseMirror')
    await expect(body).toBeVisible()
    await expect(page).toHaveURL(/\/write\/l-[0-9a-f-]{36}$/)
    await page.getByLabel('Title').fill('The shelf')
    await body.click()
    await page.keyboard.type('Written signed out. Then published.')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish', exact: true })
    const name = sheet.getByLabel('Name')
    await expect(name).toBeVisible()
    await stillPage(page)
    await name.fill('Noor Haddad')
    await expect(name).toHaveValue('Noor Haddad')
    await sheet.getByLabel('Your link').fill(handle)
    // Publish waits for the link's check, as the person does, and for the
    // sheet to stop moving.
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    await stillPage(page)
    await (await emailPublish(sheet)).click()
    // The sign-in sheet, on making an account: the real form.
    const signIn = page.getByRole('dialog').filter({
      has: page.getByRole('button', { name: 'Create account' }),
    })
    // The sheet says what creating the account does, with the name and the
    // link, before the press.
    await expect(
      signIn.getByText(
        new RegExp(
          `^Creating your account publishes this draft as Noor Haddad, at \\S+/${handle}\\.$`
        )
      )
    ).toBeVisible()
    await expect(
      signIn.getByRole('button', {
        name: 'Create account and publish',
        exact: true,
      })
    ).toBeVisible()
    await signIn.getByLabel('Email').fill(`new-${stamp}@example.test`)
    await signIn
      .getByLabel('Password', { exact: true })
      .fill('a new passphrase for this run')
    await signIn.getByRole('button', { name: 'Create account' }).click()
    // No second press: the Publish sheet comes back with the name and the
    // link, saves them and publishes.
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible({
      timeout: 20_000,
    })
    // The name and link went through the account's own check, once, and
    // the article was published once.
    const count = (name: string) => sent.filter((n) => n === name).length
    expect(count('handles:keepFirstProfile')).toBe(1)
    expect(count('write:publish')).toBe(1)
    expect(count('users:updateProfile')).toBe(0)
    // A tap on what took the place of Publish waits for the sheet to
    // settle, as every such tap does.
    await page.waitForTimeout(600)
    await sheet.getByRole('button', { name: 'Go to your article' }).click()
    await expect(page).toHaveURL(new RegExp(`/${handle}/`))
    // The byline's link: the header's title names the writer too, and is
    // hidden until the page is scrolled.
    await expect(
      page.getByRole('link', { name: 'Noor Haddad', exact: true }).first()
    ).toBeVisible()
    // One article, under the link chosen.
    await page.goto(`/${handle}`)
    await expect(page.getByRole('link', { name: /The shelf/ })).toHaveCount(1)
  })
  test('signed out: a name and a link, Publish, then an existing account signs in: nothing is saved or published until a press', async ({
    page,
  }) => {
    const stamp = Date.now().toString(36)
    const sent: string[] = []
    page.on('websocket', (socket) =>
      socket.on('framesent', ({ payload }) => {
        const text = typeof payload === 'string' ? payload : payload.toString()
        const name = /"udfPath":"([^"]+)"/.exec(text)?.[1]
        if (name) sent.push(name)
      })
    )
    await page.goto('/write/new')
    const body = page.locator('.ProseMirror')
    await expect(body).toBeVisible()
    await expect(page).toHaveURL(/\/write\/l-[0-9a-f-]{36}$/)
    await page.getByLabel('Title').fill('Not yet')
    await body.click()
    await page.keyboard.type('Written signed out. Kept for a press.')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish', exact: true })
    const name = sheet.getByLabel('Name')
    await expect(name).toBeVisible()
    await stillPage(page)
    await name.fill('Noor Haddad')
    await expect(name).toHaveValue('Noor Haddad')
    await sheet.getByLabel('Your link').fill(`noor_${stamp}`)
    // Publish waits for the link's check, as the person does, and for the
    // sheet to stop moving.
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    await stillPage(page)
    await (await emailPublish(sheet)).click()
    const signIn = page.getByRole('dialog').filter({
      has: page.getByLabel('Email'),
    })
    await signIn.getByRole('button', { name: 'I have an account' }).click()
    // Signing in says only that it leads to Publish.
    await expect(
      signIn.getByText('Sign in to publish. Your draft stays where it is.')
    ).toBeVisible()
    await signIn.getByLabel('Email').fill(account.email)
    await signIn.getByLabel('Password', { exact: true }).fill(account.password)
    await signIn.getByRole('button', { name: 'Sign in', exact: true }).click()
    // The Publish sheet comes back over the draft, and waits for a press.
    await expect(sheet).toBeVisible({ timeout: 20_000 })
    await expect(signIn).toHaveCount(0)
    await page.waitForTimeout(3_000)
    const count = (name: string) => sent.filter((n) => n === name).length
    expect(count('handles:keepFirstProfile')).toBe(0)
    expect(count('write:publish')).toBe(0)
    await expect(sheet.getByText('Published', { exact: true })).toHaveCount(0)
  })
})

// Capture only this page's sign-in responses. Never include the arguments,
// response body or console contents in assertions printed on failure.
function watchSignIn(page: Page) {
  const consoleLines: string[] = []
  page.on('console', (m) => {
    if (m.text().includes('[CONVEX A(auth:signIn)]'))
      consoleLines.push(
        m.text().replace(/Request ID: [a-z0-9-]+/gi, 'Request ID: omitted')
      )
  })
  const received: {
    success: boolean
    result: unknown
    errorData?: unknown
    logLines: string[]
  }[] = []
  page.on('websocket', (socket) => {
    const ids = new Set<number>()
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('auth:signIn'))
        return
      const msg = JSON.parse(payload)
      if (msg.type === 'Action' && msg.udfPath === 'auth:signIn')
        ids.add(msg.requestId)
    })
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('ActionResponse'))
        return
      const msg = JSON.parse(payload)
      if (msg.type === 'ActionResponse' && ids.delete(msg.requestId))
        received.push({
          success: msg.success,
          result:
            typeof msg.result === 'string'
              ? msg.result.replace(
                  /Request ID: [a-z0-9-]+/gi,
                  'Request ID: omitted'
                )
              : msg.result,
          errorData: msg.errorData,
          logLines: msg.logLines,
        })
    })
  })
  return { consoleLines, received }
}

test('password refusals have the same browser console and response', async ({
  page,
}) => {
  const url = new URL(CONVEX_URL!)
  if (!['127.0.0.1', 'localhost'].includes(url.hostname))
    throw new Error('Local backend required')
  const client = new ConvexHttpClient(url.origin, { logger: false })
  const email = crypto.randomUUID() + '@example.test'
  const password = crypto.randomUUID()
  const wrong = password + '-wrong'
  const created = await client.action(api.auth.signIn, {
    provider: 'password',
    params: { flow: 'signUp', email, password },
  })
  expect(!!created.tokens).toBe(true)
  const { consoleLines, received } = watchSignIn(page)
  async function refusal(address: string, value: string) {
    await page.goto('/signin')
    consoleLines.length = 0
    received.length = 0
    await page.getByLabel('Email', { exact: true }).fill(address)
    await page.getByLabel('Password', { exact: true }).fill(value)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByText(AUTH_MESSAGES.wrongPassword)).toBeVisible()
    expect(received.length).toBe(1)
    expect(received[0]?.success).toBe(false)
    expect(received[0]?.errorData === 'INVALID_CREDENTIALS').toBe(true)
    return {
      console: JSON.stringify(consoleLines),
      response: JSON.stringify(received[0]),
    }
  }
  const unknown = await refusal(crypto.randomUUID() + '@example.test', wrong)
  const known = await refusal(email, wrong)
  // The first wrong password spent one attempt. Fill the nine remaining
  // slots on this fixture only, then submit its correct password once.
  for (let i = 1; i < 10; i++) {
    await expect(
      client.action(api.auth.signIn, {
        provider: 'password',
        params: { flow: 'signIn', email, password: wrong },
      })
    ).rejects.toMatchObject({ data: 'INVALID_CREDENTIALS' })
  }
  const limited = await refusal(email, password)
  for (const other of [known, limited]) {
    expect(other.console === unknown.console, 'same console').toBe(true)
    expect(other.response === unknown.response, 'same response').toBe(true)
  }
})

// Compare the exact server log lines forwarded to the browser's logger.
// Keep the contents out of test reports even on a mismatch. The runner has
// no mail credentials, so also accept the shared unavailable-mail response.
test('reset requests and refused codes give both readers the same browser logs', async ({
  page,
}) => {
  const { consoleLines, received } = watchSignIn(page)
  const unknown = 'absent-' + crypto.randomUUID() + '@example.test'
  for (const verify of [true, false]) {
    received.length = 0
    const captures: string[][] = []
    for (const email of [account.email, unknown]) {
      consoleLines.length = 0
      await page.goto(verify ? '/signin/reset#code=00000000' : '/signin/reset')
      await page.getByLabel('Email', { exact: true }).fill(email)
      if (verify) {
        await page.getByLabel('New password').fill('Synthetic test password')
        // The link swaps the initial request form for the code form.
        // An address filled before that swap must survive it.
        await expect(page.getByLabel('Email', { exact: true })).toHaveValue(
          email
        )
        await page.getByRole('button', { name: 'Change password' }).click()
        await expect(page.getByText(/That code didn’t work/)).toBeVisible()
      } else {
        await page.getByRole('button', { name: 'Send a code' }).click()
        await expect(
          page
            .getByText('Check your email')
            .or(page.getByText(/no code was sent/))
        ).toBeVisible()
      }
      captures.push([...consoleLines])
    }
    // Errors include a different request ID on each invocation. Compare
    // without printing the console or the action's arguments on failure.
    expect(JSON.stringify(captures[0]) === JSON.stringify(captures[1])).toBe(
      true
    )
    expect(received.length).toBe(2)
    expect(received.every((entry) => Array.isArray(entry.logLines))).toBe(true)
    expect(
      JSON.stringify(received[0]?.logLines) ===
        JSON.stringify(received[1]?.logLines)
    ).toBe(true)
  }
})
