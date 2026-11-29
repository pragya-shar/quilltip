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
import { test, expect, type BrowserContext, type Page } from '@playwright/test'
import { ConvexHttpClient } from 'convex/browser'
import { api } from '../convex/_generated/api'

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
    async refuseNext() {
      // No verification switch here: with no credential to use, the page
      // meets the same NotAllowedError as a dismissed sheet.
      for (const c of await context.credentials.get()) {
        await context.credentials.delete(c.id)
      }
    },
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
  const begun = await client.mutation(api.passkeys.beginRegistration, {
    origin: new URL(page.url()).origin,
  })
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
    expect((await myPasskey(page))?.account).not.toBeNull()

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
