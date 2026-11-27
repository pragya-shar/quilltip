import type { PerfRoutes } from './types'

/**
 * The resource pages, public and read in full with no script: at most 150 KB
 * of first-load JavaScript each, CLS at most 0.05 and a median phone LCP of
 * at most 2.0 s on the longest (the Privacy Policy).
 */
export const routes: PerfRoutes = {
  firstLoad: [
    { route: '/support', access: 'public', budgetKb: 150 },
    { route: '/contact', access: 'public', budgetKb: 150 },
    { route: '/privacy', access: 'public', budgetKb: 150 },
    { route: '/terms', access: 'public', budgetKb: 150 },
  ],
  pageLoad: [
    {
      name: 'privacy',
      path: '/privacy',
      budget: {
        htmlKb: 44,
        cssKb: 28,
        fontKb: 101,
        cls: 0.05,
        lcpMobileMs: 2000,
      },
    },
  ],
  fontFallback: [{ name: 'privacy', path: '/privacy', gateMovement: true }],
}
