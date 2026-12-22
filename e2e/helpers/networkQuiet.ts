import type { Page } from '@playwright/test'

/**
 * Waits until the page's requests have ended. On a busy machine Playwright can
 * miss that moment for good: the network is quiet for half a second while the
 * page's script still runs, and a frame's page commits after the last request.
 * By the limit the requests have ended, so the test goes on to its own checks.
 */
export const networkQuiet = (page: Page) =>
  page
    .waitForLoadState('networkidle', { timeout: 10_000 })
    .catch(() => undefined)
