import type { PerfRoutes } from './types'

/**
 * You (`/you`), a signed-in route: first-load JavaScript at its
 * measurement plus about 2 KB (186.0 KB gzip on overhaul/v3 a91dcf03, with
 * the sign-out flow and its dialog loaded after the page); CLS at most
 * 0.05. Its sheets and the sign-out flow load only when needed.
 */
export const routes: PerfRoutes = {
  firstLoad: [{ route: '/you', budgetKb: 188, access: 'signed-in' }],
  pageLoad: [
    {
      name: 'you',
      path: '/you',
      budget: {
        htmlKb: 44,
        cssKb: 28,
        fontKb: 101,
        cls: 0.05,
        lcpMobileMs: 2500,
        // Signed in from the browser's session: the server HTML holds the
        // page and its reserved space, not who is here.
        lcpInServerHtml: false,
      },
    },
  ],
}
