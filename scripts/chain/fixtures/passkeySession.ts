import type { Id } from '../../../convex/_generated/dataModel'
import type { MutationCtx } from '../../../convex/_generated/server'

/** Model the verified passkey ceremony for tests that seed a session directly. */
export async function bindFixtureSession(
  ctx: MutationCtx,
  sessionId: Id<'authSessions'>
) {
  const session = (await ctx.db.get(sessionId))!
  const row = await ctx.db
    .query('passkeyCredentials')
    .withIndex('by_user', (q) => q.eq('userId', session.userId))
    .unique()
  if (!row) return
  return ctx.db.insert('passkeySessionBindings', {
    sessionId,
    userId: session.userId,
    parentId: row._id,
    credentialId: row.credentialId,
    generation: 0,
    expiresAt: session.expirationTime,
    verifiedAt: row.lastUsedAt,
  })
}
