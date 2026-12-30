import type { FixtureSuite } from './types'
import type { ReadProjectName } from '../fixtures/read/projects'

// Another port for a run beside a server that is already up.
const PORT = Number(process.env.READ_FIXTURE_PORT ?? 4220)

const read = (
  name: string,
  port: number,
  projects: readonly ReadProjectName[]
): FixtureSuite => ({
  name,
  server: 'e2e/fixtures/read/server.mjs',
  port,
  spec: 'e2e/read.spec.ts',
  config: 'e2e/fixtures/read/playwright.config.ts',
  env: {
    READ_FIXTURES: '1',
    READ_FIXTURE_PORT: String(port),
    READ_PROJECTS: projects.join(','),
  },
  serverEnv: { READ_FIXTURE_PORT: String(port) },
  shard: name,
})

/** The read package's fixture suites. Owned by that package. */
export const suites: readonly FixtureSuite[] = [
  // The article view on a fake payments runtime: choosing a line, the tip
  // bar by touch and keyboard, the tip exactly once across a reload, the
  // receipt, the reader's place, and the shared sentence vectors in each
  // engine. 390 with touch and 1440 (its own config). Too long for one job on
  // CI (31 to 35 minutes of 43 in release 74), so each engine is a suite of
  // its own, on its own port and in its own shard. `--suite
  // read-chromium,read-webkit` is the whole suite.
  // scripts/ci/fixture-shards.test.ts holds the two to the config's projects
  // (e2e/fixtures/read/projects.ts).
  read('read-chromium', PORT, ['chromium-390', 'chromium-1440']),
  read('read-webkit', PORT + 1, ['webkit-390', 'webkit-1440']),
  {
    // The article built with the first-tip path on: a passkey reader's
    // press on a phone without a live key for their practice money (the key
    // step, then that one tip), and every other account's own press, at a
    // phone width in Chromium and WebKit. Under a minute: it runs in the
    // surfaces shard.
    name: 'read-renew',
    server: 'e2e/fixtures/read/server.mjs',
    port: 4222,
    spec: 'e2e/read-renew.spec.ts',
    config: 'e2e/fixtures/read/renew.config.ts',
    env: {},
    serverEnv: { READ_FIXTURE_PORT: '4222', READ_FIXTURE_FIRST_TIP: '1' },
  },
  {
    // The article built with Tip from wallet on, and the first-tip path:
    // one press, one wallet approval, Sending until the server verifies
    // it, then Sent; a declined approval that sends nothing; the tip kept
    // across a reload; the phone's wallets and help, with and without
    // WalletConnect. An emulated wallet and server, at 390 and 320 with
    // touch. With it, every sentence the bar can say, at large text
    // (e2e/read-bar-notes.spec.ts). It runs in the surfaces shard.
    name: 'read-wallet-tip',
    server: 'e2e/fixtures/read/server.mjs',
    port: 4223,
    spec: 'e2e/read-wallet-tip.spec.ts',
    config: 'e2e/fixtures/read/wallet-tip.config.ts',
    env: {},
    serverEnv: {
      READ_FIXTURE_PORT: '4223',
      READ_FIXTURE_WALLET_TIP: '1',
      READ_FIXTURE_FIRST_TIP: '1',
    },
  },
]
