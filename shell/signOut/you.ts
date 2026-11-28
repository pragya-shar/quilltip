import type { SignOutCleanup, SignOutWarning } from './types'

/** What the you package clears on sign-out. Owned by that package. */
export const cleanups: readonly SignOutCleanup[] = [
  {
    // A profile edit still on its way is not shown to the next person.
    name: 'profile edits not yet saved',
    run: () =>
      import('@/lib/profile/pendingProfile').then((m) =>
        m.pendingProfile.clear()
      ),
  },
]

/** What the you package warns of before sign-out. Owned by that package. */
export const warnings: readonly SignOutWarning[] = []
