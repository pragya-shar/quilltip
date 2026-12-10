'use client'

import { useRef } from 'react'
import { useConvexAuth, useQuery } from 'convex/react'
import type { FunctionReference, FunctionReturnType } from 'convex/server'

/** A query of the signed-in account's own, with no arguments, that
 * answers null without a session (its user, its wallet link, its passkey). */
type OwnQuery = FunctionReference<'query', 'public', Record<string, never>>

/**
 * Reads `query` only with a session, as useWriterAuth reads the account.
 * - Signed out: null at once, which is what the account answers without a
 *   session, and no read is sent. A backend that fails or times out cannot
 *   stop a signed-out screen through it.
 * - While the session loads on a cold page: undefined (not known yet), never
 *   null, so a signed-in writer is never shown as signed out.
 * - While the session changes on this screen (signing up from a sheet): the
 *   last value, until the account answers; then the account's answer.
 */
export function useSessionQuery<Query extends OwnQuery>(
  query: Query
): FunctionReturnType<Query> | null | undefined {
  const { isLoading, isAuthenticated } = useConvexAuth()
  const answer = useQuery(query as OwnQuery, isAuthenticated ? {} : 'skip') as
    | FunctionReturnType<Query>
    | undefined
  const now = isAuthenticated ? answer : isLoading ? undefined : null
  const known = useRef<typeof now>(undefined)
  if (now !== undefined) known.current = now
  return now !== undefined ? now : known.current
}
