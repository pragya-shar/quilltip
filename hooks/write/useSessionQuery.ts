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
 * - Signed in from signed out on this screen (signing up from a sheet): null,
 *   as signed out, until the new account answers, so the screen keeps its
 *   signed-out form drawn; then the account's answer.
 * - Nothing an account answered is kept past a session state this hook can
 *   see: without a current answer (a session that loads again, or a new
 *   account's first answer pending) it is undefined, never an earlier
 *   answer.
 *
 * The hook sees only what the Convex client reports. A token that names
 * another account while the client stays signed in is not a state it can
 * see: the client goes on answering for the earlier account, and so does
 * this hook. The sign-in path keeps that from lasting. A sign-in over a held
 * session signs it out first, so the client passes through signed out
 * (lib/auth/signOutFirst.ts). A token that moves to another account with
 * no sign-out between is never handed to the connection: the client drops
 * its session and reports signed out, and this hook with it
 * (components/providers/AuthSessionProvider.tsx).
 */
export function useSessionQuery<Query extends OwnQuery>(
  query: Query
): FunctionReturnType<Query> | null | undefined {
  const { isLoading, isAuthenticated } = useConvexAuth()
  const answer = useQuery(query as OwnQuery, isAuthenticated ? {} : 'skip') as
    | FunctionReturnType<Query>
    | undefined
  const now = isAuthenticated ? answer : isLoading ? undefined : null
  // Whether the last state this screen knew was signed out: the only value
  // that is not an account's own, so the only one kept.
  const signedOut = useRef(false)
  if (now !== undefined) signedOut.current = !isAuthenticated
  return now !== undefined ? now : signedOut.current ? null : undefined
}
