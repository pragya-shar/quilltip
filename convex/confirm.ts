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
import {
  getAuthSessionId,
  getAuthUserId,
  retrieveAccount,
} from '@convex-dev/auth/server'
import {
  action,
  internalMutation,
  internalQuery,
  query,
} from './_generated/server'
import { internal } from './_generated/api'
import { hasFreshSession } from './lib/freshSession'

/** The caller's password account's stored id, or null. */
export const passwordAccountOf = internalQuery({
  args: { userId: v.id('users') },
  handler: async (ctx, { userId }) => {
    const account = await ctx.db
      .query('authAccounts')
      .withIndex('userIdAndProvider', (q) =>
        q.eq('userId', userId).eq('provider', 'password')
      )
      .first()
    return account?.providerAccountId ?? null
  },
})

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
    await ctx.db.insert('sessionConfirmations', {
      sessionId,
      userId,
      at: Date.now(),
    })
  },
})

export const confirmPassword = action({
  args: { password: v.string() },
  handler: async (ctx, { password }): Promise<{ confirmed: true }> => {
    const userId = await getAuthUserId(ctx)
    const sessionId = await getAuthSessionId(ctx)
    if (!userId || !sessionId) throw new ConvexError('NOT_SIGNED_IN')
    const accountId: string | null = await ctx.runQuery(
      internal.confirm.passwordAccountOf,
      { userId }
    )
    if (!accountId) throw new ConvexError('NO_PASSWORD')
    try {
      await retrieveAccount(ctx, {
        provider: 'password',
        account: { id: accountId, secret: password },
      })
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
    return { confirmed: true }
  },
})

/** Whether the caller's session is fresh now: the client waits for this
 * before it says "Confirmed." */
export const sessionIsFresh = query({
  args: {},
  handler: async (ctx): Promise<boolean> => {
    const userId = await getAuthUserId(ctx)
    return userId ? hasFreshSession(ctx, userId) : false
  },
})
