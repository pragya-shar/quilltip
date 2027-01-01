/**
 * Whether a writer's linked wallet counts for adding a first passkey
 * (`convex/passkeys.ts`): a classic G address that the server's own record
 * says this user proved control of on the backend's network (testnet), and
 * that no other user holds verified. Read on the server only; nothing a
 * client sends decides it.
 */
import { StrKey } from '@stellar/stellar-sdk'
import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { assertBackendTestnet, NETWORK_GUARD_OPT_IN_ENV } from '../networkGuard'
import { STELLAR_NETWORK_DEFAULTS } from '../stellarNetwork'
import { isStellarAddressVerified } from '../walletVerification'

type EnvLike = Record<string, string | undefined>

/** The backend's network and passphrase: no other setting is read. */
type WalletNetwork = { network: 'TESTNET'; passphrase: string }

/**
 * The network identity alone, after the network guard, as `readChainEnv`
 * gives it. The guard sees only the network name, the passphrase, and what
 * its LOCAL refusal reads; never the endpoints (Horizon, RPC) or the
 * contract ids. A malformed one of those is the payment code's to refuse,
 * where the base reads them.
 */
export function walletNetwork(env: EnvLike = process.env): WalletNetwork {
  const identity: EnvLike = {
    STELLAR_NETWORK: env.STELLAR_NETWORK,
    NETWORK_PASSPHRASE: env.NETWORK_PASSPHRASE,
    [NETWORK_GUARD_OPT_IN_ENV]: env[NETWORK_GUARD_OPT_IN_ENV],
    CONVEX_CLOUD_URL: env.CONVEX_CLOUD_URL,
  }
  return {
    network: assertBackendTestnet(identity),
    passphrase:
      env.NETWORK_PASSPHRASE?.trim() ||
      STELLAR_NETWORK_DEFAULTS.TESTNET.passphrase,
  }
}

/**
 * Why a wallet does not count, for the server's own branches. Callers
 * outside the owner's own view get one answer for all of them.
 * - `missing`: no linked address.
 * - `unverified`: linked, not proven on this network (never proven, or
 *   proven on another network).
 * - `not_classic`: proven, but not a classic G address.
 * - `not_unique`: proven, but this user is not its one verified holder.
 */
type PayoutWalletCause = 'missing' | 'unverified' | 'not_classic' | 'not_unique'

type PayoutWallet =
  | { ok: true; address: string }
  | { ok: false; cause: PayoutWalletCause }

type WalletUser = Pick<
  Doc<'users'>,
  | '_id'
  | 'stellarAddress'
  | 'stellarAddressVerifiedAt'
  | 'stellarAddressVerifiedNetwork'
>

/**
 * The users who hold `address` verified on this network: the filter runs
 * inside the index scan, so links that were never verified, however many,
 * do not hide a verified holder. Two are enough to know there is more than
 * one.
 */
export async function verifiedHolders(
  ctx: QueryCtx,
  address: string,
  passphrase: string
): Promise<Doc<'users'>[]> {
  const rows = await ctx.db
    .query('users')
    .withIndex('by_stellar_address', (q) => q.eq('stellarAddress', address))
    .filter((q) =>
      q.and(
        q.neq(q.field('stellarAddressVerifiedAt'), undefined),
        q.eq(q.field('stellarAddressVerifiedNetwork'), passphrase)
      )
    )
    .take(2)
  return rows.filter((row) => isStellarAddressVerified(row, passphrase))
}

export async function payoutWallet(
  ctx: QueryCtx,
  userId: Id<'users'>,
  user: WalletUser | null,
  chain: WalletNetwork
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
  const holders = await verifiedHolders(ctx, address, chain.passphrase)
  if (holders.length !== 1 || holders[0]!._id !== userId) {
    return { ok: false, cause: 'not_unique' }
  }
  return { ok: true, address }
}
