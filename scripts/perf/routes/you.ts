import type { PerfRoutes } from './types'

/**
 * You (`/you`), a signed-in route: first-load JavaScript at its first CI
 * measurement plus 2 KB, at most 170 KB (gzip); CLS at most 0.05. Its
 * sheets load only when they open.
 */
export const routes: PerfRoutes = {
  firstLoad: [
    // To be set from the first CI measurement.
    { route: '/you', budgetKb: 170, access: 'signed-in' },
  ],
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
