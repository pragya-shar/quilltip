import { defineConfig, devices } from '@playwright/test'
import { POCKET_PROJECTS } from './projects'

// The Pocket (balance) on the application shell, port 4210 or
// POCKET_FIXTURE_PORT. Serve it first:
//   bun e2e/fixtures/pocket/server.mjs
// Phone (390, touch), tablet (768, touch) and desktop (1440) in Chromium and WebKit, and the
// page with JavaScript off in both. Input is real: taps on touch contexts,
// keys on the keyboard, pointer clicks elsewhere.
const phone = { width: 390, height: 844 }
const tablet = { width: 768, height: 1024 }
const desktop = { width: 1440, height: 900 }
const scripted = /pocket(-words)?\.spec\.ts/
const noScript = /pocket-no-script\.spec\.ts/

// POCKET_PROJECTS (names, comma-separated) keeps only those projects: CI runs
// them in three jobs (e2e/suites/pocket.ts). Unset, every project runs.
const only = process.env.POCKET_PROJECTS?.split(',').map((name) => name.trim())

const projects = [
  {
    name: 'chromium-390',
    testMatch: scripted,
    use: {
      ...devices['Desktop Chrome'],
      viewport: phone,
      hasTouch: true,
      isMobile: true,
    },
  },
  {
    name: 'webkit-390',
    testMatch: scripted,
    use: { ...devices['Desktop Safari'], viewport: phone, hasTouch: true },
  },
  {
    name: 'chromium-768',
    testMatch: scripted,
    use: { ...devices['Desktop Chrome'], viewport: tablet, hasTouch: true },
  },
  {
    name: 'webkit-768',
    testMatch: scripted,
    use: { ...devices['Desktop Safari'], viewport: tablet, hasTouch: true },
  },
  {
    name: 'chromium-1440',
    testMatch: scripted,
    use: { ...devices['Desktop Chrome'], viewport: desktop },
  },
  {
    name: 'webkit-1440',
    testMatch: scripted,
    use: { ...devices['Desktop Safari'], viewport: desktop },
  },
  {
    name: 'chromium-no-script',
    testMatch: noScript,
    use: {
      ...devices['Desktop Chrome'],
      viewport: phone,
      javaScriptEnabled: false,
    },
  },
  {
    name: 'webkit-no-script',
    testMatch: noScript,
    use: {
      ...devices['Desktop Safari'],
      viewport: phone,
      javaScriptEnabled: false,
    },
  },
]
// The projects are exactly those ./projects.ts names, which CI's shards are
// checked against.
const named = POCKET_PROJECTS.map((project) => project.name).join(',')
if (projects.map((project) => project.name).join(',') !== named)
  throw new Error(`Pocket projects differ from e2e/fixtures/pocket/projects.ts`)
const unknown = only?.filter((name) => !projects.some((p) => p.name === name))
if (unknown?.length) throw new Error(`No Pocket project ${unknown.join(', ')}`)

export default defineConfig({
  testDir: '../..',
  testMatch: /pocket(-no-script|-words)?\.spec\.ts/,
  globalSetup: '../../global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 2,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${process.env.POCKET_FIXTURE_PORT ?? 4210}`,
    trace: 'on-first-retry',
  },
  projects: only
    ? projects.filter((project) => only.includes(project.name))
    : projects,
})
