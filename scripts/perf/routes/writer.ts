import { FIXTURE_WRITER } from '../convex-fixture'
import type { PerfRoutes } from './types'

/** The writer package's measured routes. Owned by that package. */
export const routes: PerfRoutes = {
  // The writer page. It replaces the legacy writer page; its first load
  // carries the article view's tip bar for the dock. Its budget is its
  // account (FirstLoadAccount in ./types): the base CI's first-load job
  // measured at 6ca4986b (run 46384779818). The tip bar work merged since
  // 6fc0940c (902's follow-ups, 910, 916 and 917) used the room the last
  // base left, with no change to this route's own code. Plus 1 KB of room,
  // held to the public ceiling of 195 KB. CI's first-load job checks it on
  // every push. The writer page is the limit for every tip bar change: at
  // the ceiling, measuring the base again can never add room. A change must
  // fit the room CI shows, or bring an equal trim.
  firstLoad: [
    {
      route: '/[username]',
      budgetKb: 195,
      access: 'public',
      account: { baseKb: 194.1, measuredAt: '6ca4986b' },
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
