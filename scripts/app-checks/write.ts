import type { AppCheck } from './types'

/** The write package's production-build checks. Owned by that package. */
export const checks: readonly AppCheck[] = [
  {
    // The desk and the editor with JavaScript off (a plain page that says
    // Write needs it, never indexed), a malformed draft address answered
    // 404, and the earlier editor's addresses answered 308 by the proxy.
    // Chromium and WebKit.
    name: 'write without scripts and its old addresses',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/write/production.config.ts',
    ],
  },
]
