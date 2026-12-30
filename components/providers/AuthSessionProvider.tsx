'use client'

import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { usePathname } from 'next/navigation'
import { useAuthToken } from '@convex-dev/auth/react'
import { ConvexReactClient, useConvexAuth } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import {
  TOKEN_CONFIRMATION_TIMEOUT_MS,
  isTokenUnconfirmed,
  nextAnsweredToken,
  type Answer,
} from '@/lib/auth/sessionConfirmation'
import { sessions, subscribe, TokenConfirmed } from '@/lib/auth/tokenConfirmed'
import { tokenAccount, tokenSubject } from '@/lib/auth/tokenSubject'
import {
  AuthSessionContext,
  PrivateView,
  VisiblePair,
  type AuthSessionContextValue,
} from '@/lib/auth/privateView'
import { heardSocket } from './heardSocket'
import { hasAuthToken, readableStorage } from '@/shell/prePaint'

/** A read that no server has: taken back before one could hear it. Its bare
 * name, which Convex's client takes as well: `makeFunctionReference` brings
 * all of `convex/server` into every page's first load. */
const PROBE = 'connection:probe' as unknown as FunctionReference<'query'>

export type AuthConfig = Parameters<ConvexReactClient['setAuth']>

/** Whether the page starts with no session stored in this browser. False
 * on the server and in a browser that refuses storage. */
function startsSignedOut(): boolean {
  const s = typeof window === 'undefined' ? null : readableStorage()
  return s !== null && !hasAuthToken(s)
}

/**
 * The Convex client of every page. Each token it hands its connection is
 * checked first (lib/auth/accountMove.ts, loaded through shell/signOut/session.ts): a page
 * load acts as the first
 * account it takes, then as nobody, never as another account.
 *
 * Why here. Convex Auth's provider hands its token fetcher to Convex's
 * `ConvexProviderWithAuth`, which passes it to `client.setAuth`; every token
 * the connection sends comes through that fetcher. A check in a page or a
 * hook acts only after a render, while the connection may already send; a
 * custom `storage` for Convex Auth would break its sync between tabs, which
 * compares the storage object; and the library is used as published. The
 * check loads with the first session, so a page with no session carries
 * only these lines and the provider's state that can swap it.
 *
 * A page that starts signed out keeps the token of a sign-in made on it
 * until shortly before that token ends (`initialAuthTokenReuse`): it was
 * issued a moment ago. A page that starts with a stored token asks for a new
 * one as soon as the server takes that token, because only that request
 * finds that the session was ended on another device.
 */
export class GatedConvexClient extends ConvexReactClient {
  /** This page started signed out: it keeps its sign-in's token, so no
   * request for a new one follows the sign-in. */
  declare keepsToken: boolean
  /** The account this page load took first. */
  declare bound?: string
  /** The token last handed to the connection. */
  declare handed?: string
  /** The page took a token for another account, or lost its own: this
   * client is closed, or never takes a token. */
  declare retired?: boolean
  /** Answers once this client is closed. */
  declare retiring?: Promise<null>
  /** What was heard of the server (./heardSocket.ts). */
  declare heard: Pick<ReturnType<typeof heardSocket>, 'silent' | 'during'>
  /** What the provider last gave `setAuth`, to fetch again with. */
  declare config?: AuthConfig
  /** Puts another client in this one's place: the provider's state
   * (shell/AppProviders.tsx, components/providers/Providers.tsx). */
  declare swap?: (client: GatedConvexClient) => void
  /** Authoritative account id from the latest `auth:signIn` server answer,
   * consumed once by `enter()` (`lib/auth/accountMove.ts`). */
  declare signInAccount?: string | null
  /** Count of `auth:signIn` actions currently in flight on this client. */
  declare signInActionDepth?: number
  /** True while two `auth:signIn` actions overlapped on this client. */
  declare signInActionOverlapped?: boolean
  /** FIFO queue of per-request `auth:signIn` settle callbacks enqueued by
   * `enter()` (`lib/auth/accountMove.ts`) and dequeued synchronously when
   * each `action('auth:signIn', ...)` starts, so two overlapping sign-ins
   * on one page never steal each other's turn or lock. */
  declare settleSignInQueue?: Array<(res: unknown) => Promise<unknown>>
  /** True only once `AuthSessionProvider` has seen the server confirm this
   * page is signed out (never while loading, signed in, or awaiting token
   * confirmation). */
  declare serverSignedOut?: boolean
  /** The account check's storage listener, set with the first session.
   * Listened for from the client's making, at module load, so it runs
   * before any other storage listener of the page: one registered later
   * (the auth library's) acts on the change at once, through React. */
  declare storage?: (event: StorageEvent) => void

  constructor(
    ...[url, options]: ConstructorParameters<typeof ConvexReactClient>
  ) {
    const keepsToken = startsSignedOut()
    const { Socket, ...heard } = heardSocket()
    super(url, {
      initialAuthTokenReuse: keepsToken,
      webSocketConstructor: Socket,
      ...options,
    })
    this.keepsToken = keepsToken
    this.heard = heard
    if (typeof window !== 'undefined')
      window.addEventListener('storage', (event) => this.storage?.(event))
  }

