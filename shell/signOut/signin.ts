import type { SignOutCleanup, SignOutWarning } from './types'

/** What the signin package clears on sign-out. Owned by that package. */
export const cleanups: readonly SignOutCleanup[] = [
  {
    // What the last person was about to do never carries over to the next
    // person on this browser. Sign-out is over once auth reads signed out:
    // the guard that held new intents back while it ran is lifted here.
    name: 'sign-in intent',
    run: () =>
      Promise.all([
        import('@/lib/auth/intent'),
        import('@/lib/auth/signOutGuard'),
      ]).then(([intent, guard]) => {
        intent.clearIntent()
        guard.endSigningOut()
      }),
  },
]

/** What the signin package warns of before sign-out. Owned by that package. */
export const warnings: readonly SignOutWarning[] = []
