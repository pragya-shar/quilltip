import type { PerfRoutes } from './types'

/** The write package's measured routes. Owned by that package. */
export const routes: PerfRoutes = {
  // The desk and the editor screen, open to signed-out visitors. Each is
  // the shell plus a small frame; the editor (Tiptap) and the device store
  // (IndexedDB) load after first paint, and the first-load check refuses
  // both on every route. Budgets are the ceiling for routes open to
  // signed-out visitors until the first CI measurement sets them (that
  // measurement plus 2 KB).
  firstLoad: [
    { route: '/write', budgetKb: 195, access: 'public' },
    { route: '/write/[id]', budgetKb: 195, access: 'public' },
  ],
  // Their first response with JavaScript off (a plain page that says Write
  // needs it, never indexed): scripts/app-checks/write.ts.
  noScript: ['/write', '/write/[id]'],
  // No page-load or font entries: these are not reading pages, and the
  // reading face is measured on the article.
}
