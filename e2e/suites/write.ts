import type { FixtureSuite } from './types'
import type { WriteProjectName } from '../fixtures/write/projects'

const write = (
  name: string,
  port: number,
  projects: readonly WriteProjectName[],
  shard: string
): FixtureSuite => ({
  name,
  server: 'e2e/fixtures/write/server.mjs',
  port,
  spec: 'e2e/write.spec.ts',
  config: 'e2e/fixtures/write/playwright.config.ts',
  env: { WRITE_FIXTURE_PORT: String(port), WRITE_PROJECTS: projects.join(',') },
  serverEnv: { WRITE_FIXTURE_PORT: String(port) },
  shard,
})

/**
 * The write package's fixture suites. Owned by that package.
 *
 * The desk and the editor on a fixture account: the ten fault journeys
 * (reload, closing, offline, a failing and a slow account, two devices, a
 * 900 KB paste, signed out, sign-out, an old draft), the desk, the toolbar,
 * pictures, Read it, publishing. One spec, its own config: 390 with touch,
 * 768 and 1440, in Chromium and WebKit. The whole spec is too long for one
 * CI job, so it runs as three suites by project, each on its own port and in
 * its own shard: `--suite write-phone,write-wide,write-webkit-wide` is the
 * whole spec. scripts/ci/fixture-shards.test.ts holds the three to the
 * config's projects (e2e/fixtures/write/projects.ts).
 */
export const suites: readonly FixtureSuite[] = [
  write('write-phone', 4300, ['chromium-390', 'webkit-390'], 'write-phone'),
  write('write-wide', 4301, ['chromium-768', 'chromium-1440'], 'write-wide'),
  write('write-webkit-wide', 4302, ['webkit-1440'], 'write-webkit-wide'),
]
