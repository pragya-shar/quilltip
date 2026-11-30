import type { FixtureSuite } from './types'

/** The newcomer package's fixture suites. Owned by that package. */
export const suites: readonly FixtureSuite[] = [
  {
    // A newcomer's first tip with a passkey, on fixture services: every
    // state and failure in Chromium and WebKit, layout at 360, 390 and
    // 412 in light and dark.
    name: 'newcomer',
    server: 'e2e/fixtures/newcomer/server.mjs',
    port: 4290,
    spec: 'e2e/newcomer.spec.ts',
    config: 'e2e/fixtures/newcomer/playwright.config.ts',
    env: {},
  },
]
