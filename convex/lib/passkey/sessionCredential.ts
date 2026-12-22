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

type Asked = {
  userId: Id<'users'>
  reader: string
  passphrase: string
  sessionId: Id<'authSessions'> | null | undefined
  now: number
}

/**
 * The passkey this session consents with to a new device key, and until
 * when (ms). Else why it does not: `PRACTICE_NOT_PASSKEY` for an account
 * that a passkey alone does not hold, `SIGN_IN_AGAIN` for a session that is
 * too old or not the passkey's latest, or that the reader ended by turning
 * quick tips off from another device since.
 */
export async function passkeyConsent(
  ctx: QueryCtx,
  o: Asked
): Promise<
  | { credentialId: string; until: number }
  | 'PRACTICE_NOT_PASSKEY'
  | typeof SIGN_IN_AGAIN
> {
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
  )
    return 'PRACTICE_NOT_PASSKEY'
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
  )
    return SIGN_IN_AGAIN
  return { credentialId: binding.credentialId, until: made + KEY_SESSION_MS }
}

/**
 * Practice grants and first-tip holds require the exact session that
 * verified this credential. The existing freshness limits still apply.
 * No legacy session is inferred from the time of a nearby assertion.
 */
export async function passkeySessionCredential(
  ctx: QueryCtx,
  o: Asked
): Promise<string> {
  const consent = await passkeyConsent(ctx, o)
  if (typeof consent !== 'string') return consent.credentialId
  throw new ConvexError({
    code: consent,
    message:
      consent === SIGN_IN_AGAIN
        ? 'Sign in again with your passkey.'
        : 'Practice money goes to a passkey account.',
  })
}
