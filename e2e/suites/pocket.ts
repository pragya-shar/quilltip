import type { FixtureSuite } from './types'
import { POCKET_PROJECTS, type PocketEngine } from '../fixtures/pocket/projects'

const pocket = (engine: PocketEngine, port: number): FixtureSuite => ({
  name: `pocket-${engine}`,
  server: 'e2e/fixtures/pocket/server.mjs',
  port,
  spec: 'e2e/pocket(-no-script)?.spec.ts',
  config: 'e2e/fixtures/pocket/playwright.config.ts',
  env: {
    POCKET_FIXTURES: '1',
    POCKET_FIXTURE_PORT: String(port),
    POCKET_PROJECTS: POCKET_PROJECTS.filter((p) => p.engine === engine)
      .map((p) => p.name)
      .join(','),
  },
  serverEnv: { POCKET_FIXTURE_PORT: String(port) },
  shard: `pocket-${engine}`,
})

/** The pocket package's fixture suites. Owned by that package. */
export const suites: readonly FixtureSuite[] = [
  // The balance on the application shell, on fixture money: phone, tablet
  // and desktop, and /pocket with no script. About 26 minutes in one job on
  // CI, so it runs as two suites by engine, each on its own port and in its
  // own shard: `--suite pocket-chromium,pocket-webkit` is the whole suite.
  // scripts/ci/fixture-shards.test.ts holds the two to the config's projects
  // (e2e/fixtures/pocket/projects.ts).
  pocket('chromium', 4210),
  pocket('webkit', 4211),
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
