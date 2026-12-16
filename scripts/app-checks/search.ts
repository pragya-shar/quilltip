import type { AppCheck } from './types'

/**
 * The search package's production-build checks. Owned by that package.
 * `search`: the results page in the first response with JavaScript off,
 * the plain GET form, and noindex on every search page (Chromium, WebKit).
 */
export const checks: readonly AppCheck[] = [
  {
    name: 'search',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/search/app.config.ts',
    ],
  },
]
