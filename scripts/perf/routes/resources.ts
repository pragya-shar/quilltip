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
  // commit, with the shell's chunk rule: the shell and the reading
  // typography; Privacy adds its analytics choice.
  firstLoad: [
    {
      route: '/support',
      access: 'public',
      budgetKb: 180.9,
      account: { baseKb: 179.9, measuredAt: 'a12d2220' },
    },
    {
      route: '/contact',
      access: 'public',
      budgetKb: 180.9,
      account: { baseKb: 179.9, measuredAt: 'a12d2220' },
    },
    {
      route: '/privacy',
      access: 'public',
      budgetKb: 181.8,
      account: { baseKb: 180.8, measuredAt: 'a12d2220' },
    },
    {
      route: '/terms',
      access: 'public',
      budgetKb: 180.9,
      account: { baseKb: 179.9, measuredAt: 'a12d2220' },
    },
  ],
  // Their first response with no script: e2e/reading-no-script.spec.ts, in
  // the shell's "reading without scripts" check.
  noScript: ['/support', '/contact', '/privacy', '/terms'],
  pageLoad: [
    {
      name: 'privacy',
      path: '/privacy',
      // The page is its text, and each paragraph is in the HTML twice: once
      // to read, once in the page's server-component payload. Measured 45 KB
      // of server HTML on the fixture backend, with the paragraph about
      // drafts and reading places in a browser. Budget: that measurement
      // plus 2.
      budget: {
        htmlKb: 47,
        cssKb: 28,
        fontKb: 101,
        cls: 0.05,
        lcpMobileMs: 2000,
      },
    },
  ],
  fontFallback: [{ name: 'privacy', path: '/privacy', gateMovement: true }],
}
