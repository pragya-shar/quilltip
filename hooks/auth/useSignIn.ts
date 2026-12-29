'use client'

import { useCallback } from 'react'
import { useConvex } from 'convex/react'
import { useAuthActions } from '@convex-dev/auth/react'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'

type BaseSignIn = ReturnType<typeof useAuthActions>['signIn']
type SignIn = (
  ...args: Parameters<BaseSignIn>
) => Promise<Awaited<ReturnType<BaseSignIn>> & { signedInAccount?: string }>

/**
 * Convex Auth's `signIn`, through the page's one sign-in entry
 * (lib/auth/accountMove.ts `enter`): a page that holds an account, is
 * retired, or sees a session stored in this browser loads afresh instead,
 * and a sign-in that answers as another account than the page's retires
 * it. Either way the call rejects with `AccountMoved`, and its caller goes
 * on with nothing. On success, `signedInAccount` carries the user id from
 * that `auth:signIn` server answer (never read from storage). The only place
 * the app calls Convex Auth's `signIn` (scripts/auth/sign-in-entry.test.ts).
 */
export function useSignIn(): SignIn {
  const { signIn } = useAuthActions()
  const convex = useConvex() as GatedConvexClient
  return useCallback<SignIn>(
    (provider, params) =>
      import('@/shell/signOut/session').then((m) =>
        m.enter(
          convex,
          signIn as (
            p: string,
            q?: Record<string, unknown>
          ) => ReturnType<BaseSignIn>,
          provider,
          params as Record<string, unknown>
        )
      ),
    [convex, signIn]
  )
}

export { isMoved } from '@/lib/auth/moved'
