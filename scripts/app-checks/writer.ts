import type { AppCheck } from './types'

/** The writer package's production-build checks. Owned by that package. */
export const checks: readonly AppCheck[] = [
  {
    // The writer page with JavaScript off, real 404s and no legacy page;
    // Chromium and WebKit.
    name: 'writer page without scripts',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/writer/no-script.config.ts',
    ],
  },
  {
    name: 'writer share sheet',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/writer/share.config.ts',
    ],
  },
]
