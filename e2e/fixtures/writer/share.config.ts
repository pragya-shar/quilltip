import { defineConfig, devices } from '@playwright/test'

const viewport = { width: 390, height: 844 }

export default defineConfig({
  testDir: '../..',
  testMatch: /writer-share\.spec\.ts/,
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
      use: { ...devices['Desktop Chrome'], viewport, hasTouch: true },
    },
    {
      name: 'webkit-390',
      use: { ...devices['Desktop Safari'], viewport, hasTouch: true },
    },
  ],
})
