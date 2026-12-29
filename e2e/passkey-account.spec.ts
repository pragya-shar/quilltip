/**
 * A passkey account, end to end, against a local Convex backend with real
 * Convex Auth (`bun run test:e2e:auth`, scripts/auth-e2e/run.ts). The
 * authenticator is virtual: Chrome DevTools' in Chromium, Playwright's
 * `credentials` in WebKit. Neither shows the platform's own sheet, so the
 * system prompts themselves are checked on a phone, not here.
 *
 * WebAuthn needs a relying party name, so the pages are opened on
 * `localhost` (an IP address cannot be one).
 */
import { randomBytes } from 'crypto'
import {
  expect,
  type BrowserContext,
  type Page,
  type Route,
} from '@playwright/test'
import { BACKEND_TIMED_OUT, withinBackendTime } from './auth/backendTime'
import { test } from './auth/test'
import { ConvexHttpClient } from 'convex/browser'
import { api } from '../convex/_generated/api'
import { createCredential } from '../scripts/passkey/authenticator'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'

const CONVEX_URL = process.env.AUTH_E2E_CONVEX_URL

test.skip(!CONVEX_URL, 'Needs the local backend: bun run test:e2e:auth')

/** The suite's base URL with `localhost` for its host. */
function onLocalhost(path: string): string {
  const base = new URL(test.info().project.use.baseURL ?? 'http://127.0.0.1')
  base.hostname = 'localhost'
  return new URL(path, base).toString()
}

type Authenticator = {
  credentialIds(): Promise<string[]>
  /** Every credential with its private key (a synced passkey). */
  exportAll(): Promise<unknown[]>
  importAll(credentials: unknown[]): Promise<void>
  clear(): Promise<void>
  /** The next ceremony fails (the person cancels the system sheet). */
  refuseNext(): Promise<void>
}

async function cdpAuthenticator(
  context: BrowserContext,
  page: Page
): Promise<Authenticator> {
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send(
    'WebAuthn.addVirtualAuthenticator',
    {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    }
  )
  const list = async () =>
    (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials
  return {
    async credentialIds() {
      return (await list()).map((c) =>
        Buffer.from(c.credentialId, 'base64').toString('base64url')
      )
    },
    exportAll: list,
    async clear() {
      await cdp.send('WebAuthn.clearCredentials', { authenticatorId })
    },
    async importAll(credentials) {
      for (const credential of credentials) {
        await cdp.send('WebAuthn.addCredential', {
          authenticatorId,
          credential: credential as never,
        })
      }
    },
    async refuseNext() {
      await cdp.send('WebAuthn.setUserVerified', {
        authenticatorId,
        isUserVerified: false,
      })
    },
  }
}

async function playwrightAuthenticator(
  context: BrowserContext
): Promise<Authenticator> {
  await context.credentials.install()
  async function clear() {
    for (const c of await context.credentials.get()) {
      await context.credentials.delete(c.id)
    }
  }
  return {
    async credentialIds() {
      return (await context.credentials.get()).map((c) => c.id)
    },
    exportAll: () => context.credentials.get(),
    async importAll(credentials) {
      for (const c of credentials as Awaited<
        ReturnType<BrowserContext['credentials']['get']>
      >) {
        await context.credentials.create(c.rpId, {
          id: c.id,
          userHandle: c.userHandle,
          privateKey: c.privateKey,
          publicKey: c.publicKey,
          signCount: c.signCount,
        })
      }
    },
    clear,
    // Without a credential WebKit returns the same error as cancellation.
    refuseNext: clear,
  }
}

function authenticatorFor(
  browserName: string,
  context: BrowserContext,
  page: Page
) {
  return browserName === 'chromium'
    ? cdpAuthenticator(context, page)
    : playwrightAuthenticator(context)
}

/** The session token Convex Auth keeps for this page. */
async function tokenOf(page: Page): Promise<string> {
  const token = await page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!
      if (key.startsWith('__convexAuthJWT')) return localStorage.getItem(key)
    }
    return null
  })
  expect(token, 'a session token after sign-in').toBeTruthy()
  return token!
}

async function myPasskey(page: Page) {
  const client = new ConvexHttpClient(CONVEX_URL!)
  client.setAuth(await tokenOf(page))
  return client.query(api.passkeys.myPasskey, {})
}

async function openSignIn(page: Page, mode: 'create' | 'sign-in') {
  await page.goto(
    onLocalhost(
      `/signin?returnTo=${encodeURIComponent('/terms')}${mode === 'create' ? '&mode=create' : ''}`
    )
  )
  await expect(page.getByLabel('Email')).toBeVisible()
  // The passkey code and its challenge load once the page is signed out;
  // the button is busy until then. A ready press opens the sheet at once.
  await page.waitForLoadState('networkidle')
  const button = page.getByRole('button', { name: 'Sign in with a passkey' })
  if (mode === 'sign-in') {
    await expect(button).not.toHaveAttribute('data-loading')
  }
  return button
}

/**
 * Creates a passkey account the way the newcomer's start sheet does: a
 * registration challenge, `navigator.credentials.create` on the page (the
 * virtual authenticator answers), then Convex Auth's `signIn('passkey')`
 * with flow `register`. Returns the new session's token.
 */
