import type { PerfRoutes } from './types'

/**
 * The Quilltip Library (`/library`), public and read in full with no
 * script: a list from the repository, once the backend says it is open.
 */
export const routes: PerfRoutes = {
  firstLoad: [
    {
      route: '/library',
      access: 'public',
      budgetKb: 179.2,
      account: { baseKb: 178.2, measuredAt: '62ff8e4a' },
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
