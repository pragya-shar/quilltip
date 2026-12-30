import { defineConfig, devices } from '@playwright/test'
import { READ_PROJECTS } from './projects'

// The article view (port 4220). Serve it first:
//   bun e2e/fixtures/read/server.mjs
// Phone (390, touch) and desktop (1440), in Chromium and WebKit. Input is
// real: touch taps on touch contexts, keys on the keyboard, mouse drags on
// the desktop; no synthetic events and no `force`.
const phone = { width: 390, height: 844 }
const desktop = { width: 1440, height: 900 }

// READ_PROJECTS (names, comma-separated) keeps only those projects: CI runs
// each engine in a job of its own (e2e/suites/read.ts). Unset, every project
// runs.
const only = process.env.READ_PROJECTS?.split(',').map((name) => name.trim())

const projects = [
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
  {
    name: 'webkit-1440',
    use: { ...devices['Desktop Safari'], viewport: desktop },
  },
]
// The projects are exactly those ./projects.ts names, which CI's shards are
// checked against.
const named = READ_PROJECTS.map((project) => project.name).join(',')
if (projects.map((project) => project.name).join(',') !== named)
  throw new Error(`Article projects differ from e2e/fixtures/read/projects.ts`)
const unknown = only?.filter((name) => !projects.some((p) => p.name === name))
if (unknown?.length) throw new Error(`No article project ${unknown.join(', ')}`)

export default defineConfig({
  testDir: '../..',
  testMatch:
    /read(-cover|-credited|-sentences|-tip-bar-fit|-bar-keeps-place|-places-forgotten|-words)?\.spec\.ts/,
  globalSetup: '../../global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 2,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${process.env.READ_FIXTURE_PORT ?? 4220}`,
    trace: 'on-first-retry',
  },
  projects: only
    ? projects.filter((project) => only.includes(project.name))
    : projects,
})