async function createAccountOnPage(page: Page): Promise<string> {
  await page.goto(onLocalhost('/terms'))
  const client = new ConvexHttpClient(CONVEX_URL!)
  // A new challenge on each try. The ceremony and the sign-in after it are
  // made once: a second would make a second passkey.
  const begun = await withinBackendTime(() =>
    client.mutation(api.passkeys.beginRegistration, {
      origin: new URL(page.url()).origin,
    })
  )
  const response = await page.evaluate(async (options) => {
    const bytes = (s: string) =>
      Uint8Array.from(
        atob(
          s.replace(/-/g, '+').replace(/_/g, '/') +
            '==='.slice((s.length + 3) % 4)
        ),
        (c) => c.charCodeAt(0)
      )
    const text = (b: ArrayBuffer) =>
      btoa(String.fromCharCode(...new Uint8Array(b)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
    const credential = (await navigator.credentials.create({
      publicKey: {
        ...options,
        challenge: bytes(options.challenge),
        user: { ...options.user, id: bytes(options.user.id) },
        excludeCredentials: [],
      },
    })) as PublicKeyCredential
    const r = credential.response as AuthenticatorAttestationResponse
    return {
      id: credential.id,
      rawId: text(credential.rawId),
      type: credential.type,
      clientExtensionResults: {},
      response: {
        clientDataJSON: text(r.clientDataJSON),
        attestationObject: text(r.attestationObject),
        transports: r.getTransports?.() ?? [],
      },
    }
  }, begun.options)
  const result = (await client.action(api.auth.signIn, {
    provider: 'passkey',
    params: {
      flow: 'register',
      challengeId: begun.challengeId,
      response: JSON.stringify(response),
    },
  })) as { tokens?: { token: string } | null }
  expect(result.tokens?.token, 'a session for the new account').toBeTruthy()
  return result.tokens!.token
}

async function userIdWith(token: string) {
  const client = new ConvexHttpClient(CONVEX_URL!)
  client.setAuth(token)
  return (await client.query(api.users.getCurrentUser, {}))?._id ?? null
}

/** Who this page is signed in as. */
async function userIdOn(page: Page) {
  return userIdWith(await tokenOf(page))
}

/**
 * Playwright's WebKit on Linux has no WebAuthn: it defines
 * `PublicKeyCredential` as a plain object, not a constructor. The page then
 * offers the email form alone (`lib/passkey/support.ts`), and the WebAuthn
 * library would refuse to start. So on Linux, WebKit checks that fallback,
 * and CI runs these passkey tests in WebKit on macOS, which has WebAuthn
 * (job "Playwright (local auth, WebKit passkeys)").
 */
function noWebAuthnHere(browserName: string): boolean {
  return browserName === 'webkit' && process.platform === 'linux'
}
/**
 * Counts the page's requests for a passkey challenge (`beginSignIn` or
 * `beginRegistration`, posted over plain HTTP by lib/passkey/flow.ts).
 */
function countChallengeRequests(page: Page): () => number {
  let count = 0
  page.on('request', (request) => {
    if (/passkeys:begin(SignIn|Registration)/.test(request.postData() ?? ''))
      count += 1
  })
  return () => count
}

/**
 * Counts every `navigator.credentials.create` call in the page (one call is
 * one system passkey sheet). Patches `CredentialsContainer.prototype` rather
 * than an unreferenced `navigator.credentials` wrapper, because on macOS
 * WebKit JSC GC can collect an unreferenced wrapper during page load and
 * allocate a fresh one falling back to the native prototype.
 */
async function countPasskeyCreates(page: Page) {
  await page.addInitScript(() => {
    const box = window as { passkeyCreates?: number }
    box.passkeyCreates = 0
    const existing = navigator.credentials
    if (!existing?.create) return
    const real = existing.create
    const wrapped = function (
      this: CredentialsContainer,
      options?: CredentialCreationOptions
    ) {
      box.passkeyCreates = (box.passkeyCreates ?? 0) + 1
      return real.call(this, options)
    }
    const proto = Object.getPrototypeOf(existing)
    if (proto && proto !== Object.prototype) {
      try {
        // Playwright's context.credentials.install() defines an own `create`
        // on the wrapper; remove it so calls reach the prototype wrapper
        // (which still delegates to `real`).
        if (Object.prototype.hasOwnProperty.call(existing, 'create')) {
          delete (existing as { create?: unknown }).create
        }
        Object.defineProperty(proto, 'create', {
          configurable: true,
          writable: true,
          value: wrapped,
        })
        return
      } catch {
        // Fall through to defining on the instance directly.
      }
    }
    Object.defineProperty(existing, 'create', {
      configurable: true,
      writable: true,
      value: wrapped,
    })
  })
  const count = () =>
    page.evaluate(
      () => (window as { passkeyCreates?: number }).passkeyCreates ?? -1
    )
  /** Control: a direct call must raise the count, proving the counter stayed live. */
  const assertCounterLive = async (before: number) => {
    await page.evaluate(() => navigator.credentials.create({}).catch(() => {}))
    expect(
      await count(),
      'control call reached the credentials.create counter'
    ).toBe(before + 1)
  }
  return { count, assertCounterLive }
}

const NO_WEBAUTHN =
  "Playwright's WebKit on Linux has no WebAuthn; CI runs this in WebKit on macOS"

test.describe('passkey account', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('an account made with one passkey signs in with it here and on another device', async ({
    browser,
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    const auth = await authenticatorFor(browserName, context, page)
    const token = await createAccountOnPage(page)
    const ids = await auth.credentialIds()
    expect(ids, 'exactly one passkey made').toHaveLength(1)
    const account = await userIdWith(token)
    expect(account, 'the new account').toBeTruthy()
    // The address itself is shown only once its deploy is confirmed (the
    // unit tests cover the salt and the address).

    // This device, through the form.
    const here = await openSignIn(page, 'sign-in')
    await here.click()
    await page.waitForURL(/\/terms$/, { timeout: 20_000 })
    expect(await userIdOn(page)).toBe(account)
    const mine = await myPasskey(page)
    expect(mine?.account).toBeTruthy()
    const birth = mine?.account?.birth
    // A one-key account discloses its signer only alongside the birth proof.
    expect(mine?.signer === null).toBe(!birth)
    if (birth) {
      expect(mine?.signer?.credentialId === birth.credentialId).toBe(true)
      expect(mine?.signer?.publicKey === birth.publicKey).toBe(true)
    }

    // Another device with the same (synced) passkey.
    const other = await browser.newContext({
      viewport: { width: 390, height: 844 },
    })
    try {
      const page2 = await other.newPage()
      const auth2 = await authenticatorFor(browserName, other, page2)
      await auth2.importAll(await auth.exportAll())
      const signIn = await openSignIn(page2, 'sign-in')
      await signIn.click()
      await page2.waitForURL(/\/terms$/, { timeout: 20_000 })
      expect(await userIdOn(page2)).toBe(account)
    } finally {
      await other.close()
    }
  })

  test('a refused passkey refresh signs out once and leaves another device alone', async ({
    browser,
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    test.setTimeout(90_000)
    const endpoint = new URL('/api/action', CONVEX_URL!)
    expect(['localhost', '127.0.0.1']).toContain(endpoint.hostname)
    const auth = await authenticatorFor(browserName, context, page)
    await createAccountOnPage(page)
    await (await openSignIn(page, 'sign-in')).click()
    await page.waitForURL(/\/terms$/, { timeout: 20_000 })
    const account = await userIdOn(page)
    expect(account).toBeTruthy()
    // The page loads itself again when its session has ended. A read that this
    // load interrupts answers null, and the poll asks the new page.
    const read = <T>(ask: () => Promise<T>) =>
      ask().catch((error) => {
        if (!/Execution context was destroyed/.test(String(error))) throw error
        return null
      })
    const presence = () =>
      read(() =>
        page.evaluate(
          (key) => [
            localStorage.getItem(key) !== null,
            localStorage.getItem(
              key.replace('__convexAuthJWT_', '__convexAuthRefreshToken_')
            ) !== null,
          ],
          tokenKeyHere()
        )
      )
    const sameLoad = () =>
      read(() => page.evaluate(() => '__sameLoad' in window))
    await expect.poll(presence).toEqual([true, true])

    const other = await browser.newContext()
    try {
      const peer = await other.newPage()
      const synced = await authenticatorFor(browserName, other, peer)
      await synced.importAll(await auth.exportAll())
      await (await openSignIn(peer, 'sign-in')).click()
      await peer.waitForURL(/\/terms$/, { timeout: 20_000 })
      expect(await userIdOn(peer)).toBe(account)

      // Retire just this session on the anonymous backend. No browser
      // state edits and no mocked refresh response. Conversion (all devices)
      // is tested separately in the transactional fixture.
      const sibling = await context.newPage()
      await sibling.goto(onLocalhost('/you'))
      const siblingOut = sibling.getByText('Sign in to see your account.')
      await expect(
        sibling.getByRole('button', { name: 'Sign out', exact: true })
      ).toBeVisible()
      // Let sibling's initial startup token refresh settle before signing out,
      // so the counter below measures only the post-signOut refusal.
      await sibling.waitForLoadState('networkidle')
      const client = new ConvexHttpClient(CONVEX_URL!)
      client.setAuth(await tokenOf(page))
      expect(await client.query(api.confirm.sessionIsFresh, {})).toBe(true)
      let refusals = 0
      const challenges = countChallengeRequests(page)
      const siblingChallenges = countChallengeRequests(sibling)
      const calls = sentCalls(page)
      await context.route(endpoint.href, async (route) => {
        const request = route.request()
        const body = request.postData() ?? ''
        if (
          request.method() === 'POST' &&
          body.includes('auth:signIn') &&
          body.includes('refreshToken')
        )
          refusals++
        await route.continue()
      })
      await page.evaluate(() => {
        Object.assign(window, { __sameLoad: true })
      })
      await client.action(api.auth.signOut, {})
      await expect(
        client.query(api.confirm.sessionIsFresh, {})
      ).rejects.toThrow('SESSION_RETIRED')
      // Wait for the live session-end refresh to settle before navigating
      // `page` away from /terms so the navigation cannot abort an in-flight
      // refresh mid-lock.
      await expect.poll(() => refusals).toBe(1)
      await expect(siblingOut).toBeVisible()
      // Its own load must be in before the next address is opened.
      await expect.poll(sameLoad, { timeout: 15_000 }).toBe(false)
      await page.waitForLoadState()
      await expect.poll(presence).toEqual([false, false])
      await page.goto(onLocalhost('/you'))
      const signedOut = page.getByText('Sign in to see your account.')
      await expect(signedOut).toBeVisible()
      expect(siblingChallenges()).toBe(0)
      await page.reload({ waitUntil: 'networkidle' })
      await expect(signedOut).toBeVisible()
      expect(refusals).toBe(1)
      expect(challenges()).toBe(0)
      expect(calls('write:publish')).toBe(0)
      await peer.reload({ waitUntil: 'networkidle' })
      expect(await userIdOn(peer)).toBe(account)

      await context.unroute(endpoint.href)
      // These virtual devices copy rather than sync credentials. Bring the
      // same credential's sign counter back from its most recent use.
      const ids = await auth.credentialIds()
      expect(await synced.credentialIds()).toEqual(ids)
      await auth.clear()
      await auth.importAll(await synced.exportAll())
      expect(await auth.credentialIds()).toEqual(ids)
      await (await openSignIn(page, 'sign-in')).click()
      await page.waitForURL(/\/terms$/, { timeout: 20_000 })
      expect(await userIdOn(page)).toBe(account)
    } finally {
      await other.close()
    }
  })

  test('a generic refresh error does not retire a passkey session', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    const endpoint = new URL('/api/action', CONVEX_URL!)
    expect(['localhost', '127.0.0.1']).toContain(endpoint.hostname)
    await authenticatorFor(browserName, context, page)
    await createAccountOnPage(page)
    await (await openSignIn(page, 'sign-in')).click()
    await page.waitForURL(/\/terms$/, { timeout: 20_000 })
    const account = await userIdOn(page)
    expect(account).toBeTruthy()
    let refusals = 0
    await page.route(endpoint.href, async (route) => {
      const request = route.request()
      const body = request.postData() ?? ''
      if (
        request.method() !== 'POST' ||
        !body.includes('auth:signIn') ||
        !body.includes('refreshToken')
      )
        return route.continue()
      refusals++
      await route.fulfill({
        status: 560,
        headers: { 'access-control-allow-origin': '*' },
        json: {
          status: 'error',
          errorMessage: 'SIGN_IN_AGAIN',
          errorData: 'SIGN_IN_AGAIN',
          logLines: [],
        },
      })
    })
    await page.goto(onLocalhost('/you'), { waitUntil: 'networkidle' })
    expect(refusals).toBe(1)
    expect(await userIdOn(page)).toBe(account)
    expect(
      await page.evaluate(
        (key) =>
          !!localStorage.getItem(
            key.replace('__convexAuthJWT_', '__convexAuthRefreshToken_')
          ),
        tokenKeyHere()
      )
    ).toBe(true)
    await page.unroute(endpoint.href)
    await page.reload({ waitUntil: 'networkidle' })
    expect(await userIdOn(page)).toBe(account)
  })

  test('a passkey sign-in marks the kept intent as its own, as a password does', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    await authenticatorFor(browserName, context, page)
    await createAccountOnPage(page)
    const signIn = await openSignIn(page, 'sign-in')
    // An intent the page kept (the sheet handed it over), still unmarked.
    await page.evaluate(() =>
      sessionStorage.setItem(
        'quilltip:sign-in-intent',
        JSON.stringify({ v: 1, savedAt: Date.now() })
      )
    )
    await signIn.click()
    await page.waitForURL(/\/terms$/, { timeout: 20_000 })
    const kept = await page.evaluate(() =>
      sessionStorage.getItem('quilltip:sign-in-intent')
    )
    expect(kept && JSON.parse(kept).signedIn).toBe(true)
  })

  test('the create form offers no passkey: the start sheet does', async ({
    page,
  }) => {
    await openSignIn(page, 'create')
    await expect(page.getByRole('button', { name: /passkey/i })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Create account' })
    ).toHaveAttribute('data-variant', 'primary')
  })

  test('a cancelled sign-in says nothing and leaves the email form', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    const auth = await authenticatorFor(browserName, context, page)
    const signIn = await openSignIn(page, 'sign-in')
    await auth.refuseNext()
    await signIn.click()
    await expect(signIn).toBeEnabled()
    await expect(page).toHaveURL(/\/signin/)
    // No notice: the person closed the sheet and knows it. (The page's
    // empty live regions are always there.)
    await expect(page.locator('.qt-signin__notice')).toHaveCount(0)
    // The email form is still there, untouched.
    await expect(page.getByLabel('Email')).toBeVisible()
  })

  async function stubInstantRefusal(
    page: Page,
    errorName: string,
    delayMs = 0
  ) {
    // Runs in both Chromium and WebKit (including Linux WebKit) by stubbing
    // WebAuthn with a rejection so the real /signin button, loader, flow,
    // and ceremony execute end to end.
    await page.addInitScript(
      ({ name, delay }: { name: string; delay: number }) => {
        if (typeof window.PublicKeyCredential !== 'function') {
          Object.defineProperty(window, 'PublicKeyCredential', {
            configurable: true,
            writable: true,
            value: function PublicKeyCredential() {},
          })
        }
        const refuse = () =>
          delay > 0
            ? new Promise((_, reject) =>
                setTimeout(
                  () => reject(new DOMException('refused', name)),
                  delay
                )
              )
            : Promise.reject(new DOMException('refused', name))
        const get = () => {
          const w = window as unknown as { __passkeyGetCalls?: number }
          w.__passkeyGetCalls = (w.__passkeyGetCalls ?? 0) + 1
          return refuse()
        }
        const create = () => refuse()
        const existing = navigator.credentials
        const proto = existing ? Object.getPrototypeOf(existing) : null
        // Patch CredentialsContainer.prototype rather than the wrapper
        // instance: on macOS WebKit, JSC GC can collect an unreferenced
        // navigator.credentials wrapper during page load and allocate a fresh
        // wrapper that falls back to the native prototype methods.
        if (proto && proto !== Object.prototype) {
          try {
            if (Object.prototype.hasOwnProperty.call(existing, 'get')) {
              delete (existing as { get?: unknown }).get
            }
            if (Object.prototype.hasOwnProperty.call(existing, 'create')) {
              delete (existing as { create?: unknown }).create
            }
            Object.defineProperty(proto, 'get', {
              configurable: true,
              writable: true,
              value: get,
            })
            Object.defineProperty(proto, 'create', {
              configurable: true,
              writable: true,
              value: create,
            })
            return
          } catch {
            // Fall through to defining navigator.credentials directly.
          }
        }
        Object.defineProperty(navigator, 'credentials', {
          configurable: true,
          value: { get, create },
        })
      },
      { name: errorName, delay: delayMs }
    )
  }

  test('instant browser refusal on /signin holds the passkey button busy for PROMPT_SEEN_MS and shows the line under it without moving focus', async ({
    page,
  }) => {
    const unusedLine =
      'No passkey was used, so you are not signed in. Tap to try again, or use your email.'
    const actionTimeouts = watchActionTimeouts(page)
    await stubInstantRefusal(page, 'NotAllowedError')
    const signIn = await openSignIn(page, 'sign-in')
    await signIn.focus()
    await expect(signIn).toBeFocused()
    await page.evaluate(() => {
      const trace: { t: number; busy: boolean }[] = []
      const states: string[] = []
      Object.assign(window, { __pressTrace: trace, __pressStates: states })
      const look = () => {
        const button = Array.from(document.querySelectorAll('button')).find(
          (el) => el.textContent?.includes('Sign in with a passkey')
        )
        const busy = button?.getAttribute('aria-busy') === 'true'
        const label = busy ? 'busy' : 'idle'
        if (states.at(-1) !== label) states.push(label)
        trace.push({ t: performance.now(), busy })
        requestAnimationFrame(look)
      }
      look()
    })
    await signIn.press('Enter')
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __pressStates: string[] }).__pressStates
        )
      )
      .toEqual(['idle', 'busy', 'idle'])
    const metrics = await page.evaluate(() => {
      const w = window as unknown as {
        __passkeyGetCalls?: number
        __pressTrace: { t: number; busy: boolean }[]
      }
      const busyStart = w.__pressTrace.find((s) => s.busy)?.t ?? 0
      const idleAfter =
        w.__pressTrace.find((s) => !s.busy && s.t > busyStart)?.t ?? 0
      return {
        calls: w.__passkeyGetCalls ?? 0,
        busyMs: idleAfter - busyStart,
      }
    })
    expect(metrics.calls).toBe(1)
    expect(metrics.busyMs).toBeGreaterThanOrEqual(400)
    await expect(page).toHaveURL(/\/signin/)
    await expect(page.locator('.qt-signin__notice')).toHaveCount(0)
    await expect(page.locator('#signin-passkey-note')).toHaveText(unusedLine)
    await expect(signIn).toBeFocused()
    await expect(page.getByLabel('Email')).toBeVisible()

    // Second press clears the line under the button while busy, then restores it.
    await page.evaluate(() => {
      const states: string[] = []
      Object.assign(window, { __unusedStates: states })
      const look = () => {
        const button = Array.from(document.querySelectorAll('button')).find(
          (el) => el.textContent?.includes('Sign in with a passkey')
        )
        const busy = button?.getAttribute('aria-busy') === 'true'
        const hasNote = document.querySelector('#signin-passkey-note') !== null
        const state = `${busy ? 'busy' : 'idle'}:${hasNote ? 'note' : 'clear'}`
        if (states.at(-1) !== state) states.push(state)
        requestAnimationFrame(look)
      }
      look()
    })
    await signIn.press('Enter')
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __unusedStates: string[] }).__unusedStates
        )
      )
      .toEqual(['idle:note', 'busy:clear', 'idle:note'])
    await expect(signIn).toBeFocused()

    // Following "or use your email": typing keeps the line so fields do not
    // move under the finger; submitting clears it and leaves only the form's
    // message on a wrong password.
    await page.getByLabel('Email').fill('nobody-passkey-note@example.test')
    await page.getByLabel('Password', { exact: true }).fill('WrongPass1!')
    await expect(page.locator('#signin-passkey-note')).toHaveText(unusedLine)
    const submit = page.getByRole('button', { name: 'Sign in', exact: true })
    const wrongPassword = page.getByText(/Check your email and password\./)
    const generic = page.getByText(
      /That did not work, so you are not signed in and nothing was sent\./
    )
    const beforeTimeouts = actionTimeouts()
    await submit.click()
    await expect(page.locator('#signin-passkey-note')).toHaveCount(0)
    await expect(wrongPassword.or(generic)).toBeVisible()
    if (
      (await wrongPassword.count()) === 0 &&
      actionTimeouts() > beforeTimeouts
    ) {
      // The local backend stops a function after 1 s: bear one timeout of
      // `auth:passwordAccountId` on a slow Mac, never a real failure.
      await expect(submit).toBeEnabled()
      await submit.click()
    }
    await expect(wrongPassword).toBeVisible()
    await expect(page.locator('#signin-passkey-note')).toHaveCount(0)
  })

  test('a real passkey prompt closed by the reader on /signin stays silent under the button', async ({
    page,
  }) => {
    // 250 ms exceeds INSTANT_REFUSAL_MS: models a person seeing and dismissing
    // a real system sheet, which must stay silent.
    await stubInstantRefusal(page, 'NotAllowedError', 250)
    const signIn = await openSignIn(page, 'sign-in')
    await signIn.click()
    await expect(signIn).toHaveAttribute('aria-busy', 'true')
    await expect(signIn).not.toHaveAttribute('aria-busy')
    await expect(page.locator('#signin-passkey-note')).toHaveCount(0)
    await expect(page.locator('.qt-signin__notice')).toHaveCount(0)
  })

  test('instant NotSupportedError on /signin clears and restores the notice around a PROMPT_SEEN_MS press', async ({
    page,
  }) => {
    await stubInstantRefusal(page, 'NotSupportedError')
    const signIn = await openSignIn(page, 'sign-in')
    await signIn.click()
    await expect(page.locator('.qt-signin__notice')).toContainText(
      /cannot use passkeys/i
    )
    await expect(signIn).not.toHaveAttribute('aria-busy')

    // Second press while the notice is already on screen: the notice clears
    // while the button is drawn busy for PROMPT_SEEN_MS, then returns.
    await page.evaluate(() => {
      const trace: { t: number; state: string }[] = []
      const states: string[] = []
      Object.assign(window, { __pressTrace2: trace, __pressStates2: states })
      const look = () => {
        const button = Array.from(document.querySelectorAll('button')).find(
          (el) => el.textContent?.includes('Sign in with a passkey')
        )
        const busy = button?.getAttribute('aria-busy') === 'true'
        const hasNotice = document.querySelector('.qt-signin__notice') !== null
        const state = `${busy ? 'busy' : 'idle'}:${hasNotice ? 'notice' : 'clear'}`
        if (states.at(-1) !== state) states.push(state)
        trace.push({ t: performance.now(), state })
        requestAnimationFrame(look)
      }
      look()
    })
    await signIn.click()
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __pressStates2: string[] }).__pressStates2
        )
      )
      .toEqual(['idle:notice', 'busy:clear', 'idle:notice'])
    const metrics = await page.evaluate(() => {
      const w = window as unknown as {
        __passkeyGetCalls?: number
        __pressTrace2: { t: number; state: string }[]
      }
      const busyStart =
        w.__pressTrace2.find((s) => s.state === 'busy:clear')?.t ?? 0
      const idleAfter =
        w.__pressTrace2.find(
          (s) => s.state === 'idle:notice' && s.t > busyStart
        )?.t ?? 0
      return {
        calls: w.__passkeyGetCalls ?? 0,
        busyMs: idleAfter - busyStart,
      }
    })
    expect(metrics.calls).toBe(2)
    expect(metrics.busyMs).toBeGreaterThanOrEqual(400)
  })

  test('a failed passkey code chunk on /signin says so while the email form works, and a tap requests the file again and recovers', async ({
    page,
  }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))

    await stubInstantRefusal(page, 'NotSupportedError')

    let matchedChunkUrl: string | null = null
    let loaderRequests = 0
    let uninspected = false
    const inspected = new Map<string, boolean>()

    await page.route('**/_next/static/chunks/**', async (route) => {
      const url = route.request().url().split('?')[0]!
      let isPasskeyChunk = inspected.get(url)
      let fetched: {
        response: Awaited<ReturnType<typeof route.fetch>>
        body: string
      } | null = null

      if (isPasskeyChunk === undefined) {
        let response: Awaited<ReturnType<typeof route.fetch>> | null = null
        for (let attempt = 0; attempt < 2 && !response; attempt++) {
          try {
            response = await route.fetch()
          } catch {
            response = null
          }
        }
        if (!response) {
          uninspected = true
          await route.continue().catch(() => {})
          return
        }
        const body = await response.text()
        isPasskeyChunk = body.includes('That passkey is not recognized')
        inspected.set(url, isPasskeyChunk)
        fetched = { response, body }
      }

      if (isPasskeyChunk) {
        matchedChunkUrl = url
        loaderRequests += 1
        if (loaderRequests <= 2) {
          await route.abort('failed')
          return
        }
      }

      if (fetched) await route.fulfill(fetched)
      else await route.continue()
    })

    await page.goto(
      onLocalhost(`/signin?returnTo=${encodeURIComponent('/terms')}`)
    )

    const note = page.locator('#signin-passkey-note')
    const signIn = page.getByRole('button', { name: 'Sign in with a passkey' })
    await expect(note).toHaveText(
      'Passkeys did not load. Tap to try again, or use your email.',
      { timeout: 15_000 }
    )
    await expect(signIn).not.toHaveAttribute('aria-busy')
    await expect(signIn).not.toHaveAttribute('data-loading')
    expect(uninspected, 'every chunk was inspected').toBe(false)
    expect(
      matchedChunkUrl,
      'found the lazy passkey chunk by content'
    ).not.toBeNull()
    expect(
      loaderRequests,
      'runtime requested the failed chunk twice before giving up'
    ).toBe(2)

    // The email form still works end to end while the passkey chunk failed.
    const email = page.getByLabel('Email')
    const password = page.getByLabel('Password', { exact: true })
    const submit = page.getByRole('button', { name: 'Sign in', exact: true })
    await expect(email).toBeEditable()
    await email.fill('not-an-account@example.test')
    await password.fill('Wrong1pass!')
    await submit.click()
    await expect(page.getByText(/Check your email and password/i)).toBeVisible({
      timeout: 15_000,
    })
    await expect(note).toHaveText(
      'Passkeys did not load. Tap to try again, or use your email.'
    )

    // Let the next request through: one tap asks the network for the chunk
    // again, clears the failure line, and makes the button ready without
    // opening the passkey prompt yet.
    const requestsBeforeRetry = loaderRequests
    await signIn.click()
    await expect
      .poll(() => loaderRequests, {
        message: 'tap after load failure must ask for the chunk again',
      })
      .toBeGreaterThan(requestsBeforeRetry)
    await expect(note).toHaveCount(0)
    await expect(signIn).not.toHaveAttribute('aria-busy')
    await expect(signIn).not.toHaveAttribute('data-loading')
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __passkeyGetCalls?: number })
            .__passkeyGetCalls ?? 0
      )
    ).toBe(0)

    // The next tap opens the passkey and uses the failure copy from that
    // recovered chunk.
    await signIn.click()
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __passkeyGetCalls?: number })
              .__passkeyGetCalls ?? 0
        )
      )
      .toBe(1)
    await expect(page.locator('.qt-signin__notice')).toContainText(
      /cannot use passkeys/i
    )
    expect(errors).toEqual([])
  })

  test('the passkey button and the email fields fit a phone', async ({
    browserName,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    const challenges = countChallengeRequests(page)
    const passkey = await openSignIn(page, 'sign-in')
    // The counter sees the challenge a browser with WebAuthn asks for.
    expect(challenges()).toBeGreaterThanOrEqual(1)
    // The passkey is the one primary button; the email submit is secondary.
    await expect(passkey).toHaveAttribute('data-variant', 'primary')
    await expect(
      page.locator('.qt-signin [data-variant="primary"]')
    ).toHaveCount(1)
    await expect(page.getByText('Or with your email')).toBeVisible()
    const box = await passkey.boundingBox()
    expect(box!.height).toBeGreaterThanOrEqual(44)
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    )
    expect(overflow).toBeLessThanOrEqual(0)
    const inputSize = await page
      .getByLabel('Email')
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    expect(inputSize).toBeGreaterThanOrEqual(16)
  })

  test('someone sent from the passkeys sheet to the sign-in page is back on You with their passkey', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    await showOpenRemoval(page)
    await authenticatorFor(browserName, context, page)
    const account = await userIdWith(await createAccountOnPage(page))
    await (await openSignIn(page, 'sign-in')).click()
    await page.waitForURL(/\/terms$/, { timeout: 20_000 })

    await page.goto(onLocalhost('/you'))
    const row = page.getByRole('button', { name: /^Passkeys/ })
    await expect(row).toContainText('Finish removing a passkey')
    await stillPage(page)
    await row.click()
    const sheet = page.getByRole('dialog', { name: 'Passkeys' })
    await expect(sheet).toContainText(
      'To see or change your passkeys, sign out. Then sign in with a passkey you still have, here or on another device.'
    )
    // This screen came by itself, once the account was read: presses on it are
    // held for a second.
    await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 50)
    await stillPage(page)
    await sheet.getByRole('button', { name: 'Sign out' }).click()

    // The form that signs in, not the one that makes an account, with the
    // passkey in view beside the email.
    await page.waitForURL(
      (url) => url.pathname === '/signin' && url.search === '?returnTo=%2Fyou',
      { timeout: 20_000 }
    )
    await expect(page.getByLabel('Email')).toBeInViewport({ ratio: 1 })
    await expect(
      page.getByRole('button', { name: 'Sign in', exact: true })
    ).toBeVisible()
    const passkey = page.getByRole('button', { name: 'Sign in with a passkey' })
    await expect(passkey).toBeInViewport({ ratio: 1 })
    await expect(passkey).not.toHaveAttribute('data-loading')
    await passkey.click()

    await page.waitForURL((url) => url.pathname === '/you', { timeout: 20_000 })
    expect(await userIdOn(page)).toBe(account)
    await expect(row).toContainText('Finish removing a passkey')
  })

  test('a browser without WebAuthn gets the email form alone', async ({
    browserName,
    page,
  }) => {
    test.skip(
      !noWebAuthnHere(browserName),
      'This browser has WebAuthn; the tests above sign in with a passkey'
    )
    const challenges = countChallengeRequests(page)
    await page.goto(
      onLocalhost(`/signin?returnTo=${encodeURIComponent('/terms')}`)
    )
    expect(
      await page.evaluate(() => typeof window.PublicKeyCredential)
    ).not.toBe('function')
    await expect(page.getByLabel('Email')).toBeEditable()
    await expect(page.getByLabel('Password', { exact: true })).toBeEditable()
    await expect(
      page.getByRole('button', { name: 'Sign in', exact: true })
    ).toBeVisible()
    await expect(page.getByRole('button', { name: /passkey/i })).toHaveCount(0)
    // Signed out and settled: a browser with WebAuthn would have asked by now
    // (the test above). This one asks for no challenge it cannot use.
    await page.waitForLoadState('networkidle')
    expect(challenges()).toBe(0)
  })
})

