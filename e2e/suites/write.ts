import type { FixtureSuite } from './types'

/** The write package's fixture suites. Owned by that package. */
export const suites: readonly FixtureSuite[] = [
  {
    // The desk and the editor on a fixture account: the ten fault
    // journeys (reload, closing, offline, a failing and a slow account,
    // two devices, a 900 KB paste, signed out, sign-out, an old draft), the
    // desk, the toolbar, pictures, Read it. 390 with touch, 768 and 1440,
    // in Chromium and WebKit (its own config).
    name: 'write',
    server: 'e2e/fixtures/write/server.mjs',
    port: 4300,
    spec: 'e2e/write.spec.ts',
    config: 'e2e/fixtures/write/playwright.config.ts',
    env: {},
  },
]
