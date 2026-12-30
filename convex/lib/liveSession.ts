import type { Doc, Id } from '../_generated/dataModel'
import {
  accountGeneration,
  activeSignerByCredential,
} from './passkey/accountOf'
import { internal } from '../_generated/api'
import {
  getAuthSessionId as sdkSessionId,
  getAuthUserId as sdkUserId,
} from '@convex-dev/auth/server'
import { ConvexError } from 'convex/values'
import type { ActionCtx, MutationCtx, QueryCtx } from '../_generated/server'

type IdentityContext = QueryCtx | Pick<ActionCtx, 'auth' | 'runQuery'>
export type LiveIdentity = {
  userId: Id<'users'>
  sessionId: Id<'authSessions'>
}

// Authentication lifecycle only: the SDK replaces the previous session
// during sign-in, including when the prior session is no longer live.
export const previousSessionId = sdkSessionId

// No parent credential dependency here. Signer authority changes must retire
// affected sessions atomically. A binding is never authority for a new key.
export async function liveIdentity(
  ctx: IdentityContext,
  forAction = false
): Promise<LiveIdentity | null> {
  if (!('db' in ctx)) return ctx.runQuery(internal.auth.liveCaller, {})
  const userId = await sdkUserId(ctx)
  if (userId === null) return null
  const raw = await sdkSessionId(ctx)
  const sessionId = raw && ctx.db.normalizeId('authSessions', raw)
  if (!sessionId)
    throw new ConvexError({ code: 'SIGN_IN_AGAIN', message: 'Sign in again.' })
  return checkedSession(
    ctx,
    { userId, sessionId },
    forAction || 'insert' in ctx.db
  )
}

// Ordinary subscriptions rely on JWT expiry. Actions, mutations and grants
// must also respect the shorter server session deadline at commit time.
async function checkedSession(
  ctx: QueryCtx,
  { userId, sessionId }: LiveIdentity,
  checkExpiry: boolean
) {
  const session = await ctx.db.get(sessionId)
  if (!session) throw new ConvexError('SESSION_RETIRED')
  if (session.userId !== userId) throw new ConvexError('NOT_SIGNED_IN')
  if (checkExpiry && session.expirationTime <= Date.now())
    throw new ConvexError('SESSION_EXPIRED')
  const binding = await sessionBinding(ctx, sessionId)
  if (
    binding &&
    (binding.userId !== userId || binding.expiresAt !== session.expirationTime)
  )
    throw new ConvexError('SIGN_IN_AGAIN')
  return { userId, sessionId }
}

export function checkOrigin(ctx: MutationCtx, identity: LiveIdentity) {
  return checkedSession(ctx, identity, true)
}

// Whether a mutation from this session would be taken now. Only a confirmed
// denial maps to false. Database failures abort the transaction.
export async function sessionLives(ctx: QueryCtx, identity: LiveIdentity) {
  try {
    await checkedSession(ctx, identity, true)
    return true
  } catch (error) {
    if (
      error instanceof ConvexError &&
      [
        'SESSION_RETIRED',
        'SESSION_EXPIRED',
        'SIGN_IN_AGAIN',
        'NOT_SIGNED_IN',
      ].includes(error.data)
    )
      return false
    throw error
  }
}

// Deferred jobs cannot infer consent from a user id alone.
export async function originLive(
  ctx: QueryCtx,
  row: { userId?: Id<'users'>; sessionId?: Id<'authSessions'> }
) {
  if (!row.userId || !row.sessionId) return false
  const { sessionId, userId } = row
  if (!(await sessionLives(ctx, { userId, sessionId }))) return false
  const binding = await sessionBinding(ctx, sessionId)
  return !binding || bindingIsCurrent(ctx, binding)
}

export async function getAuthUserId(ctx: IdentityContext) {
  return (await liveIdentity(ctx))?.userId ?? null
}

export async function getAuthSessionId(ctx: IdentityContext) {
  return (await liveIdentity(ctx))?.sessionId ?? null
}

// The registration gate only decides whether to start a new session.
// It cannot authorize an operation on behalf of the old one.
export async function callerSignedIn(ctx: QueryCtx): Promise<boolean> {
  const raw = await sdkSessionId(ctx)
  if (!raw) return false
  const id = ctx.db.normalizeId('authSessions', raw)
  const session = id && (await ctx.db.get(id))
  return (
    !!session &&
    session.expirationTime > Date.now() &&
    session.userId === (await sdkUserId(ctx))
  )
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

export async function bindingStatus(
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
    return 'invalid' as const
  const row = await ctx.db.get(binding.parentId)
  if (!row || row.userId !== binding.userId) return 'invalid' as const
  const generation = accountGeneration(row)
  if (generation > binding.generation) return 'retired' as const
  if (generation !== binding.generation) return 'invalid' as const
  const signer = await activeSignerByCredential(ctx, row, binding.credentialId)
  return signer?.credentialId === binding.credentialId
    ? ('current' as const)
    : ('invalid' as const)
}

export async function bindingIsCurrent(
  ctx: QueryCtx,
  binding: Doc<'passkeySessionBindings'>,
  now = Date.now()
) {
  return (await bindingStatus(ctx, binding, now)) === 'current'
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
