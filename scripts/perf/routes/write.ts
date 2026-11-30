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
  // The desk, signed out at first load. Its content is this device's drafts
  // (kept in the browser, written signed out too), so the server cannot know
  // whether the desk is empty: the server HTML holds the heading and the
  // skeleton that keeps the space, and the largest paint (the empty desk's
  // line, or the draft last edited) comes after the device read. Budgets:
  // measured on a production build (server HTML 31 KB, CSS 16 KB, fonts
  // 59 KB; CLS 0.000 on both profiles) plus 2 KB; the phone largest paint
  // gated at 2500 ms.
  pageLoad: [
    {
      name: 'write desk',
      path: '/write',
      budget: {
        htmlKb: 33,
        cssKb: 18,
        fontKb: 61,
        cls: 0.05,
        // As the routes drawn from the browser's session: CI measured a
        // median of 2284 ms (2272 to 2316) on the phone profile.
        lcpMobileMs: 2500,
        lcpInServerHtml: false,
        deviceHeld: true,
      },
    },
  ],
  // No font entries: the reading face is measured on the article.
}
