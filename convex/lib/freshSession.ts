/**
 * A fresh session: one the person signed in to within the last ten minutes.
 *
 * Changes that decide where money goes or how the account is proved (linking,
 * replacing or clearing the receiving address; adding a passkey) need one, so
 * a session held for a long time, or taken from a device left signed in,
 * cannot make them. An older session gets `SIGN_IN_AGAIN`.
 *
 * Age is counted from the session row's `_creationTime`: Convex Auth keeps the
 * same session across token refreshes, and every sign-in makes a new one.
 * A session is also fresh for ten minutes after its person confirmed their
 * password on it (`convex/confirm.ts`, table `sessionConfirmations`): the
 * same session and the same user only.
 */

import { getAuthSessionId } from '@convex-dev/auth/server'
import type { Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'

export const FRESH_SESSION_MAX_AGE_MS = 10 * 60_000

/** The code an older session gets, the same for every account kind. */
export { SIGN_IN_AGAIN } from './signInAgain'

/**
 * True when `sessionId` exists, belongs to `userId`, and was made within
 * `FRESH_SESSION_MAX_AGE_MS` of `now` or confirmed (the newest
 * `sessionConfirmations` row, same user) within it. For a caller that has
 * the ids and no auth context of its own (`passkeys.addProof`).
 */
export async function isSessionFresh(
  ctx: QueryCtx,
  userId: Id<'users'>,
  sessionId: Id<'authSessions'>,
  now: number = Date.now()
): Promise<boolean> {
  const session = await ctx.db.get(sessionId)
  if (!session || session.userId !== userId) return false
  if (now - session._creationTime <= FRESH_SESSION_MAX_AGE_MS) return true
  // The newest confirmation of this session decides.
  const row = await ctx.db
    .query('sessionConfirmations')
    .withIndex('by_session', (q) => q.eq('sessionId', sessionId))
    .order('desc')
    .first()
  return (
    !!row &&
    row.userId === userId &&
    row.at <= now &&
    now - row.at <= FRESH_SESSION_MAX_AGE_MS
  )
}

/**
 * True when the caller's own session (from the auth context) is fresh for
 * `userId` (`isSessionFresh`). A missing or unknown session is never fresh.
 */
export async function hasFreshSession(
  ctx: QueryCtx,
  userId: Id<'users'>,
  now: number = Date.now()
): Promise<boolean> {
  const raw = await getAuthSessionId(ctx)
  if (!raw) return false
  const sessionId = ctx.db.normalizeId('authSessions', raw)
  if (!sessionId) return false
  return isSessionFresh(ctx, userId, sessionId, now)
}
