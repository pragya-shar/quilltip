import type { PerfRoutes } from './types'

/**
 * The resource pages, public and read in full with no script: first-load
 * JavaScript within each page's account (at most 195 KB for now; the
 * target stays 150 KB), CLS at most 0.05 and a median phone LCP of at most
 * 2.0 s on the longest (the Privacy Policy).
 */
export const routes: PerfRoutes = {
  // Each page's account: the measured base and 1 KB of room
  // (FirstLoadAccount in ./types). The bases are a production build of this
  // commit: the shell and the reading typography; Privacy adds its
  // analytics choice.
  firstLoad: [
    {
      route: '/support',
      access: 'public',
      budgetKb: 182.7,
      account: { baseKb: 181.7, measuredAt: 'b754dd9a' },
    },
    {
      route: '/contact',
      access: 'public',
      budgetKb: 182.7,
      account: { baseKb: 181.7, measuredAt: 'b754dd9a' },
    },
    {
      route: '/privacy',
      access: 'public',
      budgetKb: 183.6,
      account: { baseKb: 182.6, measuredAt: 'b754dd9a' },
    },
    {
      route: '/terms',
      access: 'public',
      budgetKb: 182.7,
      account: { baseKb: 181.7, measuredAt: 'b754dd9a' },
    },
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
