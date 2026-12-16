import type { FixtureSuite } from './types'

/**
 * The search package's fixture suites. Owned by that package.
 *
 * `search`: the search page rendered on the server and hydrated in the real
 * shell with fixture results: the empty, results, nothing-found and failed
 * states, keyboard use, a hostile and a long query, landmarks, widths, and
 * the plain GET form with JavaScript off (its own config).
 */
export const suites: readonly FixtureSuite[] = [
  {
    name: 'search',
    server: 'e2e/fixtures/search/server.mjs',
    port: 4260,
    spec: 'e2e/search.spec.ts',
    config: 'e2e/fixtures/search/playwright.config.ts',
    env: {},
  },
]
