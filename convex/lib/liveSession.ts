import { getAuthSessionId } from '@convex-dev/auth/server'
import type { QueryCtx } from '../_generated/server'

/**
 * Whether the caller is signed in now: its token names a session whose row
 * still exists. A sign-out deletes the row while the token itself lasts to
 * its own end (up to an hour), so the token alone is not enough.
 */
export async function callerSignedIn(ctx: QueryCtx): Promise<boolean> {
  const sessionId = await getAuthSessionId(ctx)
  if (sessionId === null) return false
  return (await ctx.db.get(sessionId)) !== null
}
