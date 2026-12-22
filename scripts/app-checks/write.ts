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
  {
    // The desk's first paint, signed out: the invitation before any of the
    // page's code in a browser that keeps nothing, and never an empty desk
    // before a draft in one that keeps one. Chromium and WebKit.
    name: 'the write desk’s first paint',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/write/first-paint.config.ts',
    ],
  },
]
