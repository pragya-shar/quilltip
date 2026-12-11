'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuthActions, useAuthToken } from '@convex-dev/auth/react'
import { useConvexAuth } from 'convex/react'
import { signInAfterSignOut } from '@/lib/auth/signOutFirst'
import { tokenPair } from '@/lib/payments/store'
import { hasAuthToken } from '@/shell/prePaint'

/** How long the page's Convex client may take to drop a session once its
 * sign-out has ended; past it, no sign-in is made. */
export const CLIENT_SIGN_OUT_LIMIT_MS = 5_000

/** This browser's local storage, or null where it cannot be read. Kept
 * here rather than imported, so the sign-in pages load no wallet code. */
function localStore(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/**
 * Convex Auth's `signIn`, preceded by the app's sign-out whenever this
 * browser holds a session (lib/auth/signOutFirst.ts). The sign-out is the
 * shell's own (shell/signOut/session.ts `signOutHere`): the packages'
 * actions before sign-out and their cleanups run for the earlier account,
 * but the kept intent and this tab's lost passkey stay, because they belong
 * to the sign-in under way. The sign-in starts only after the page's Convex
 * client has dropped the earlier session.
 */
export type SignInAfterSignOut = ReturnType<typeof useAuthActions>['signIn'] & {
  /** Whether a session is held here now, so a sign-in would end it first. */
  held: () => boolean
}

/**
 * `keepFirstTip`: the sign-in belongs to a first tip under way on this page
 * (components/newcomer/live/LiveBridge.tsx). The earlier account's other
 * state is cleared as on any sign-out, but the first tip's own record and
 * page flow stay, so the attempt that asked for this sign-in can go on or
 * fail with its own copy.
 */
export function useSignInAfterSignOut({
  keepFirstTip = false,
}: { keepFirstTip?: boolean } = {}): SignInAfterSignOut {
  const { signIn, signOut } = useAuthActions()
  const token = useAuthToken()
  const { isLoading, isAuthenticated } = useConvexAuth()
  const signedOut = !isLoading && !isAuthenticated
  const tokenNow = useRef(token)
  useEffect(() => {
    tokenNow.current = token
  }, [token])
  const waiting = useRef(new Set<() => void>())
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    // A commit runs every effect cleanup before any effect, and the Convex
    // provider's cleanup is where its client drops the session
    // (`clearAuth`): signed out here, in an effect, means dropped.
    if (!signedOut) return
    for (const seen of waiting.current) seen()
  }, [signedOut, asked])

  return useMemo(() => {
    const first = {
      held: () => {
        const storage = localStore()
        return (
          tokenNow.current !== null ||
          (storage !== null && hasAuthToken(storage))
        )
      },
      signOut: async () => {
        const { markSignedIn, signOutHere } =
          await import('@/shell/signOut/session')
        const storage = localStore()
        // The cleanups run for a browser marked signed in.
        if (storage && hasAuthToken(storage)) markSignedIn(storage)
        const userId = tokenPair()?.split('|')[0] ?? null
        const run = keepFirstTip
          ? await import('@/shell/signOut').then(
              ({ SIGN_OUT_CLEANUPS, SIGN_OUT_PACKAGES, runSignOutCleanups }) =>
                (after: Parameters<typeof runSignOutCleanups>[1]) =>
                  runSignOutCleanups(
                    SIGN_OUT_CLEANUPS.filter(
                      (cleanup) => !SIGN_OUT_PACKAGES.newcomer.includes(cleanup)
                    ),
                    after
                  )
            )
          : undefined
        const outcome = await signOutHere(signOut, storage, { userId }, run)
        return outcome === 'confirmed'
      },
      clientSignedOut: () =>
        new Promise<boolean>((resolve) => {
          const done = (dropped: boolean) => {
            clearTimeout(limit)
            waiting.current.delete(seen)
            resolve(dropped)
          }
          const seen = () => done(true)
          const limit = setTimeout(() => done(false), CLIENT_SIGN_OUT_LIMIT_MS)
          waiting.current.add(seen)
          // A render after the sign-out's own: its effect looks again,
          // also when the state was signed out already.
          setAsked((n) => n + 1)
        }),
    }
    return Object.assign(signInAfterSignOut(first, signIn), {
      held: first.held,
    })
  }, [signIn, signOut, keepFirstTip])
}
