import type { AppCheck } from './types'

/** The shell's own production-build checks. */
export const checks: readonly AppCheck[] = [
  {
    // Public reading with JavaScript off, Chromium and WebKit.
    name: 'reading without scripts',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/system/no-script.config.ts',
    ],
  },
  {
    // The cascade layers in their order on every listed route, from the
    // CSS the build emitted (scripts/perf/css-layers.ts).
    name: 'cascade layer order',
    command: ['bun', 'scripts/perf/css-layer-order.ts'],
  },
  {
    // The article route's static files, read from this build's manifest for
    // the warm-up on Today and the Shelf: none read is a failure.
    name: 'article route files',
    command: ['bun', 'scripts/perf/article-route-files-check.ts'],
  },
  {
    // Crossing from the legacy pages: the stored theme and the balance
    // item before paint, under the CSP, Chromium and WebKit.
    name: 'crossing into the shell',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/system/crossing.config.ts',
    ],
  },
  {
    // An open sheet is one history entry, with the real router: Back
    // closes it in place. Chromium and WebKit.
    name: 'sheets and Back',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/system/sheet-back.config.ts',
    ],
  },
  {
    // A sheet whose code does not arrive, with the real bundler: offline,
    // an earlier version's file (404), a passing fault, Try again, an open
    // after a failure and the connection coming back. Chromium and WebKit.
    name: 'a sheet whose code does not arrive',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/system/sheet-load.config.ts',
    ],
  },
  {
    // No console error and no /_vercel request off Vercel: Today, an
    // article and the Shelf, Chromium and WebKit.
    name: 'no console errors',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/system/console.config.ts',
    ],
  },
  {
    // Today, an article, the Shelf and Back with the real route tree and
    // router: no new document between pages. Chromium and WebKit.
    name: 'one document between pages',
    command: [
      'bunx',
      'playwright',
      'test',
      '--config',
      'e2e/fixtures/system/page-journey.config.ts',
    ],
  },
]
