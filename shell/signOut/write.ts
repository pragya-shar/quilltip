import type { SignOutCleanup } from './types'

/** What the write package clears on sign-out. Owned by that package. */
export const cleanups: readonly SignOutCleanup[] = [
  {
    // Drafts the account fully holds; unsaved words stay for their writer.
    name: 'drafts saved to the account',
    run: () =>
      import('@/lib/drafts/signOut').then((m) =>
        m.clearOnSignOut().then(() => {})
      ),
  },
]
