/**
 * The one rule for "this writer has a verified wallet": a classic G address
 * that the server's own record says this user proved control of on the
 * backend's network (testnet), held verified by no other user. Read on the
 * server only; nothing a client sends decides it.
 *
 * Withdraw (`convex/tabWithdraw.ts`) and the add of a first passkey
 * (`convex/passkeys.ts`) both decide with this function, so the two rules
 * cannot drift.
 */
import { StrKey } from '@stellar/stellar-sdk'
import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { isStellarAddressVerified } from '../walletVerification'
import type { ChainEnv } from './env'
import { uniqueVerifiedUser } from './tabLedger'

/**
 * Why a wallet does not count, for the server's own branches. Callers
 * outside the owner's own view get one answer for all of them.
 * - `missing`: no linked address.
 * - `unverified`: linked, not proven on this network (never proven, or
 *   proven on another network).
 * - `not_classic`: proven, but not a classic G address.
 * - `not_unique`: proven, but another user also holds it verified.
 */
export type PayoutWalletCause =
  | 'missing'
  | 'unverified'
  | 'not_classic'
  | 'not_unique'

export type PayoutWallet =
  | { ok: true; address: string }
  | { ok: false; cause: PayoutWalletCause }

type WalletUser = Pick<
  Doc<'users'>,
  | '_id'
  | 'stellarAddress'
  | 'stellarAddressVerifiedAt'
  | 'stellarAddressVerifiedNetwork'
>

export async function payoutWallet(
  ctx: QueryCtx,
  userId: Id<'users'>,
  user: WalletUser | null,
  chain: Pick<ChainEnv, 'network' | 'passphrase'>
): Promise<PayoutWallet> {
  const address = user?._id === userId ? user.stellarAddress : undefined
  if (!user || !address) return { ok: false, cause: 'missing' }
  if (
    chain.network !== 'TESTNET' ||
    !isStellarAddressVerified(user, chain.passphrase)
  ) {
    return { ok: false, cause: 'unverified' }
  }
  if (!StrKey.isValidEd25519PublicKey(address)) {
    return { ok: false, cause: 'not_classic' }
  }
  const owner = await uniqueVerifiedUser(ctx, address, chain.passphrase)
  if (owner?._id !== userId) return { ok: false, cause: 'not_unique' }
  return { ok: true, address }
}
