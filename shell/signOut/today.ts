import type { SignOutCleanup, SignOutWarning } from './types'

/** What the today package clears on sign-out. Owned by that package. */
export const cleanups: readonly SignOutCleanup[] = [
  {
    // What the last person's row on Today had to say: the next person's
    // first visit holds no place for it.
    name: 'today row',
    run: () =>
      import('@/lib/auth/rowsMemoryKey').then((m) => m.forgetRowsMemory()),
  },
]

/** What the today package warns of before sign-out. Owned by that package. */
export const warnings: readonly SignOutWarning[] = []
