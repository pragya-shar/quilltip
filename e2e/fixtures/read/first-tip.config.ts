import { defineConfig, devices } from '@playwright/test'

// The article built with the first-tip path and the wallet tip on (port
// 4292). Serve it first:
//   READ_FIXTURE_PORT=4292 READ_FIXTURE_FIRST_TIP=1 READ_FIXTURE_WALLET_TIP=1 \
//     bun e2e/fixtures/read/server.mjs
// Phone widths with touch, in Chromium and WebKit.
export default defineConfig({
  testDir: '../..',
  testMatch: /newcomer-article\.spec\.ts/,
  globalSetup: '../../global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 2,
  reporter: 'list',
  timeout: 60_000,
  use: { baseURL: 'http://127.0.0.1:4292', trace: 'on-first-retry' },
  projects: [
    {
      name: 'chromium-360',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 640 },
        hasTouch: true,
        isMobile: true,
      },
    },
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
      name: 'webkit-360',
      use: {
        ...devices['Desktop Safari'],
        viewport: { width: 360, height: 640 },
        hasTouch: true,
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
