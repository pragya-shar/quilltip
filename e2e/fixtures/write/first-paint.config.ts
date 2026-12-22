import { defineConfig, devices } from '@playwright/test'

// The write desk's first paint on a production build, run by
// scripts/app-checks/run.ts (registered in scripts/app-checks/write.ts):
// signed out, on a phone and a desktop, in Chromium and WebKit.
const phone = { width: 390, height: 844 }
const desktop = { width: 1440, height: 900 }

export default defineConfig({
  testDir: '../..',
  testMatch: /write-first-paint\.spec\.ts/,
  globalSetup: '../../global-setup.ts',
  forbidOnly: !!process.env.CI,
  fullyParallel: true,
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
    {
      name: 'chromium-1440',
      use: { ...devices['Desktop Chrome'], viewport: desktop },
    },
  ],
})
