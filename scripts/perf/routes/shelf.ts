import type { PerfRoutes } from './types'

/**
 * The Shelf (`/shelf`). A signed-out visitor loads it (its sections come
 * from this browser), so it is held to the budget for a public route:
 * first-load JavaScript at its first CI measurement plus 2 KB (at most
 * 195 KB for now; the target stays 150 KB), CLS at most 0.05 and a median
 * phone LCP of at most 2.0 s. The receipt is the balance's sheet, loaded only
 * when opened, so it is not part of this first load.
 */
export const routes: PerfRoutes = {
  firstLoad: [
    // To be set from the first CI measurement.
    { route: '/shelf', access: 'public', budgetKb: 195 },
  ],
  // Its first response with no script: e2e/reading-no-script.spec.ts, in
  // the shell's "reading without scripts" check.
  noScript: ['/shelf'],
  pageLoad: [
    {
      name: 'shelf',
      path: '/shelf',
      budget: {
        htmlKb: 44,
        cssKb: 28,
        fontKb: 101,
        cls: 0.05,
        lcpMobileMs: 2000,
      },
    },
  ],
  fontFallback: [{ name: 'shelf', path: '/shelf', gateMovement: true }],
}
