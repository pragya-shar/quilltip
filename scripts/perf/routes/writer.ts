import { FIXTURE_WRITER } from '../convex-fixture'
import type { PerfRoutes } from './types'

/** The writer package's measured routes. Owned by that package. */
export const routes: PerfRoutes = {
  // The writer page. It replaces the legacy writer page; its first load
  // carries the article view's tip bar for the dock. Its budget is its
  // account (FirstLoadAccount in ./types): the base measured on a local
  // production build of 8651d2b1 (merged with the base at e21569ae, whose
  // tip bar grew this route by 1 KB), and 1 KB of room. CI's first-load job
  // checks it on every push.
  firstLoad: [
    {
      route: '/[username]',
      budgetKb: 193.5,
      access: 'public',
      account: { baseKb: 192.5, measuredAt: '8651d2b1' },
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
