import type { Doc, Id } from '../_generated/dataModel'
import { accountGeneration, soleSigner } from './passkey/accountOf'
import { getAuthSessionId } from '@convex-dev/auth/server'
import { ConvexError } from 'convex/values'
import type { MutationCtx, QueryCtx } from '../_generated/server'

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

// The SDK owns session lifetimes. A binding cannot keep a deleted or
// expired session alive, even between cleanup runs.
export async function sessionBinding(
  ctx: QueryCtx,
  sessionId: Id<'authSessions'>
) {
  return ctx.db
    .query('passkeySessionBindings')
    .withIndex('by_session', (q) => q.eq('sessionId', sessionId))
    .unique()
}

export async function bindingIsCurrent(
  ctx: QueryCtx,
  binding: Doc<'passkeySessionBindings'>,
  now = Date.now()
) {
  const session = await ctx.db.get(binding.sessionId)
  if (
    !session ||
    session.userId !== binding.userId ||
    session.expirationTime !== binding.expiresAt ||
    binding.expiresAt <= now
  )
    return false
  const row = await ctx.db.get(binding.parentId)
  if (
    !row ||
    row.userId !== binding.userId ||
    accountGeneration(row) !== binding.generation
  )
    return false
  const signer = await soleSigner(ctx, row)
  return signer?.credentialId === binding.credentialId
}

// Keep the indexed read and insert in the session creation transaction.
export async function insertSessionBinding(
  ctx: MutationCtx,
  binding: Omit<Doc<'passkeySessionBindings'>, '_id' | '_creationTime'>
) {
  if (await sessionBinding(ctx, binding.sessionId))
    throw new ConvexError('SIGN_IN_AGAIN')
  return ctx.db.insert('passkeySessionBindings', binding)
}
