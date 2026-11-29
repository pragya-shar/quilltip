import type { PerfRoutes } from './types'

/** The writer package's measured routes. Owned by that package. */
export const routes: PerfRoutes = {
  // The writer page. It replaces the legacy writer page; its first load
  // carries the article view's tip bar for the dock. 195 KB, the public
  // ceiling for now: to be set from the first CI measurement plus 2 KB.
  firstLoad: [{ route: '/[username]', budgetKb: 195, access: 'public' }],
  // Its first response with no script: scripts/app-checks/writer.ts.
  noScript: ['/[username]'],
}
