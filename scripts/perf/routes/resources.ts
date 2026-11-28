import type { PerfRoutes } from './types'

/**
 * The resource pages, public and read in full with no script: first-load
 * JavaScript at each page's first CI measurement plus 2 KB (at most 195 KB
 * for now; the target stays 150 KB), CLS at most 0.05 and a median phone LCP
 * of at most 2.0 s on the longest (the Privacy Policy).
 */
export const routes: PerfRoutes = {
  // Each to be set from the first CI measurement.
  firstLoad: [
    { route: '/support', access: 'public', budgetKb: 195 },
    { route: '/contact', access: 'public', budgetKb: 195 },
    { route: '/privacy', access: 'public', budgetKb: 195 },
    { route: '/terms', access: 'public', budgetKb: 195 },
  ],
  // Their first response with no script: e2e/reading-no-script.spec.ts, in
  // the shell's "reading without scripts" check.
  noScript: ['/support', '/contact', '/privacy', '/terms'],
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
