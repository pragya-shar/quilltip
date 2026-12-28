import type { FixtureSuite } from './types'

/** The you package's fixture suites. Owned by that package. */
export const suites: readonly FixtureSuite[] = [
  {
    // You (`/you`) in the shell over a stand-in backend: profile edits that
    // show at once and roll back, the handle rule, sign-out and the honest
    // delete-account sheet; then the passkeys sheet over emulated passkeys
    // (e2e/you-passkeys.spec.ts). Phone in Chromium and WebKit (its own
    // config).
    name: 'you',
    shard: 'account',
    server: 'e2e/fixtures/you/server.mjs',
    port: 4280,
    spec: 'e2e/you.spec.ts',
    config: 'e2e/fixtures/you/playwright.config.ts',
    env: {},
  },
]
