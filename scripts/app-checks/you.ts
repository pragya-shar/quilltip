import type { AppCheck } from './types'

/** The you package's production-build checks. Owned by that package. */
export const checks: readonly AppCheck[] = [
  {
    // /you with JavaScript off, and the redirects from the older settings
    // pages, in Chromium and WebKit.
    name: 'you without scripts',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/you/app.config.ts',
    ],
  },
]
