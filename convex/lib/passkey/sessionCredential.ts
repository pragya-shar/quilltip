import { ConvexError } from 'convex/values'
import type { Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { bindingIsCurrent, sessionBinding } from '../liveSession'
import { originalCredential } from './accountOf'
import { passkeyUseEnded } from './stopOthers'
import { SIGN_IN_AGAIN } from '../signInAgain'
import { PASSKEY_PROVIDER } from '../../passkeys'

/** How old the caller's session may be for a new device key: ten minutes. */
export const KEY_SESSION_MS = 10 * 60_000
/**
 * How long after a passkey's use (registration or sign-in) the session it
 * made may start. Convex Auth makes the session right after the passkey
 * step, in the same sign-in call.
 */
export const PASSKEY_SESSION_LINK_MS = 2 * 60_000

function refuse(code: string, message: string): never {
  throw new ConvexError({ code, message })
}

/**
 * Practice grants and first-tip holds require the exact session that
 * verified this credential. The existing freshness limits still apply, and
 * the reader has not turned quick tips off from another device since.
 * No legacy session is inferred from the time of a nearby assertion.
 */
export async function passkeySessionCredential(
  ctx: QueryCtx,
  o: {
    userId: Id<'users'>
    reader: string
    passphrase: string
    sessionId: Id<'authSessions'> | undefined
    now: number
  }
): Promise<string> {
  const credential = await originalCredential(ctx, o.userId)
  const logins = await ctx.db
    .query('authAccounts')
    .withIndex('userIdAndProvider', (q) => q.eq('userId', o.userId))
    .collect()
  if (
    !credential?.account ||
    credential.account.contractId !== o.reader ||
    credential.account.network !== o.passphrase ||
    logins.length === 0 ||
    logins.some((a) => a.provider !== PASSKEY_PROVIDER)
  ) {
    refuse('PRACTICE_NOT_PASSKEY', 'Practice money goes to a passkey account.')
  }
  const session = o.sessionId ? await ctx.db.get(o.sessionId) : null
  const binding = session ? await sessionBinding(ctx, session._id) : null
  const made = session?._creationTime ?? NaN
  if (
    !session ||
    session.userId !== o.userId ||
    !binding ||
    binding.parentId !== credential._id ||
    binding.verifiedAt !== credential.lastUsedAt ||
    passkeyUseEnded(credential, binding) ||
    !(await bindingIsCurrent(ctx, binding, o.now)) ||
    // The binding identifies the ceremony. Database creation time can
    // precede the mutation clock. Preserve the link and age limits.
    Math.abs(made - binding.verifiedAt) > PASSKEY_SESSION_LINK_MS ||
    o.now - made > KEY_SESSION_MS
  ) {
    refuse(SIGN_IN_AGAIN, 'Sign in again with your passkey.')
  }
  return binding.credentialId
}
