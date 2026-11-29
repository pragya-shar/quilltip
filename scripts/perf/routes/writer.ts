import type { PerfRoutes } from './types'

/** The writer package's measured routes. Owned by that package. */
export const routes: PerfRoutes = {
  // The writer page. It replaces the legacy writer page; its first load
  // carries the article view's tip bar for the dock. Its budget is its
  // account (FirstLoadAccount in ./types): the base measured on a local
  // production build of 608c1eb7 (merged with the base at 42848607), and
  // 1 KB of room. CI's first-load job checks it on every push.
  firstLoad: [
    {
      route: '/[username]',
      budgetKb: 192.5,
      access: 'public',
      account: { baseKb: 191.5, measuredAt: '608c1eb7' },
    },
  ],
  // Its first response with no script: scripts/app-checks/writer.ts.
  noScript: ['/[username]'],
}
