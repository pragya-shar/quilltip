import type { SignOutCleanup, SignOutWarning } from './types'

/** What the newcomer package clears on sign-out. Owned by that package. */
export const cleanups: readonly SignOutCleanup[] = [
  {
    // A first tip under way belongs to the account that signs out: its
    // figures' hold ends, and nothing of it reaches the next person.
    name: 'first tip',
    run: () =>
      import('@/shell/firstTip').then((m) => {
        m.firstTipWriter.set({ phase: 'idle' })
        m.firstTipWriter.setResumable(false)
      }),
  },
]

/** What the newcomer package warns of before sign-out. */
export const warnings: readonly SignOutWarning[] = []
