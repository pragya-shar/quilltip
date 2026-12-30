import type { BrowserContext } from '@playwright/test'

/**
 * Serves the stand-in for xBull's web wallet (e2e/fixtures/wallet/xbull-web.ts)
 * in the real window that the wallet opens. It signs as `secret`; the page
 * takes the same one from `?secret=`.
 */
export async function serveXbullWeb(
  context: BrowserContext,
  secret: string,
  mode: 'approve' | 'reject' | 'close' | 'wrong-network'
) {
  const script = await (
    await fetch(
      `${process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:4177'}/fake/xbull-web.js`
    )
  ).text()
  await context.route('https://wallet.xbull.app/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>xBull</title><body><script>window.__xbullWeb=${JSON.stringify(
        { secret, mode }
      )}</script><script>${script}</script></body>`,
    })
  )
}
