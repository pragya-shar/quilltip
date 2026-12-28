import { defineConfig, devices } from '@playwright/test'

// You (port 4280; YOU_FIXTURE_PORT moves both). Serve it first:
//   bun e2e/fixtures/you/server.mjs
// Phones (360 and 390) and tablet (768), touch, in Chromium and WebKit.
// Real input only.
const port = Number(process.env.YOU_FIXTURE_PORT ?? 4280)
const widths = [
  { width: 360, height: 740 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
]

export default defineConfig({
  testDir: '../..',
  testMatch: /you(-passkeys)?\.spec\.ts/,
  globalSetup: '../../global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 2,
  reporter: 'list',
  timeout: 60_000,
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'on-first-retry' },
  projects: widths.flatMap((viewport) => [
    {
      name: `chromium-${viewport.width}`,
      use: {
        ...devices['Desktop Chrome'],
        viewport,
        hasTouch: true,
        isMobile: viewport.width < 768,
      },
    },
    {
      name: `webkit-${viewport.width}`,
      use: { ...devices['Desktop Safari'], viewport, hasTouch: true },
    },
  ]),
})