/** Waits until nothing on the page is moving: while the Publish sheet slides
 * in, a press can land beside the button and WebKit's fill can focus a field
 * without inserting text (fill checks editable, not stable). */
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

/** Counts Convex action answers stopped by the local backend's 1 s limit. */
function watchActionTimeouts(page: Page): () => number {
  let count = 0
  page.on('websocket', (socket) =>
    socket.on('framereceived', ({ payload }) => {
      const text = typeof payload === 'string' ? payload : payload.toString()
      if (!BACKEND_TIMED_OUT.test(text)) return
      try {
        const frame = JSON.parse(text) as {
          type?: string
          success?: boolean
          result?: unknown
        }
        if (
          frame.type === 'ActionResponse' &&
          frame.success === false &&
          typeof frame.result === 'string' &&
          BACKEND_TIMED_OUT.test(frame.result)
        )
          count += 1
      } catch {
        // Non-JSON frames are not Convex action answers.
      }
    })
  )
  return () => count
}

/** The account's calls this page sends over Convex's socket, by name. */
function sentCalls(page: Page): (name: string) => number {
  const sent: string[] = []
  page.on('websocket', (socket) =>
    socket.on('framesent', ({ payload }) => {
      const text = typeof payload === 'string' ? payload : payload.toString()
      const name = /"udfPath":"([^"]+)"/.exec(text)?.[1]
      if (name) sent.push(name)
    })
  )
  return (name) => sent.filter((n) => n === name).length
}

