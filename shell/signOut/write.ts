import type { SignOutCleanup, SignOutWarning } from './types'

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
  {
    // The wallet chosen to turn tips on, and the wallet kit's keys.
    name: 'wallet used to turn tips on',
    run: () => import('@/lib/drafts/tipsWallet').then((m) => m.endTipsWallet()),
  },
]

/** What the write package warns of before sign-out. Owned by that package. */
export const warnings: readonly SignOutWarning[] = [
  {
    // Words saved on this device and not yet in the account: they stay
    // here, for this writer, and the sentence says so.
    name: 'words saved only on this device',
    // The shell says who is signing out, so the warning holds after a
    // fresh load on another surface, where Write's own code never ran.
    check: (who?: { userId: string | null }) =>
      import('@/lib/drafts/signOut').then((m) =>
        m.signOutWarning(who?.userId ?? null)
      ),
  },
]
