'use client'

import { AuthSessionContext, useVisibleAuth } from '@/lib/auth/privateView'
import { useContext, useEffect } from 'react'
import { api } from '@/lib/convex/api'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { setCurrentWriter } from '@/lib/drafts/currentWriter'

/**
 * Who is writing: settled once the session token is checked and, when
 * signed in, the account has answered. `userId` is null signed out, and
 * also while `confirming`: a sign-in made in this browser has no answer yet.
 */
export function useWriterAuth() {
  const { isLoading, isAuthenticated } = useVisibleAuth()
  const confirming =
    useContext(AuthSessionContext)?.awaitingConfirmation ?? false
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
  }
}