/**
 * The server's answer to one query reaches the page as a time-out, as the
 * backend gives it when it stops a slow function. `times`: that many answers
 * from the first, until `recover`. `as`: once, on the first news from the
 * server after the page sends that mutation, a query it had answered before.
 * Installed before the page opens.
 */
async function timeOutRead(
  page: Page,
  udfPath: string,
  { times = 0, as }: { times?: number; as?: string }
): Promise<{ timedOut: () => number; recover: () => void }> {
  let left = times
  let timedOut = 0
  await page.routeWebSocket(/\/sync$/, (ws) => {
    const server = ws.connectToServer()
    const ids = new Set<number>()
    let sentAs = false
    const failed = (queryId: number) => {
      timedOut += 1
      return {
        type: 'QueryFailed',
        queryId,
        errorMessage: 'Function execution timed out (maximum duration: 1s)',
        logLines: [],
        journal: null,
      }
    }
    ws.onMessage((message) => {
      const sent = JSON.parse(String(message)) as {
        type: string
        udfPath?: string
        modifications?: { type: string; queryId: number; udfPath?: string }[]
      }
      if (sent.type === 'ModifyQuerySet')
        for (const change of sent.modifications ?? [])
          if (change.type === 'Remove') ids.delete(change.queryId)
          else if (change.udfPath === udfPath) ids.add(change.queryId)
      if (sent.type === 'Mutation' && as && sent.udfPath === as) sentAs = true
      server.send(message)
    })
    server.onMessage((message) => {
      const answer = JSON.parse(String(message)) as {
        type: string
        modifications?: { type: string; queryId: number }[]
      }
      if (answer.type !== 'Transition') return ws.send(message)
      answer.modifications = (answer.modifications ?? []).map((change) => {
        if (change.type !== 'QueryUpdated' || !ids.has(change.queryId))
          return change
        if (left <= 0) return change
        left -= 1
        return failed(change.queryId)
      })
      if (sentAs) {
        sentAs = false
        for (const id of ids)
          answer.modifications = [
            ...answer.modifications.filter((change) => change.queryId !== id),
            failed(id),
          ]
      }
      ws.send(JSON.stringify(answer))
    })
  })
  return {
    timedOut: () => timedOut,
    recover: () => {
      left = 0
    },
  }
}

