import type { PerfRoutes } from './types'

/** The application shell's own routes (app/(app)). */
export const routes: PerfRoutes = {
  // The shell on a public reading page: its providers, navigation and design
  // system, with no legacy code. Its first CI measurement was 180.9 KB:
  // React and the Next.js runtime, and the backend client with its auth,
  // are in every first load. Budget: that measurement plus 2, rounded up.
  // Moving the backend client out of public first loads brings it toward
  // the 150 KB target.
  firstLoad: [
    // The shell's reading sample. Its budget is its account: CI's measured
    // base, a line for each package's bytes since, and 1 KB of room
    // (FirstLoadAccount in ./types). A change that adds bytes to every
    // shell page adds its line here.
    {
      route: '/system/reading',
      budgetKb: 188,
      access: 'public',
      account: { baseKb: 187.0, measuredAt: '2c0a9db7' },
    },
    // The placeholder until the Shelf package's page replaces it: the same
    // shell as the reading sample, so the same budget until its first
    // measurement (then that plus 2). It drops out when
    // scripts/perf/routes/shelf.ts names /shelf; nothing here changes.
    { route: '/shelf', budgetKb: 183, access: 'public' },
  ],
  // e2e/reading-no-script.spec.ts, in the "reading without scripts" check.
  noScript: ['/system/reading', '/system/unreachable', '/shelf'],
  unmeasured: [
    {
      route: '/p/[code]',
      reason:
        "A shared line's page: its first load is the article view's, measured on /[username]/[slug]; it gets its own budget and no-script check with a fixture share before readers reach it.",
    },
    {
      route: '/system',
      reason:
        'The design system gallery: every component and its demos, noindex, for builders and review; not a page readers reach.',
    },
    {
      route: '/system/unreachable',
      reason:
        'A sample of the unreachable state; its first load is the reading sample, which is measured.',
    },
  ],
  // HTML and CSS held to the legacy article page's budget. Fonts: Literata
  // roman (60 KB, preloaded) and italic (62 KB, the sample has italics),
  // the design's reading face with optical sizing; the legacy
  // article's 101 KB carried two smaller faces.
  pageLoad: [
    {
      name: 'shell reading',
      path: '/system/reading',
      // CLS and LCP at the public-route limits.
      budget: {
        htmlKb: 44,
        cssKb: 28,
        fontKb: 125,
        cls: 0.05,
        lcpMobileMs: 2000,
      },
    },
  ],
  // Literata and its next/font fallback.
  fontFallback: [
    { name: 'shell reading', path: '/system/reading', gateMovement: true },
  ],
}
