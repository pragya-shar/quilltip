import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import { isStellarAddressVerified } from '../walletVerification'
import { NOT_OUR_CREATION, OUR_CREATION_DIFFERS } from './deploy'

type Original = Doc<'passkeyCredentials'>

export function accountGeneration(row: Original): number {
  return row.convertedGeneration ?? 0
}

// Deployment and birth always belong to this row. Never pick a winner
// by insertion order if two originals are present.
export async function originalCredential(ctx: QueryCtx, userId: Id<'users'>) {
  const rows = await ctx.db
    .query('passkeyCredentials')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .take(2)
  return rows.length === 1 ? rows[0]! : null
}

// An untouched credential is its own signer. Once converted there is
// no fallback to the birth key, even if all signer rows are missing.
export async function soleSigner(ctx: QueryCtx, row: Original) {
  if (row.convertedGeneration === undefined) return row
  const active = await ctx.db
    .query('passkeySigners')
    .withIndex('by_parent', (q) => q.eq('parentId', row._id))
    .filter((q) => q.eq(q.field('state'), 'active'))
    .take(2)
  return active.length === 1 ? active[0]! : null
}

/**
 * Resolves one active (non-quarantined, non-retired) signer for `credentialId`
 * on `row`, supporting both original single-passkey accounts and Design 1
 * multi-signer accounts.
 */
export async function activeSignerByCredential(
  ctx: QueryCtx,
  row: Original,
  credentialId: string
) {
  const rule = await ctx.db
    .query('passkeySignerRules')
    .withIndex('by_credential', (q) => q.eq('credentialId', credentialId))
    .unique()
  if (
    rule &&
    rule.parentId === row._id &&
    (rule.lifecycle === 'quarantined' || rule.lifecycle === 'retired')
  ) {
    return null
  }
  if (row.convertedGeneration === undefined) {
    return row.credentialId === credentialId ? row : null
  }
  const signer = await ctx.db
    .query('passkeySigners')
    .withIndex('by_credential', (q) => q.eq('credentialId', credentialId))
    .unique()
  if (!signer || signer.parentId !== row._id || signer.state !== 'active') {
    return null
  }
  return signer
}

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
/**
 * Pure rule shared by `hasPasskeyAccount` and `passkeyUserSummary`: true while
 * the user's address is, or is becoming, their passkey account.
 */
