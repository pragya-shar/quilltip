import { defineConfig, devices } from '@playwright/test'

// From Today to the article on a production build, with scripts on, run by
// scripts/app-checks/run.ts (registered in scripts/app-checks/read.ts): a
// real tap on Today's Read more lands on the continuation. Phone, touch,
// Chromium and WebKit.
const phone = { width: 390, height: 844 }

export default defineConfig({
  testDir: '../..',
  testMatch: /read-from-today\.spec\.ts/,
  globalSetup: '../../global-setup.ts',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  reporter: 'list',
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:3197',
  },
  projects: [
    {
      name: 'chromium-390',
      use: {
        ...devices['Desktop Chrome'],
        viewport: phone,
        hasTouch: true,
        isMobile: true,
      },
    },
    {
      name: 'webkit-390',
      use: { ...devices['Desktop Safari'], viewport: phone, hasTouch: true },
    },
  ],
})
