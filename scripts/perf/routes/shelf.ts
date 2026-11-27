import type { PerfRoutes } from './types'

/**
 * The Shelf (`/shelf`). A signed-out visitor loads it (its sections come
 * from this browser), so it is held to the budget for a public route: at
 * most 150 KB of first-load JavaScript, CLS at most 0.05 and a median phone
 * LCP of at most 2.0 s. The receipt is the balance's sheet, loaded only
 * when opened, so it is not part of this first load.
 */
export const routes: PerfRoutes = {
  firstLoad: [{ route: '/shelf', access: 'public', budgetKb: 150 }],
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
