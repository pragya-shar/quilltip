import type { QueryCtx } from '../../_generated/server'
import type { Id } from '../../_generated/dataModel'

/**
 * True when the user's address is (or is becoming) their passkey account.
 * That address is the account itself, not a linked wallet: it cannot be
 * replaced by linking a wallet or cleared from the profile, so a session,
 * stolen or not, cannot redirect a writer's tips or a reader's balance.
 */
export async function hasPasskeyAccount(
  ctx: QueryCtx,
  userId: Id<'users'>
): Promise<boolean> {
  const rows = await ctx.db
    .query('passkeyCredentials')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .take(10)
  return rows.some((row) => row.account !== null)
}
