/** @convex-dev/auth/react for the You fixture: sign-out ends the session. */
import * as backend from './backend'

export function useAuthActions() {
  return {
    signIn: async () => {
      backend.update((s) => void (s.user = s.user ?? null))
    },
    signOut: async () => {
      await new Promise((r) => setTimeout(r, 100))
      backend.update((s) => void (s.user = null))
    },
  }
}

/** No session token in this fixture. */
export function useAuthToken(): string | null {
  return null
}
