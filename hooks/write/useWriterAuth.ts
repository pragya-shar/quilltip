'use client'

import { useConvexAuth, useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'

/**
 * Who is writing: settled once the session token is checked and, when
 * signed in, the account has answered. `userId` is null signed out.
 */
export function useWriterAuth() {
  const { isLoading, isAuthenticated } = useConvexAuth()
  const user = useQuery(api.users.getCurrentUser, isAuthenticated ? {} : 'skip')
  const loading = isLoading || (isAuthenticated && user === undefined)
  return {
    loading,
    userId: !loading && isAuthenticated && user ? (user._id as string) : null,
    user: isAuthenticated ? (user ?? null) : null,
  }
}
