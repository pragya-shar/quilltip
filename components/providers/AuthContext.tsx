'use client'

import { useVisibleAuth } from '@/lib/auth/privateView'
import { useCallback } from 'react'
import { useAuthActions } from '@convex-dev/auth/react'
import { useSignIn } from '@/hooks/auth/useSignIn'
import type { Value } from 'convex/values'
import { useCurrentUser } from '@/hooks/convex/useUsers'
import { authGate } from '@/lib/auth/sessionConfirmation'
import {
  endOnThisDevice,
  UNVERIFIED_SIGN_OUT,
} from '@/shell/signOut/thisDevice'
import type { CurrentUser } from '@/types/convex'
import { useAuthSession } from './AuthSessionProvider'

export { AuthSessionProvider, useSignOutFrom } from './AuthSessionProvider'

const signingOut = (
  <div
    className="fixed inset-0 z-[100] bg-background"
    role="status"
    aria-live="polite"
    aria-label="Signing out"
  />
)

const signOutFailureNotice = (
  <div
    role="alert"
    className="fixed inset-x-4 bottom-4 z-[100] rounded-md border bg-background p-4 text-foreground"
  >
    {UNVERIFIED_SIGN_OUT}
  </div>
)

export type User = CurrentUser

interface AuthContextType {
  user: User | null
  isLoading: boolean
  isAuthenticated: boolean
  signIn: (
    provider: string,
    params?: FormData | Record<string, Value>
  ) => Promise<{ signingIn: boolean; redirect?: URL }>
  signOut: () => Promise<void>
}

export function useAuth(): AuthContextType {
  const { beginSignOut, failSignOut, awaitingConfirmation } = useAuthSession()
  const { signOut: convexSignOut } = useAuthActions()
  const signIn = useSignIn()
  const { isAuthenticated, isLoading: authLoading } = useVisibleAuth()
  const userQuery = useCurrentUser()

  // Waits while the backend confirms a new sign-in (issue #575).
  const { isLoading } = authGate({
    convexLoading: authLoading,
    convexAuthenticated: isAuthenticated,
    awaitingConfirmation,
    userLoaded: userQuery !== undefined,
  })

  const userId = userQuery?._id ?? null
  const signOut = useCallback(async () => {
    // Held until the URL leaves this page: the session ends first, and a
    // guard must not send the reader to /login to come back here (#608).
    const from = window.location.pathname
    if (from !== '/login') beginSignOut(from, signingOut)
    // The shell's one sign-out (shell/signOut/legacy.ts), loaded now: the
    // session ends, or ends on this device past the server's limit, and the
    // cleanups run, before the page moves. A full page load, so no copy of
    // the token stays in memory.
    let legacy: typeof import('@/shell/signOut/legacy')
    try {
      legacy = await import('@/shell/signOut/legacy')
    } catch {
      // That code did not load (offline, a failed deploy): the server is
      // still asked, bounded, and the sign-in ends on this device.
      if (!(await endOnThisDevice(convexSignOut)))
        failSignOut(signOutFailureNotice)
      return
    }
    const outcome = await legacy.signOutFromLegacyPage(convexSignOut, userId)
    if (outcome === 'unverified') {
      failSignOut(signOutFailureNotice)
      return
    }
    window.location.replace('/signin')
  }, [beginSignOut, failSignOut, convexSignOut, userId])

  return {
    user: isAuthenticated ? (userQuery ?? null) : null,
    isLoading,
    isAuthenticated,
    signIn,
    signOut,
  }
}
