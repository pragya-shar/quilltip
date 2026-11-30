import { FIXTURE_WRITER } from '../convex-fixture'
import type { PerfRoutes } from './types'

/** The writer package's measured routes. Owned by that package. */
export const routes: PerfRoutes = {
  // The writer page. It replaces the legacy writer page; its first load
  // carries the article view's tip bar for the dock. Its budget is its
  // account (FirstLoadAccount in ./types): the base measured on a local
  // production build of 6fc0940c: merged with the base at 8c5f4dd7, whose
  // tip bar and money layer grew this route, and with the dock's payout
  // address. Plus 1 KB of room. CI's first-load job checks it on every
  // push.
  firstLoad: [
    {
      route: '/[username]',
      budgetKb: 194.4,
      access: 'public',
      account: { baseKb: 193.4, measuredAt: '6fc0940c' },
    },
  ],
  // A pushed screen: the shell's back link (a plain link to Today) is its
  // way home, also on the unreachable state.
  wayHome: [
    {
      path: `/${FIXTURE_WRITER}`,
      wayHome: { within: 'main', role: 'link', name: 'Back to Today' },
    },
  ],
  // Its first response with no script: scripts/app-checks/writer.ts.
  noScript: ['/[username]'],
}
