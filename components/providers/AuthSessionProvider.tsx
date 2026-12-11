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
import { ConvexReactClient, useConvexAuth } from 'convex/react'
import {
  TOKEN_CONFIRMATION_TIMEOUT_MS,
  isTokenUnconfirmed,
  nextAnsweredToken,
  type ConvexAuthSnapshot,
} from '@/lib/auth/sessionConfirmation'

export type AuthConfig = Parameters<ConvexReactClient['setAuth']>

/**
 * The Convex client of every page, with the session token checked where it
 * reaches the connection: the connection acts as the account the page was
 * showing, or as nobody, never as another account.
 *
 * Why here. Convex Auth's provider hands its token fetcher to Convex's
 * `ConvexProviderWithAuth`, which passes it to `client.setAuth`. Every token
 * the connection ever sends comes through that fetcher. When Convex Auth
 * stores a token for another account over a held one (another tab signed
 * in, with no sign-out here), the provider does not call `setAuth` again,
 * and the connection goes on as the earlier account until its next fetch.
 * So the fetcher handed to the connection is wrapped here:
 * - a token for the account the connection last took, or a first token,
 *   passes;
 * - a token for another account, with no signed-out state between, is
 *   never handed over: the fetcher answers none, so the client drops its
 *   session and reports signed out at once, and the page asks to load again
 *   (lib/auth/accountMove.ts);
 * - as soon as another tab stores a token for another session, the
 *   connection fetches again through the check, with the same callbacks
 *   the provider gave, so its state stays in step. For another account it
 *   ends the connection's session first (lib/auth/accountMove.ts).
 * Not elsewhere: a check in a page or a hook acts only after a render, while
 * the connection may already send; a custom `storage` for Convex Auth would
 * break its sync between tabs, which compares the storage object; and the
 * library is used as published.
 * The comparison loads with the first session, so a signed-out page carries
 * none of it. It sits in this module, which every page already loads, so a
 * page with no session carries only the few lines of the class.
 */
export class GatedConvexClient extends ConvexReactClient {
  /** The token last handed to the connection; none before the first, or
   * since a sign-out. Kept by lib/auth/accountMove.ts. */
  declare handed?: string | null
  /** The session moved to another account under this page: the connection
   * holds none until the page loads again or signs out. */
  declare moved?: boolean
  /** What the provider last gave `setAuth`, to fetch again with. Kept by
   * lib/auth/accountMove.ts. */
  declare config?: AuthConfig

  override setAuth(...config: AuthConfig) {
    super.setAuth(
      async (args) =>
        (await import('@/lib/auth/accountMove')).checked(this, config, args),
      config[1],
      config[2]
    )
  }
}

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

export function AuthSessionProvider({ children }: { children: ReactNode }) {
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
