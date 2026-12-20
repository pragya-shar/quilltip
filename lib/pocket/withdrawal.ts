import type { FunctionReturnType } from 'convex/server'
import type { api } from '@/lib/convex/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { EarningsView } from './types'
import type { WithdrawalPageStatus } from './withdrawalStore'

export type WithdrawalStatus = FunctionReturnType<typeof api.tabWithdraw.status>
export type WithdrawalJob = Id<'tabWithdrawals'>

export const LONG_CHECK_MS = 60_000

export function shortenWithdrawalAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`
}

export function withdrawalAccount(
  page: { bound?: string; retired?: boolean },
  stored: string | null
): Id<'users'> | null {
  return !page.retired && page.bound && page.bound === stored
    ? (page.bound as Id<'users'>)
    : null
}

export function withdrawalMoney(earnings: EarningsView, amount: string | null) {
  return amount !== null &&
    earnings.status === 'ready' &&
    earnings.exact?.available === amount
    ? earnings.available
    : null
}

export const withdrawalUnavailable =
  'Withdrawing is not available right now. Your earnings stay here.'
/** No verified wallet on this network: nothing can withdraw, and nothing
 * here promises a way that is not offered. */
export const withdrawalLater =
  'No Stellar testnet wallet is linked to your account, so your earnings stay here.'
/** No withdrawal read at all (a page without one): only what is sure. */
export const earningsStayHere = 'Your earnings stay here.'
export const passkeyWithdrawalLater =
  'Withdrawing to a passkey account comes later. Your earnings stay yours here.'
/** Quilltip's withdrawal is off, and the writer's wallet can withdraw what
 * has arrived (`walletCollect` is `collect`). */
export const walletCollectLine =
  'Withdraw what has arrived with your own wallet. Your wallet pays a small Stellar testnet network fee.'
/** As above, with nothing arrived yet (`nothing`). */
export const walletCollectLater =
  'Once tips arrive, you can withdraw them with your own wallet.'
/** The earnings' button for the wallet's withdrawal; it opens the
 * Withdraw sheet, which reads the contract before any wallet step. */
export const WALLET_COLLECT_LABEL = 'Withdraw with your wallet'
const stillChecking = 'Still checking. Your earnings are safe either way.'

export function withdrawalView(
  status: WithdrawalPageStatus,
  longCheck = false
): { message: string; action: 'Withdraw' | 'Try again' | 'Done' | null } {
  switch (status?.state) {
    case undefined:
      return { message: 'Loading withdrawal…', action: null }
    case 'ready':
      return {
        message: 'Ready to withdraw',
        action: status.canRequest && status.address ? 'Withdraw' : null,
      }
    case 'sending':
      return { message: 'Sending…', action: null }
    case 'still_checking':
      return { message: stillChecking, action: null }
    case 'checking':
      return {
        message: longCheck ? stillChecking : 'Checking…',
        action: null,
      }
    case 'received':
      return { message: 'Received.', action: 'Done' }
    case 'not_sent':
      return {
        message: 'Not sent. Your earnings are still here.',
        action: status.canRequest && status.address ? 'Try again' : 'Done',
      }
    case 'claimed_elsewhere':
      return {
        message: 'These earnings were already collected to your wallet.',
        action: 'Done',
      }
    case 'nothing_ready':
      return { message: 'Nothing is ready to withdraw yet.', action: null }
    case 'unconfirmed':
      return {
        message:
          'This withdrawal could not be confirmed. Your balance shows what is still here.',
        action: 'Done',
      }
    case 'not_eligible':
    case 'off':
      return { message: withdrawalUnavailable, action: null }
  }
}

const positiveUnits = (value: string | null | undefined): boolean => {
  try {
    return BigInt(value ?? '0') > BigInt(0)
  } catch {
    return false
  }
}

/**
 * Whether the earnings offer the wallet's withdrawal, by the server's
 * state alone: `collect` (offered), `nothing` (offered once something has
 * arrived) or null (not this way: Quilltip's withdrawal decides, or the
 * account cannot sign a claim).
 *
 * Only while Quilltip's withdrawal is `off`: then no request of Quilltip's
 * can start, and none is running (the server shows a running one instead
 * of `off`). Only for a classic wallet (G…) account: a passkey account has
 * no wallet to sign with, and an account with no linked wallet has no
 * address the earnings were paid to. `collect` needs the server to count
 * something arrived; the sheet then reads the contract before any wallet
 * step and offers nothing when it holds nothing.
 */
export function walletCollect(input: {
  /** Quilltip's withdrawal, its latest state; undefined while loading. */
  latest: Pick<WithdrawalStatus, 'state'> | undefined
  /** The writer's verified address; null with none, undefined loading. */
  walletAddress: string | null | undefined
  /** A passkey account: true; null while not known. */
  passkey: boolean | null
  earnings: EarningsView
}): 'collect' | 'nothing' | null {
  const { latest, walletAddress, passkey, earnings } = input
  if (latest?.state !== 'off') return null
  if (passkey !== false || !walletAddress?.startsWith('G')) return null
  if (earnings.status !== 'ready') return null
  return positiveUnits(earnings.exact?.available) ||
    (!earnings.exact && (earnings.available?.cents ?? 0) > 0)
    ? 'collect'
    : 'nothing'
}
