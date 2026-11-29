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
