import { defineConfig, devices } from '@playwright/test'

// The article built with Tip from wallet and the first-tip path on (port
// 4223). Serve it first:
//   READ_FIXTURE_PORT=4223 READ_FIXTURE_WALLET_TIP=1 READ_FIXTURE_FIRST_TIP=1 bun e2e/fixtures/read/server.mjs
// Phone widths with touch: 390 in Chromium and WebKit, 320 in Chromium.
export default defineConfig({
  testDir: '../..',
  testMatch: /read-wallet-tip\.spec\.ts/,
  globalSetup: '../../global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 2,
  reporter: 'list',
  timeout: 60_000,
  use: { baseURL: 'http://127.0.0.1:4223', trace: 'on-first-retry' },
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
      name: 'chromium-320',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 320, height: 640 },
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
