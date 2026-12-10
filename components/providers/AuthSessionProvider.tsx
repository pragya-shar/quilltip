'use client'

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { usePathname } from 'next/navigation'
import { useAuthToken } from '@convex-dev/auth/react'
import { useConvexAuth } from 'convex/react'
import {
  TOKEN_CONFIRMATION_TIMEOUT_MS,
  isTokenUnconfirmed,
  nextAnsweredToken,
  type ConvexAuthSnapshot,
} from '@/lib/auth/sessionConfirmation'
import { movedAccount, reloadOnce, tokenAccount } from '@/lib/auth/accountMove'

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
 * Reloads the page, once, when the session token names another account
 * with no sign-out between, in this tab or from another
 * (lib/auth/accountMove.ts): the Convex client would otherwise go on acting
 * as the earlier account. A refresh keeps the account and does nothing; a
 * sign-out on the way (the token gone) keeps today's handling.
 */
function useReloadOnAccountMove() {
  const token = useAuthToken()
  const last = useRef<string | null>(null)
  useEffect(() => {
    const before = last.current
    const after = (last.current = tokenAccount(token))
    if (movedAccount(before, after)) reloadOnce(`${before}>${after}`)
  }, [token])
}

export function AuthSessionProvider({ children }: { children: ReactNode }) {
  useReloadOnAccountMove()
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
