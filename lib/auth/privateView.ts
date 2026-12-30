'use client'
import { createContext, useContext, type ReactNode } from 'react'
import { useConvexAuth } from 'convex/react'

export type Visibility = 'current' | 'checking' | 'signed-out'
export const VisiblePair = createContext<string | null | undefined>(undefined)
export const PrivateView = createContext<Visibility>('current')

export type AuthSessionContextValue = {
  /**
   * The path a sign-out started on, until the URL leaves it (#608). Its
   * guard must not send the reader to /login with that path to return to.
   */
  signOutFrom: string | null
  /** A held token waits for the backend's first answer, within the bound. */
  awaitingConfirmation: boolean
  beginSignOut: (from: string, notice: ReactNode) => void
  failSignOut: (notice: ReactNode) => void
}
/** Given by AuthSessionProvider. Its definition stands here for readers that
 * do without the provider's Convex client (`useWriterAuth`). */
export const AuthSessionContext = createContext<AuthSessionContextValue | null>(
  null
)

export function useVisibleAuth() {
  const auth = useConvexAuth()
  const visibility = useContext(PrivateView)
  return visibility === 'current'
    ? auth
    : { ...auth, isLoading: visibility === 'checking', isAuthenticated: false }
}
