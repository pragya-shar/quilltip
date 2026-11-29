import type { PerfRoutes } from './types'

/**
 * You (`/you`), a signed-in route: first-load JavaScript at its first CI
 * measurement (187.3 KB gzip, on the shell of overhaul/v3 6b2de1af) plus
 * about 2 KB; CLS at most 0.05. Its sheets load only when they open.
 */
export const routes: PerfRoutes = {
  firstLoad: [{ route: '/you', budgetKb: 190, access: 'signed-in' }],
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