/**
 * The profile says that a removal of a passkey is open. The local backend
 * deploys nothing, so no account there has passkeys to change: this one word
 * is added on its way to the page, and nothing else is.
 */
async function showOpenRemoval(page: Page) {
  await page.routeWebSocket(/\/sync$/, (ws) => {
    const server = ws.connectToServer()
    const ids = new Set<number>()
    ws.onMessage((message) => {
      const sent = JSON.parse(String(message)) as {
        type: string
        modifications?: { type: string; queryId: number; udfPath?: string }[]
      }
      if (sent.type === 'ModifyQuerySet')
        for (const change of sent.modifications ?? [])
          if (change.udfPath === 'users:getCurrentUser') ids.add(change.queryId)
      server.send(message)
    })
    server.onMessage((message) => {
      const answer = JSON.parse(String(message)) as {
        type: string
        modifications?: { type: string; queryId: number; value?: unknown }[]
      }
      for (const change of answer.modifications ?? [])
        if (
          change.type === 'QueryUpdated' &&
          ids.has(change.queryId) &&
          change.value
        )
          change.value = {
            ...change.value,
            passkeyBackup: {
              addEnabled: false,
              state: 'closed_removal',
              closedMode: 'act',
            },
          }
      ws.send(JSON.stringify(answer))
    })
  })
}

/** A signed-out draft on localhost and its Publish sheet, name and link
 * filled in and checked free; returns the sheet and its passkey primary. */
async function signedOutPublish(page: Page, title: string, handle: string) {
  await page.goto(onLocalhost('/write/new'))
  const body = page.locator('.ProseMirror')
  await expect(body).toBeVisible()
  await expect(page).toHaveURL(/\/write\/l-[0-9a-f-]{36}$/)
  await page.getByLabel('Title').fill(title)
  await body.click()
  await page.keyboard.type('Written signed out. Published with a passkey.')
  // The local backend stops a function after 1 s: on a slow Mac,
  // `passkeys:beginRegistration` can hit that limit while the Publish sheet
  // opens and come back from `/api/passkey/registration` as `PASSKEY_FAILED`.
  // Bear one such failure during setup, never a specific refusal code and
  // never a second failure.
  let retriedRegistration = false
  const retryRegistrationOnce = async (route: Route) => {
    let response = await route.fetch()
    let bodyText = await response.text()
    if (!retriedRegistration && response.ok()) {
      try {
        const parsed = JSON.parse(bodyText) as {
          ok?: boolean
          code?: string
        }
        if (parsed.ok === false && parsed.code === 'PASSKEY_FAILED') {
          retriedRegistration = true
          response = await route.fetch()
          bodyText = await response.text()
        }
      } catch {
        // Non-JSON response passes through unchanged.
      }
    }
    await route.fulfill({ response, body: bodyText })
  }
  await page.route('**/api/passkey/registration', retryRegistrationOnce)
  try {
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish', exact: true })
    // The sheet opens on its form, or its load boundary says it did not (a
    // read that failed, as a backend that timed a query out): that fails
    // here, with its kind, and not as a wait on a field that never comes.
    const name = sheet.getByLabel('Name')
    const failed = sheet.locator('[data-error]')
    await expect(name.or(failed).first()).toBeVisible()
    expect(
      await failed.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute('data-error'))
      ),
      'the Publish sheet did not load'
    ).toEqual([])
    await stillPage(page)
    await name.fill('Ines Duarte')
    await expect(name).toHaveValue('Ines Duarte')
    await sheet.getByLabel('Your link').fill(handle)
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    const primary = sheet.getByRole('button', {
      name: 'Create a passkey and publish',
      exact: true,
    })
    // Busy until the passkey code and its challenge are here; a ready press
    // opens the system sheet at once.
    await expect(primary).not.toHaveAttribute('data-loading')
    await expect(
      sheet.locator('#write-publish-passkey-note'),
      'the passkey challenge did not load'
    ).toHaveCount(0)
    await stillPage(page)
    return { sheet, primary }
  } finally {
    await page
      .unroute('**/api/passkey/registration', retryRegistrationOnce)
      .catch(() => {})
  }
}

