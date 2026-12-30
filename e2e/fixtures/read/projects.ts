/**
 * The article suite's Playwright projects, by name, with their engine. The
 * config (playwright.config.ts) draws exactly these; CI runs them in two
 * suites, one for each engine (e2e/suites/read.ts), and
 * scripts/ci/fixture-shards.test.ts holds that together they name each
 * project once, each in a shard that installs its engine. Plain data: no
 * Playwright import.
 */
export const READ_PROJECTS = [
  { name: 'chromium-390', engine: 'chromium' },
  { name: 'webkit-390', engine: 'webkit' },
  { name: 'chromium-1440', engine: 'chromium' },
  { name: 'webkit-1440', engine: 'webkit' },
] as const

export type ReadProjectName = (typeof READ_PROJECTS)[number]['name']