export function isPasskeyAccountForUser(
  user: Doc<'users'> | null,
  rows: readonly Doc<'passkeyCredentials'>[]
): boolean {
  // Ambiguous ownership must never make a wallet replaceable.
  if (rows.length > 1) return true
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

export async function hasPasskeyAccount(
  ctx: QueryCtx,
  userId: Id<'users'>
): Promise<boolean> {
  const user = await ctx.db.get(userId)
  const rows = await ctx.db
    .query('passkeyCredentials')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .take(2)
  return isPasskeyAccountForUser(user, rows)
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
  return passkeyAccountFrom(await originalCredential(ctx, userId), network)
}

/** The same, for a caller that has read the row (`originalCredential`). */
export function passkeyAccountFrom(
  row: Original | null,
  network: string
): PasskeyAccount | null {
  const a = row?.account
  if (!row || !a || a.network !== network || a.stage === 'conflict') return null
  // A contract the sponsor's records do not explain is not the person's.
  if (a.error === NOT_OUR_CREATION || a.error === OUR_CREATION_DIFFERS) {
    return null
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

// Half the largest joint fixture verified locally, leaving room for the
// bounded preflight and the rest of a conversion. Never truncate revocation.
export const MAX_CONVERSION_SESSIONS = 32
export const MAX_CONVERSION_GRANTS = 256

// Only for the future conversion mutation. Do not expose this as an endpoint.
// The generation write, SDK session deletion and grant cleanup commit together.
export async function advanceAccountGeneration(
  ctx: MutationCtx,
  parentId: Id<'passkeyCredentials'>
) {
  const row = await ctx.db.get(parentId)
  if (!row || (await originalCredential(ctx, row.userId))?._id !== parentId)
    throw new Error('Expected a unique passkey account')
  const sessions = await ctx.db
    .query('authSessions')
    .withIndex('userId', (q) => q.eq('userId', row.userId))
    .take(MAX_CONVERSION_SESSIONS + 1)
  if (sessions.length > MAX_CONVERSION_SESSIONS)
    throw new Error('Too many sessions to convert')
  let remaining = MAX_CONVERSION_GRANTS
  const cleanup: (
    | Id<'passkeySessionBindings'>
    | Id<'passkeySessionIssuances'>
  )[] = []
  for (const session of sessions) {
    const grants = await ctx.db
      .query('authRefreshTokens')
      .withIndex('sessionId', (q) => q.eq('sessionId', session._id))
      .take(remaining + 1)
    remaining -= grants.length
    if (remaining < 0) throw new Error('Too many refresh grants to convert')
    const binding = await ctx.db
      .query('passkeySessionBindings')
      .withIndex('by_session', (q) => q.eq('sessionId', session._id))
      .unique()
    const permit = await ctx.db
      .query('passkeySessionIssuances')
      .withIndex('by_session', (q) => q.eq('sessionId', session._id))
      .unique()
    if (
      (binding &&
        (binding.parentId !== parentId ||
          binding.userId !== row.userId ||
          binding.expiresAt !== session.expirationTime)) ||
      (permit && permit.bindingId !== binding?._id)
    )
      throw new Error('Inconsistent session binding')
    if (permit) cleanup.push(permit._id)
    if (binding) cleanup.push(binding._id)
  }
  await ctx.runMutation(internal.auth.store, {
    args: { type: 'invalidateSessions', userId: row.userId },
  })
  for (const id of cleanup) await ctx.db.delete(id)
  await ctx.db.patch(parentId, {
    convertedGeneration: accountGeneration(row) + 1,
  })
}

/**
 * Recovery/drift generation advance:
 * Atomically deletes all sessions, refresh tokens, bindings, and issuances for
 * `parentId`'s user except sessions in `preserveSessionIds` (e.g., the
 * surviving passkey's active recovery session), increments
 * `convertedGeneration`, and updates every preserved session's
 * `passkeySessionBindings.generation` to the new generation in the same
 * transaction so the survivor can continue removing additional unknown rules.
 */
export async function advanceAccountGenerationPreserving(
  ctx: MutationCtx,
  parentId: Id<'passkeyCredentials'>,
  preserveSessionIds: readonly Id<'authSessions'>[] = []
): Promise<number> {
  const row = await ctx.db.get(parentId)
  if (!row || (await originalCredential(ctx, row.userId))?._id !== parentId)
    throw new Error('Expected a unique passkey account')
  const preserved = new Set<string>(preserveSessionIds)
  const sessions = await ctx.db
    .query('authSessions')
    .withIndex('userId', (q) => q.eq('userId', row.userId))
    .take(MAX_CONVERSION_SESSIONS + 1)
  if (sessions.length > MAX_CONVERSION_SESSIONS)
    throw new Error('Too many sessions to convert')
  const nextGeneration = accountGeneration(row) + 1
  let remaining = MAX_CONVERSION_GRANTS
  for (const session of sessions) {
    const binding = await ctx.db
      .query('passkeySessionBindings')
      .withIndex('by_session', (q) => q.eq('sessionId', session._id))
      .unique()
    const permit = await ctx.db
      .query('passkeySessionIssuances')
      .withIndex('by_session', (q) => q.eq('sessionId', session._id))
      .unique()
    if (
      (binding &&
        (binding.parentId !== parentId ||
          binding.userId !== row.userId ||
          binding.expiresAt !== session.expirationTime)) ||
      (permit && permit.bindingId !== binding?._id)
    )
      throw new Error('Inconsistent session binding')

    if (preserved.has(session._id)) {
      if (binding) {
        await ctx.db.patch(binding._id, { generation: nextGeneration })
      }
      continue
    }

    const grants = await ctx.db
      .query('authRefreshTokens')
      .withIndex('sessionId', (q) => q.eq('sessionId', session._id))
      .take(remaining + 1)
    remaining -= grants.length
    if (remaining < 0) throw new Error('Too many refresh grants to convert')
    for (const grant of grants) await ctx.db.delete(grant._id)
    if (permit) await ctx.db.delete(permit._id)
    if (binding) await ctx.db.delete(binding._id)
    await ctx.db.delete(session._id)
  }
  await ctx.db.patch(parentId, { convertedGeneration: nextGeneration })
  return nextGeneration
}
