import type { Redirect } from './types'

/**
 * The you package's redirects. Owned by that package. The old settings,
 * profile-edit, new-writer setup and feedback pages all end at You, where
 * the profile, the handle, feedback and the account are now.
 */
export const redirects: readonly Redirect[] = [
  { from: '/settings', to: '/you' },
  { from: '/settings/profile', to: '/you' },
  { from: '/profile', to: '/you' },
  { from: '/welcome', to: '/you' },
  // Feedback is a row on You now.
  { from: '/dashboard/feedback', to: '/you' },
]
