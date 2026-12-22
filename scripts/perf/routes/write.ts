import type { PerfRoutes } from './types'

/** The write package's measured routes. Owned by that package. */
export const routes: PerfRoutes = {
  // The desk and the editor screen, open to signed-out visitors. Each is
  // the shell plus a small frame; the editor (Tiptap) and the device store
  // (IndexedDB) load after first paint, and the first-load check refuses
  // both on every route. Each budget is its account: CI's measured base and
  // 1 KB of room (FirstLoadAccount in ./types).
  firstLoad: [
    {
      route: '/write',
      budgetKb: 191.8,
      access: 'public',
      account: { baseKb: 190.8, measuredAt: '938822f3' },
    },
    {
      route: '/write/[id]',
      budgetKb: 183.6,
      access: 'public',
      account: { baseKb: 182.6, measuredAt: '938822f3' },
    },
  ],
  // Their first response with JavaScript off (a plain page that says Write
  // needs it, never indexed): scripts/app-checks/write.ts.
  noScript: ['/write', '/write/[id]'],
  // The desk, signed out, in a browser that keeps no draft: the invitation
  // and its link are in the server HTML and in the first paint
  // (components/write/DeskFirstPaint.tsx). A browser that keeps a draft sees
  // the space for it first, then the draft once the device has been read.
  // Budgets: measured on a production build (server HTML 31 KB, CSS 19 KB,
  // fonts 59 KB; CLS 0.000 on both profiles) plus 2 KB.
  pageLoad: [
    {
      name: 'write desk',
      path: '/write',
      budget: {
        htmlKb: 33,
        cssKb: 21,
        fontKb: 61,
        cls: 0.05,
        lcpMobileMs: 2000,
      },
    },
  ],
  // No font entries: the reading face is measured on the article.
}
