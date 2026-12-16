import type { FixtureSuite } from './types'

/**
 * The shelf package's fixture suites. Owned by that package.
 *
 * `shelf`: the Shelf rendered on the server and hydrated in the real shell,
 * with a fake account and the browser's real storage: the three sections
 * and their empty states, removing with Undo, a hostile store, the receipt
 * opened by id, no movement when the account answers, widths 360 to 390,
 * and the page with JavaScript off (Chromium and WebKit, its own config).
 */
export const suites: readonly FixtureSuite[] = [
  {
    name: 'shelf',
    server: 'e2e/fixtures/shelf/server.mjs',
    port: 4240,
    spec: 'e2e/shelf.spec.ts',
    config: 'e2e/fixtures/shelf/playwright.config.ts',
    env: {},
  },
]
