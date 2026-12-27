import type { SignOutCleanup, SignOutWarning } from './types'

/** What the newcomer package clears on sign-out (./newcomerClear). Owned by
 * that package. */
export const cleanups: readonly SignOutCleanup[] = [
  {
    name: 'first tip',
    run: ({ retired }) =>
      import('./newcomerClear').then((m) => m.clearNewcomer(retired)),
  },
]

/** What the newcomer package warns of before sign-out: a first tip saved
 * here and not sent, which the sign-out drops. Its code loads only where
 * the page's root says one is saved (shell/firstTip.ts, SAVED_ATTR). */
export const warnings: readonly SignOutWarning[] = [
  {
    name: 'saved first tip',
    check: async ({ userId }) =>
      document.documentElement.hasAttribute('data-tip-saved')
        ? (await import('../savedTip')).savedTipSignOut(userId)
        : null,
  },
]
