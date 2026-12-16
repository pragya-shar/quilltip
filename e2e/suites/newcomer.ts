import type { FixtureSuite } from './types'

/** The newcomer package's fixture suites. Owned by that package. */
export const suites: readonly FixtureSuite[] = [
  {
    // A newcomer's first tip with a passkey, on fixture services: every
    // state and failure in Chromium and WebKit, layout at 360, 390 and
    // 412 in light and dark.
    name: 'newcomer',
    shard: 'newcomer',
    server: 'e2e/fixtures/newcomer/server.mjs',
    port: 4290,
    spec: 'e2e/newcomer.spec.ts',
    config: 'e2e/fixtures/newcomer/playwright.config.ts',
    env: {},
  },
  {
    // The article's own tip bar built with the first-tip path on (the read
    // fixture): a first tip's end said on another article, with the longest
    // names, at phone widths in Chromium and WebKit.
    name: 'newcomer-article',
    shard: 'newcomer',
    server: 'e2e/fixtures/read/server.mjs',
    port: 4292,
    spec: 'e2e/newcomer-article.spec.ts',
    config: 'e2e/fixtures/read/first-tip.config.ts',
    env: {},
    serverEnv: {
      READ_FIXTURE_PORT: '4292',
      READ_FIXTURE_FIRST_TIP: '1',
      READ_FIXTURE_WALLET_TIP: '1',
    },
  },
]
