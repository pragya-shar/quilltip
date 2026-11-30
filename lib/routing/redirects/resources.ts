import type { Redirect } from './types'

/**
 * The resources package's redirects. Owned by that package.
 * The old wallet guide (`/guide`) and status page (`/status`) sent
 * readers to wallet practice. Help & Support now answers both: the guide
 * lands on its wallet section, which links on to wallet practice.
 */
export const redirects: readonly Redirect[] = [
  { from: '/guide', to: '/support#wallet' },
  { from: '/status', to: '/support' },
]
