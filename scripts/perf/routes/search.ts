import type { PerfRoutes } from './types'

/**
 * Search (`/search`), a public pushed screen: first-load JavaScript within
 * its account (at most 195 KB for now; the target stays 150 KB), CLS at
 * most 0.05 and a median phone LCP of at most 2.0 s, measured on a results
 * page of the fixture backend.
 */
export const routes: PerfRoutes = {
  firstLoad: [
    // Its account: the measured base and 1 KB of room (FirstLoadAccount in
    // ./types). The base is a production build of this commit; the shell
    // plus the field and the live search client.
    {
      route: '/search',
      access: 'public',
      budgetKb: 184.8,
      account: { baseKb: 183.8, measuredAt: 'd0ae240b' },
    },
  ],
  // Its first response with no script is checked on a production build
  // (scripts/app-checks/search.ts, e2e/search-app.spec.ts).
  noScript: ['/search'],
  pageLoad: [
    {
      name: 'search',
      path: '/search?q=lamp',
      budget: {
        htmlKb: 44,
        cssKb: 28,
        fontKb: 101,
        cls: 0.05,
        lcpMobileMs: 2000,
      },
    },
  ],
  fontFallback: [
    { name: 'search', path: '/search?q=lamp', gateMovement: true },
  ],
}
