import { defineConfig, devices } from '@playwright/test'

// A newcomer's first tip on fixture services, port 4290 (or
// NEWCOMER_FIXTURE_PORT). Serve it first:
//   bun e2e/fixtures/newcomer/server.mjs
// Every state at 390 in Chromium (Playwright's virtual authenticator) and
// WebKit (a stand-in for the system sheet); the layout checks also at 360
// and 412, light and dark. Passkeys need a host name, so the address is
// localhost, never 127.0.0.1.
const port = Number(process.env.NEWCOMER_FIXTURE_PORT ?? 4290)
const phone = (width: number) => ({ width, height: 844 })
const layout = /@layout/

const engines = {
  chromium: { ...devices['Desktop Chrome'], hasTouch: true, isMobile: true },
  webkit: { ...devices['Desktop Safari'], hasTouch: true },
} as const

const projects = (Object.keys(engines) as (keyof typeof engines)[]).flatMap(
  (engine) => [
    {
      name: `${engine}-390`,
      use: { ...engines[engine], viewport: phone(390) },
    },
    ...[360, 412].map((width) => ({
      name: `${engine}-${width}`,
      grep: layout,
      use: { ...engines[engine], viewport: phone(width) },
    })),
    ...[360, 390, 412].map((width) => ({
      name: `${engine}-${width}-dark`,
      grep: layout,
      use: {
        ...engines[engine],
        viewport: phone(width),
        colorScheme: 'dark' as const,
      },
    })),
  ]
)

export default defineConfig({
  testDir: '../..',
  testMatch: /newcomer\.spec\.ts/,
  globalSetup: '../../global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 2,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'on-first-retry',
    video: process.env.NEWCOMER_VIDEO ? 'on' : 'off',
  },
  projects,
})
