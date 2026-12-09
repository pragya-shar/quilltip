import { defineConfig, devices } from '@playwright/test'

// The article built with the first-tip path on (port 4222): a passkey
// reader's tip press on a phone without a live key for their practice
// money. Serve it first:
//   READ_FIXTURE_PORT=4222 READ_FIXTURE_FIRST_TIP=1 bun e2e/fixtures/read/server.mjs
// A phone width with touch, in Chromium and WebKit.
export default defineConfig({
  testDir: '../..',
  testMatch: /read-renew\.spec\.ts/,
  globalSetup: '../../global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 2,
  reporter: 'list',
  timeout: 60_000,
  use: { baseURL: 'http://127.0.0.1:4222', trace: 'on-first-retry' },
  projects: [
    {
      name: 'chromium-390',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      },
    },
    {
      name: 'webkit-390',
      use: {
        ...devices['Desktop Safari'],
        viewport: { width: 390, height: 844 },
        hasTouch: true,
      },
    },
  ],
})
