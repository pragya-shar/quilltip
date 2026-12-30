'use client'

import {
  AuthSessionContext,
  useVisibleAuth,
  VisiblePair,
} from '@/lib/auth/privateView'
import { sessions, subscribe } from '@/lib/auth/tokenConfirmed'
import { useContext, useEffect, useSyncExternalStore } from 'react'
import { api } from '@/lib/convex/api'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { setCurrentWriter } from '@/lib/drafts/currentWriter'

/**
 * Who is writing: settled once the session token is checked and, when
 * signed in, the account has answered. `userId` is null signed out, and
 * also while `confirming`: a sign-in made in this browser has no answer yet.
 * `ended`: the server said that the session is over, not only that its time
 * has passed on this device. `holds`: whose sign-in this browser holds, also
 * while nobody has confirmed it (undefined: not known here).
 */
export function useWriterAuth() {
  const { isLoading, isAuthenticated } = useVisibleAuth()
  const confirming =
    useContext(AuthSessionContext)?.awaitingConfirmation ?? false
  const pair = useContext(VisiblePair)
  const ended = useSyncExternalStore(
    subscribe,
    () => sessions?.has(pair ?? null) ?? false,
    () => false
  )
  const user = useSteadyQuery(
    api.users.getCurrentUser,
    isAuthenticated ? {} : 'skip'
  )
  const loading = isLoading || (isAuthenticated && user === undefined)
  const userId =
    !loading && isAuthenticated && user ? (user._id as string) : null
  // For the sign-out warning, which runs outside React.
  useEffect(() => {
    if (!loading) setCurrentWriter(userId)
  }, [loading, userId])
  return {
    loading,
    userId,
    user: isAuthenticated ? (user ?? null) : null,
    confirming,
    ended,
    holds: pair === undefined ? undefined : (pair?.split('|')[0] ?? null),
  }
}
