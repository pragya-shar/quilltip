import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/**
 * "Confirm it's you" (`convex/confirm.ts`): a session whose person just
 * proved who they are, so a change that needs a fresh session can go ahead
 * on it for ten minutes (`convex/lib/freshSession.ts`) without signing in
 * again. One row per session at most. Spread into `convex/schema.ts`.
 */
export const confirmationTables = {
  sessionConfirmations: defineTable({
    sessionId: v.id('authSessions'),
    userId: v.id('users'),
    /** When the password was confirmed (server time, ms). */
    at: v.number(),
  })
    .index('by_session', ['sessionId'])
    // For removing rows past their ten minutes.
    .index('by_at', ['at']),
}
