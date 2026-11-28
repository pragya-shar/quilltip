import type { PerfRoutes } from './types'

/** The write package's measured routes. Owned by that package. */
export const routes: PerfRoutes = {
  // The desk and the editor screen, open to signed-out visitors. Each is
  // the shell plus a small frame; the editor (Tiptap) and the device store
  // (IndexedDB) load after first paint, and the first-load check refuses
  // both on every route. Budgets: the production build's first load plus
  // 2 KB (measured 189.9 KB and 180.6 KB gzip).
  firstLoad: [
    { route: '/write', budgetKb: 192, access: 'public' },
    { route: '/write/[id]', budgetKb: 183, access: 'public' },
  ],
  // Their first response with JavaScript off (a plain page that says Write
  // needs it, never indexed): scripts/app-checks/write.ts.
  noScript: ['/write', '/write/[id]'],
  // No page-load or font entries: these are not reading pages, and the
  // reading face is measured on the article.
}
