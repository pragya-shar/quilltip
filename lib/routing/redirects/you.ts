import type { Redirect } from './types'

/**
 * The you package's redirects. Owned by that package. The old settings,
 * profile-edit and new-writer setup pages all end at You, where the
 * profile, the handle and the account are now.
 */
export const redirects: readonly Redirect[] = [
  { from: '/settings', to: '/you' },
  { from: '/settings/profile', to: '/you' },
  { from: '/profile', to: '/you' },
  { from: '/welcome', to: '/you' },
]
