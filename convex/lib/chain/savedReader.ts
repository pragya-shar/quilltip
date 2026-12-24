/**
 * What the reader did that ends a saved first tip: signing out, turning quick
 * tips off, changing the account. Read by the full check (`savedChecks.ts`),
 * by the offer and by any other first gift or tip, so nothing waits for a tip
 * whose reader ended it.
 */
import type { Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { PASSKEY_PROVIDER } from '../../passkeys'
import { bindingIsCurrent, sessionBinding } from '../liveSession'
import { originalCredential } from '../passkey/accountOf'
import { passkeyUseEnded } from '../passkey/stopOthers'
import {
  endSavedTip,
  waitingTipOf,
  type SavedEndReason,
  type SavedRow,
} from './savedTip'

/**
 * The reader's session, passkey and account, as they were when the tip was
 * saved. Null when nothing of it ended the tip.
 */
export async function readerEnded(
  ctx: QueryCtx,
  row: SavedRow,
  now: number
): Promise<SavedEndReason | null> {
  if (now >= row.expiresAt) return 'expired'
  const user = await ctx.db.get(row.userId)
  if (!user) return 'account'
  const session = await ctx.db.get(row.sessionId)
  if (
    !session ||
    session.userId !== row.userId ||
    session.expirationTime <= now
  )
    return 'signed-out'
  const credential = await originalCredential(ctx, row.userId)
  const binding = await sessionBinding(ctx, row.sessionId)
  if (!credential?.account || !binding) return 'account'
  if (passkeyUseEnded(credential, binding)) return 'stopped'
  const logins = await ctx.db
    .query('authAccounts')
    .withIndex('userIdAndProvider', (q) => q.eq('userId', row.userId))
    .collect()
  if (
    binding.parentId !== credential._id ||
    binding.credentialId !== row.credentialId ||
    credential.account.contractId !== row.reader ||
    credential.account.stage === 'conflict' ||
    !(await bindingIsCurrent(ctx, binding, now)) ||
    logins.length === 0 ||
    logins.some((a) => a.provider !== PASSKEY_PROVIDER)
  )
    return 'account'
  return null
}

/** The user's saved tip that still waits and that the reader did not end. */
export async function liveSavedTip(
  ctx: QueryCtx,
  userId: Id<'users'>,
  now: number
): Promise<SavedRow | null> {
  const row = await waitingTipOf(ctx, userId, now)
  return row && !(await readerEnded(ctx, row, now)) ? row : null
}

/**
 * The same in a mutation: a tip the reader ended is written as ended now, so
 * what follows never meets it again.
 */
export async function settledSavedTip(
  ctx: MutationCtx,
  userId: Id<'users'>,
  now: number
): Promise<SavedRow | null> {
  const row = await waitingTipOf(ctx, userId, now)
  if (!row) return null
  const reason = await readerEnded(ctx, row, now)
  if (!reason) return row
  await endSavedTip(ctx, row, reason, now)
  return null
}

/**
 * The saved tip that moves to the session a new use of its passkey makes in
 * the same browser (`passkeys.bindSession`): only from the session that
 * signed it, still signed in now, with the same passkey, and not after a
 * stop. A sign-in after a sign-out has no such session, and the tip has
 * ended.
 */
export async function savedTipToMove(
  ctx: QueryCtx,
  o: {
    userId: Id<'users'>
    /** The session this passkey use replaces. */
    previous: string | null
    credentialId: string
    now: number
  }
): Promise<SavedRow | null> {
  const row = await waitingTipOf(ctx, o.userId, o.now)
  return row &&
    row.sessionId === o.previous &&
    row.credentialId === o.credentialId &&
    !(await readerEnded(ctx, row, o.now))
    ? row
    : null
}
