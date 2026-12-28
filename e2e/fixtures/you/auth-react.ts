/**
 * @convex-dev/auth/react for the You fixture: sign-out ends the session.
 *
 *   ?sign-out=unanswered   the server never answers it
 *   ?sign-out=no-code      its own code does not load
 */
import { setSignOutFlowLoader } from '../../../shell/signOut/loadSignOutFlow'
import * as backend from './backend'

const how = new URLSearchParams(location.search).get('sign-out')
if (how === 'no-code')
  setSignOutFlowLoader(() => Promise.reject(new Error('Not loaded')))

export function useAuthActions() {
  return {
    signIn: async () => {
      backend.update((s) => void (s.user = s.user ?? null))
    },
    signOut: async () => {
      if (how === 'unanswered') await new Promise(() => {})
      await new Promise((r) => setTimeout(r, 100))
      backend.update((s) => void (s.user = null))
    },
  }
}

/** No session token in this fixture. */
export function useAuthToken(): string | null {
  return null
}