  /**
   * An action is never sent twice, so it must not be what finds the
   * connection dead (./heardSocket.ts): it would be reported as lost. A read
   * that is taken back at once finds that first. Convex then connects again,
   * and holds the action until it has.
   */
  override action: ConvexReactClient['action'] = (...call) => {
    if (this.heard.silent()) this.watchQuery(PROBE).onUpdate(() => {})()
    const run = this.heard.during(super.action(...call))
    if ((call[0] as unknown) !== 'auth:signIn') return run
    // Dequeue this request's own settle callback synchronously before the
    // request answers so a second overlapping sign-in on this client cannot
    // take or clear the first request's turn or storage lock.
    const settle = this.settleSignInQueue?.shift()
    const depth = (this.signInActionDepth ?? 0) + 1
    this.signInActionDepth = depth
    if (depth > 1) {
      this.signInActionOverlapped = true
      this.signInAccount = null
    }
    return run
      .then(
        (res) => {
          const token = (res as { tokens?: { token?: unknown } } | null)?.tokens
            ?.token
          this.signInAccount =
            !this.signInActionOverlapped && typeof token === 'string'
              ? tokenAccount(token)
              : null
          if (settle) return settle(res)
          if (
            !(call[1] as { provider?: unknown } | undefined)?.provider &&
            typeof token === 'string'
          )
            return import('@/shell/signOut/session').then((m) =>
              m.settleRedirectSignIn(this, res)
            )
          return res
        },
        (error) => {
          this.signInAccount = null
          throw error
        }
      )
      .finally(() => {
        const left = Math.max(0, (this.signInActionDepth ?? 1) - 1)
        this.signInActionDepth = left
        if (left === 0) this.signInActionOverlapped = false
      })
  }

  override setAuth(...config: AuthConfig) {
    super.setAuth(
      (args) =>
        import('@/shell/signOut/session').then((m) =>
          m.checked(this, config, args)
        ),
      config[1],
      config[2]
    )
  }
}

/**
 * True while Convex Auth holds a token that the backend has not answered in
 * this page, for at most TOKEN_CONFIRMATION_TIMEOUT_MS. One state for the
 * app, so every guard uses the same answer and deadline
 * (lib/auth/sessionConfirmation.ts).
 */
function useAwaitingConfirmation(
  current: Answer,
  token: string | null
): { awaiting: boolean; unconfirmed: boolean } {
  const [seen, setSeen] = useState<{
    previous: Answer
    answered: string | null
  }>({ previous: current, answered: null })
  const answered = nextAnsweredToken(
    seen.previous,
    current,
    token,
    seen.answered
  )
  if (seen.previous !== current) setSeen({ previous: current, answered })
  const unconfirmed = isTokenUnconfirmed(current, token, answered)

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

  return { awaiting: unconfirmed && timedOutToken !== token, unconfirmed }
}

const useClientLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect

export function AuthSessionProvider({
  children,
  client,
}: {
  children: ReactNode
  client?: GatedConvexClient
}) {
  const pathname = usePathname()
  const [signOut, setSignOut] = useState<{
    path: string
    notice: ReactNode
    pending: boolean
  } | null>(null)
  // The guard may act again once navigation leaves the sign-out page.
  if (signOut && signOut.path !== pathname) setSignOut(null)
  const signOutFrom = signOut?.pending ? signOut.path : null
  // The client reads as the token says (lib/auth/tokenConfirmed.ts).
  const token = useAuthToken()
  const { isAuthenticated, isLoading } = useConvexAuth()
  const answer = isLoading
    ? 'checking'
    : isAuthenticated
      ? 'current'
      : 'signed-out'
  const { awaiting: awaitingConfirmation, unconfirmed } =
    useAwaitingConfirmation(answer, token)
  const pair = tokenSubject(token)
  const ended = useSyncExternalStore(
    subscribe,
    () => sessions?.checking(pair, token) ?? false,
    () => false
  )
  const Retry = sessions?.Retry
  const visibility = ended && answer === 'current' ? 'checking' : answer
  const serverSignedOut = visibility === 'signed-out' && !unconfirmed
  useClientLayoutEffect(() => {
    if (!client) return
    client.serverSignedOut = serverSignedOut
    return () => {
      client.serverSignedOut = false
    }
  }, [client, serverSignedOut])
  const confirmed = token === null || visibility === 'current'

  const value = useMemo(
    () => ({
      signOutFrom,
      awaitingConfirmation,
      beginSignOut: (from: string, notice: ReactNode) =>
        setSignOut({ path: from, notice, pending: true }),
      failSignOut: (notice: ReactNode) =>
        setSignOut({ path: pathname, notice, pending: false }),
    }),
    [signOutFrom, awaitingConfirmation, pathname]
  )

  return (
    <AuthSessionContext.Provider value={value}>
      <TokenConfirmed.Provider value={confirmed}>
        <VisiblePair.Provider value={pair}>
          <PrivateView.Provider value={visibility}>
            {children}
          </PrivateView.Provider>
        </VisiblePair.Provider>
      </TokenConfirmed.Provider>
      {ended && pair && isAuthenticated && !signOutFrom && Retry && (
        <Retry pair={pair} />
      )}
      {signOut?.notice}
    </AuthSessionContext.Provider>
  )
}

/** Inside AuthSessionProvider, which both root providers put around every
 * page (shell/AppProviders.tsx, components/providers/Providers.tsx). */
export function useAuthSession(): AuthSessionContextValue {
  return useContext(AuthSessionContext)!
}

/** The path a sign-out started on, while the URL is still there (#608). */
export function useSignOutFrom(): string | null {
  return useAuthSession().signOutFrom
}
