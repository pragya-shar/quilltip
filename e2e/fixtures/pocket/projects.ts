/**
 * The Pocket suite's Playwright projects, by name, with their engine. The
 * config (playwright.config.ts) draws exactly these; CI runs them in three
 * suites, by engine and width (e2e/suites/pocket.ts), and
 * scripts/ci/fixture-shards.test.ts holds that together they name each
 * project once, each in a shard that installs its engine. Plain data: no
 * Playwright import.
 */
export const POCKET_PROJECTS = [
  { name: 'chromium-390', engine: 'chromium' },
  { name: 'webkit-390', engine: 'webkit' },
  { name: 'chromium-768', engine: 'chromium' },
  { name: 'webkit-768', engine: 'webkit' },
  { name: 'chromium-1440', engine: 'chromium' },
  { name: 'webkit-1440', engine: 'webkit' },
  { name: 'chromium-no-script', engine: 'chromium' },
  { name: 'webkit-no-script', engine: 'webkit' },
] as const

export type PocketProjectName = (typeof POCKET_PROJECTS)[number]['name']
