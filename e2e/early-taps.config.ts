import { defineConfig, devices } from '@playwright/test'

/**
 * `e2e/early-taps.spec.ts` in Chromium and WebKit, the server-HTML form
 * check `e2e/server-forms.spec.ts`, the header glyph and theme-button checks
 * `e2e/site-chrome-glyphs.spec.ts`, and the password reset pages
 * `e2e/password-reset.spec.ts` (#658), and the not-found pages
 * `e2e/not-found-pages.spec.ts` (#731), against a production build served by
 * `scripts/perf/early-taps-check.ts`.
 */
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:3197'

export default defineConfig({
  testDir: '.',
  testMatch: [
    'early-taps.spec.ts',
    'server-forms.spec.ts',
    'site-chrome-glyphs.spec.ts',
    'password-reset.spec.ts',
    'not-found-pages.spec.ts',
  ],
  globalSetup: './global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: 'list',
  use: { baseURL, trace: 'on-first-retry' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
})
