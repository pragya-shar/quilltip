import { expect, test, type Page } from '@playwright/test'

import { buildContentSecurityPolicy } from '../lib/security/contentSecurityPolicy'
import {
  httpActionsOrigin,
  uploadAddress,
} from '../lib/security/uploadDestination'
import { publishedArticlePath } from './helpers/published-article-path'

/**
 * The main routes load under the production content security policy with no
 * violations. Run against a production build (`next start`); development
 * serves no policy.
 */

type Violation = { directive: string; blocked: string; sample: string }

async function recordViolations(page: Page): Promise<() => Promise<string[]>> {
  const consoleErrors: string[] = []
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /Content Security Policy/i.test(message.text())
    )
      consoleErrors.push(message.text())
  })
  await page.addInitScript(() => {
    const store = window as unknown as { __cspViolations: Violation[] }
    store.__cspViolations = []
    document.addEventListener('securitypolicyviolation', (event) => {
      store.__cspViolations.push({
        directive: event.effectiveDirective,
        blocked: event.blockedURI,
        sample: event.sample,
      })
    })
  })
  return async () => {
    const events = await page.evaluate(
      () =>
        (window as unknown as { __cspViolations: Violation[] }).__cspViolations
    )
    return [
      ...events.map(
        (event) =>
          `${event.directive} blocked ${event.blocked || 'inline'} ${event.sample}`
      ),
      ...consoleErrors,
    ]
  }
}

async function expectCleanLoad(page: Page, path: string) {
  const violations = await recordViolations(page)
  const response = await page.goto(path, { waitUntil: 'load' })
  expect(response?.status(), `${path} status`).toBeLessThan(400)

  const policy = response?.headers()['content-security-policy'] ?? ''
  const scriptSrc = policy.match(/(?:^|; )script-src ([^;]+)/)?.[1] ?? ''
  expect(scriptSrc, `${path} script-src`).toMatch(/'nonce-[A-Za-z0-9+/=]+'/)
  expect(scriptSrc).not.toContain("'unsafe-inline'")
  expect(scriptSrc).not.toContain("'unsafe-eval'")

  // Every script in the server HTML carries this response's nonce.
  const nonce = scriptSrc.match(/'nonce-([^']+)'/)?.[1]
  const html = (await response?.text()) ?? ''
  const scripts = html.match(/<script\b[^>]*>/g) ?? []
  expect(scripts.length, `${path} renders scripts`).toBeGreaterThan(0)
  for (const tag of scripts) {
    expect(tag, `${path} script without the response nonce`).toContain(
      `nonce="${nonce}"`
    )
  }

  // Let hydration, lazy chunks and live queries run.
  // A route may keep a request open, so the idle wait is bounded.
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  await page.waitForTimeout(1000)
  expect(await violations(), `${path} CSP violations`).toEqual([])
}

for (const path of ['/', '/signin', '/wallet/practice']) {
  test(`${path} loads with no CSP violations`, async ({ page }) => {
    await expectCleanLoad(page, path)
  })
}

test('an article page loads with no CSP violations', async ({ page }) => {
  await page.goto('/')
  const path = await publishedArticlePath(page)
  test.skip(!path, 'The backend has no published articles')
  await expectCleanLoad(page, path!)
})

test('each response gets a fresh nonce', async ({ request }) => {
  const nonces = await Promise.all(
    [0, 1].map(async () => {
      const response = await request.get('/signin')
      return response
        .headers()
        ['content-security-policy']?.match(/'nonce-([^']+)'/)?.[1]
    })
  )
  expect(nonces[0]).toBeTruthy()
  expect(nonces[0]).not.toBe(nonces[1])
})

/**
 * Posts an image as `lib/upload` does: a cross-origin XMLHttpRequest with the
 * ticket header. Returns the status, or 'refused' when the browser blocks it.
 */
function postImage(page: Page, address: string) {
  return page.evaluate(
    (url) =>
      new Promise<number | 'refused'>((resolve) => {
        const xhr = new XMLHttpRequest()
        xhr.addEventListener('load', () => resolve(xhr.status))
        xhr.addEventListener('error', () => resolve('refused'))
        xhr.open('POST', url)
        xhr.setRequestHeader('X-Upload-Token', 'fixture-token')
        xhr.setRequestHeader('Content-Type', 'image/png')
        xhr.send(new Blob(['image'], { type: 'image/png' }))
      }),
    address
  )
}

/** The upload address is posted to; everything else on its origin is not. */
async function expectOnlyUploads(page: Page, siteUrl: string) {
  // Answers in place of the backend. The policy is enforced before this.
  await page.route(`${siteUrl}/**`, (route) =>
    route.fulfill({
      status: 200,
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: { storageId: 'fixture-storage' },
    })
  )
  const address = uploadAddress(siteUrl)
  expect(await postImage(page, address)).toBe(200)
  expect(await postImage(page, `${siteUrl}/another-route`)).toBe('refused')
}

test('an image upload may leave for the backend of this build', async ({
  page,
}) => {
  const siteUrl = httpActionsOrigin(process.env.NEXT_PUBLIC_CONVEX_URL)
  expect(siteUrl, 'NEXT_PUBLIC_CONVEX_URL names a deployment').toBeTruthy()
  const response = await page.goto('/signin')
  expect(response?.headers()['content-security-policy']).toBeTruthy()
  await expectOnlyUploads(page, siteUrl!)
})

test('an image upload may leave for a hosted deployment', async ({ page }) => {
  // The build here uses a local backend, so this page carries the policy of a
  // hosted one.
  await page.route('**/hosted-policy', (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: {
        'Content-Security-Policy': buildContentSecurityPolicy('n', {
          NEXT_PUBLIC_CONVEX_URL: 'https://example-deployment-123.convex.cloud',
        }),
      },
      body: '<!doctype html><title>Hosted policy</title>',
    })
  )
  await page.goto('/hosted-policy')
  await expectOnlyUploads(page, 'https://example-deployment-123.convex.site')
  const other = 'https://another-name-9.convex.site'
  await page.route(`${other}/**`, (route) => route.fulfill({ status: 200 }))
  expect(await postImage(page, uploadAddress(other))).toBe('refused')
})
