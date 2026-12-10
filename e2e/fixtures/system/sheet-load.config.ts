import { defineConfig, devices } from '@playwright/test'

// A sheet whose code does not arrive, on a production build with the real
// bundler (e2e/sheet-load.spec.ts). Run by
// scripts/app-checks/run.ts.
const phone = { width: 390, height: 844 }

export default defineConfig({
  testDir: '../..',
  testMatch: /sheet-load\.spec\.ts/,
  globalSetup: '../../global-setup.ts',
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:3197',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: phone },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: phone } },
  ],
})