test.describe('a writer publishes with a passkey, with real sign-up', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('signed out: a name, a link, Create a passkey and publish: one passkey, Published, tips say passkeys are not on yet', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    const auth = await authenticatorFor(browserName, context, page)
    const count = sentCalls(page)
    const handle = `ines_${Date.now().toString(36)}`
    const { sheet, primary } = await signedOutPublish(page, 'The shelf', handle)
    // Email is the second way; "I have an account" stays.
    await expect(primary).toHaveAttribute('data-variant', 'primary')
    await expect(
      sheet.getByRole('button', { name: 'Use email instead', exact: true })
    ).toBeVisible()
    await expect(
      sheet.getByRole('button', { name: 'I have an account', exact: true })
    ).toBeVisible()
    // This backend runs no sponsor, so a passkey writer cannot turn tips on
    // here: the sheet promises no share.
    await expect(sheet.locator('.qt-write-publish__row-text')).toHaveText(
      'Shown once you are signed in'
    )
    await expect(sheet.getByText(/97\.5%/)).toHaveCount(0)
    await primary.click()
    // No second press: the passkey made the account, the name and the link
    // were kept by it, and the article was published once.
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible({
      timeout: 20_000,
    })
    expect(await auth.credentialIds(), 'exactly one passkey made').toHaveLength(
      1
    )
    expect(count('handles:keepFirstProfile')).toBe(1)
    expect(count('write:publish')).toBe(1)
    // A passkey writer is not sent to a wallet: until passkey accounts can
    // turn tips on here, the block says so, offers no button and promises
    // no share. Where tips are off on this backend, that line wins.
    await expect(
      sheet
        .getByText('Tips are not on for passkey accounts yet.', { exact: true })
        .or(
          sheet.getByText(
            'Readers can read this article and keep its lines. Tips are not available on Quilltip right now.',
            { exact: true }
          )
        )
    ).toBeVisible()
    await expect(sheet.getByText(/97\.5%/)).toHaveCount(0)
    await expect(
      sheet.getByRole('button', { name: /turn on tips/i })
    ).toHaveCount(0)
    // The Published card: the address and the share actions first, then
    // tips, then the way to the article.
    const text = await sheet.innerText()
    const at = (words: string) => {
      const i = text.indexOf(words)
      expect(i, words).toBeGreaterThanOrEqual(0)
      return i
    }
    const tipsLine = [
      'Tips are not on for passkey accounts yet.',
      'Tips are not available on Quilltip right now.',
    ].find((words) => text.includes(words))
    expect(tipsLine, 'a tips line').toBeDefined()
    const order = [
      at(`/${handle}/`),
      at('Copy line link'),
      at('Copy article link'),
      at(tipsLine!),
      at('Go to your article'),
    ]
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect((await myPasskey(page))?.account).not.toBeNull()
    await page.waitForTimeout(600)
    await sheet.getByRole('button', { name: 'Go to your article' }).click()
    await expect(page).toHaveURL(new RegExp(`/${handle}/`))
    // The byline's link: the header's title names the writer too, and is
    // hidden until the page is scrolled.
    await expect(
      page.getByRole('link', { name: 'Ines Duarte', exact: true }).first()
    ).toBeVisible()
  })

  for (const [when, how] of [
    ['its first answer', { times: 1 }],
    ['as the article is published', { as: 'write:publish' }],
  ] as const)
    test(`an account read the server timed out once does not take the Publish sheet away (${when})`, async ({
      browserName,
      context,
      page,
    }) => {
      test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
      await authenticatorFor(browserName, context, page)
      const count = sentCalls(page)
      // The sheet can be drawn again by the press it kept, so a sheet that
      // went away is looked for here and not only on the screen at the end.
      const gone: string[] = []
      page.on('console', (message) => {
        if (message.text().startsWith('A sheet did not load'))
          gone.push(message.text().split('\n')[0]!)
      })
      const slow = await timeOutRead(page, 'passkeys:myPasskey', how)
      const { sheet, primary } = await signedOutPublish(
        page,
        'A slow server',
        `slow_${Date.now().toString(36)}`
      )
      await primary.click()
      await expect(sheet.getByText('Published', { exact: true })).toBeVisible({
        timeout: 20_000,
      })
      // Asked for again, and answered.
      await expect
        .poll(() => count('passkeys:myPasskey'))
        .toBeGreaterThanOrEqual(2)
      expect(slow.timedOut()).toBe(1)
      expect(count('write:publish')).toBe(1)
      expect(gone).toEqual([])
      await expect(sheet.locator('[data-error]')).toHaveCount(0)
    })

  test('an account read the server times out every time: asked three times, then the sheet says so, and Try again goes on', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    await authenticatorFor(browserName, context, page)
    const count = sentCalls(page)
    const slow = await timeOutRead(page, 'passkeys:myPasskey', {
      times: Infinity,
    })
    const { sheet, primary } = await signedOutPublish(
      page,
      'A server that is down',
      `down_${Date.now().toString(36)}`
    )
    await primary.click()
    const again = sheet.getByRole('button', { name: 'Try again', exact: true })
    await expect(again).toBeVisible({ timeout: 30_000 })
    expect(count('passkeys:myPasskey')).toBe(3)
    slow.recover()
    await again.click()
    // What was published stays published, once.
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible({
      timeout: 20_000,
    })
    expect(count('write:publish')).toBe(1)
    await expect(sheet.locator('[data-error]')).toHaveCount(0)
  })

  test('a cancelled passkey publishes nothing, says so, and keeps the name and link', async ({
    browserName,
    context,
    page,
  }) => {
    // Only Chromium's virtual authenticator can refuse a create (no user
    // verification); WebKit's refuses only a sign-in, by having no passkey.
    test.skip(
      browserName !== 'chromium',
      'Only the DevTools authenticator can refuse making a passkey'
    )
    const auth = await authenticatorFor(browserName, context, page)
    const count = sentCalls(page)
    const handle = `ines_${Date.now().toString(36)}`
    const { sheet, primary } = await signedOutPublish(page, 'Not yet', handle)
    await auth.refuseNext()
    await primary.click()
    await expect(
      sheet.getByText(
        'No account was made. Nothing was published. Your draft is still here.'
      )
    ).toBeVisible()
    await expect(sheet.getByLabel('Name')).toHaveValue('Ines Duarte')
    await expect(sheet.getByLabel('Your link')).toHaveValue(handle)
    expect(await auth.credentialIds()).toHaveLength(0)
    expect(count('write:publish')).toBe(0)
    // Nothing kept for a later sign-in to publish.
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem('quilltip:sign-in-intent')
      )
    ).toBeNull()
  })
})

/** A new password account on the local backend, with a throwaway password.
 * A sign-up the backend's time limit stopped is made again with a new
 * email: the stopped one may have made its account. */
async function newPasswordAccount(): Promise<{
  email: string
  password: string
}> {
  const client = new ConvexHttpClient(CONVEX_URL!)
  return withinBackendTime(async () => {
    const account = {
      email: `writer-${randomBytes(6).toString('hex')}@example.test`,
      password: `Aa1${randomBytes(12).toString('hex')}`,
    }
    await client.action(api.auth.signIn, {
      provider: 'password',
      params: { ...account, flow: 'signUp', name: 'Retired page' },
    })
    return account
  })
}

test.describe('a page another tab signed out, its reload refused', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('makes no passkey: the Publish sheet says it is signed out, asks for no challenge and opens no system sheet', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    test.setTimeout(90_000)
    const auth = await authenticatorFor(browserName, context, page)
    const count = sentCalls(page)
    // Registration challenges asked for once the page is retired (the
    // sign-in page asks for its own sign-in challenge before that).
    let counting = false
    let begins = 0
    page.on('request', (request) => {
      if (!counting) return
      const url = new URL(request.url())
      if (
        url.pathname === '/api/passkey/registration' ||
        /passkeys:beginRegistration/.test(request.postData() ?? '')
      )
        begins += 1
    })
    // Every call that would open the system sheet, counted in the page.
    const creates = await countPasskeyCreates(page)
    const account = await newPasswordAccount()
    await page.goto(onLocalhost('/signin?returnTo=%2Fwrite'))
    await page.getByLabel('Email').fill(account.email)
    await page.getByLabel('Password', { exact: true }).fill(account.password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.waitForURL((url) => url.pathname === '/write')
    await tokenOf(page)
    // The server confirmed the writer: the empty desk drops its signed-out
    // line only once the account has answered, so the page holds it.
    await expect(
      page.getByText('Readers tip the exact line that got them.')
    ).toBeVisible({ timeout: 15_000 })
    await expect(
      page.getByText('No setup: you sign in when you publish.')
    ).toHaveCount(0, { timeout: 15_000 })
    // The reader stays when the page asks to load again.
    await page.evaluate(() => {
      ;(window as { sameLoad?: boolean }).sameLoad = true
      window.addEventListener('beforeunload', (event) => {
        event.preventDefault()
        event.returnValue = ''
      })
    })
    let asked = 0
    page.on('dialog', (dialog) => {
      if (dialog.type() === 'beforeunload') asked += 1
      void dialog.dismiss()
    })

    // Another tab of this browser signs the account out.
    const other = await context.newPage()
    await other.goto(onLocalhost('/robots.txt'))
    await other.evaluate(() => {
      for (const key of Object.keys(localStorage))
        if (key.startsWith('__convexAuth')) localStorage.removeItem(key)
    })
    await other.close()
    await expect
      .poll(() => asked, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1)
    counting = true

    // Still the same load, now signed out: a new draft on this device.
    await page.getByRole('link', { name: 'New article' }).first().click()
    await expect(page).toHaveURL(/\/write\/l-[0-9a-f-]{36}$/, {
      timeout: 15_000,
    })
    expect(
      await page.evaluate(() => (window as { sameLoad?: boolean }).sameLoad)
    ).toBe(true)
    const body = page.locator('.ProseMirror')
    await expect(body).toBeVisible()
    await page.getByLabel('Title').fill('After the sign-out')
    await body.click()
    await page.keyboard.type('Written on a page that was signed out.')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish', exact: true })
    const note = sheet.getByText(
      'This page is signed out. Load it again to go on.',
      { exact: true }
    )
    await expect(note).toBeVisible({ timeout: 15_000 })
    await stillPage(page)
    // A name and a link, so a press reaches the passkey step.
    const name = sheet.getByLabel('Name')
    await name.fill('Ines Duarte')
    await expect(name).toHaveValue('Ines Duarte')
    await sheet.getByLabel('Your link').fill(`ines_${Date.now().toString(36)}`)
    await expect(sheet.getByText('That link is free.')).toBeVisible()
    const primary = sheet.getByRole('button', {
      name: 'Create a passkey and publish',
      exact: true,
    })
    await expect(primary).toBeVisible()
    await stillPage(page)
    await primary.click()
    await page.waitForTimeout(1_500)

    await expect(note).toBeVisible()
    expect(begins, 'no passkey challenge was asked for').toBe(0)
    expect(await creates.count(), 'no system sheet was asked for').toBe(0)
    expect(await auth.credentialIds(), 'no passkey was made').toHaveLength(0)
    await creates.assertCounterLive(0)
    expect(count('write:publish')).toBe(0)
    expect(
      await page.evaluate(() => (window as { sameLoad?: boolean }).sameLoad)
    ).toBe(true)
  })
})

/** Convex Auth's key for this backend's session token. */
const tokenKeyHere = () =>
  `__convexAuthJWT_${CONVEX_URL!.replace(/[^a-zA-Z0-9]/g, '')}`

