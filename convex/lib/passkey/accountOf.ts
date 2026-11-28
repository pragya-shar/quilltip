import type { QueryCtx } from '../../_generated/server'
import type { Id } from '../../_generated/dataModel'

/**
 * True when the user's address is (or is becoming) their passkey account:
 * one that is pending, being deployed or deployed. That address is the
 * account itself, not a linked wallet: it cannot be replaced by linking a
 * wallet or cleared from the profile, so a session, stolen or not, cannot
 * redirect a writer's tips or a reader's balance. An account that ended in
 * `failed` or `conflict` does not count, so it never locks the person out of
 * linking a wallet.
 */
export async function hasPasskeyAccount(
  ctx: QueryCtx,
  userId: Id<'users'>
): Promise<boolean> {
  const rows = await ctx.db
    .query('passkeyCredentials')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .take(10)
  return rows.some(
    (row) =>
      row.account !== null &&
      (row.account.stage === 'pending' ||
        row.account.stage === 'deploying' ||
        row.account.stage === 'deployed')
  )
}

export type PasskeyAccount = {
  /** The account's contract address on `network`. */
  contractId: string
  network: string
  /** True once its creation is confirmed and it is the user's verified address. */
  deployed: boolean
}

/**
 * The user's passkey account on a network: the contract address of the one
 * account whose only signer is the user's verified passkey. Use it to pay a
 * passkey reader (a grant, a gift) from the moment the account is written,
 * without waiting for the deploy:
 *
 * - Control: the row exists only after a verified registration, and the
 *   address is derived from the sponsor's key and a salt. Only the sponsor
 *   can create a contract at it, because the creation must be authorized by
 *   the deployer; knowing the salt is not enough. The sponsor deploys it
 *   only with this passkey as its one signer. A transfer to it before the
 *   deploy lands is kept by the address.
 * - One owner: a credential id belongs to one user (refused in the creating
 *   transaction), each credential has its own salt, and the address becomes
 *   a verified address only when no other user holds it (`markDeployed`).
 *
 * Null when the user has no passkey account, it is on another network, or
 * its birth was found to be someone else's (`conflict`).
 *
 * Use it only to pay the grant. Before `deployed`, never show the address,
 * and never store it, as a verified or receiving address: that is
 * `users.stellarAddress`, set when the deploy is confirmed. The grant is safe
 * before then because only the device key it registers can spend the gift,
 * and a withdrawal pays at most `balance - gift`, so a deploy that later
 * fails loses at most the gift. After a failed deploy the product says the
 * account did not open and offers `passkeyAccountStore.retryMyAccount`, not
 * a balance.
 */
export async function passkeyAccountOf(
  ctx: QueryCtx,
  userId: Id<'users'>,
  network: string
): Promise<PasskeyAccount | null> {
  const rows = await ctx.db
    .query('passkeyCredentials')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .take(10)
  for (const row of rows) {
    const a = row.account
    if (!a || a.network !== network || a.stage === 'conflict') continue
    return {
      contractId: a.contractId,
      network: a.network,
      deployed: a.stage === 'deployed',
    }
  }
  return null
}
