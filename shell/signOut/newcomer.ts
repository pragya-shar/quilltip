import type { SignOutCleanup, SignOutWarning } from './types'

/** What the newcomer package clears on sign-out (./newcomerClear). Owned by
 * that package. */
export const cleanups: readonly SignOutCleanup[] = [
  {
    name: 'first tip',
    run: () => import('./newcomerClear').then((m) => m.clearNewcomer()),
  },
]

/** What the newcomer package warns of before sign-out. */
export const warnings: readonly SignOutWarning[] = []