/** A session token this backend never issued, whose subject still reads as
 * an account and a session: the server rejects it. */
const REJECTED_TOKEN = `x.${Buffer.from(
  JSON.stringify({ sub: 'rejected-account|rejected-session' })
).toString('base64url')}.y`

/** A live session of a new password account: its session token and its
 * refresh token, as the auth library stores them. */
async function liveSession() {
  const account = await newPasswordAccount()
  const client = new ConvexHttpClient(CONVEX_URL!)
  const { tokens } = (await withinBackendTime(() =>
    client.action(api.auth.signIn, {
      provider: 'password',
      params: { ...account, flow: 'signIn' },
    })
  )) as { tokens: { token: string; refreshToken: string } }
  return tokens
}

test.describe('a live session another tab stored, before this page confirms it', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  for (const kind of ['slow server', 'no storage event'] as const)
    test(`the passkey press opens no prompt and makes no account (${kind})`, async ({
      browserName,
      context,
      page,
    }) => {
      test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
      test.setTimeout(90_000)
      const auth = await authenticatorFor(browserName, context, page)
      // Every call that would open the system sheet, counted in the page.
      const creates = await countPasskeyCreates(page)
      let hold = false
      if (kind === 'slow server')
        // The server's answers reach the page 1.5 s late from here on: the
        // page reads signed out while it waits for the new token's answer.
        await page.routeWebSocket(/.*/, (ws) => {
          const server = ws.connectToServer()
          ws.onMessage((message) => server.send(message))
          server.onMessage((message) => {
            if (hold) setTimeout(() => ws.send(message), 1_500)
            else ws.send(message)
          })
        })
      else
        // The page never hears of the other tab's write.
        await page.addInitScript(() =>
          window.addEventListener(
            'storage',
            (event) => event.stopImmediatePropagation(),
            true
          )
        )
      const live = await liveSession()
      const { sheet, primary } = await signedOutPublish(
        page,
        'Elsewhere',
        `else_${Date.now().toString(36)}`
      )
      hold = true
      const other = await context.newPage()
      await other.goto(onLocalhost('/robots.txt'))
      await other.evaluate(
        ([key, token, refreshKey, refresh]) => {
          localStorage.setItem(key, token)
          localStorage.setItem(refreshKey, refresh)
        },
        [
          tokenKeyHere(),
          live.token,
          tokenKeyHere().replace(
            '__convexAuthJWT_',
            '__convexAuthRefreshToken_'
          ),
          live.refreshToken,
        ] as const
      )
      await other.close()
      await primary.click({ timeout: 1_200 })
      if (kind === 'no storage event')
        await expect(
          sheet.getByText('You are already signed in. Nothing was published.')
        ).toBeVisible()
      await page.waitForTimeout(3_000)
      expect(await creates.count(), 'no system sheet was asked for').toBe(0)
      expect(await auth.credentialIds()).toHaveLength(0)
      await creates.assertCounterLive(0)
      // The live session is still the one stored.
      const stored = await tokenOf(page)
      expect(await userIdWith(stored)).toBe(await userIdWith(live.token))
    })
})

test.describe('a token the server rejected, stored with no refresh token', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('stored before the load: one passkey makes the account, the page loads afresh signed in, and the draft stays', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    const auth = await authenticatorFor(browserName, context, page)
    const count = sentCalls(page)
    await page.goto(onLocalhost('/robots.txt'))
    await page.evaluate(([key, token]) => localStorage.setItem(key, token), [
      tokenKeyHere(),
      REJECTED_TOKEN,
    ] as const)
    const { primary } = await signedOutPublish(
      page,
      'Held',
      `held_${Date.now().toString(36)}`
    )
    const draft = page.url()
    // The page took the rejected token's account when it loaded, so the
    // new account is a full load (lib/auth/accountMove.ts).
    await page.evaluate(() => {
      ;(window as { sameLoad?: boolean }).sameLoad = true
    })
    await primary.click()
    await expect
      .poll(
        () =>
          page
            .evaluate(() => (window as { sameLoad?: boolean }).sameLoad)
            .catch(() => 'loading'),
        { timeout: 20_000 }
      )
      .toBeUndefined()
    expect(await auth.credentialIds(), 'exactly one passkey made').toHaveLength(
      1
    )
    expect(await tokenOf(page)).not.toBe(REJECTED_TOKEN)
    expect(await userIdOn(page)).not.toBeNull()
    expect(count('write:publish')).toBe(0)
    expect(page.url()).toBe(draft)
    await expect(page.getByLabel('Title')).toHaveValue('Held')
  })

  test('does not stop the writer: one passkey, and the article is published', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    const auth = await authenticatorFor(browserName, context, page)
    const count = sentCalls(page)
    const handle = `ines_${Date.now().toString(36)}`
    const { sheet, primary } = await signedOutPublish(page, 'Kept', handle)
    // Stored now, as the auth library keeps one it could not replace: the
    // page reads signed out, and the token is still there at the press.
    await page.evaluate(([key, token]) => localStorage.setItem(key, token), [
      tokenKeyHere(),
      REJECTED_TOKEN,
    ] as const)
    await primary.click()
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible({
      timeout: 20_000,
    })
    await expect(
      sheet.getByText('You are already signed in. Nothing was published.')
    ).toHaveCount(0)
    expect(await auth.credentialIds(), 'exactly one passkey made').toHaveLength(
      1
    )
    expect(count('write:publish')).toBe(1)
    expect(await tokenOf(page)).not.toBe(REJECTED_TOKEN)
  })

  test('goes once the page reads signed out: the next load signs in by email', async ({
    page,
  }) => {
    test.setTimeout(60_000)
    const account = await newPasswordAccount()
    await page.goto(onLocalhost('/robots.txt'))
    await page.evaluate(([key, token]) => localStorage.setItem(key, token), [
      tokenKeyHere(),
      REJECTED_TOKEN,
    ] as const)
    await page.goto(onLocalhost('/signin?returnTo=%2Fwrite'))
    await expect
      .poll(
        () => page.evaluate((key) => localStorage.getItem(key), tokenKeyHere()),
        { timeout: 15_000 }
      )
      .toBeNull()
    // The next load starts clean: nothing stored holds it signed out.
    await page.goto(onLocalhost('/signin?returnTo=%2Fwrite'))
    await page.getByLabel('Email').fill(account.email)
    await page.getByLabel('Password', { exact: true }).fill(account.password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.waitForURL((url) => url.pathname === '/write')
    expect(await tokenOf(page)).not.toBe(REJECTED_TOKEN)
    // Signed in: the empty desk drops its signed-out line.
    await expect(
      page.getByText('No setup: you sign in when you publish.')
    ).toHaveCount(0, { timeout: 15_000 })
    await expect(
      page.getByText('Readers tip the exact line that got them.')
    ).toBeVisible({ timeout: 15_000 })
  })

  test('slow rejection before the load: the editor waits for it, and dropping the token keeps the typed name', async ({
    page,
  }) => {
    let hold = true
    let heldCount = 0
    const held: Array<() => void> = []
    await page.routeWebSocket(/\/sync$/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((message) => server.send(message))
      server.onMessage((message) => {
        const text = String(message)
        if (hold && text.includes('"AuthError"')) {
          heldCount += 1
          held.push(() => ws.send(message))
          return
        }
        ws.send(message)
      })
    })
    await page.goto(onLocalhost('/robots.txt'))
    await page.evaluate(([key, token]) => localStorage.setItem(key, token), [
      tokenKeyHere(),
      REJECTED_TOKEN,
    ] as const)
    await page.goto(onLocalhost('/write/new'))
    await expect.poll(() => heldCount, { timeout: 15_000 }).toBeGreaterThan(0)
    // While the server's rejection is held back, the editor does not open its
    // body or Publish control yet.
    await page.waitForTimeout(500)
    await expect(page.locator('.ProseMirror')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0)

    hold = false
    for (const release of held.splice(0)) release()
    const body = page.locator('.ProseMirror')
    await expect(body).toBeVisible({ timeout: 15_000 })
    await page.getByLabel('Title').fill('Slow rejection')
    await body.click()
    await page.keyboard.type('Written after the held token was rejected.')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish', exact: true })
    const name = sheet.getByLabel('Name')
    await expect(name).toBeVisible()
    await stillPage(page)
    await name.fill('Ines Duarte')
    await expect(name).toHaveValue('Ines Duarte')
    const handle = `slow_${Date.now().toString(36)}`
    await sheet.getByLabel('Your link').fill(handle)
    // Wait until PaymentsShell drops the rejected token from storage; what
    // was typed in the Publish sheet stays.
    await expect
      .poll(
        () => page.evaluate((key) => localStorage.getItem(key), tokenKeyHere()),
        { timeout: 15_000 }
      )
      .toBeNull()
    await expect(name).toHaveValue('Ines Duarte')
    await expect(sheet.getByLabel('Your link')).toHaveValue(handle)
  })

  test('arrives in another tab while Publish is open, slow rejection: the typed name stays', async ({
    context,
    page,
  }) => {
    let hold = false
    let heldCount = 0
    const held: Array<() => void> = []
    await page.routeWebSocket(/\/sync$/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((message) => server.send(message))
      server.onMessage((message) => {
        const text = String(message)
        if (hold && text.includes('"AuthError"')) {
          heldCount += 1
          held.push(() => ws.send(message))
          return
        }
        ws.send(message)
      })
    })
    await page.goto(onLocalhost('/write/new'))
    const body = page.locator('.ProseMirror')
    await expect(body).toBeVisible()
    await page.getByLabel('Title').fill('Another tab token')
    await body.click()
    await page.keyboard.type('Written signed out before another tab wrote.')
    await page.getByRole('button', { name: 'Publish' }).click()
    const sheet = page.getByRole('dialog', { name: 'Publish', exact: true })
    const name = sheet.getByLabel('Name')
    await expect(name).toBeVisible()
    await stillPage(page)
    await name.fill('Ines Duarte')
    await expect(name).toHaveValue('Ines Duarte')
    await expect(sheet.getByLabel('Your link')).toHaveValue('ines_duarte')

    hold = true
    const other = await context.newPage()
    await other.goto(onLocalhost('/robots.txt'))
    await other.evaluate(([key, token]) => localStorage.setItem(key, token), [
      tokenKeyHere(),
      REJECTED_TOKEN,
    ] as const)
    await other.close()

    await expect.poll(() => heldCount, { timeout: 15_000 }).toBeGreaterThan(0)
    await page.waitForTimeout(500)
    await expect(name).toHaveValue('Ines Duarte')
    hold = false
    for (const release of held.splice(0)) release()
    await page.waitForTimeout(1_200)
    await expect(name).toHaveValue('Ines Duarte')
    await expect(sheet.getByLabel('Your link')).toHaveValue('ines_duarte')
  })
})

