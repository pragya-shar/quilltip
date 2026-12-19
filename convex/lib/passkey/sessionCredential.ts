import { ConvexError } from 'convex/values'
import type { Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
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
 * The credential id of the passkey that controls `reader`, when the
 * caller's session is one that passkey made within `KEY_SESSION_MS` of
 * `now`: the session started at, or up to `PASSKEY_SESSION_LINK_MS` after,
 * the passkey's last use (`lastUsedAt`, set at registration and at each
 * sign-in with it). Anything else is `SIGN_IN_AGAIN`. A reader no passkey
 * controls, or an account with any other way to sign in (a password,
 * another provider), is `PRACTICE_NOT_PASSKEY`.
 *
 * A new device key spends the gift without the reader's own signature, so
 * the server takes it only from the browser that has just used the
 * passkey: not from an older session, a password session, or one made
 * before another use of the passkey. The practice grant
 * (`practiceStore.reserve`) and the first tip's hold (`firstTips.hold`)
 * apply the same rule.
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
  const credential = (
    await ctx.db
      .query('passkeyCredentials')
      .withIndex('by_user', (q) => q.eq('userId', o.userId))
      .collect()
  ).find(
    (c) =>
      c.account?.contractId === o.reader && c.account.network === o.passphrase
  )
  // The account signs in with its passkey only: a session in the window
  // cannot be told apart by how it was made, so no other way in may exist.
  const logins = await ctx.db
    .query('authAccounts')
    .withIndex('userIdAndProvider', (q) => q.eq('userId', o.userId))
    .collect()
  if (
    !credential ||
    logins.length === 0 ||
    logins.some((a) => a.provider !== PASSKEY_PROVIDER)
  ) {
    refuse('PRACTICE_NOT_PASSKEY', 'Practice money goes to a passkey account.')
  }
  const session = o.sessionId ? await ctx.db.get(o.sessionId) : null
  const made = session?._creationTime ?? NaN
  if (
    !session ||
    session.userId !== o.userId ||
    !(made >= credential.lastUsedAt) ||
    made - credential.lastUsedAt > PASSKEY_SESSION_LINK_MS ||
    o.now - made > KEY_SESSION_MS
  ) {
    refuse(SIGN_IN_AGAIN, 'Sign in again with your passkey.')
  }
  return credential.credentialId
}
