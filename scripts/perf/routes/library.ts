import type { PerfRoutes } from './types'

/**
 * The Quilltip Library (`/library`), public and read in full with no
 * script: a list from the repository, so its page reads nothing.
 */
export const routes: PerfRoutes = {
  firstLoad: [
    {
      route: '/library',
      access: 'public',
      budgetKb: 180.9,
      account: { baseKb: 179.9, measuredAt: 'a12d2220' },
    },
  ],
  // Its first response with no script: e2e/reading-no-script.spec.ts.
  noScript: ['/library'],
  pageLoad: [
    {
      name: 'library',
      path: '/library',
      budget: {
        htmlKb: 44,
        cssKb: 28,
        fontKb: 101,
        cls: 0.05,
        lcpMobileMs: 2000,
      },
    },
  ],
  fontFallback: [{ name: 'library', path: '/library', gateMovement: true }],
}
