import type { QueryCtx } from '../../_generated/server'
import type { Id } from '../../_generated/dataModel'
import { isStellarAddressVerified } from '../walletVerification'
import { NOT_OUR_CREATION, OUR_CREATION_DIFFERS } from './deploy'

/**
 * True while the user's address is, or is becoming, their passkey account:
 * an account pending or being deployed, or deployed at exactly the user's
 * verified address. That address is the account itself, not a linked
 * wallet: it cannot be replaced by linking a wallet or cleared from the
 * profile, so a session, stolen or not, cannot redirect a writer's tips or
 * a reader's balance. An account that ended `failed` or `conflict`, or a
 * deployed one that is not the verified address, does not count: it never
 * locks the person out of their own wallet.
 */
export async function hasPasskeyAccount(
  ctx: QueryCtx,
  userId: Id<'users'>
): Promise<boolean> {
  const user = await ctx.db.get(userId)
  const rows = await ctx.db
    .query('passkeyCredentials')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .take(10)
  return rows.some((row) => {
    const a = row.account
    if (!a) return false
    if (a.stage === 'pending' || a.stage === 'deploying') return true
    return (
      a.stage === 'deployed' &&
      !!user &&
      user.stellarAddress === a.contractId &&
      isStellarAddressVerified(user, a.network)
    )
  })
}

export type PasskeyAccount = {
  /** The account's contract address on `network`. */
  contractId: string
  network: string
  /**
   * True once its creation is confirmed (stage `deployed`). The step that
   * records it (`markDeployed`) also makes the address the user's verified
   * address, unless another user holds it, which ends in `conflict` instead.
   */
  deployed: boolean
  /** Where its deploy stands: still `pending` or `deploying`, or `failed`. */
  stage: 'pending' | 'deploying' | 'deployed' | 'failed'
  /**
   * `failed` with an automatic retry still to come (`recordFailed`): the
   * deploy is not over, so the account may yet open. False in every other
   * stage, and for a failure with no retry left.
   */
  willRetry: boolean
  /** Only with `willRetry`: when the failure before that retry was
   * recorded, ms since the epoch. */
  retrySince?: number
  /** The deploy failed because its fee is over the sponsor's cap: a retry
   * meets the same refusal until the network's fee or the cap changes. */
  feeOverCap?: true
  /** When the passkey and its account were written, ms since the epoch. */
  createdAt: number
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
 * Null when the user has no passkey account, it is on another network, it
 * ended in `conflict`, or a contract at its address is not explained by the
 * sponsor's records.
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
    // A contract the sponsor's records do not explain is not the person's.
    if (a.error === NOT_OUR_CREATION || a.error === OUR_CREATION_DIFFERS) {
      continue
    }
    return {
      contractId: a.contractId,
      network: a.network,
      deployed: a.stage === 'deployed',
      stage: a.stage,
      willRetry: a.stage === 'failed' && a.retrying === true,
      ...(a.stage === 'failed' && a.retrying === true
        ? { retrySince: a.updatedAt }
        : {}),
      ...(a.stage === 'failed' && a.error === 'SPONSOR_FEE_OVER_CAP'
        ? { feeOverCap: true as const }
        : {}),
      createdAt: row.createdAt,
    }
  }
  return null
}
