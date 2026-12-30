import { defineConfig, devices } from '@playwright/test'

// The article built with Tip from wallet and the first-tip path on (port
// 4223). Serve it first:
//   READ_FIXTURE_PORT=4223 READ_FIXTURE_WALLET_TIP=1 READ_FIXTURE_FIRST_TIP=1 bun e2e/fixtures/read/server.mjs
// Phone widths with touch: 390 in Chromium and WebKit, 320 in Chromium. The
// bar's sentences (read-bar-notes) and the bar while tips are stopped
// (read-tips-stopped) set their own screens, 320 included, so they run once
// in each engine. So does the bar while the page asks who is here
// (read-bar-keeps-place): this is the build that has the bar's state for a
// session not known yet. That file reads `metadata.walletTip`: this build has
// the wallet button, which comes after the rest of the bar.
export default defineConfig({
  testDir: '../..',
  metadata: { walletTip: true },
  testMatch:
    /read-(wallet-tip|bar-notes|tips-stopped|bar-keeps-place)\.spec\.ts/,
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
      testMatch: /read-wallet-tip\.spec\.ts/,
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
