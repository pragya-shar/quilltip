'use client'

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { usePathname } from 'next/navigation'
import { useAuthToken } from '@convex-dev/auth/react'
import { useConvex, useConvexAuth } from 'convex/react'
import {
  TOKEN_CONFIRMATION_TIMEOUT_MS,
  isTokenUnconfirmed,
  nextAnsweredToken,
  type ConvexAuthSnapshot,
} from '@/lib/auth/sessionConfirmation'
import type { GatedConvexClient } from '@/lib/auth/gatedClient'

type AuthSessionContextValue = {
  /**
   * The path a sign-out started on, until the URL leaves it (#608). Its
   * guard must not send the reader to /login with that path to return to.
   */
  signOutFrom: string | null
  /** A held token waits for the backend's first answer, within the bound. */
  awaitingConfirmation: boolean
  beginSignOut: (from: string) => void
  failSignOut: (notice: ReactNode) => void
}

const AuthSessionContext = createContext<AuthSessionContextValue | null>(null)

/**
 * True while Convex Auth holds a token that the backend has not answered in
 * this page, for at most TOKEN_CONFIRMATION_TIMEOUT_MS. One state for the
 * app, so every guard uses the same answer and deadline
 * (lib/auth/sessionConfirmation.ts).
 */
function useAwaitingConfirmation(): boolean {
  const token = useAuthToken()
  const { isLoading, isAuthenticated } = useConvexAuth()
  const [seen, setSeen] = useState<{
    previous: ConvexAuthSnapshot
    answered: string | null
  }>({ previous: { isLoading, isAuthenticated }, answered: null })
  let answered = seen.answered
  if (
    seen.previous.isLoading !== isLoading ||
    seen.previous.isAuthenticated !== isAuthenticated
  ) {
    // Recorded during render, so no guard reads a stale answer first.
    answered = nextAnsweredToken({
      previous: seen.previous,
      current: { isLoading, isAuthenticated },
      token,
      answered,
    })
    setSeen({ previous: { isLoading, isAuthenticated }, answered })
  }
  const unconfirmed = isTokenUnconfirmed({
    convexLoading: isLoading,
    convexAuthenticated: isAuthenticated,
    token,
    answeredToken: answered,
  })

  // The bound belongs to one token: a new sign-in after a timed-out token
  // gets its own wait.
  const [timedOutToken, setTimedOutToken] = useState<string | null>(null)
  useEffect(() => {
    if (!unconfirmed || token === null) return
    const timeout = setTimeout(
      () => setTimedOutToken(token),
      TOKEN_CONFIRMATION_TIMEOUT_MS
    )
    return () => clearTimeout(timeout)
  }, [unconfirmed, token])

  return unconfirmed && timedOutToken !== token
}

/**
 * Tells the Convex client what the stored session token is now
 * (lib/auth/gatedClient.ts): none (a sign-out, so the next account starts
 * afresh), or a token it checks against the account its connection holds.
 * The check loads only once a session exists.
 */
function useAccountGate() {
  const token = useAuthToken()
  const client = useConvex() as Partial<GatedConvexClient> | undefined
  useEffect(() => {
    if (!client?.recheck) return
    if (token === null) client.forget!()
    else
      void import('@/lib/auth/accountMove').then((gate) =>
        gate.observe(token, client as GatedConvexClient)
      )
  }, [token, client])
}

export function AuthSessionProvider({ children }: { children: ReactNode }) {
  useAccountGate()
  const pathname = usePathname()
  const [failure, setFailure] = useState<{
    path: string
    notice: ReactNode
  } | null>(null)
  const [signOutFrom, setSignOutFrom] = useState<string | null>(null)
  // The sign-out's navigation has left the page: the guard may act again.
  if (signOutFrom !== null && pathname !== signOutFrom) setSignOutFrom(null)
  const awaitingConfirmation = useAwaitingConfirmation()

  const value = useMemo(
    () => ({
      signOutFrom,
      awaitingConfirmation,
      beginSignOut: (from: string) => {
        setFailure(null)
        setSignOutFrom(from)
      },
      failSignOut: (notice: ReactNode) => {
        setFailure({ path: pathname, notice })
        setSignOutFrom(null)
      },
    }),
    [signOutFrom, awaitingConfirmation, pathname]
  )

  return (
    <AuthSessionContext.Provider value={value}>
      {children}
      {failure?.path === pathname ? failure.notice : null}
      {signOutFrom !== null ? (
        <div
          className="fixed inset-0 z-[100] bg-background"
          role="status"
          aria-live="polite"
          aria-label="Signing out"
        />
      ) : null}
    </AuthSessionContext.Provider>
  )
}

export function useAuthSession(): AuthSessionContextValue {
  const context = useContext(AuthSessionContext)
  if (!context) {
    throw new Error('useAuth must be used within AuthSessionProvider')
  }
  return context
}

/** The path a sign-out started on, while the URL is still there (#608). */
export function useSignOutFrom(): string | null {
  return useAuthSession().signOutFrom
}
