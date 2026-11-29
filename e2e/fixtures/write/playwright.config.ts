import { defineConfig, devices } from '@playwright/test'
import { WRITE_PROJECTS } from './projects'

// Write (port 4300, or WRITE_FIXTURE_PORT). Serve it first:
//   bun e2e/fixtures/write/server.mjs
// Phone (390, touch), tablet (768) and desktop (1440), in Chromium and
// WebKit. Each test has its own run on the fixture account (a cookie), so
// tests in parallel never share drafts.
const phone = { width: 390, height: 844 }
// WRITE_PROJECTS (names, comma-separated) keeps only those projects: CI runs
// the spec in three jobs (e2e/suites/write.ts). Unset, every project runs.
const only = process.env.WRITE_PROJECTS?.split(',').map((name) => name.trim())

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
    name: 'chromium-768',
    use: {
      ...devices['Desktop Chrome'],
      viewport: { width: 768, height: 1024 },
    },
  },
  {
    name: 'chromium-1440',
    use: {
      ...devices['Desktop Chrome'],
      viewport: { width: 1440, height: 900 },
    },
  },
  {
    name: 'webkit-1440',
    use: {
      ...devices['Desktop Safari'],
      viewport: { width: 1440, height: 900 },
    },
  },
]
// The projects are exactly those ./projects.ts names, which CI's shards
// are checked against.
const named = WRITE_PROJECTS.map((project) => project.name).join(',')
if (projects.map((project) => project.name).join(',') !== named)
  throw new Error(`Write projects differ from e2e/fixtures/write/projects.ts`)
const unknown = only?.filter((name) => !projects.some((p) => p.name === name))
if (unknown?.length) throw new Error(`No Write project ${unknown.join(', ')}`)

export default defineConfig({
  testDir: '../..',
  testMatch: /write\.spec\.ts/,
  globalSetup: '../../global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 2,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${process.env.WRITE_FIXTURE_PORT ?? 4300}`,
    trace: 'on-first-retry',
  },
  projects: only
    ? projects.filter((project) => only.includes(project.name))
    : projects,
})
