/**
 * "Confirm it's you": the signed-in person types their password again, and
 * the session they hold becomes fresh for ten minutes
 * (`lib/freshSession.ts`), so a change that needs a fresh session can go
 * ahead on it. The session is never replaced: the client keeps its token,
 * every tab stays signed in, and nothing is left behind.
 *
 * - The account is the caller's own: found by `getAuthUserId`, never by an
 *   email the client sends, so another tab's sign-in cannot change whose
 *   password is checked.
 * - The password is checked by Convex Auth's `retrieveAccount`, so the
 *   library's failed-attempt limit holds as for a sign-in.
 * - The record is bound to the caller's session and user; another session,
 *   even of the same person, is not made fresh by it.
 * - Failures are codes: NOT_SIGNED_IN, NO_PASSWORD (an account with no
 *   password, such as a passkey account), INVALID_CREDENTIALS (the password
 *   does not match), TOO_MANY_ATTEMPTS.
 */
import { ConvexError, v } from 'convex/values'
import { getAuthSessionId, getAuthUserId } from '@convex-dev/auth/server'
import { checkAccountPassword } from './lib/passwordWork'
import {
  action,
  internalMutation,
  internalQuery,
  query,
} from './_generated/server'
import { api, internal } from './_generated/api'
import { FRESH_SESSION_MAX_AGE_MS, hasFreshSession } from './lib/freshSession'

/**
 * The caller's password account's stored id: 'NO_SESSION' unless the
 * session exists and is the caller's (a token outlives its session: a
 * signed-out token must not check passwords), null with no password.
 */
export const passwordAccountOf = internalQuery({
  args: { userId: v.id('users'), sessionId: v.id('authSessions') },
  handler: async (ctx, { userId, sessionId }) => {
    const session = await ctx.db.get(sessionId)
    if (!session || session.userId !== userId) return 'NO_SESSION' as const
    const account = await ctx.db
      .query('authAccounts')
      .withIndex('userIdAndProvider', (q) =>
        q.eq('userId', userId).eq('provider', 'password')
      )
      .first()
    return account?.providerAccountId ?? null
  },
})

/** How many expired confirmations one new confirmation removes. */
const PRUNE_BATCH = 20

/** Records the confirmation, if the session is still the caller's. */
export const recordConfirmation = internalMutation({
  args: { userId: v.id('users'), sessionId: v.id('authSessions') },
  handler: async (ctx, { userId, sessionId }) => {
    const session = await ctx.db.get(sessionId)
    if (!session || session.userId !== userId)
      throw new ConvexError('NOT_SIGNED_IN')
    // One row per session: the latest confirmation.
    const earlier = await ctx.db
      .query('sessionConfirmations')
      .withIndex('by_session', (q) => q.eq('sessionId', sessionId))
      .take(5)
    for (const row of earlier) await ctx.db.delete(row._id)
    // Rows past their ten minutes make nothing fresh: removed here, a
    // bounded number each time, so the table stays small.
    const expired = await ctx.db
      .query('sessionConfirmations')
      .withIndex('by_at', (q) =>
        q.lt('at', Date.now() - FRESH_SESSION_MAX_AGE_MS)
      )
      .take(PRUNE_BATCH)
    for (const row of expired) await ctx.db.delete(row._id)
    await ctx.db.insert('sessionConfirmations', {
      sessionId,
      userId,
      at: Date.now(),
    })
  },
})

export const confirmPassword = action({
  args: { password: v.string() },
  handler: async (ctx, { password }): Promise<{ fresh: boolean }> => {
    const userId = await getAuthUserId(ctx)
    const sessionId = await getAuthSessionId(ctx)
    if (!userId || !sessionId) throw new ConvexError('NOT_SIGNED_IN')
    // The session first: a signed-out token checks no password, so it can
    // neither probe one nor reset the failed-attempt count.
    const accountId: string | null | 'NO_SESSION' = await ctx.runQuery(
      internal.confirm.passwordAccountOf,
      { userId, sessionId }
    )
    if (accountId === 'NO_SESSION') throw new ConvexError('NOT_SIGNED_IN')
    if (!accountId) throw new ConvexError('NO_PASSWORD')
    try {
      if ((await checkAccountPassword(ctx, accountId, password)) !== userId)
        throw new Error('InvalidSecret')
    } catch (error) {
      const reason = error instanceof Error ? error.message : ''
      if (reason === 'TooManyFailedAttempts')
        throw new ConvexError('TOO_MANY_ATTEMPTS')
      if (reason === 'InvalidSecret' || reason === 'InvalidAccountId')
        throw new ConvexError('INVALID_CREDENTIALS')
      throw error
    }
    await ctx.runMutation(internal.confirm.recordConfirmation, {
      userId,
      sessionId,
    })
    // The server's answer for the token this call came with, which is the
    // token the client holds: the client says "Confirmed" only on true.
    const fresh: boolean = await ctx.runQuery(api.confirm.sessionIsFresh, {})
    return { fresh }
  },
})

/** Whether the caller's session is fresh now (also what `confirmPassword`
 * answers after it records). */
export const sessionIsFresh = query({
  args: {},
  handler: async (ctx): Promise<boolean> => {
    const userId = await getAuthUserId(ctx)
    return userId ? hasFreshSession(ctx, userId) : false
  },
})
