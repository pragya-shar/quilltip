import type { FixtureSuite } from './types'
import type { PocketProjectName } from '../fixtures/pocket/projects'

const pocket = (
  name: string,
  port: number,
  projects: readonly PocketProjectName[]
): FixtureSuite => ({
  name,
  server: 'e2e/fixtures/pocket/server.mjs',
  port,
  spec: 'e2e/pocket(-no-script|-words)?.spec.ts',
  config: 'e2e/fixtures/pocket/playwright.config.ts',
  env: {
    POCKET_FIXTURES: '1',
    POCKET_FIXTURE_PORT: String(port),
    POCKET_PROJECTS: projects.join(','),
  },
  serverEnv: { POCKET_FIXTURE_PORT: String(port) },
  shard: name,
})

/** The pocket package's fixture suites. Owned by that package. */
export const suites: readonly FixtureSuite[] = [
  // The balance on the application shell, on fixture money: phone, tablet
  // and desktop, and /pocket with no script. Too long for one job on CI (75
  // minutes together in release 74), so it runs as four suites, each on its
  // own port and in its own shard: for each engine the phone, then the two
  // wider widths. `--suite pocket-chromium-phone,pocket-chromium-wide,
  // pocket-webkit-phone,pocket-webkit-wide` is the whole suite.
  // scripts/ci/fixture-shards.test.ts holds the four to the config's projects
  // (e2e/fixtures/pocket/projects.ts).
  pocket('pocket-chromium-phone', 4210, ['chromium-390', 'chromium-no-script']),
  pocket('pocket-chromium-wide', 4214, ['chromium-768', 'chromium-1440']),
  pocket('pocket-webkit-phone', 4211, ['webkit-390', 'webkit-no-script']),
  pocket('pocket-webkit-wide', 4213, ['webkit-768', 'webkit-1440']),
  {
    // Add money, quick tips and turning them off, on an emulated wallet
    // and network: phones at 360, 390 and 412 in Chromium and WebKit.
    name: 'add-money',
    server: 'e2e/fixtures/add-money/server.mjs',
    port: 4212,
    spec: 'e2e/add-money.spec.ts',
    config: 'e2e/fixtures/add-money/playwright.config.ts',
    env: { ADD_MONEY_FIXTURES: '1' },
    // About five minutes on its own: with the other surfaces it passed the
    // surfaces shard's time.
    shard: 'add-money',
  },
]
