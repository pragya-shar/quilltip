import { isSigningOut } from './state'
import type { SignOutCleanup, SignOutWarning } from './types'

/** What the read package clears on sign-out. Owned by that package. */
export const cleanups: readonly SignOutCleanup[] = [
  {
    // Reading places belong to this browser, not the account: the next
    // person on it must not inherit them (the store, both cookies, and this
    // tab's visits).
    name: 'reading places',
    run: () => {
      // Sign-out can finish as the imports load. A retirement marker
      // alone can also reach a fresh page: accountMove has already
      // stopped the article that lost its session.
      const leaving = isSigningOut()
      return Promise.all([
        import('@/hooks/read/readingPlace').then((m) =>
          m.clearReadingPlaces(leaving ? 'leaving' : 'history')
        ),
        import('@/hooks/read/visit').then((m) => m.clearVisits()),
      ]).then(() => {})
    },
  },
  {
    // A tip or keep kept across sign-in or a set-up names a line and an
    // amount, not an account: the next person in this tab must not get it.
    name: 'kept tip and keep',
    run: () =>
      Promise.all([
        import('@/components/read/signInIntent').then((m) => m.clearIntent()),
        import('@/components/read/returnLine').then((m) => m.clearReturnTop()),
      ]).then(() => {}),
  },
]

/** What the read package warns of before sign-out. Owned by that package. */
export const warnings: readonly SignOutWarning[] = []
