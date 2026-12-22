import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { sessionBinding } from '../liveSession'
import { originalCredential } from './accountOf'

/**
 * Turning quick tips off on other devices ends more than their keys: a
 * device that used the passkey minutes before could still ask for a new
 * key. So the stop also ends the passkey uses before it, by one time on the
 * credential (`keyUsesFrom`). Sign-ins and live keys stay as they are, and
 * the next sign-in with the passkey counts again.
 */

/** Whether a stop ended the passkey use that made this session. */
export function passkeyUseEnded(
  credential: Doc<'passkeyCredentials'>,
  binding: Doc<'passkeySessionBindings'> | null
): boolean {
  if (credential.keyUsesFrom === undefined) return false
  return !binding || binding.verifiedAt < credential.keyUsesFrom
}

/**
 * The same for a grant asked for before the stop and not signed yet. Only
 * the passkey's consent to a new key ends (`credentialId`): a gift that
 * raises a live key, and a proven renewal, took none.
 */
export async function keyConsentEnded(
  ctx: QueryCtx,
  grant: Doc<'practiceGrants'>
): Promise<boolean> {
  if (!grant.credentialId || !grant.sessionId) return false
  const credential = await originalCredential(ctx, grant.userId)
  if (credential?.keyUsesFrom === undefined) return false
  return passkeyUseEnded(credential, await sessionBinding(ctx, grant.sessionId))
}

/**
 * Ends every passkey use up to now, except the asking session's own when it
 * is the newest: a reader who signs in here, stops the lost phone and then
 * tips is not asked for the passkey twice. The time never goes back, so a
 * device whose use was ended gains nothing by asking for a stop itself.
 * Nothing to do for a reader with no passkey.
 */
export async function endOtherUses(
  ctx: MutationCtx,
  o: { userId: Id<'users'>; sessionId: Id<'authSessions'> | null }
): Promise<void> {
  const credential = await originalCredential(ctx, o.userId)
  if (!credential) return
  const own = o.sessionId ? await sessionBinding(ctx, o.sessionId) : null
  const newest = credential.lastUsedAt
  const ownIsNewest =
    own?.parentId === credential._id && own.verifiedAt === newest
  await ctx.db.patch(credential._id, {
    keyUsesFrom: Math.max(
      credential.keyUsesFrom ?? 0,
      ownIsNewest ? newest : newest + 1
    ),
  })
}