test.describe('concurrent sign-ups and retry after PASSKEY_FAILED', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('30 accounts asked for in the same moment against the local backend: all made or refused by the limit, none lost', async ({
    browserName,
    request,
  }) => {
    // Pure backend/route concurrency test: run once (on chromium) to avoid
    // spending 60 of the 120/hour account limit across both projects.
    test.skip(browserName !== 'chromium', 'Backend concurrency check runs once')
    test.setTimeout(90_000)

    const regUrl = onLocalhost('/api/passkey/registration')
    const origin = new URL(regUrl).origin
    const rpId = new URL(regUrl).hostname
    const N = 30

    // 1. Fetch 30 registration challenges at the exact same moment through the
    //    real registration route (exercising rateLimits contention on
    //    passkey-challenge:all).
    const beginResults = await Promise.all(
      Array.from({ length: N }, async () => {
        const res = await request.post(regUrl, {
          headers: { origin, 'sec-fetch-site': 'same-origin' },
        })
        return (await res.json()) as
          | {
              ok: true
              begun: {
                challengeId: string
                options: { challenge: string; user: { id: string } }
                account: { contractId: string }
              }
            }
          | { ok: false; code: string }
      })
    )
    const beginUnexpected = beginResults.filter(
      (r) =>
        !r.ok &&
        r.code !== 'ACCOUNTS_PAUSED' &&
        r.code !== 'PASSKEY_BUSY' &&
        r.code !== 'PASSKEY_BUSY_NETWORK' &&
        r.code !== 'PASSKEY_BUSY_REQUESTS'
    )
    expect(beginUnexpected, 'no beginRegistration lost to OCC').toEqual([])
    const begunList = beginResults.filter((r) => r.ok).map((r) => r.begun)
    expect(begunList.length).toBeGreaterThan(0)

    // 2. Build 30 distinct real P-256 WebAuthn registration responses.
    const prepared = await Promise.all(
      begunList.map(async (begun) => {
        const made = await createCredential({
          challenge: begun.options.challenge,
          origin,
          rpId,
          userHandle: begun.options.user.id,
        })
        return { begun, response: made.response }
      })
    )

    // 3. Submit all 30 account creations at the exact same moment against the
    //    real local Convex backend (exercising passkey-accounts:hour/day OCC).
    const outcomes = await Promise.all(
      prepared.map(async ({ begun, response }) => {
        const client = new ConvexHttpClient(CONVEX_URL!)
        try {
          const res = (await withinBackendTime(() =>
            client.action(api.auth.signIn, {
              provider: 'passkey',
              params: {
                flow: 'register',
                challengeId: begun.challengeId,
                response: JSON.stringify(response),
                address: begun.account.contractId,
              },
            })
          )) as { tokens?: { token?: string } }
          const token = res.tokens?.token
          if (!token) return { kind: 'unexpected' as const, detail: 'no token' }
          const uid = await userIdWith(token)
          return uid
            ? { kind: 'created' as const, userId: uid }
            : { kind: 'unexpected' as const, detail: 'no userId' }
        } catch (error) {
          const code =
            typeof (error as { data?: { code?: unknown } })?.data?.code ===
            'string'
              ? String((error as { data: { code: string } }).data.code)
              : null
          if (code === 'ACCOUNTS_PAUSED' || code === 'PASSKEY_NETWORK_FULL') {
            return { kind: 'limit' as const, code }
          }
          return {
            kind: 'unexpected' as const,
            detail:
              code ?? (error instanceof Error ? error.message : String(error)),
          }
        }
      })
    )

    const unexpected = outcomes.filter((o) => o.kind === 'unexpected')
    expect(unexpected, 'zero accounts lost to write conflict or error').toEqual(
      []
    )
    const createdUsers = new Set(
      outcomes.filter((o) => o.kind === 'created').map((o) => String(o.userId))
    )
    const limitRefused = outcomes.filter((o) => o.kind === 'limit').length
    const beginLimitRefused = beginResults.length - begunList.length
    expect(createdUsers.size + limitRefused + beginLimitRefused).toBe(N)
    expect(createdUsers.size).toBeGreaterThan(0)
  })

  test('press after PASSKEY_FAILED reuses the passkey already on the virtual device and creates no second passkey', async ({
    browserName,
    context,
    page,
  }) => {
    test.skip(noWebAuthnHere(browserName), NO_WEBAUTHN)
    test.setTimeout(90_000)

    const auth = await authenticatorFor(browserName, context, page)
    const creates = await countPasskeyCreates(page)
    let failedFirstRegister = false
    const sentChallengeIds: string[] = []

    await page.routeWebSocket(/\/sync$/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((message) => {
        const text = String(message)
        try {
          const parsed = JSON.parse(text) as {
            type?: string
            requestId?: number
            udfPath?: string
            args?: Array<{
              provider?: string
              params?: { flow?: string; challengeId?: string }
            }>
          }
          if (
            parsed.type === 'Action' &&
            parsed.udfPath === 'auth:signIn' &&
            parsed.args?.[0]?.provider === 'passkey' &&
            parsed.args?.[0]?.params?.flow === 'register' &&
            typeof parsed.requestId === 'number'
          ) {
            if (parsed.args[0].params.challengeId) {
              sentChallengeIds.push(parsed.args[0].params.challengeId)
            }
            if (!failedFirstRegister) {
              failedFirstRegister = true
              ws.send(
                JSON.stringify({
                  type: 'ActionResponse',
                  requestId: parsed.requestId,
                  success: false,
                  result: 'That did not go through. Nothing was created.',
                  errorData: {
                    code: 'PASSKEY_FAILED',
                    message: 'That did not go through. Nothing was created.',
                  },
                  logLines: [],
                })
              )
              return
            }
          }
        } catch {
          // Forward non-JSON frames unchanged.
        }
        server.send(message)
      })
      server.onMessage((message) => ws.send(message))
    })

    const handle = `retry_${Date.now().toString(36)}`
    const { sheet, primary } = await signedOutPublish(
      page,
      'Retry same passkey',
      handle
    )
    let extraRegistrationRequests = 0
    page.on('request', (req) => {
      if (
        req.method() === 'POST' &&
        req.url().endsWith('/api/passkey/registration')
      ) {
        extraRegistrationRequests += 1
      }
    })
    expect(await auth.credentialIds()).toHaveLength(0)

    // First press: virtual device creates passkey #1, server answers PASSKEY_FAILED.
    await primary.click()
    await expect(
      sheet.getByText(
        'That did not work, so nothing was published. Try again.',
        { exact: true }
      )
    ).toBeVisible({ timeout: 15_000 })
    await expect(primary).not.toHaveAttribute('data-loading')

    const idsBeforeRetry = await auth.credentialIds()
    expect(
      idsBeforeRetry,
      'exactly one passkey on device after failure'
    ).toHaveLength(1)
    expect(
      await creates.count(),
      'one credentials.create call before retry'
    ).toBe(1)

    // Clear PublishSheet's double-tap guard (SETTLE_MS = 400) before the
    // deliberate second tap.
    await page.waitForTimeout(450)

    // Second press: reuses the exact same passkey attestation with zero new device prompt.
    await primary.click()
    await expect(sheet.getByText('Published', { exact: true })).toBeVisible({
      timeout: 20_000,
    })
    await expect.poll(() => userIdOn(page), { timeout: 20_000 }).toBeTruthy()

    const idsAfterRetry = await auth.credentialIds()
    expect(
      idsAfterRetry,
      'same single passkey on virtual device after retry (no second passkey)'
    ).toEqual(idsBeforeRetry)
    expect(
      await creates.count(),
      'still only one credentials.create call after retry'
    ).toBe(1)
    expect(sentChallengeIds).toHaveLength(2)
    expect(sentChallengeIds[1]).toBe(sentChallengeIds[0])
    expect(
      extraRegistrationRequests,
      'no second registration challenge fetched after PASSKEY_FAILED'
    ).toBe(0)
  })
})
